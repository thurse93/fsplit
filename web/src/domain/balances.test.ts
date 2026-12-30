import { describe, expect, it } from 'vitest';
import {
  calculateBalances,
  calculateMinimalSettlements,
  calculateTotalExpenses,
  DomainError,
  type Entry,
  type ExpenseEntry,
  type ParticipantBalance,
  type SettlementEntry,
  type SuggestedTransfer,
} from './index';
import {
  captureError,
  makeExpense,
  makeMaxSafeExpenses,
  makeSettlement,
} from './overflowTestFixtures';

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
});
