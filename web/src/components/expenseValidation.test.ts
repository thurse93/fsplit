import { describe, expect, it } from 'vitest';
import type { GroupState, Participant, ProjectedExpenseEntry } from '../domain';
import {
  buildExpenseParticipantOptions,
  computeSplitPreview,
  createExpenseFormDraft,
  getTodayLocalIsoDate,
  isValidIsoDate,
  MAX_EXPENSE_DESCRIPTION_LENGTH,
  parseShareInput,
  validateExpenseDraft,
  type ExpenseFormDraft,
} from './expenseValidation';

function makeGroupState(participants: readonly Participant[], minorUnitDigits = 2): GroupState {
  const participantsById = new Map(participants.map((p) => [p.participantId, p]));
  const activeParticipants = participants.filter((p) => !p.deleted);
  return {
    initialized: true,
    name: 'Test Group',
    currencyCode: minorUnitDigits === 0 ? 'JPY' : 'EUR',
    minorUnitDigits,
    createdAt: '2026-01-01T00:00:00.000Z',
    participantsById,
    activeParticipants,
    visibleParticipants: participants,
    referencedParticipantIds: new Set(),
    entries: [],
    totalExpenses: 0,
    balances: [],
    settlements: [],
  };
}

const ALICE: Participant = { participantId: 'p-alice', name: 'Alice', deleted: false };
const BOB: Participant = { participantId: 'p-bob', name: 'Bob', deleted: false };
const CARA: Participant = { participantId: 'p-cara', name: 'Cara', deleted: false };
const REMOVED_DAN: Participant = { participantId: 'p-dan', name: 'Dan', deleted: true };

describe('date and share helpers', () => {
  it('formats local date as YYYY-MM-DD', () => {
    expect(getTodayLocalIsoDate(new Date(2026, 2, 5))).toBe('2026-03-05');
  });

  it('validates real calendar dates and rejects impossible dates', () => {
    expect(isValidIsoDate('2026-05-14')).toBe(true);
    expect(isValidIsoDate('2024-02-29')).toBe(true);
    expect(isValidIsoDate('2026-02-29')).toBe(false);
    expect(isValidIsoDate('2026-02-31')).toBe(false);
    expect(isValidIsoDate('2026-13-01')).toBe(false);
    expect(isValidIsoDate('14.05.2026')).toBe(false);
  });

  it('parses share inputs strictly as non-negative integers', () => {
    expect(parseShareInput('')).toEqual({ ok: true, shares: 0 });
    expect(parseShareInput(' 0 ')).toEqual({ ok: true, shares: 0 });
    expect(parseShareInput('3')).toEqual({ ok: true, shares: 3 });
    expect(parseShareInput('-1')).toEqual({ ok: false });
    expect(parseShareInput('1.5')).toEqual({ ok: false });
    expect(parseShareInput('abc')).toEqual({ ok: false });
  });
});

describe('createExpenseFormDraft & conflict fallback', () => {
  it('defaults new expense to selfParticipantId and equal split across all active participants', () => {
    const state = makeGroupState([ALICE, BOB, CARA]);
    const draft = createExpenseFormDraft(state, 'p-bob', null, ',', new Date(2026, 4, 10));

    expect(draft.payerId).toBe('p-bob');
    expect(draft.date).toBe('2026-05-10');
    expect(draft.splitMode).toBe('equal');
    expect(draft.equalSelectedIds).toEqual(['p-alice', 'p-bob', 'p-cara']);
    expect(draft.sharesInputs).toEqual({ 'p-alice': '1', 'p-bob': '1', 'p-cara': '1' });
  });

  it('preserves removed participants referenced in an existing expense', () => {
    const state = makeGroupState([ALICE, BOB, REMOVED_DAN]);
    const entry: ProjectedExpenseEntry = {
      entryId: 'e-1',
      kind: 'expense',
      description: 'Hotel',
      date: '2026-05-01',
      amount: 10000,
      payers: [{ participantId: 'p-dan', amount: 10000 }],
      split: {
        mode: 'exact',
        participants: [
          { participantId: 'p-alice', amount: 6000 },
          { participantId: 'p-dan', amount: 4000 },
        ],
      },
      updatedAt: '2026-05-01T10:00:00.000Z',
      lastSeq: 1,
      orderIndex: 0,
    };

    const options = buildExpenseParticipantOptions(state, entry);
    expect(options).toEqual([
      { participantId: 'p-alice', isRemoved: false },
      { participantId: 'p-bob', isRemoved: false },
      { participantId: 'p-dan', isRemoved: true },
    ]);

    const draft = createExpenseFormDraft(state, 'p-alice', entry, ',');
    expect(draft.amountInput).toBe('100,00');
    expect(draft.payerId).toBe('p-dan');
    expect(draft.splitMode).toBe('exact');
    expect(draft.exactInputs['p-alice']).toBe('60,00');
    expect(draft.exactInputs['p-dan']).toBe('40,00');
    expect(draft.exactInputs['p-bob']).toBe('');
  });
});

describe('validateExpenseDraft', () => {
  const participantIds = ['p-alice', 'p-bob', 'p-cara'];

  const baseDraft: ExpenseFormDraft = {
    amountInput: '45,50',
    description: '  Dinner  ',
    payerId: 'p-alice',
    date: '2026-05-14',
    splitMode: 'equal',
    equalSelectedIds: ['p-alice', 'p-bob'],
    exactInputs: { 'p-alice': '', 'p-bob': '', 'p-cara': '' },
    sharesInputs: { 'p-alice': '1', 'p-bob': '1', 'p-cara': '1' },
  };

  it('builds a valid equal expense and trims description', () => {
    const result = validateExpenseDraft(baseDraft, {
      minorUnitDigits: 2,
      participantIds,
      generateId: () => 'entry-new',
      now: new Date('2026-05-14T12:00:00.000Z'),
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.entry).toEqual({
      entryId: 'entry-new',
      kind: 'expense',
      description: 'Dinner',
      date: '2026-05-14',
      amount: 4550,
      payers: [{ participantId: 'p-alice', amount: 4550 }],
      split: {
        mode: 'equal',
        participants: [{ participantId: 'p-alice' }, { participantId: 'p-bob' }],
      },
      updatedAt: '2026-05-14T12:00:00.000Z',
    });
  });

  it('preserves existingEntryId when editing an expense', () => {
    const result = validateExpenseDraft(baseDraft, {
      minorUnitDigits: 2,
      participantIds,
      existingEntryId: 'entry-existing',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.entry.entryId).toBe('entry-existing');
  });

  it('rejects thousands separators, too many decimals, zero amount, and long descriptions', () => {
    const thousands = validateExpenseDraft(
      { ...baseDraft, amountInput: '1.200,50' },
      { minorUnitDigits: 2, participantIds },
    );
    expect(thousands.ok).toBe(false);
    if (!thousands.ok) {
      expect(thousands.errors.amount).toBe('multiple_separators');
    }

    const tooManyDecimals = validateExpenseDraft(
      { ...baseDraft, amountInput: '1.200' },
      { minorUnitDigits: 2, participantIds },
    );
    expect(tooManyDecimals.ok).toBe(false);
    if (!tooManyDecimals.ok) {
      expect(tooManyDecimals.errors.amount).toBe('too_many_decimals');
    }

    const jpyDecimal = validateExpenseDraft(
      { ...baseDraft, amountInput: '100.5' },
      { minorUnitDigits: 0, participantIds },
    );
    expect(jpyDecimal.ok).toBe(false);
    if (!jpyDecimal.ok) {
      expect(jpyDecimal.errors.amount).toBe('decimals_not_allowed');
    }

    const zeroAndLong = validateExpenseDraft(
      {
        ...baseDraft,
        amountInput: '0',
        description: 'a'.repeat(MAX_EXPENSE_DESCRIPTION_LENGTH + 1),
        date: '2026-02-31',
        equalSelectedIds: [],
      },
      { minorUnitDigits: 2, participantIds },
    );
    expect(zeroAndLong.ok).toBe(false);
    if (!zeroAndLong.ok) {
      expect(zeroAndLong.errors.amount).toBe('zero_not_allowed');
      expect(zeroAndLong.errors.description).toBe('too_long');
      expect(zeroAndLong.errors.date).toBe('invalid');
      expect(zeroAndLong.errors.split).toEqual({ code: 'equal_min_participants' });
    }
  });

  it('validates exact split sums and omits zero-amount participants', () => {
    const mismatch = validateExpenseDraft(
      {
        ...baseDraft,
        amountInput: '30.00',
        splitMode: 'exact',
        exactInputs: { 'p-alice': '10.00', 'p-bob': '15.00', 'p-cara': '' },
      },
      { minorUnitDigits: 2, participantIds },
    );
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) {
      expect(mismatch.errors.split).toEqual({
        code: 'exact_mismatch_remaining',
        difference: 500,
      });
    }

    const valid = validateExpenseDraft(
      {
        ...baseDraft,
        amountInput: '30.00',
        splitMode: 'exact',
        exactInputs: { 'p-alice': '10.00', 'p-bob': '20.00', 'p-cara': '0' },
      },
      { minorUnitDigits: 2, participantIds, generateId: () => 'e-exact' },
    );
    expect(valid.ok).toBe(true);
    if (!valid.ok) return;
    expect(valid.entry.split).toEqual({
      mode: 'exact',
      participants: [
        { participantId: 'p-alice', amount: 1000 },
        { participantId: 'p-bob', amount: 2000 },
      ],
    });
  });

  it('validates shares split and omits zero-share participants', () => {
    const allZero = validateExpenseDraft(
      {
        ...baseDraft,
        splitMode: 'shares',
        sharesInputs: { 'p-alice': '0', 'p-bob': '', 'p-cara': '0' },
      },
      { minorUnitDigits: 2, participantIds },
    );
    expect(allZero.ok).toBe(false);
    if (!allZero.ok) {
      expect(allZero.errors.split).toEqual({ code: 'shares_no_positive' });
    }

    const valid = validateExpenseDraft(
      {
        ...baseDraft,
        amountInput: '30.00',
        splitMode: 'shares',
        sharesInputs: { 'p-alice': '2', 'p-bob': '1', 'p-cara': '0' },
      },
      { minorUnitDigits: 2, participantIds, generateId: () => 'e-shares' },
    );
    expect(valid.ok).toBe(true);
    if (!valid.ok) return;
    expect(valid.entry.split).toEqual({
      mode: 'shares',
      participants: [
        { participantId: 'p-alice', shares: 2 },
        { participantId: 'p-bob', shares: 1 },
      ],
    });
  });
});

describe('computeSplitPreview', () => {
  const participantIds = ['p-alice', 'p-bob', 'p-cara'];

  it('computes uneven equal split range', () => {
    const preview = computeSplitPreview(
      {
        amountInput: '10.00',
        description: 'Snacks',
        payerId: 'p-alice',
        date: '2026-05-14',
        splitMode: 'equal',
        equalSelectedIds: participantIds,
        exactInputs: {},
        sharesInputs: {},
      },
      participantIds,
      2,
    );

    expect(preview.mode).toBe('equal');
    if (preview.mode !== 'equal') return;
    expect(preview.minAmount).toBe(333);
    expect(preview.maxAmount).toBe(334);
    expect(preview.allocationsById.size).toBe(3);
  });

  it('computes exact remaining and overage live', () => {
    const preview = computeSplitPreview(
      {
        amountInput: '20.00',
        description: 'Taxi',
        payerId: 'p-alice',
        date: '2026-05-14',
        splitMode: 'exact',
        equalSelectedIds: participantIds,
        exactInputs: { 'p-alice': '12.50', 'p-bob': '10.00', 'p-cara': '' },
        sharesInputs: {},
      },
      participantIds,
      2,
    );

    expect(preview.mode).toBe('exact');
    if (preview.mode !== 'exact') return;
    expect(preview.enteredSum).toBe(2250);
    expect(preview.remaining).toBe(-250);
  });

  it('computes rounded shares allocations live', () => {
    const preview = computeSplitPreview(
      {
        amountInput: '30.00',
        description: 'Groceries',
        payerId: 'p-alice',
        date: '2026-05-14',
        splitMode: 'shares',
        equalSelectedIds: participantIds,
        exactInputs: {},
        sharesInputs: { 'p-alice': '2', 'p-bob': '1', 'p-cara': '0' },
      },
      participantIds,
      2,
    );

    expect(preview.mode).toBe('shares');
    if (preview.mode !== 'shares') return;
    expect(preview.totalShares).toBe(3);
    expect(preview.allocationsById.get('p-alice')).toBe(2000);
    expect(preview.allocationsById.get('p-bob')).toBe(1000);
    expect(preview.allocationsById.has('p-cara')).toBe(false);
  });
});
