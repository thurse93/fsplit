import { describe, expect, it } from 'vitest';
import type { GroupState, Participant, ProjectedSettlementEntry } from '../domain';
import {
  buildSettlementParticipantOptions,
  createSettlementFormDraft,
  MAX_SETTLEMENT_NOTE_LENGTH,
  validateSettlementDraft,
} from './settlementValidation';

function makeGroupState(participants: readonly Participant[]): GroupState {
  const byId = new Map(participants.map((p) => [p.participantId, p]));
  const active = participants.filter((p) => !p.deleted);
  return {
    initialized: true,
    name: 'Trip',
    currencyCode: 'EUR',
    minorUnitDigits: 2,
    createdAt: '2026-06-01T10:00:00.000Z',
    participantsById: byId,
    activeParticipants: active,
    visibleParticipants: participants,
    referencedParticipantIds: new Set(),
    entries: [],
    totalExpenses: 0,
    balances: [],
    settlements: [],
  };
}

const alice: Participant = { participantId: 'p1', name: 'Alice', deleted: false };
const bob: Participant = { participantId: 'p2', name: 'Bob', deleted: false };
const removedCharlie: Participant = { participantId: 'p3', name: 'Charlie', deleted: true };

describe('buildSettlementParticipantOptions', () => {
  it('includes active participants and conflict-deleted participants from entry or prefill', () => {
    const state = makeGroupState([alice, bob, removedCharlie]);

    const fromPrefill = buildSettlementParticipantOptions(state, null, {
      fromParticipantId: 'p3',
      toParticipantId: 'p1',
      amount: 1500,
    });
    expect(fromPrefill).toEqual([
      { participantId: 'p1', isRemoved: false },
      { participantId: 'p2', isRemoved: false },
      { participantId: 'p3', isRemoved: true },
    ]);

    const entry: ProjectedSettlementEntry = {
      entryId: 's1',
      kind: 'settlement',
      date: '2026-06-10',
      fromParticipantId: 'p2',
      toParticipantId: 'p3',
      amount: 500,
      updatedAt: '2026-06-10T12:00:00.000Z',
      lastSeq: 3,
      orderIndex: 3,
    };
    const fromEntry = buildSettlementParticipantOptions(state, entry, null);
    expect(fromEntry).toEqual([
      { participantId: 'p1', isRemoved: false },
      { participantId: 'p2', isRemoved: false },
      { participantId: 'p3', isRemoved: true },
    ]);
  });
});

describe('createSettlementFormDraft', () => {
  const fixedNow = new Date(2026, 5, 15, 12, 0, 0);

  it('defaults free creation to selfParticipantId -> another active participant', () => {
    const state = makeGroupState([alice, bob]);
    const draft = createSettlementFormDraft(state, 'p2', null, null, ',', fixedNow);

    expect(draft).toEqual({
      fromParticipantId: 'p2',
      toParticipantId: 'p1',
      amountInput: '',
      date: '2026-06-15',
      note: '',
    });
  });

  it('prefills amount, participants, and today date from a suggested transfer', () => {
    const state = makeGroupState([alice, bob]);
    const draft = createSettlementFormDraft(
      state,
      'p1',
      null,
      { fromParticipantId: 'p1', toParticipantId: 'p2', amount: 2275 },
      ',',
      fixedNow,
    );

    expect(draft).toEqual({
      fromParticipantId: 'p1',
      toParticipantId: 'p2',
      amountInput: '22,75',
      date: '2026-06-15',
      note: '',
    });
  });

  it('populates draft from an existing settlement entry including note', () => {
    const state = makeGroupState([alice, bob]);
    const existing: ProjectedSettlementEntry = {
      entryId: 's-42',
      kind: 'settlement',
      date: '2026-06-12',
      fromParticipantId: 'p2',
      toParticipantId: 'p1',
      amount: 1050,
      note: 'Cash',
      updatedAt: '2026-06-12T08:00:00.000Z',
      lastSeq: 5,
      orderIndex: 5,
    };

    const draft = createSettlementFormDraft(state, 'p1', existing, null, '.', fixedNow);
    expect(draft).toEqual({
      fromParticipantId: 'p2',
      toParticipantId: 'p1',
      amountInput: '10.50',
      date: '2026-06-12',
      note: 'Cash',
    });
  });
});

describe('validateSettlementDraft', () => {
  const fixedNow = new Date('2026-06-15T14:30:00.000Z');

  it('creates a normalized settlement entry and omits empty notes', () => {
    const result = validateSettlementDraft(
      {
        fromParticipantId: 'p1',
        toParticipantId: 'p2',
        amountInput: '12,50',
        date: '2026-06-15',
        note: '   ',
      },
      {
        minorUnitDigits: 2,
        participantIds: ['p1', 'p2'],
        generateId: () => 'new-id',
        now: fixedNow,
      },
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.entry).toEqual({
        entryId: 'new-id',
        kind: 'settlement',
        date: '2026-06-15',
        fromParticipantId: 'p1',
        toParticipantId: 'p2',
        amount: 1250,
        updatedAt: '2026-06-15T14:30:00.000Z',
      });
      expect('note' in result.entry).toBe(false);
    }
  });

  it('preserves existingEntryId and trims non-empty notes', () => {
    const result = validateSettlementDraft(
      {
        fromParticipantId: 'p1',
        toParticipantId: 'p2',
        amountInput: '5',
        date: '2026-06-15',
        note: '  Bank transfer  ',
      },
      {
        minorUnitDigits: 2,
        participantIds: ['p1', 'p2'],
        existingEntryId: 'existing-1',
        now: fixedNow,
      },
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.entry.entryId).toBe('existing-1');
      expect(result.entry.note).toBe('Bank transfer');
      expect(result.entry.amount).toBe(500);
    }
  });

  it('rejects identical sender and recipient, zero amount, invalid date, and overly long note', () => {
    const result = validateSettlementDraft(
      {
        fromParticipantId: 'p1',
        toParticipantId: 'p1',
        amountInput: '0',
        date: '2026-02-30',
        note: 'x'.repeat(MAX_SETTLEMENT_NOTE_LENGTH + 1),
      },
      {
        minorUnitDigits: 2,
        participantIds: ['p1', 'p2'],
        now: fixedNow,
      },
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors).toEqual({
        amount: 'zero_not_allowed',
        toParticipantId: 'same_participant',
        date: 'invalid',
        note: 'too_long',
      });
    }
  });
});
