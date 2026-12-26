import {
  calculateExpenseSplit,
  formatMinorUnitsToInput,
  parseMoneyInput,
  type ExpenseEntry,
  type ExpenseSplit,
  type GroupState,
  type MoneyParseErrorCode,
  type ProjectedExpenseEntry,
} from '../domain';

export const MAX_EXPENSE_DESCRIPTION_LENGTH = 200;
export const EXPENSE_DESCRIPTION_COUNTER_THRESHOLD = 160;
export const MAX_SHARE_VALUE = 1_000_000;

export type ExpenseSplitMode = ExpenseSplit['mode'];

export interface ExpenseParticipantOption {
  readonly participantId: string;
  readonly isRemoved: boolean;
}

export interface ExpenseFormDraft {
  readonly amountInput: string;
  readonly description: string;
  readonly payerId: string;
  readonly date: string;
  readonly splitMode: ExpenseSplitMode;
  readonly equalSelectedIds: readonly string[];
  readonly exactInputs: Readonly<Record<string, string>>;
  readonly sharesInputs: Readonly<Record<string, string>>;
}

export type ExpenseDescriptionErrorCode = 'required' | 'too_long';

export type ExpenseSplitError =
  | { readonly code: 'equal_min_participants' }
  | { readonly code: 'exact_row_invalid' }
  | { readonly code: 'exact_no_positive' }
  | { readonly code: 'exact_mismatch_remaining'; readonly difference: number }
  | { readonly code: 'exact_mismatch_over'; readonly difference: number }
  | { readonly code: 'shares_invalid' }
  | { readonly code: 'shares_no_positive' };

export interface ExpenseFormErrors {
  readonly amount?: MoneyParseErrorCode;
  readonly description?: ExpenseDescriptionErrorCode;
  readonly payer?: 'required';
  readonly date?: 'invalid';
  readonly split?: ExpenseSplitError;
  readonly exactRowErrors: Readonly<Record<string, MoneyParseErrorCode>>;
  readonly sharesRowErrors: Readonly<Record<string, 'invalid'>>;
}

export const EMPTY_EXPENSE_ERRORS: ExpenseFormErrors = {
  exactRowErrors: {},
  sharesRowErrors: {},
};

export type ValidateExpenseResult =
  | { readonly ok: true; readonly entry: ExpenseEntry }
  | { readonly ok: false; readonly errors: ExpenseFormErrors };

export interface ValidateExpenseOptions {
  readonly minorUnitDigits: number;
  readonly participantIds: readonly string[];
  readonly existingEntryId?: string;
  readonly generateId?: () => string;
  readonly now?: Date;
}

export interface EqualSplitPreview {
  readonly mode: 'equal';
  readonly allocationsById: ReadonlyMap<string, number>;
  readonly minAmount: number;
  readonly maxAmount: number;
}

export interface ExactSplitPreview {
  readonly mode: 'exact';
  readonly enteredSum: number;
  readonly allRowsValid: boolean;
  /** Positive means remaining to allocate, negative means over total, null if total or rows invalid. */
  readonly remaining: number | null;
}

export interface SharesSplitPreview {
  readonly mode: 'shares';
  readonly totalShares: number;
  readonly allRowsValid: boolean;
  readonly allocationsById: ReadonlyMap<string, number>;
}

export type ExpenseSplitPreview = EqualSplitPreview | ExactSplitPreview | SharesSplitPreview;

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const NON_NEGATIVE_INT_RE = /^\d+$/;

/**
 * Formats a Date instance as a local calendar date string ("YYYY-MM-DD").
 */
export function getTodayLocalIsoDate(now: Date = new Date()): string {
  const year = String(now.getFullYear()).padStart(4, '0');
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Validates that a string is a real Gregorian calendar date in YYYY-MM-DD format.
 */
export function isValidIsoDate(value: string): boolean {
  const match = ISO_DATE_RE.exec(value);
  if (!match || !match[1] || !match[2] || !match[3]) {
    return false;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utcDate = new Date(Date.UTC(year, month - 1, day));

  return (
    utcDate.getUTCFullYear() === year &&
    utcDate.getUTCMonth() === month - 1 &&
    utcDate.getUTCDate() === day
  );
}

/**
 * Parses a non-negative integer share weight. Empty strings represent 0 (not participating).
 */
export function parseShareInput(
  raw: string,
): { readonly ok: true; readonly shares: number } | { readonly ok: false } {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: true, shares: 0 };
  }
  if (!NON_NEGATIVE_INT_RE.test(trimmed)) {
    return { ok: false };
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_SHARE_VALUE) {
    return { ok: false };
  }
  return { ok: true, shares: value };
}

/**
 * Returns all active participants plus any conflict-deleted participants still referenced
 * by the expense being edited so existing data is never silently dropped.
 */
export function buildExpenseParticipantOptions(
  state: GroupState,
  entry: ProjectedExpenseEntry | null,
): readonly ExpenseParticipantOption[] {
  const options: ExpenseParticipantOption[] = [];
  const seen = new Set<string>();

  for (const participant of state.activeParticipants) {
    seen.add(participant.participantId);
    options.push({
      participantId: participant.participantId,
      isRemoved: false,
    });
  }

  if (!entry) {
    return options;
  }

  const referencedIds = [
    ...entry.payers.map((payer) => payer.participantId),
    ...entry.split.participants.map((participant) => participant.participantId),
  ];

  for (const participantId of referencedIds) {
    if (seen.has(participantId)) {
      continue;
    }
    seen.add(participantId);
    options.push({
      participantId,
      isRemoved: true,
    });
  }

  return options;
}

/**
 * Builds the initial form draft when opening the ExpenseSheet for creation or editing.
 */
export function createExpenseFormDraft(
  state: GroupState,
  selfParticipantId: string | undefined,
  entry: ProjectedExpenseEntry | null,
  decimalSeparator: '.' | ',',
  now: Date = new Date(),
): ExpenseFormDraft {
  const options = buildExpenseParticipantOptions(state, entry);
  const allIds = options.map((option) => option.participantId);
  const activeIds = state.activeParticipants.map((participant) => participant.participantId);

  if (!entry) {
    const defaultPayerId =
      selfParticipantId && activeIds.includes(selfParticipantId)
        ? selfParticipantId
        : (activeIds[0] ?? '');

    const exactInputs: Record<string, string> = {};
    const sharesInputs: Record<string, string> = {};
    for (const id of allIds) {
      exactInputs[id] = '';
      sharesInputs[id] = '1';
    }

    return {
      amountInput: '',
      description: '',
      payerId: defaultPayerId,
      date: getTodayLocalIsoDate(now),
      splitMode: 'equal',
      equalSelectedIds: activeIds,
      exactInputs,
      sharesInputs,
    };
  }

  const exactInputs: Record<string, string> = {};
  const sharesInputs: Record<string, string> = {};
  for (const id of allIds) {
    exactInputs[id] = '';
    sharesInputs[id] = '0';
  }

  let equalSelectedIds: string[];

  if (entry.split.mode === 'equal') {
    equalSelectedIds = entry.split.participants.map((participant) => participant.participantId);
    const selectedSet = new Set(equalSelectedIds);
    for (const id of allIds) {
      sharesInputs[id] = selectedSet.has(id) ? '1' : '0';
    }
  } else if (entry.split.mode === 'exact') {
    const positiveIds: string[] = [];
    for (const participant of entry.split.participants) {
      if (participant.amount > 0) {
        exactInputs[participant.participantId] = formatMinorUnitsToInput(
          participant.amount,
          state.minorUnitDigits,
          decimalSeparator,
        );
        sharesInputs[participant.participantId] = '1';
        positiveIds.push(participant.participantId);
      }
    }
    equalSelectedIds = positiveIds.length > 0 ? positiveIds : activeIds;
  } else {
    const positiveIds: string[] = [];
    for (const participant of entry.split.participants) {
      sharesInputs[participant.participantId] = String(participant.shares);
      if (participant.shares > 0) {
        positiveIds.push(participant.participantId);
      }
    }
    equalSelectedIds = positiveIds.length > 0 ? positiveIds : activeIds;
  }

  return {
    amountInput: formatMinorUnitsToInput(entry.amount, state.minorUnitDigits, decimalSeparator),
    description: entry.description,
    payerId: entry.payers[0]?.participantId ?? activeIds[0] ?? '',
    date: entry.date,
    splitMode: entry.split.mode,
    equalSelectedIds,
    exactInputs,
    sharesInputs,
  };
}

/**
 * Safely computes a deterministic split preview using the domain split allocator.
 */
function safeAllocateSplit(amount: number, split: ExpenseSplit): ReadonlyMap<string, number> {
  try {
    const allocations = calculateExpenseSplit(amount, split);
    return new Map(allocations.map((allocation) => [allocation.participantId, allocation.amount]));
  } catch {
    return new Map();
  }
}

/**
 * Computes live split feedback (per-person equal shares, exact remaining delta,
 * or rounded share amounts) while editing the form.
 */
export function computeSplitPreview(
  draft: ExpenseFormDraft,
  participantIds: readonly string[],
  minorUnitDigits: number,
): ExpenseSplitPreview {
  const parsedTotal = parseMoneyInput(draft.amountInput, minorUnitDigits, { allowZero: false });
  const totalAmount = parsedTotal.ok ? parsedTotal.amount : null;

  if (draft.splitMode === 'equal') {
    const selectedSet = new Set(draft.equalSelectedIds);
    const selectedIds = participantIds.filter((id) => selectedSet.has(id));

    if (totalAmount === null || selectedIds.length === 0) {
      return {
        mode: 'equal',
        allocationsById: new Map(),
        minAmount: 0,
        maxAmount: 0,
      };
    }

    const allocationsById = safeAllocateSplit(totalAmount, {
      mode: 'equal',
      participants: selectedIds.map((participantId) => ({ participantId })),
    });

    let minAmount = Number.POSITIVE_INFINITY;
    let maxAmount = Number.NEGATIVE_INFINITY;
    for (const value of allocationsById.values()) {
      if (value < minAmount) minAmount = value;
      if (value > maxAmount) maxAmount = value;
    }

    return {
      mode: 'equal',
      allocationsById,
      minAmount: Number.isFinite(minAmount) ? minAmount : 0,
      maxAmount: Number.isFinite(maxAmount) ? maxAmount : 0,
    };
  }

  if (draft.splitMode === 'exact') {
    let enteredSum = 0;
    let allRowsValid = true;

    for (const id of participantIds) {
      const raw = (draft.exactInputs[id] ?? '').trim();
      if (raw.length === 0) {
        continue;
      }
      const parsed = parseMoneyInput(raw, minorUnitDigits, { allowZero: true });
      if (!parsed.ok) {
        allRowsValid = false;
      } else {
        enteredSum += parsed.amount;
      }
    }

    return {
      mode: 'exact',
      enteredSum,
      allRowsValid,
      remaining: totalAmount !== null && allRowsValid ? totalAmount - enteredSum : null,
    };
  }

  // Shares mode
  let totalShares = 0;
  let allRowsValid = true;
  const positiveShares: { participantId: string; shares: number }[] = [];

  for (const id of participantIds) {
    const parsed = parseShareInput(draft.sharesInputs[id] ?? '');
    if (!parsed.ok) {
      allRowsValid = false;
    } else if (parsed.shares > 0) {
      totalShares += parsed.shares;
      positiveShares.push({ participantId: id, shares: parsed.shares });
    }
  }

  const allocationsById =
    totalAmount !== null && allRowsValid && totalShares > 0
      ? safeAllocateSplit(totalAmount, {
          mode: 'shares',
          participants: positiveShares,
        })
      : new Map<string, number>();

  return {
    mode: 'shares',
    totalShares,
    allRowsValid,
    allocationsById,
  };
}

/**
 * Validates the complete expense form draft and builds a canonical ExpenseEntry payload.
 */
export function validateExpenseDraft(
  draft: ExpenseFormDraft,
  options: ValidateExpenseOptions,
): ValidateExpenseResult {
  const { minorUnitDigits, participantIds } = options;
  const participantIdSet = new Set(participantIds);

  let amountError: MoneyParseErrorCode | undefined;
  let descriptionError: ExpenseDescriptionErrorCode | undefined;
  let payerError: 'required' | undefined;
  let dateError: 'invalid' | undefined;
  let splitError: ExpenseSplitError | undefined;
  const exactRowErrors: Record<string, MoneyParseErrorCode> = {};
  const sharesRowErrors: Record<string, 'invalid'> = {};

  const parsedAmount = parseMoneyInput(draft.amountInput, minorUnitDigits, { allowZero: false });
  if (!parsedAmount.ok) {
    amountError = parsedAmount.error;
  }

  const trimmedDescription = draft.description.trim();
  if (trimmedDescription.length === 0) {
    descriptionError = 'required';
  } else if (trimmedDescription.length > MAX_EXPENSE_DESCRIPTION_LENGTH) {
    descriptionError = 'too_long';
  }

  if (!draft.payerId || !participantIdSet.has(draft.payerId)) {
    payerError = 'required';
  }

  if (!isValidIsoDate(draft.date)) {
    dateError = 'invalid';
  }

  let validatedSplit: ExpenseSplit | null = null;

  if (draft.splitMode === 'equal') {
    const selectedSet = new Set(draft.equalSelectedIds);
    const selectedIds = participantIds.filter((id) => selectedSet.has(id));
    if (selectedIds.length === 0) {
      splitError = { code: 'equal_min_participants' };
    } else {
      validatedSplit = {
        mode: 'equal',
        participants: selectedIds.map((participantId) => ({ participantId })),
      };
    }
  } else if (draft.splitMode === 'exact') {
    let sum = 0;
    const positiveRows: { participantId: string; amount: number }[] = [];

    for (const id of participantIds) {
      const raw = (draft.exactInputs[id] ?? '').trim();
      if (raw.length === 0) {
        continue;
      }
      const parsedRow = parseMoneyInput(raw, minorUnitDigits, { allowZero: true });
      if (!parsedRow.ok) {
        exactRowErrors[id] = parsedRow.error;
      } else {
        sum += parsedRow.amount;
        if (parsedRow.amount > 0) {
          positiveRows.push({ participantId: id, amount: parsedRow.amount });
        }
      }
    }

    if (Object.keys(exactRowErrors).length > 0) {
      splitError = { code: 'exact_row_invalid' };
    } else if (positiveRows.length === 0) {
      splitError = { code: 'exact_no_positive' };
    } else if (parsedAmount.ok && sum !== parsedAmount.amount) {
      const diff = parsedAmount.amount - sum;
      splitError =
        diff > 0
          ? { code: 'exact_mismatch_remaining', difference: diff }
          : { code: 'exact_mismatch_over', difference: Math.abs(diff) };
    } else {
      validatedSplit = {
        mode: 'exact',
        participants: positiveRows,
      };
    }
  } else {
    const positiveShares: { participantId: string; shares: number }[] = [];

    for (const id of participantIds) {
      const parsedShare = parseShareInput(draft.sharesInputs[id] ?? '');
      if (!parsedShare.ok) {
        sharesRowErrors[id] = 'invalid';
      } else if (parsedShare.shares > 0) {
        positiveShares.push({ participantId: id, shares: parsedShare.shares });
      }
    }

    if (Object.keys(sharesRowErrors).length > 0) {
      splitError = { code: 'shares_invalid' };
    } else if (positiveShares.length === 0) {
      splitError = { code: 'shares_no_positive' };
    } else {
      validatedSplit = {
        mode: 'shares',
        participants: positiveShares,
      };
    }
  }

  const hasError =
    amountError !== undefined ||
    descriptionError !== undefined ||
    payerError !== undefined ||
    dateError !== undefined ||
    splitError !== undefined ||
    Object.keys(exactRowErrors).length > 0 ||
    Object.keys(sharesRowErrors).length > 0;

  if (hasError || !parsedAmount.ok || validatedSplit === null) {
    return {
      ok: false,
      errors: {
        amount: amountError,
        description: descriptionError,
        payer: payerError,
        date: dateError,
        split: splitError,
        exactRowErrors,
        sharesRowErrors,
      },
    };
  }

  const entryId =
    options.existingEntryId ?? (options.generateId ? options.generateId() : crypto.randomUUID());

  return {
    ok: true,
    entry: {
      entryId,
      kind: 'expense',
      description: trimmedDescription,
      date: draft.date,
      amount: parsedAmount.amount,
      payers: [{ participantId: draft.payerId, amount: parsedAmount.amount }],
      split: validatedSplit,
      updatedAt: (options.now ?? new Date()).toISOString(),
    },
  };
}

/**
 * Returns true if the error object contains any active validation error.
 */
export function hasExpenseFormErrors(errors: ExpenseFormErrors): boolean {
  return (
    errors.amount !== undefined ||
    errors.description !== undefined ||
    errors.payer !== undefined ||
    errors.date !== undefined ||
    errors.split !== undefined ||
    Object.keys(errors.exactRowErrors).length > 0 ||
    Object.keys(errors.sharesRowErrors).length > 0
  );
}
