import { describe, expect, it } from 'vitest';
import {
  createUndoEntryUpsert,
  DomainError,
  isParticipantReferenced,
  MAX_AMOUNT,
  projectGroupState,
  type ConfirmedDomainEvent,
  type PendingDomainEvent,
} from './index';
import {
  captureError,
  makeExpense,
  makeSettlement,
  MAX_AMOUNT_COUNT_BELOW_LIMIT,
} from './overflowTestFixtures';

describe('safe integer guards & overflow handling', () => {
  it('projectGroupState does not throw RangeError on overflow', () => {
    const baseEvents: ConfirmedDomainEvent[] = [
      {
        seq: 1,
        eventId: 'ev-init',
        payload: {
          type: 'group.init',
          data: {
            name: 'Overflow Group',
            currencyCode: 'EUR',
            minorUnitDigits: 2,
            createdAt: '2026-08-01T10:00:00Z',
          },
        },
      },
      {
        seq: 2,
        eventId: 'ev-p1',
        payload: { type: 'participant.upsert', data: { participantId: 'p1', name: 'Alice' } },
      },
      {
        seq: 3,
        eventId: 'ev-p2',
        payload: { type: 'participant.upsert', data: { participantId: 'p2', name: 'Bob' } },
      },
    ];

    // Case 1: Expense total overflow (> Number.MAX_SAFE_INTEGER).
    const expenseOverflowEvents: ConfirmedDomainEvent[] = [...baseEvents];
    for (let i = 0; i <= MAX_AMOUNT_COUNT_BELOW_LIMIT; i += 1) {
      expenseOverflowEvents.push({
        seq: 4 + i,
        eventId: `ev-exp-${i}`,
        payload: {
          type: 'entry.upsert',
          data: makeExpense(`exp-${i}`, MAX_AMOUNT, true),
        },
      });
    }

    const expenseError = captureError(() => projectGroupState(expenseOverflowEvents, []));
    expect(expenseError).toBeInstanceOf(DomainError);
    expect(expenseError).not.toBeInstanceOf(RangeError);
    expect((expenseError as DomainError).code).toBe('safe_integer_overflow');

    // Case 2: Balance overflow via settlements only (totalExpenses remains 0).
    const settlementOverflowEvents: ConfirmedDomainEvent[] = [...baseEvents];
    for (let i = 0; i <= MAX_AMOUNT_COUNT_BELOW_LIMIT; i += 1) {
      settlementOverflowEvents.push({
        seq: 4 + i,
        eventId: `ev-set-${i}`,
        payload: {
          type: 'entry.upsert',
          data: makeSettlement(`set-${i}`, MAX_AMOUNT),
        },
      });
    }

    const settlementError = captureError(() => projectGroupState(settlementOverflowEvents, []));
    expect(settlementError).toBeInstanceOf(DomainError);
    expect(settlementError).not.toBeInstanceOf(RangeError);
    expect((settlementError as DomainError).code).toBe('safe_integer_overflow');
  });
});

describe('projectGroupState (event reducer)', () => {
  const baseConfirmed: ConfirmedDomainEvent[] = [
    {
      seq: 1,
      eventId: 'ev-1',
      payload: {
        type: 'group.init',
        data: {
          name: 'Italy 2026',
          currencyCode: 'EUR',
          minorUnitDigits: 2,
          createdAt: '2026-08-01T10:00:00Z',
        },
      },
    },
    {
      seq: 2,
      eventId: 'ev-2',
      payload: {
        type: 'participant.upsert',
        data: { participantId: 'p-alex', name: 'Alex' },
      },
    },
    {
      seq: 3,
      eventId: 'ev-3',
      payload: {
        type: 'participant.upsert',
        data: { participantId: 'p-sam', name: 'Sam' },
      },
    },
  ];

  it('applies LWW by server seq order and overlays pending outbox events', () => {
    const confirmed: ConfirmedDomainEvent[] = [
      ...baseConfirmed,
      {
        seq: 4,
        eventId: 'ev-4',
        payload: {
          type: 'entry.upsert',
          data: {
            entryId: 'e-1',
            kind: 'expense',
            description: 'Pizza (stale clock newer)',
            date: '2026-08-02',
            amount: 2000,
            payers: [{ participantId: 'p-alex', amount: 2000 }],
            split: {
              mode: 'equal',
              participants: [{ participantId: 'p-alex' }, { participantId: 'p-sam' }],
            },
            updatedAt: '2026-08-02T23:59:59Z',
          },
        },
      },
      {
        seq: 5,
        eventId: 'ev-5',
        payload: {
          type: 'entry.upsert',
          data: {
            entryId: 'e-1',
            kind: 'expense',
            description: 'Pizza & Wine (arrived later on server)',
            date: '2026-08-02',
            amount: 3000,
            payers: [{ participantId: 'p-alex', amount: 3000 }],
            split: {
              mode: 'equal',
              participants: [{ participantId: 'p-alex' }, { participantId: 'p-sam' }],
            },
            updatedAt: '2026-08-02T18:00:00Z',
          },
        },
      },
    ];

    const pending: PendingDomainEvent[] = [
      // Duplicate eventId already in confirmed should be deduplicated cleanly.
      {
        localOrder: 1,
        eventId: 'ev-5',
        payload: confirmed[4]?.payload,
      },
      {
        localOrder: 2,
        eventId: 'ev-6',
        payload: {
          type: 'group.meta.update',
          data: { name: 'Tuscany 2026' },
        },
      },
    ];

    // Pass confirmed events out of order to verify defensive seq sorting.
    const state = projectGroupState([...confirmed].reverse(), pending);

    expect(state.initialized).toBe(true);
    expect(state.name).toBe('Tuscany 2026');
    expect(state.currencyCode).toBe('EUR');
    expect(state.entries).toHaveLength(1);
    expect(state.entries[0]?.kind).toBe('expense');
    if (state.entries[0]?.kind === 'expense') {
      expect(state.entries[0].description).toBe('Pizza & Wine (arrived later on server)');
      expect(state.entries[0].amount).toBe(3000);
      expect(state.entries[0].lastSeq).toBe(5);
    }
    expect(state.totalExpenses).toBe(3000);
    expect(state.settlements).toEqual([
      { fromParticipantId: 'p-sam', toParticipantId: 'p-alex', amount: 1500 },
    ]);
  });

  it('supports immediate Undo by re-applying a snapshot entry.upsert after entry.delete', () => {
    const initialState = projectGroupState([
      ...baseConfirmed,
      {
        seq: 4,
        eventId: 'ev-4',
        payload: {
          type: 'entry.upsert',
          data: {
            entryId: 'e-undo',
            kind: 'expense',
            description: 'Gelato',
            date: '2026-08-02',
            amount: 800,
            payers: [{ participantId: 'p-alex', amount: 800 }],
            split: {
              mode: 'equal',
              participants: [{ participantId: 'p-alex' }, { participantId: 'p-sam' }],
            },
            updatedAt: '2026-08-02T14:00:00Z',
          },
        },
      },
    ]);

    const deletedSnapshot = initialState.entries[0];
    expect(deletedSnapshot).toBeDefined();
    if (!deletedSnapshot) return;

    const afterDelete = projectGroupState(
      [
        ...baseConfirmed,
        {
          seq: 4,
          eventId: 'ev-4',
          payload: createUndoEntryUpsert(deletedSnapshot, '2026-08-02T14:00:00Z'),
        },
      ],
      [
        {
          localOrder: 1,
          eventId: 'ev-del',
          payload: { type: 'entry.delete', data: { entryId: 'e-undo' } },
        },
      ],
    );
    expect(afterDelete.entries).toHaveLength(0);
    expect(afterDelete.totalExpenses).toBe(0);

    const afterUndo = projectGroupState(
      [
        ...baseConfirmed,
        {
          seq: 4,
          eventId: 'ev-4',
          payload: createUndoEntryUpsert(deletedSnapshot, '2026-08-02T14:00:00Z'),
        },
      ],
      [
        {
          localOrder: 1,
          eventId: 'ev-del',
          payload: { type: 'entry.delete', data: { entryId: 'e-undo' } },
        },
        {
          localOrder: 2,
          eventId: 'ev-undo',
          payload: createUndoEntryUpsert(deletedSnapshot, '2026-08-02T14:00:05Z'),
        },
      ],
    );

    expect(afterUndo.entries).toHaveLength(1);
    expect(afterUndo.totalExpenses).toBe(800);
    expect(afterUndo.entries[0]?.lastSeq).toBeNull();
  });

  it('retains a deleted participant as fallback when referenced by an active entry', () => {
    const state = projectGroupState([
      ...baseConfirmed,
      {
        seq: 4,
        eventId: 'ev-4',
        payload: {
          type: 'participant.upsert',
          data: { participantId: 'p-kim', name: 'Kim' },
        },
      },
      // Client A deletes Kim offline; Client B concurrently adds an expense involving Kim.
      {
        seq: 5,
        eventId: 'ev-5',
        payload: {
          type: 'participant.delete',
          data: { participantId: 'p-kim' },
        },
      },
      {
        seq: 6,
        eventId: 'ev-6',
        payload: {
          type: 'entry.upsert',
          data: {
            entryId: 'e-conflict',
            kind: 'expense',
            description: 'Coffee',
            date: '2026-08-03',
            amount: 900,
            payers: [{ participantId: 'p-alex', amount: 900 }],
            split: {
              mode: 'equal',
              participants: [
                { participantId: 'p-alex' },
                { participantId: 'p-sam' },
                { participantId: 'p-kim' },
              ],
            },
            updatedAt: '2026-08-03T09:00:00Z',
          },
        },
      },
    ]);

    expect(state.activeParticipants.map((p) => p.participantId)).toEqual(['p-alex', 'p-sam']);
    expect(state.visibleParticipants.map((p) => p.participantId)).toEqual([
      'p-alex',
      'p-sam',
      'p-kim',
    ]);
    expect(state.participantsById.get('p-kim')).toEqual({
      participantId: 'p-kim',
      name: 'Kim',
      deleted: true,
    });
    expect(isParticipantReferenced('p-kim', state.entries)).toBe(true);
    expect(state.balances).toEqual([
      { participantId: 'p-alex', balance: 600 },
      { participantId: 'p-kim', balance: -300 },
      { participantId: 'p-sam', balance: -300 },
    ]);
  });

  it('ignores unknown event types and extra payload fields for forward compatibility', () => {
    const state = projectGroupState([
      ...baseConfirmed,
      {
        seq: 4,
        eventId: 'ev-future-type',
        payload: {
          type: 'group.theme.update',
          data: { accent: 'emerald' },
        },
      },
      {
        seq: 5,
        eventId: 'ev-extra-fields',
        payload: {
          type: 'participant.upsert',
          data: {
            participantId: 'p-alex',
            name: 'Alexander',
            avatarEmoji: '🍕',
          },
          futureMeta: { clientVersion: '2.0.0' },
        },
      },
    ]);

    expect(state.participantsById.get('p-alex')?.name).toBe('Alexander');
    expect(state.initialized).toBe(true);
  });
});
