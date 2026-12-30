import { MAX_AMOUNT, MIN_POSITIVE_AMOUNT, type ExpenseSplit, type SplitAllocation } from './types';

/**
 * Locale-independent ASCII/codepoint comparison for deterministic tie-breaking.
 */
export function compareIds(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function assertPositiveAmount(amount: number): void {
  if (!Number.isSafeInteger(amount) || amount < MIN_POSITIVE_AMOUNT || amount > MAX_AMOUNT) {
    throw new RangeError('Expense amount must be a positive safe integer within MAX_AMOUNT');
  }
}

function assertUniqueParticipants(ids: readonly string[]): void {
  if (ids.length === 0) {
    throw new RangeError('Split must include at least one participant');
  }
  const seen = new Set<string>();
  for (const id of ids) {
    if (id.length === 0) {
      throw new RangeError('Participant ID must not be empty');
    }
    if (seen.has(id)) {
      throw new RangeError(`Duplicate participant ID in split: ${id}`);
    }
    seen.add(id);
  }
}

/**
 * Deterministically computes per-participant minor-unit allocations for an expense.
 * Results are returned sorted ascending by participantId and always sum to amount.
 */
export function calculateExpenseSplit(amount: number, split: ExpenseSplit): SplitAllocation[] {
  assertPositiveAmount(amount);

  if (split.mode === 'equal') {
    const ids = split.participants.map((p) => p.participantId);
    assertUniqueParticipants(ids);

    const sortedIds = [...ids].sort(compareIds);
    const total = BigInt(amount);
    const count = BigInt(sortedIds.length);
    const base = Number(total / count);
    const remainder = Number(total % count);

    return sortedIds.map((participantId, index) => ({
      participantId,
      amount: index < remainder ? base + 1 : base,
    }));
  }

  if (split.mode === 'exact') {
    const ids = split.participants.map((p) => p.participantId);
    assertUniqueParticipants(ids);

    let sum = 0n;
    for (const p of split.participants) {
      if (!Number.isSafeInteger(p.amount) || p.amount < 0 || p.amount > MAX_AMOUNT) {
        throw new RangeError(`Invalid exact split amount for participant ${p.participantId}`);
      }
      sum += BigInt(p.amount);
    }

    if (sum !== BigInt(amount)) {
      throw new RangeError(
        `Exact split sum (${sum.toString()}) does not equal expense amount (${amount})`,
      );
    }

    return [...split.participants]
      .sort((a, b) => compareIds(a.participantId, b.participantId))
      .map((p) => ({
        participantId: p.participantId,
        amount: p.amount,
      }));
  }

  // Largest-remainder (Hamilton) method using BigInt intermediates to prevent overflow.
  const ids = split.participants.map((p) => p.participantId);
  assertUniqueParticipants(ids);

  let totalWeight = 0n;
  for (const p of split.participants) {
    if (!Number.isSafeInteger(p.shares) || p.shares < 1) {
      throw new RangeError(`Invalid share weight for participant ${p.participantId}`);
    }
    totalWeight += BigInt(p.shares);
  }

  const totalAmount = BigInt(amount);
  const items = split.participants.map((p) => {
    const numerator = totalAmount * BigInt(p.shares);
    return {
      participantId: p.participantId,
      base: numerator / totalWeight,
      remainder: numerator % totalWeight,
    };
  });

  let distributed = 0n;
  for (const item of items) {
    distributed += item.base;
  }

  const extraUnits = Number(totalAmount - distributed);

  // Rank by largest remainder descending, breaking ties by smallest participantId ascending.
  const ranked = [...items].sort((a, b) => {
    if (b.remainder > a.remainder) return 1;
    if (b.remainder < a.remainder) return -1;
    return compareIds(a.participantId, b.participantId);
  });

  const extraRecipients = new Set<string>();
  for (let i = 0; i < extraUnits; i++) {
    const recipient = ranked[i];
    if (recipient) {
      extraRecipients.add(recipient.participantId);
    }
  }

  return [...items]
    .sort((a, b) => compareIds(a.participantId, b.participantId))
    .map((item) => ({
      participantId: item.participantId,
      amount: Number(item.base) + (extraRecipients.has(item.participantId) ? 1 : 0),
    }));
}
