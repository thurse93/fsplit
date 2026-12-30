import { describe, expect, it } from 'vitest';
import { calculateExpenseSplit, MAX_AMOUNT } from './index';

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
