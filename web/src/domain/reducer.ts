import { calculateBalances, calculateMinimalSettlements, calculateTotalExpenses } from './balances';
import { compareIds } from './split';
import {
  DomainError,
  type ConfirmedDomainEvent,
  type Entry,
  type EntryUpsertEvent,
  type GroupState,
  type Participant,
  type ParticipantBalance,
  type PendingDomainEvent,
  type ProjectedEntry,
  type SuggestedTransfer,
} from './types';
import {
  parseEntry,
  parseGroupInitData,
  parseGroupMetaUpdateData,
  parseParticipantDeleteData,
  parseParticipantUpsertData,
} from './validation';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Collects all participant IDs referenced by at least one active entry.
 */
export function getReferencedParticipantIds(entries: readonly Entry[]): Set<string> {
  const referenced = new Set<string>();

  for (const entry of entries) {
    if (entry.kind === 'expense') {
      for (const payer of entry.payers) {
        referenced.add(payer.participantId);
      }
      for (const participant of entry.split.participants) {
        referenced.add(participant.participantId);
      }
    } else {
      referenced.add(entry.fromParticipantId);
      referenced.add(entry.toParticipantId);
    }
  }

  return referenced;
}

/**
 * Checks whether a participant is referenced by any active entry
 * (used to block deletion in the UI while referenced).
 */
export function isParticipantReferenced(participantId: string, entries: readonly Entry[]): boolean {
  for (const entry of entries) {
    if (entry.kind === 'expense') {
      if (entry.payers.some((p) => p.participantId === participantId)) {
        return true;
      }
      if (entry.split.participants.some((p) => p.participantId === participantId)) {
        return true;
      }
    } else if (
      entry.fromParticipantId === participantId ||
      entry.toParticipantId === participantId
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Creates a clean entry.upsert payload from a deleted entry snapshot to implement
 * immediate Undo without blocking the outbox.
 */
export function createUndoEntryUpsert(entry: Entry, updatedAt: string): EntryUpsertEvent {
  if (entry.kind === 'expense') {
    const clonedSplit =
      entry.split.mode === 'equal'
        ? {
            mode: 'equal' as const,
            participants: entry.split.participants.map((p) => ({
              participantId: p.participantId,
            })),
          }
        : entry.split.mode === 'exact'
          ? {
              mode: 'exact' as const,
              participants: entry.split.participants.map((p) => ({
                participantId: p.participantId,
                amount: p.amount,
              })),
            }
          : {
              mode: 'shares' as const,
              participants: entry.split.participants.map((p) => ({
                participantId: p.participantId,
                shares: p.shares,
              })),
            };

    return {
      type: 'entry.upsert',
      data: {
        entryId: entry.entryId,
        kind: 'expense',
        description: entry.description,
        date: entry.date,
        amount: entry.amount,
        payers: entry.payers.map((p) => ({
          participantId: p.participantId,
          amount: p.amount,
        })),
        split: clonedSplit,
        updatedAt,
      },
    };
  }

  return {
    type: 'entry.upsert',
    data:
      entry.note !== undefined && entry.note.length > 0
        ? {
            entryId: entry.entryId,
            kind: 'settlement',
            date: entry.date,
            fromParticipantId: entry.fromParticipantId,
            toParticipantId: entry.toParticipantId,
            amount: entry.amount,
            note: entry.note,
            updatedAt,
          }
        : {
            entryId: entry.entryId,
            kind: 'settlement',
            date: entry.date,
            fromParticipantId: entry.fromParticipantId,
            toParticipantId: entry.toParticipantId,
            amount: entry.amount,
            updatedAt,
          },
  };
}

interface OrderedEvent {
  readonly eventId: string;
  readonly seq: number | null;
  readonly payload: unknown;
}

/**
 * Deterministically projects group state from confirmed server events (sorted by seq ASC)
 * followed by unsynced local outbox events (sorted by localOrder ASC).
 *
 * Guarantees:
 * - Last-Write-Wins (LWW) per entryId in event arrival order.
 * - Offline participant deletion conflicts retain deleted participants with their name
 *   as fallback as long as they are referenced by active entries.
 * - Forward compatibility: unknown event types and extra fields are safely ignored.
 * - Throws DomainError (never a raw RangeError) if cumulative totals or balances overflow
 *   the IEEE-754 safe integer range.
 */
export function projectGroupState(
  confirmedEvents: readonly ConfirmedDomainEvent[],
  pendingEvents: readonly PendingDomainEvent[] = [],
): GroupState {
  const sortedConfirmed = [...confirmedEvents].sort((a, b) => a.seq - b.seq);
  const sortedPending = [...pendingEvents].sort((a, b) => a.localOrder - b.localOrder);

  const seenEventIds = new Set<string>();
  const stream: OrderedEvent[] = [];

  for (const ev of sortedConfirmed) {
    if (seenEventIds.has(ev.eventId)) continue;
    seenEventIds.add(ev.eventId);
    stream.push({ eventId: ev.eventId, seq: ev.seq, payload: ev.payload });
  }

  for (const ev of sortedPending) {
    if (seenEventIds.has(ev.eventId)) continue;
    seenEventIds.add(ev.eventId);
    stream.push({ eventId: ev.eventId, seq: null, payload: ev.payload });
  }

  let initialized = false;
  let name = '';
  let currencyCode = '';
  let minorUnitDigits = 2;
  let createdAt = '';

  const participantsById = new Map<string, Participant>();
  const entriesById = new Map<string, ProjectedEntry>();

  for (let orderIndex = 0; orderIndex < stream.length; orderIndex++) {
    const item = stream[orderIndex];
    if (!item || !isRecord(item.payload) || typeof item.payload.type !== 'string') {
      continue;
    }

    const eventType = item.payload.type;
    const data = item.payload.data;

    switch (eventType) {
      case 'group.init': {
        // Group currency and minorUnitDigits are immutable after initial creation.
        if (initialized) break;
        const parsed = parseGroupInitData(data);
        if (!parsed) break;
        initialized = true;
        name = parsed.name;
        currencyCode = parsed.currencyCode;
        minorUnitDigits = parsed.minorUnitDigits;
        createdAt = parsed.createdAt;
        break;
      }

      case 'group.meta.update': {
        const parsed = parseGroupMetaUpdateData(data);
        if (!parsed) break;
        name = parsed.name;
        break;
      }

      case 'participant.upsert': {
        const parsed = parseParticipantUpsertData(data);
        if (!parsed) break;
        participantsById.set(parsed.participantId, {
          participantId: parsed.participantId,
          name: parsed.name,
          deleted: false,
        });
        break;
      }

      case 'participant.delete': {
        const parsed = parseParticipantDeleteData(data);
        if (!parsed) break;
        const existing = participantsById.get(parsed.participantId);
        if (existing) {
          participantsById.set(parsed.participantId, {
            participantId: existing.participantId,
            name: existing.name,
            deleted: true,
          });
        }
        break;
      }

      case 'entry.upsert': {
        const parsed = parseEntry(data);
        if (!parsed) break;
        entriesById.set(parsed.entryId, {
          ...parsed,
          lastSeq: item.seq,
          orderIndex,
        });
        break;
      }

      case 'entry.delete': {
        if (!isRecord(data) || typeof data.entryId !== 'string') break;
        const entryId = data.entryId.trim();
        if (entryId.length > 0) {
          entriesById.delete(entryId);
        }
        break;
      }

      default:
        // Forward compatibility: ignore unknown event types without failing projection.
        break;
    }
  }

  // Feed order: date descending, then updatedAt descending, then event order descending.
  const entries = Array.from(entriesById.values()).sort((a, b) => {
    const dateCmp = compareIds(b.date, a.date);
    if (dateCmp !== 0) return dateCmp;
    const updatedCmp = compareIds(b.updatedAt, a.updatedAt);
    if (updatedCmp !== 0) return updatedCmp;
    if (b.orderIndex !== a.orderIndex) return b.orderIndex - a.orderIndex;
    return compareIds(a.entryId, b.entryId);
  });

  const referencedParticipantIds = getReferencedParticipantIds(entries);

  const activeParticipants = Array.from(participantsById.values()).filter((p) => !p.deleted);

  // Include deleted participants if they are still referenced by active entries (conflict fallback).
  const visibleParticipants = Array.from(participantsById.values()).filter(
    (p) => !p.deleted || referencedParticipantIds.has(p.participantId),
  );

  const visibleParticipantIds = visibleParticipants.map((p) => p.participantId);

  let totalExpenses: number;
  let balances: ParticipantBalance[];
  let settlements: SuggestedTransfer[];

  try {
    totalExpenses = calculateTotalExpenses(entries);
    balances = calculateBalances(entries, visibleParticipantIds);
    settlements = calculateMinimalSettlements(balances);
  } catch (error) {
    if (error instanceof DomainError) {
      throw error;
    }
    if (error instanceof RangeError) {
      throw new DomainError('invalid_projection', error.message);
    }
    throw error;
  }

  return {
    initialized,
    name,
    currencyCode,
    minorUnitDigits,
    createdAt,
    participantsById,
    activeParticipants,
    visibleParticipants,
    referencedParticipantIds,
    entries,
    totalExpenses,
    balances,
    settlements,
  };
}
