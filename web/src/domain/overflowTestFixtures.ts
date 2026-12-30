import { MAX_AMOUNT, type ExpenseEntry, type SettlementEntry } from './index';

// 9_007 * 999_999_999_999 === 9_006_999_999_990_993
export const MAX_AMOUNT_COUNT_BELOW_LIMIT = Math.floor(Number.MAX_SAFE_INTEGER / MAX_AMOUNT);
// 199_254_749_998 — adding this reaches Number.MAX_SAFE_INTEGER exactly.
const REMAINDER_TO_MAX_SAFE = Number.MAX_SAFE_INTEGER - MAX_AMOUNT_COUNT_BELOW_LIMIT * MAX_AMOUNT;

export function captureError(fn: () => unknown): unknown {
  try {
    fn();
    return undefined;
  } catch (error) {
    return error;
  }
}

export function makeExpense(id: string, amount: number, splitSelf = false): ExpenseEntry {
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

export function makeSettlement(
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

export function makeMaxSafeExpenses(): ExpenseEntry[] {
  const entries: ExpenseEntry[] = [];
  for (let i = 0; i < MAX_AMOUNT_COUNT_BELOW_LIMIT; i += 1) {
    entries.push(makeExpense(`e-${i}`, MAX_AMOUNT));
  }
  entries.push(makeExpense('e-rem', REMAINDER_TO_MAX_SAFE));
  return entries;
}
