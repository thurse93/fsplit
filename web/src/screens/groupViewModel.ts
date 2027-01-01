import {
  formatMinorUnitsToInput,
  type GroupState,
  type Participant,
  type ProjectedExpenseEntry,
} from '../domain';
import type { GroupRecord } from '../storage';
import type { SyncOutcome } from '../sync/engine';

export type GroupHeaderStatus =
  | { readonly kind: 'syncing'; readonly tappable: false }
  | { readonly kind: 'expired'; readonly tappable: false }
  | { readonly kind: 'event_limit'; readonly pendingCount: number; readonly tappable: true }
  | { readonly kind: 'batch_blocked'; readonly pendingCount: number; readonly tappable: true }
  | { readonly kind: 'failed'; readonly pendingCount: number; readonly tappable: true }
  | { readonly kind: 'conflict'; readonly tappable: true }
  | {
      readonly kind: 'local_pending_offline';
      readonly pendingCount: number;
      readonly tappable: true;
    }
  | { readonly kind: 'local_pending'; readonly pendingCount: number; readonly tappable: true }
  | { readonly kind: 'offline'; readonly pendingCount: number; readonly tappable: true }
  | { readonly kind: 'pending'; readonly pendingCount: number; readonly tappable: true }
  | { readonly kind: 'synced'; readonly tappable: true };

export type ExpenseSplitHint =
  | { readonly kind: 'subset'; readonly included: number; readonly total: number }
  | { readonly kind: 'custom_count'; readonly count: number }
  | { readonly kind: 'unequal' };

export interface ResolveHeaderStatusInput {
  readonly groupStatus: GroupRecord['status'];
  readonly serverLimitReached?: boolean;
  readonly blockedBatchEventIds?: readonly string[];
  readonly pendingCount: number;
  readonly syncing: boolean;
  readonly lastOutcome: Pick<SyncOutcome, 'status'> | null;
  readonly operationFailed: boolean;
}

/**
 * Returns true when the mandatory "Who are you?" modal must be shown:
 * - group is not permanently expired (read-only),
 * - group state is initialized,
 * - and selfParticipantId is missing or no longer an active participant (e.g. deleted remotely).
 */
export function needsIdentitySelection(
  group: Pick<GroupRecord, 'status' | 'selfParticipantId'>,
  state: Pick<GroupState, 'initialized' | 'activeParticipants'>,
): boolean {
  if (group.status === 'expired' || !state.initialized) {
    return false;
  }
  if (!group.selfParticipantId) {
    return true;
  }
  return !state.activeParticipants.some(
    (participant) => participant.participantId === group.selfParticipantId,
  );
}

/**
 * Maps current lifecycle state, outbox count, and latest sync result into a
 * structured header status descriptor.
 */
export function resolveGroupHeaderStatus(input: ResolveHeaderStatusInput): GroupHeaderStatus {
  if (input.groupStatus === 'expired') {
    return { kind: 'expired', tappable: false };
  }

  if (input.syncing) {
    return { kind: 'syncing', tappable: false };
  }

  if (input.operationFailed) {
    return {
      kind: 'failed',
      pendingCount: input.pendingCount,
      tappable: true,
    };
  }

  if (input.lastOutcome?.status === 'conflict') {
    return { kind: 'conflict', tappable: true };
  }

  if (input.lastOutcome?.status === 'offline_or_error' && input.groupStatus === 'active') {
    return { kind: 'offline', pendingCount: input.pendingCount, tappable: true };
  }

  if (input.serverLimitReached) {
    return { kind: 'event_limit', pendingCount: input.pendingCount, tappable: true };
  }

  if (input.blockedBatchEventIds?.length && input.pendingCount > 0) {
    return { kind: 'batch_blocked', pendingCount: input.pendingCount, tappable: true };
  }

  if (input.groupStatus === 'local_pending') {
    if (input.lastOutcome?.status === 'offline_or_error') {
      return {
        kind: 'local_pending_offline',
        pendingCount: input.pendingCount,
        tappable: true,
      };
    }
    return {
      kind: 'local_pending',
      pendingCount: input.pendingCount,
      tappable: true,
    };
  }

  if (input.pendingCount > 0) {
    return {
      kind: 'pending',
      pendingCount: input.pendingCount,
      tappable: true,
    };
  }

  return { kind: 'synced', tappable: true };
}

/**
 * Derives an optional concise split hint for an expense row.
 * Returns null for the standard case (equal split across all currently active participants).
 */
export function resolveExpenseSplitHint(
  entry: Pick<ProjectedExpenseEntry, 'split'>,
  activeParticipantIds: ReadonlySet<string>,
): ExpenseSplitHint | null {
  if (entry.split.mode !== 'equal') {
    return { kind: 'unequal' };
  }

  const splitIds = entry.split.participants.map((p) => p.participantId);
  const allSplitAreActive = splitIds.every((id) => activeParticipantIds.has(id));

  if (
    activeParticipantIds.size > 0 &&
    splitIds.length === activeParticipantIds.size &&
    allSplitAreActive
  ) {
    return null;
  }

  if (
    activeParticipantIds.size > 0 &&
    allSplitAreActive &&
    splitIds.length < activeParticipantIds.size
  ) {
    return {
      kind: 'subset',
      included: splitIds.length,
      total: activeParticipantIds.size,
    };
  }

  return {
    kind: 'custom_count',
    count: splitIds.length,
  };
}

/**
 * Resolves a participant's display label including the conflict fallback suffix
 * when a referenced participant was deleted offline.
 */
export function formatParticipantLabel(
  participantId: string,
  participantsById: ReadonlyMap<string, Participant>,
  removedLabel: string,
  unknownLabel: string,
): string {
  const participant = participantsById.get(participantId);
  if (!participant) {
    return unknownLabel;
  }
  return participant.deleted ? `${participant.name} (${removedLabel})` : participant.name;
}

/**
 * Formats a YYYY-MM-DD date string using UTC calendar fields to prevent
 * local timezone shifts around midnight.
 */
export function formatEntryDate(isoDate: string, locale: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) {
    return isoDate;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utcDate = new Date(Date.UTC(year, month - 1, day));

  if (
    utcDate.getUTCFullYear() !== year ||
    utcDate.getUTCMonth() !== month - 1 ||
    utcDate.getUTCDate() !== day
  ) {
    return isoDate;
  }

  try {
    return new Intl.DateTimeFormat(locale, {
      dateStyle: 'medium',
      timeZone: 'UTC',
    }).format(utcDate);
  } catch {
    return isoDate;
  }
}

/**
 * Formats integer minor units as a localized currency string.
 */
export function formatGroupMoney(
  amount: number,
  currencyCode: string,
  minorUnitDigits: number,
  locale: string,
): string {
  const numericValue = minorUnitDigits === 0 ? amount : amount / 10 ** minorUnitDigits;
  try {
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: currencyCode,
      minimumFractionDigits: minorUnitDigits,
      maximumFractionDigits: minorUnitDigits,
    }).format(numericValue);
  } catch {
    const absFormatted = formatMinorUnitsToInput(Math.abs(amount), minorUnitDigits);
    return `${amount < 0 ? '\u2212' : ''}${absFormatted} ${currencyCode}`;
  }
}

/**
 * Formats a net balance with an explicit leading '+' or Unicode minus ('−')
 * so positive/negative polarity never relies on color alone.
 */
export function formatSignedGroupMoney(
  balance: number,
  currencyCode: string,
  minorUnitDigits: number,
  locale: string,
): string {
  if (balance === 0) {
    return formatGroupMoney(0, currencyCode, minorUnitDigits, locale);
  }
  const absolute = formatGroupMoney(Math.abs(balance), currencyCode, minorUnitDigits, locale);
  return balance > 0 ? `+${absolute}` : `\u2212${absolute}`;
}
