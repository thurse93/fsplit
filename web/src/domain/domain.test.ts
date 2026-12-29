import { describe, expect, it } from 'vitest';
import {
  MAX_AMOUNT,
  MAX_ACTIVE_PARTICIPANTS,
  calculateBalances,
  calculateExpenseSplit,
  calculateMinimalSettlements,
  calculateTotalExpenses,
  createUndoEntryUpsert,
  formatMinorUnitsToInput,
  isParticipantReferenced,
  isValidCurrencyCode,
  isValidIsoDate,
  parseMoneyInput,
  projectGroupState,
  type ConfirmedDomainEvent,
  type Entry,
  type ExpenseEntry,
  type ParticipantBalance,
  type PendingDomainEvent,
  type SettlementEntry,
  type SuggestedTransfer,
  DomainError,
  applyConfirmedEventsToProjection,
  createInitialProjectionSnapshot,
  finalizeGroupProjection,
  isValidGroupProjectionSnapshot,
  PROJECTION_VERSION,
} from './index';

function applyTransfers(
  balances: readonly ParticipantBalance[],
  transfers: readonly SuggestedTransfer[],
): Map<string, number> {
  const result = new Map<string, number>();
  for (const item of balances) {
    result.set(item.participantId, item.balance);
  }
  for (const transfer of transfers) {
    expect(transfer.amount).toBeGreaterThan(0);
    expect(transfer.fromParticipantId).not.toBe(transfer.toParticipantId);
    result.set(
      transfer.fromParticipantId,
      (result.get(transfer.fromParticipantId) ?? 0) + transfer.amount,
    );
    result.set(
      transfer.toParticipantId,
      (result.get(transfer.toParticipantId) ?? 0) - transfer.amount,
    );
  }
  return result;
}

describe('parseMoneyInput & formatMinorUnitsToInput', () => {
  it('parses valid inputs with dot or comma without floating-point drift', () => {
    expect(parseMoneyInput('19.99', 2)).toEqual({ ok: true, amount: 1999 });
    expect(parseMoneyInput('19,99', 2)).toEqual({ ok: true, amount: 1999 });
    expect(parseMoneyInput('45,5', 2)).toEqual({ ok: true, amount: 4550 });
    expect(parseMoneyInput('45', 2)).toEqual({ ok: true, amount: 4500 });
    expect(parseMoneyInput('  0.01  ', 2)).toEqual({ ok: true, amount: 1 });
    expect(parseMoneyInput('.5', 2)).toEqual({ ok: true, amount: 50 });
    expect(parseMoneyInput(',05', 2)).toEqual({ ok: true, amount: 5 });
    expect(parseMoneyInput('1000', 0)).toEqual({ ok: true, amount: 1000 });
    expect(parseMoneyInput('1.2345', 4)).toEqual({ ok: true, amount: 12345 });
    expect(parseMoneyInput('9999999999.99', 2)).toEqual({ ok: true, amount: MAX_AMOUNT });
  });

  it('rejects thousands separators, excess decimals, and malformed strings explicitly', () => {
    expect(parseMoneyInput('1.200,50', 2)).toEqual({
      ok: false,
      error: 'multiple_separators',
    });
    expect(parseMoneyInput('1,200.50', 2)).toEqual({
      ok: false,
      error: 'multiple_separators',
    });
    expect(parseMoneyInput('1.200', 2)).toEqual({ ok: false, error: 'too_many_decimals' });
    expect(parseMoneyInput('12,345', 2)).toEqual({ ok: false, error: 'too_many_decimals' });
    expect(parseMoneyInput('100.5', 0)).toEqual({
      ok: false,
      error: 'decimals_not_allowed',
    });
    expect(parseMoneyInput('1.200', 0)).toEqual({
      ok: false,
      error: 'decimals_not_allowed',
    });
    expect(parseMoneyInput('', 2)).toEqual({ ok: false, error: 'empty' });
    expect(parseMoneyInput('   ', 2)).toEqual({ ok: false, error: 'empty' });
    expect(parseMoneyInput('-10.00', 2)).toEqual({ ok: false, error: 'negative' });
    expect(parseMoneyInput('12.', 2)).toEqual({ ok: false, error: 'invalid_format' });
    expect(parseMoneyInput('.', 2)).toEqual({ ok: false, error: 'invalid_format' });
    expect(parseMoneyInput('1 200', 2)).toEqual({ ok: false, error: 'invalid_format' });
    expect(parseMoneyInput('12 EUR', 2)).toEqual({ ok: false, error: 'invalid_format' });
    expect(parseMoneyInput('0', 2)).toEqual({ ok: false, error: 'zero_not_allowed' });
    expect(parseMoneyInput('0.00', 2, { allowZero: true })).toEqual({
      ok: true,
      amount: 0,
    });
    expect(parseMoneyInput('10000000000.00', 2)).toEqual({
      ok: false,
      error: 'exceeds_max',
    });
  });

  it('formats minor units back to editable decimal strings', () => {
    expect(formatMinorUnitsToInput(4550, 2)).toBe('45.50');
    expect(formatMinorUnitsToInput(4550, 2, ',')).toBe('45,50');
    expect(formatMinorUnitsToInput(5, 2)).toBe('0.05');
    expect(formatMinorUnitsToInput(0, 2)).toBe('0.00');
    expect(formatMinorUnitsToInput(1200, 0)).toBe('1200');
    expect(formatMinorUnitsToInput(12345, 4)).toBe('1.2345');
  });
});

describe('calculateExpenseSplit', () => {
  it('distributes equal split remainders deterministically by codepoint participantId', () => {
    const result = calculateExpenseSplit(100, {
      mode: 'equal',
      participants: [{ participantId: 'p-c' }, { participantId: 'p-a' }, { participantId: 'p-b' }],
    });

    expect(result).toEqual([
      { participantId: 'p-a', amount: 34 },
      { participantId: 'p-b', amount: 33 },
      { participantId: 'p-c', amount: 33 },
    ]);

    const twoRemainder = calculateExpenseSplit(101, {
      mode: 'equal',
      participants: [{ participantId: 'p-c' }, { participantId: 'p-b' }, { participantId: 'p-a' }],
    });

    expect(twoRemainder).toEqual([
      { participantId: 'p-a', amount: 34 },
      { participantId: 'p-b', amount: 34 },
      { participantId: 'p-c', amount: 33 },
    ]);
  });

  it('validates and preserves exact splits including zero shares', () => {
    const result = calculateExpenseSplit(1000, {
      mode: 'exact',
      participants: [
        { participantId: 'p-b', amount: 1000 },
        { participantId: 'p-a', amount: 0 },
      ],
    });

    expect(result).toEqual([
      { participantId: 'p-a', amount: 0 },
      { participantId: 'p-b', amount: 1000 },
    ]);

    expect(() =>
      calculateExpenseSplit(1000, {
        mode: 'exact',
        participants: [
          { participantId: 'p-a', amount: 400 },
          { participantId: 'p-b', amount: 500 },
        ],
      }),
    ).toThrow();
  });

  it('computes shares splits with Hamilton largest-remainder method and BigInt safety', () => {
    // 100 across weights 1, 2, 5 (total 8): bases 12 (rem 4), 25 (rem 0), 62 (rem 4) -> tie goes to 'a'.
    const hamilton = calculateExpenseSplit(100, {
      mode: 'shares',
      participants: [
        { participantId: 'c', shares: 5 },
        { participantId: 'b', shares: 2 },
        { participantId: 'a', shares: 1 },
      ],
    });

    expect(hamilton).toEqual([
      { participantId: 'a', amount: 13 },
      { participantId: 'b', amount: 25 },
      { participantId: 'c', amount: 62 },
    ]);

    // Large amount * large shares would overflow Number.MAX_SAFE_INTEGER without BigInt.
    const large = calculateExpenseSplit(MAX_AMOUNT, {
      mode: 'shares',
      participants: [
        { participantId: 'p1', shares: 1_000_001 },
        { participantId: 'p2', shares: 2_000_003 },
        { participantId: 'p3', shares: 3_000_007 },
      ],
    });

    const sum = large.reduce((acc, item) => acc + item.amount, 0);
    expect(sum).toBe(MAX_AMOUNT);
  });
});

describe('calculateTotalExpenses & calculateBalances', () => {
  it('excludes settlements from total expenses while reflecting them in balances', () => {
    const expense: ExpenseEntry = {
      entryId: 'e1',
      kind: 'expense',
      description: 'Dinner',
      date: '2026-08-02',
      amount: 4550,
      payers: [{ participantId: 'alex', amount: 4550 }],
      split: {
        mode: 'equal',
        participants: [{ participantId: 'alex' }, { participantId: 'sam' }],
      },
      updatedAt: '2026-08-02T20:00:00Z',
    };

    const settlement: SettlementEntry = {
      entryId: 's1',
      kind: 'settlement',
      date: '2026-08-03',
      fromParticipantId: 'sam',
      toParticipantId: 'alex',
      amount: 2275,
      note: 'PayPal',
      updatedAt: '2026-08-03T10:00:00Z',
    };

    const entries: Entry[] = [expense, settlement];
    expect(calculateTotalExpenses(entries)).toBe(4550);

    const balances = calculateBalances(entries, ['alex', 'sam', 'taylor']);
    expect(balances).toEqual([
      { participantId: 'alex', balance: 0 },
      { participantId: 'sam', balance: 0 },
      { participantId: 'taylor', balance: 0 },
    ]);
  });

  it('supports multi-payer expenses from future protocol clients accurately', () => {
    const multiPayerExpense: ExpenseEntry = {
      entryId: 'e-multi',
      kind: 'expense',
      description: 'Hotel',
      date: '2026-08-04',
      amount: 9000,
      payers: [
        { participantId: 'a', amount: 6000 },
        { participantId: 'b', amount: 3000 },
      ],
      split: {
        mode: 'equal',
        participants: [{ participantId: 'a' }, { participantId: 'b' }, { participantId: 'c' }],
      },
      updatedAt: '2026-08-04T12:00:00Z',
    };

    const balances = calculateBalances([multiPayerExpense], ['a', 'b', 'c']);
    expect(balances).toEqual([
      { participantId: 'a', balance: 3000 },
      { participantId: 'b', balance: 0 },
      { participantId: 'c', balance: -3000 },
    ]);
    expect(balances.reduce((acc, item) => acc + item.balance, 0)).toBe(0);
  });
});

describe('calculateMinimalSettlements', () => {
  it('returns an empty list when all balances are zero', () => {
    expect(
      calculateMinimalSettlements([
        { participantId: 'a', balance: 0 },
        { participantId: 'b', balance: 0 },
      ]),
    ).toEqual([]);
  });

  it('throws if balances do not sum to zero', () => {
    expect(() =>
      calculateMinimalSettlements([
        { participantId: 'a', balance: 100 },
        { participantId: 'b', balance: -99 },
      ]),
    ).toThrow();
  });

  it('finds the provably minimal transfer count via bitmask DP where greedy is suboptimal', () => {
    // Two disjoint zero-sum triples with no direct opposite pairs:
    // {a:-7, b:-3, c:+10} and {d:-4, e:-5, f:+9} -> optimal is 4 transfers (greedy uses 5).
    const balances: ParticipantBalance[] = [
      { participantId: 'a', balance: -7 },
      { participantId: 'b', balance: -3 },
      { participantId: 'c', balance: 10 },
      { participantId: 'd', balance: -4 },
      { participantId: 'e', balance: -5 },
      { participantId: 'f', balance: 9 },
    ];

    const transfers = calculateMinimalSettlements(balances);
    expect(transfers).toHaveLength(4);

    const settled = applyTransfers(balances, transfers);
    for (const value of settled.values()) {
      expect(value).toBe(0);
    }
  });

  it('handles k = 16 exact bitmask DP cleanly and finds optimal partitions', () => {
    // 8 independent opposite pairs -> optimal is exactly 8 transfers.
    const balances: ParticipantBalance[] = [];
    for (let i = 1; i <= 8; i++) {
      balances.push({ participantId: `d-${String(i).padStart(2, '0')}`, balance: -i * 100 });
      balances.push({ participantId: `c-${String(i).padStart(2, '0')}`, balance: i * 100 });
    }

    const transfers = calculateMinimalSettlements(balances);
    expect(transfers).toHaveLength(8);

    const settled = applyTransfers(balances, transfers);
    for (const value of settled.values()) {
      expect(value).toBe(0);
    }
  });

  it('uses exact-pair matching plus deterministic greedy fallback for k > 16', () => {
    // 18 non-zero participants: 6 exact opposite pairs + 6 mixed balances.
    const balances: ParticipantBalance[] = [
      { participantId: 'p01', balance: -500 },
      { participantId: 'p02', balance: 500 },
      { participantId: 'p03', balance: -500 },
      { participantId: 'p04', balance: 500 },
      { participantId: 'p05', balance: -250 },
      { participantId: 'p06', balance: 250 },
      { participantId: 'p07', balance: -120 },
      { participantId: 'p08', balance: 120 },
      { participantId: 'p09', balance: -80 },
      { participantId: 'p10', balance: 80 },
      { participantId: 'p11', balance: -40 },
      { participantId: 'p12', balance: 40 },
      { participantId: 'p13', balance: -700 },
      { participantId: 'p14', balance: -300 },
      { participantId: 'p15', balance: -200 },
      { participantId: 'p16', balance: 600 },
      { participantId: 'p17', balance: 450 },
      { participantId: 'p18', balance: 150 },
    ];

    const first = calculateMinimalSettlements(balances);
    const second = calculateMinimalSettlements([...balances].reverse());

    // Deterministic regardless of input order.
    expect(first).toEqual(second);

    // Exact pairs tie-break by smallest participantId: p01 -> p02 and p03 -> p04.
    expect(first).toContainEqual({
      fromParticipantId: 'p01',
      toParticipantId: 'p02',
      amount: 500,
    });
    expect(first).toContainEqual({
      fromParticipantId: 'p03',
      toParticipantId: 'p04',
      amount: 500,
    });

    const settled = applyTransfers(balances, first);
    for (const value of settled.values()) {
      expect(value).toBe(0);
    }
  });
});

describe('safe integer guards & overflow handling', () => {
  // 9_007 * 999_999_999_999 === 9_006_999_999_990_993
  const MAX_AMOUNT_COUNT_BELOW_LIMIT = Math.floor(Number.MAX_SAFE_INTEGER / MAX_AMOUNT);
  // 199_254_749_998 — adding this reaches Number.MAX_SAFE_INTEGER exactly.
  const REMAINDER_TO_MAX_SAFE = Number.MAX_SAFE_INTEGER - MAX_AMOUNT_COUNT_BELOW_LIMIT * MAX_AMOUNT;

  function captureError(fn: () => unknown): unknown {
    try {
      fn();
      return undefined;
    } catch (error) {
      return error;
    }
  }

  function makeExpense(id: string, amount: number, splitSelf = false): ExpenseEntry {
    return {
      entryId: id,
      kind: 'expense',
      description: `Expense ${id}`,
      date: '2026-08-01',
      amount,
      payers: [{ participantId: 'p1', amount }],
      split: splitSelf
        ? {
            mode: 'exact',
            participants: [
              { participantId: 'p1', amount: Math.floor(amount / 2) },
              { participantId: 'p2', amount: amount - Math.floor(amount / 2) },
            ],
          }
        : {
            mode: 'exact',
            participants: [{ participantId: 'p2', amount }],
          },
      updatedAt: '2026-08-01T12:00:00Z',
    };
  }

  function makeSettlement(
    id: string,
    amount: number,
    fromParticipantId = 'p1',
    toParticipantId = 'p2',
  ): SettlementEntry {
    return {
      entryId: id,
      kind: 'settlement',
      date: '2026-08-02',
      fromParticipantId,
      toParticipantId,
      amount,
      updatedAt: '2026-08-02T12:00:00Z',
    };
  }

  function makeMaxSafeExpenses(): ExpenseEntry[] {
    const entries: ExpenseEntry[] = [];
    for (let i = 0; i < MAX_AMOUNT_COUNT_BELOW_LIMIT; i += 1) {
      entries.push(makeExpense(`e-${i}`, MAX_AMOUNT));
    }
    entries.push(makeExpense('e-rem', REMAINDER_TO_MAX_SAFE));
    return entries;
  }

  it('rejects totals beyond Number.MAX_SAFE_INTEGER with domain error', () => {
    const exactBoundaryEntries = makeMaxSafeExpenses();
    expect(calculateTotalExpenses(exactBoundaryEntries)).toBe(Number.MAX_SAFE_INTEGER);

    const overflowEntries = [...exactBoundaryEntries, makeExpense('e-overflow', 1)];
    const error = captureError(() => calculateTotalExpenses(overflowEntries));

    expect(error).toBeInstanceOf(DomainError);
    expect(error).not.toBeInstanceOf(RangeError);
    expect((error as DomainError).code).toBe('safe_integer_overflow');
  });

  it('rejects balances beyond safe integer bounds with domain error', () => {
    const exactBoundaryEntries = makeMaxSafeExpenses();
    const balances = calculateBalances(exactBoundaryEntries, ['p1', 'p2']);
    expect(balances).toEqual([
      { participantId: 'p1', balance: Number.MAX_SAFE_INTEGER },
      { participantId: 'p2', balance: -Number.MAX_SAFE_INTEGER },
    ]);

    // A self-paid expense with zero net delta at the exact boundary does not overflow.
    const selfPaidEntry: ExpenseEntry = {
      entryId: 'e-self',
      kind: 'expense',
      description: 'Self paid',
      date: '2026-08-03',
      amount: 100,
      payers: [{ participantId: 'p1', amount: 100 }],
      split: { mode: 'exact', participants: [{ participantId: 'p1', amount: 100 }] },
      updatedAt: '2026-08-03T12:00:00Z',
    };
    expect(calculateBalances([...exactBoundaryEntries, selfPaidEntry], ['p1', 'p2'])).toEqual([
      { participantId: 'p1', balance: Number.MAX_SAFE_INTEGER },
      { participantId: 'p2', balance: -Number.MAX_SAFE_INTEGER },
    ]);

    // Exceeding +MAX_SAFE_INTEGER / -MAX_SAFE_INTEGER via settlement throws DomainError.
    const overflowError = captureError(() =>
      calculateBalances([...exactBoundaryEntries, makeSettlement('s-overflow', 1)], ['p1', 'p2']),
    );
    expect(overflowError).toBeInstanceOf(DomainError);
    expect(overflowError).not.toBeInstanceOf(RangeError);
    expect((overflowError as DomainError).code).toBe('safe_integer_overflow');
  });

  it('rejects unsafe integer balances in calculateMinimalSettlements with domain error', () => {
    const unsafeBalance = Number.MAX_SAFE_INTEGER + 1;
    const error = captureError(() =>
      calculateMinimalSettlements([
        { participantId: 'p1', balance: unsafeBalance },
        { participantId: 'p2', balance: -unsafeBalance },
      ]),
    );

    expect(error).toBeInstanceOf(DomainError);
    expect(error).not.toBeInstanceOf(RangeError);
    expect((error as DomainError).code).toBe('safe_integer_overflow');
  });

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

describe('incremental projection snapshot', () => {
  it('matches full projectGroupState across all event types, LWW, participant deletion conflict, and sequence gaps', () => {
    const confirmedBatch1: ConfirmedDomainEvent[] = [
      {
        seq: 1,
        eventId: 'ev-1',
        payload: {
          type: 'group.init',
          data: {
            name: 'Italy Trip',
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
          data: { participantId: 'p-alice', name: 'Alice' },
        },
      },
      {
        seq: 3,
        eventId: 'ev-3',
        payload: {
          type: 'participant.upsert',
          data: { participantId: 'p-bob', name: 'Bob' },
        },
      },
      {
        seq: 4,
        eventId: 'ev-4',
        payload: {
          type: 'participant.upsert',
          data: { participantId: 'p-cara', name: 'Cara' },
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
            description: 'Dinner',
            date: '2026-08-02',
            amount: 3000,
            payers: [{ participantId: 'p-alice', amount: 3000 }],
            split: {
              mode: 'equal',
              participants: [
                { participantId: 'p-alice' },
                { participantId: 'p-bob' },
                { participantId: 'p-cara' },
              ],
            },
            updatedAt: '2026-08-02T19:00:00Z',
          },
        },
      },
      {
        seq: 6,
        eventId: 'ev-6',
        payload: {
          type: 'group.meta.update',
          data: { name: 'Tuscany 2026' },
        },
      },
    ];

    // Gap at seq 7 simulates a skipped unsupported_version or corrupt server envelope.
    const confirmedBatch2: ConfirmedDomainEvent[] = [
      {
        seq: 8,
        eventId: 'ev-8',
        payload: {
          type: 'entry.upsert',
          data: {
            entryId: 'e-1',
            kind: 'expense',
            description: 'Dinner (updated)',
            date: '2026-08-02',
            amount: 4500,
            payers: [{ participantId: 'p-alice', amount: 4500 }],
            split: {
              mode: 'exact',
              participants: [
                { participantId: 'p-alice', amount: 1500 },
                { participantId: 'p-bob', amount: 1500 },
                { participantId: 'p-cara', amount: 1500 },
              ],
            },
            updatedAt: '2026-08-02T20:00:00Z',
          },
        },
      },
      {
        seq: 9,
        eventId: 'ev-9',
        payload: {
          type: 'participant.delete',
          data: { participantId: 'p-cara' },
        },
      },
      {
        seq: 10,
        eventId: 'ev-10',
        payload: {
          type: 'entry.upsert',
          data: {
            entryId: 's-1',
            kind: 'settlement',
            date: '2026-08-03',
            fromParticipantId: 'p-bob',
            toParticipantId: 'p-alice',
            amount: 500,
            note: 'Cash',
            updatedAt: '2026-08-03T09:00:00Z',
          },
        },
      },
      {
        seq: 11,
        eventId: 'ev-11',
        payload: {
          type: 'entry.upsert',
          data: {
            entryId: 'e-temp',
            kind: 'expense',
            description: 'Deleted coffee',
            date: '2026-08-03',
            amount: 600,
            payers: [{ participantId: 'p-bob', amount: 600 }],
            split: {
              mode: 'equal',
              participants: [{ participantId: 'p-alice' }, { participantId: 'p-bob' }],
            },
            updatedAt: '2026-08-03T10:00:00Z',
          },
        },
      },
      {
        seq: 12,
        eventId: 'ev-12',
        payload: {
          type: 'entry.delete',
          data: { entryId: 'e-temp' },
        },
      },
    ];

    const pendingOutbox: PendingDomainEvent[] = [
      {
        localOrder: 1,
        eventId: 'out-1',
        payload: {
          type: 'entry.upsert',
          data: {
            entryId: 'e-outbox',
            kind: 'expense',
            description: 'Tickets',
            date: '2026-08-04',
            amount: 1000,
            payers: [{ participantId: 'p-bob', amount: 1000 }],
            split: {
              mode: 'shares',
              participants: [
                { participantId: 'p-alice', shares: 1 },
                { participantId: 'p-cara', shares: 2 },
              ],
            },
            updatedAt: '2026-08-04T08:00:00Z',
          },
        },
      },
      {
        localOrder: 2,
        eventId: 'out-2',
        payload: {
          type: 'participant.upsert',
          data: { participantId: 'p-bob', name: 'Bobby' },
        },
      },
    ];

    const snap1 = applyConfirmedEventsToProjection(
      createInitialProjectionSnapshot(),
      confirmedBatch1,
      7,
    );
    expect(snap1.projectedSeq).toBe(7);

    // Re-passing older confirmed events (seq <= projectedSeq) must be ignored.
    const snap2 = applyConfirmedEventsToProjection(
      snap1,
      [...confirmedBatch1, ...confirmedBatch2],
      12,
    );
    expect(snap2.projectedSeq).toBe(12);

    const snap2BeforeFinalize = structuredClone(snap2);
    const incrementalState = finalizeGroupProjection(snap2, pendingOutbox);
    const fullState = projectGroupState([...confirmedBatch1, ...confirmedBatch2], pendingOutbox);

    // Finalizing with pending outbox events must never mutate the confirmed snapshot.
    expect(snap2).toEqual(snap2BeforeFinalize);

    expect(incrementalState.initialized).toBe(fullState.initialized);
    expect(incrementalState.name).toBe(fullState.name);
    expect(incrementalState.currencyCode).toBe(fullState.currencyCode);
    expect(incrementalState.minorUnitDigits).toBe(fullState.minorUnitDigits);
    expect(incrementalState.createdAt).toBe(fullState.createdAt);
    expect(incrementalState.entries).toEqual(fullState.entries);
    expect(incrementalState.activeParticipants).toEqual(fullState.activeParticipants);
    expect(incrementalState.visibleParticipants).toEqual(fullState.visibleParticipants);
    expect(Array.from(incrementalState.participantsById.entries())).toEqual(
      Array.from(fullState.participantsById.entries()),
    );
    expect(Array.from(incrementalState.referencedParticipantIds)).toEqual(
      Array.from(fullState.referencedParticipantIds),
    );
    expect(incrementalState.totalExpenses).toBe(fullState.totalExpenses);
    expect(incrementalState.balances).toEqual(fullState.balances);
    expect(incrementalState.settlements).toEqual(fullState.settlements);
    expect(incrementalState.participantsById.get('p-cara')?.deleted).toBe(true);
    expect(incrementalState.visibleParticipants.some((p) => p.participantId === 'p-cara')).toBe(
      true,
    );
  });

  it('validates persisted projection snapshots strictly against PROJECTION_VERSION', () => {
    const valid = createInitialProjectionSnapshot();
    expect(isValidGroupProjectionSnapshot(valid)).toBe(true);
    expect(isValidGroupProjectionSnapshot(null)).toBe(false);
    expect(
      isValidGroupProjectionSnapshot({ ...valid, projectionVersion: PROJECTION_VERSION + 1 }),
    ).toBe(false);
    expect(isValidGroupProjectionSnapshot({ ...valid, projectedSeq: -1 })).toBe(false);
    expect(isValidGroupProjectionSnapshot({ ...valid, minorUnitDigits: 9 })).toBe(false);
    expect(isValidGroupProjectionSnapshot({ ...valid, participants: 'not-an-array' })).toBe(false);
  });
});

describe('validation helpers', () => {
  it('exposes the protocol active participant limit of 32', () => {
    expect(MAX_ACTIVE_PARTICIPANTS).toBe(32);
  });

  it('validates ISO calendar dates and ISO-4217 currency codes strictly', () => {
    expect(isValidIsoDate('2026-08-02')).toBe(true);
    expect(isValidIsoDate('2024-02-29')).toBe(true);
    expect(isValidIsoDate('2026-02-29')).toBe(false);
    expect(isValidIsoDate('2026-04-31')).toBe(false);
    expect(isValidIsoDate('2026-13-01')).toBe(false);
    expect(isValidIsoDate('2026/08/02')).toBe(false);

    expect(isValidCurrencyCode('EUR')).toBe(true);
    expect(isValidCurrencyCode('JPY')).toBe(true);
    expect(isValidCurrencyCode('eur')).toBe(false);
    expect(isValidCurrencyCode('EURO')).toBe(false);
  });
});
