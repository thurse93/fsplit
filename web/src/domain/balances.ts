import { calculateExpenseSplit, compareIds } from './split';
import type { Entry, ParticipantBalance, SuggestedTransfer } from './types';

const EXACT_DP_MAX_PARTICIPANTS = 16;

/**
 * Sums all active expense amounts in minor units.
 * Settlement entries are explicitly excluded.
 */
export function calculateTotalExpenses(entries: readonly Entry[]): number {
  let total = 0;
  for (const entry of entries) {
    if (entry.kind === 'expense') {
      total += entry.amount;
    }
  }
  return total;
}

/**
 * Computes net balances per participant across all active entries.
 * Positive values represent creditors; negative values represent debtors.
 * Returned sorted by balance descending, then participantId ascending.
 */
export function calculateBalances(
  entries: readonly Entry[],
  participantIds: readonly string[] = [],
): ParticipantBalance[] {
  const balanceMap = new Map<string, number>();

  for (const id of participantIds) {
    if (!balanceMap.has(id)) {
      balanceMap.set(id, 0);
    }
  }

  for (const entry of entries) {
    if (entry.kind === 'expense') {
      for (const payer of entry.payers) {
        balanceMap.set(
          payer.participantId,
          (balanceMap.get(payer.participantId) ?? 0) + payer.amount,
        );
      }
      const allocations = calculateExpenseSplit(entry.amount, entry.split);
      for (const allocation of allocations) {
        balanceMap.set(
          allocation.participantId,
          (balanceMap.get(allocation.participantId) ?? 0) - allocation.amount,
        );
      }
    } else {
      balanceMap.set(
        entry.fromParticipantId,
        (balanceMap.get(entry.fromParticipantId) ?? 0) + entry.amount,
      );
      balanceMap.set(
        entry.toParticipantId,
        (balanceMap.get(entry.toParticipantId) ?? 0) - entry.amount,
      );
    }
  }

  return Array.from(balanceMap.entries())
    .map(([participantId, balance]) => ({ participantId, balance }))
    .sort((a, b) => {
      if (b.balance !== a.balance) return b.balance - a.balance;
      return compareIds(a.participantId, b.participantId);
    });
}

function compareTransfers(a: SuggestedTransfer, b: SuggestedTransfer): number {
  if (b.amount !== a.amount) return b.amount - a.amount;
  const fromCmp = compareIds(a.fromParticipantId, b.fromParticipantId);
  if (fromCmp !== 0) return fromCmp;
  return compareIds(a.toParticipantId, b.toParticipantId);
}

/**
 * Resolves a zero-sum group of participants into transfers using deterministic
 * greedy matching (largest debtor pays largest creditor; tie-break by participantId).
 * For an irreducible zero-sum subset of size m, this produces exactly m - 1 transfers.
 */
function settleGreedy(items: readonly ParticipantBalance[]): SuggestedTransfer[] {
  const debtors: Array<{ participantId: string; balance: number }> = [];
  const creditors: Array<{ participantId: string; balance: number }> = [];

  for (const item of items) {
    if (item.balance < 0) {
      debtors.push({ participantId: item.participantId, balance: item.balance });
    } else if (item.balance > 0) {
      creditors.push({ participantId: item.participantId, balance: item.balance });
    }
  }

  const transfers: SuggestedTransfer[] = [];

  while (debtors.length > 0 && creditors.length > 0) {
    // Most negative balance first; tie-break by smallest participantId.
    debtors.sort((a, b) => {
      if (a.balance !== b.balance) return a.balance - b.balance;
      return compareIds(a.participantId, b.participantId);
    });

    // Most positive balance first; tie-break by smallest participantId.
    creditors.sort((a, b) => {
      if (b.balance !== a.balance) return b.balance - a.balance;
      return compareIds(a.participantId, b.participantId);
    });

    const debtor = debtors[0];
    const creditor = creditors[0];
    if (!debtor || !creditor) {
      break;
    }

    const amount = Math.min(-debtor.balance, creditor.balance);
    transfers.push({
      fromParticipantId: debtor.participantId,
      toParticipantId: creditor.participantId,
      amount,
    });

    debtor.balance += amount;
    creditor.balance -= amount;

    if (debtor.balance === 0) {
      debtors.shift();
    }
    if (creditor.balance === 0) {
      creditors.shift();
    }
  }

  return transfers;
}

/**
 * Exact minimum-transfer settlement for k <= 16 non-zero participants via
 * O(k * 2^k) bitmask DP partitioning into the maximum number of disjoint
 * zero-sum subsets.
 */
function settleExactBitmaskDP(nonZero: readonly ParticipantBalance[]): SuggestedTransfer[] {
  const k = nonZero.length;
  const totalMasks = 1 << k;
  const fullMask = totalMasks - 1;

  const weights = new BigInt64Array(k);
  for (let i = 0; i < k; i++) {
    const item = nonZero[i];
    weights[i] = BigInt(item ? item.balance : 0);
  }

  const sum = new BigInt64Array(totalMasks);
  const dp = new Int8Array(totalMasks);
  const parent = new Int8Array(totalMasks);

  for (let mask = 1; mask <= fullMask; mask++) {
    const lsb = mask & -mask;
    const bit = 31 - Math.clz32(lsb);
    sum[mask] = (sum[mask ^ lsb] ?? 0n) + (weights[bit] ?? 0n);

    let bestPrev = -1;
    let bestIdx = 0;
    let remaining = mask;

    while (remaining > 0) {
      const low = remaining & -remaining;
      const idx = 31 - Math.clz32(low);
      const prev = dp[mask ^ low] ?? 0;
      if (prev > bestPrev) {
        bestPrev = prev;
        bestIdx = idx;
      }
      remaining ^= low;
    }

    dp[mask] = bestPrev + (sum[mask] === 0n ? 1 : 0);
    parent[mask] = bestIdx;
  }

  // Reconstruct irreducible zero-sum subsets from optimal prefix cuts.
  const subsets: ParticipantBalance[][] = [];
  let currentSubset: ParticipantBalance[] = [];
  let cur = fullMask;

  while (cur > 0) {
    const idx = parent[cur] ?? 0;
    const item = nonZero[idx];
    if (item) {
      currentSubset.push(item);
    }
    cur ^= 1 << idx;
    if (sum[cur] === 0n) {
      subsets.push(currentSubset);
      currentSubset = [];
    }
  }

  const transfers: SuggestedTransfer[] = [];
  for (const subset of subsets) {
    transfers.push(...settleGreedy(subset));
  }

  return transfers.sort(compareTransfers);
}

/**
 * Fallback settlement for k > 16 non-zero participants:
 * 1. Match exact opposite pairs (s_a + s_b === 0), breaking ties by participantId.
 * 2. Resolve remaining balances via deterministic greedy matching.
 */
function settleLargeGroupFallback(nonZero: readonly ParticipantBalance[]): SuggestedTransfer[] {
  const debtors = nonZero
    .filter((p) => p.balance < 0)
    .sort((a, b) => compareIds(a.participantId, b.participantId));

  const creditors = nonZero
    .filter((p) => p.balance > 0)
    .sort((a, b) => compareIds(a.participantId, b.participantId));

  // Group creditor indices by exact balance, preserving ascending participantId order.
  const creditorsByAmount = new Map<number, number[]>();
  for (let i = 0; i < creditors.length; i++) {
    const creditor = creditors[i];
    if (!creditor) continue;
    const bucket = creditorsByAmount.get(creditor.balance);
    if (bucket) {
      bucket.push(i);
    } else {
      creditorsByAmount.set(creditor.balance, [i]);
    }
  }

  const matchedDebtors = new Set<number>();
  const matchedCreditors = new Set<number>();
  const transfers: SuggestedTransfer[] = [];

  for (let i = 0; i < debtors.length; i++) {
    const debtor = debtors[i];
    if (!debtor) continue;
    const needed = -debtor.balance;
    const bucket = creditorsByAmount.get(needed);
    if (!bucket || bucket.length === 0) {
      continue;
    }

    const creditorIdx = bucket.shift();
    if (creditorIdx === undefined) {
      continue;
    }
    const creditor = creditors[creditorIdx];
    if (!creditor) {
      continue;
    }

    matchedDebtors.add(i);
    matchedCreditors.add(creditorIdx);
    transfers.push({
      fromParticipantId: debtor.participantId,
      toParticipantId: creditor.participantId,
      amount: needed,
    });
  }

  const remaining: ParticipantBalance[] = [];
  for (let i = 0; i < debtors.length; i++) {
    const debtor = debtors[i];
    if (debtor && !matchedDebtors.has(i)) {
      remaining.push(debtor);
    }
  }
  for (let i = 0; i < creditors.length; i++) {
    const creditor = creditors[i];
    if (creditor && !matchedCreditors.has(i)) {
      remaining.push(creditor);
    }
  }

  transfers.push(...settleGreedy(remaining));
  return transfers.sort(compareTransfers);
}

/**
 * Computes the deterministic minimal set of transfers required to settle all balances.
 * Uses exact bitmask DP for k <= 16 non-zero balances and exact-pair + greedy fallback
 * for k > 16.
 */
export function calculateMinimalSettlements(
  balances: readonly ParticipantBalance[],
): SuggestedTransfer[] {
  let checksum = 0n;
  const nonZero: ParticipantBalance[] = [];

  for (const item of balances) {
    if (!Number.isSafeInteger(item.balance)) {
      throw new RangeError(`Balance for ${item.participantId} must be a safe integer`);
    }
    checksum += BigInt(item.balance);
    if (item.balance !== 0) {
      nonZero.push(item);
    }
  }

  if (checksum !== 0n) {
    throw new RangeError(`Balances must sum to zero, got ${checksum.toString()}`);
  }

  if (nonZero.length === 0) {
    return [];
  }

  // Canonical participant ordering guarantees identical results on every device.
  nonZero.sort((a, b) => compareIds(a.participantId, b.participantId));

  if (nonZero.length <= EXACT_DP_MAX_PARTICIPANTS) {
    return settleExactBitmaskDP(nonZero);
  }

  return settleLargeGroupFallback(nonZero);
}
