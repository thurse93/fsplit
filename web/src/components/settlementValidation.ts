import {
  formatMinorUnitsToInput,
  MAX_NOTE_LENGTH,
  parseMoneyInput,
  type GroupState,
  type MoneyParseErrorCode,
  type ProjectedSettlementEntry,
  type SettlementEntry,
  type SuggestedTransfer,
} from '../domain';
import { getTodayLocalIsoDate, isValidIsoDate } from './expenseValidation';

export const MAX_SETTLEMENT_NOTE_LENGTH = MAX_NOTE_LENGTH;
export const SETTLEMENT_NOTE_COUNTER_THRESHOLD = Math.max(0, MAX_SETTLEMENT_NOTE_LENGTH - 40);

export type SettlementPrefill = Pick<
  SuggestedTransfer,
  'fromParticipantId' | 'toParticipantId' | 'amount'
>;

export interface SettlementParticipantOption {
  readonly participantId: string;
  readonly isRemoved: boolean;
}

export interface SettlementFormDraft {
  readonly fromParticipantId: string;
  readonly toParticipantId: string;
  readonly amountInput: string;
  readonly date: string;
  readonly note: string;
}

export interface SettlementFormErrors {
  readonly amount?: MoneyParseErrorCode;
  readonly fromParticipantId?: 'required';
  readonly toParticipantId?: 'required' | 'same_participant';
  readonly date?: 'invalid';
  readonly note?: 'too_long';
}

export const EMPTY_SETTLEMENT_ERRORS: SettlementFormErrors = {};

export type ValidateSettlementResult =
  | { readonly ok: true; readonly entry: SettlementEntry }
  | { readonly ok: false; readonly errors: SettlementFormErrors };

export interface ValidateSettlementOptions {
  readonly minorUnitDigits: number;
  readonly participantIds: readonly string[];
  readonly existingEntryId?: string;
  readonly generateId?: () => string;
  readonly now?: Date;
}

/**
 * Returns all active participants plus any conflict-deleted participants still referenced
 * by the settlement being edited or by a prefilled suggested transfer.
 */
export function buildSettlementParticipantOptions(
  state: GroupState,
  entry: ProjectedSettlementEntry | null,
  prefill: SettlementPrefill | null = null,
): readonly SettlementParticipantOption[] {
  const options: SettlementParticipantOption[] = [];
  const seen = new Set<string>();

  for (const participant of state.activeParticipants) {
    seen.add(participant.participantId);
    options.push({
      participantId: participant.participantId,
      isRemoved: false,
    });
  }

  const referencedIds: string[] = [];
  if (entry) {
    referencedIds.push(entry.fromParticipantId, entry.toParticipantId);
  }
  if (prefill) {
    referencedIds.push(prefill.fromParticipantId, prefill.toParticipantId);
  }

  for (const participantId of referencedIds) {
    if (!participantId || seen.has(participantId)) {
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
 * Builds the initial form draft when opening the SettlementSheet for creation,
 * suggested-transfer prefill, or editing.
 */
export function createSettlementFormDraft(
  state: GroupState,
  selfParticipantId: string | undefined,
  entry: ProjectedSettlementEntry | null,
  prefill: SettlementPrefill | null,
  decimalSeparator: '.' | ',',
  now: Date = new Date(),
): SettlementFormDraft {
  if (entry) {
    return {
      fromParticipantId: entry.fromParticipantId,
      toParticipantId: entry.toParticipantId,
      amountInput: formatMinorUnitsToInput(entry.amount, state.minorUnitDigits, decimalSeparator),
      date: entry.date,
      note: entry.note ?? '',
    };
  }

  if (prefill) {
    return {
      fromParticipantId: prefill.fromParticipantId,
      toParticipantId: prefill.toParticipantId,
      amountInput: formatMinorUnitsToInput(prefill.amount, state.minorUnitDigits, decimalSeparator),
      date: getTodayLocalIsoDate(now),
      note: '',
    };
  }

  const activeIds = state.activeParticipants.map((participant) => participant.participantId);
  const defaultFromId =
    selfParticipantId && activeIds.includes(selfParticipantId)
      ? selfParticipantId
      : (activeIds[0] ?? '');
  const defaultToId = activeIds.find((id) => id !== defaultFromId) ?? '';

  return {
    fromParticipantId: defaultFromId,
    toParticipantId: defaultToId,
    amountInput: '',
    date: getTodayLocalIsoDate(now),
    note: '',
  };
}

/**
 * Validates the settlement form draft and returns a normalized SettlementEntry on success.
 */
export function validateSettlementDraft(
  draft: SettlementFormDraft,
  options: ValidateSettlementOptions,
): ValidateSettlementResult {
  const participantIdSet = new Set(options.participantIds);
  const errors: {
    amount?: MoneyParseErrorCode;
    fromParticipantId?: 'required';
    toParticipantId?: 'required' | 'same_participant';
    date?: 'invalid';
    note?: 'too_long';
  } = {};

  const parsedAmount = parseMoneyInput(draft.amountInput, options.minorUnitDigits, {
    allowZero: false,
  });
  if (!parsedAmount.ok) {
    errors.amount = parsedAmount.error;
  }

  const hasValidFrom =
    draft.fromParticipantId.length > 0 && participantIdSet.has(draft.fromParticipantId);
  if (!hasValidFrom) {
    errors.fromParticipantId = 'required';
  }

  const hasValidTo =
    draft.toParticipantId.length > 0 && participantIdSet.has(draft.toParticipantId);
  if (!hasValidTo) {
    errors.toParticipantId = 'required';
  } else if (hasValidFrom && draft.fromParticipantId === draft.toParticipantId) {
    errors.toParticipantId = 'same_participant';
  }

  if (!isValidIsoDate(draft.date)) {
    errors.date = 'invalid';
  }

  const trimmedNote = draft.note.trim();
  if (trimmedNote.length > MAX_SETTLEMENT_NOTE_LENGTH) {
    errors.note = 'too_long';
  }

  if (hasSettlementFormErrors(errors) || !parsedAmount.ok) {
    return { ok: false, errors };
  }

  const entryId =
    options.existingEntryId ?? (options.generateId ? options.generateId() : crypto.randomUUID());

  return {
    ok: true,
    entry: {
      entryId,
      kind: 'settlement',
      date: draft.date,
      fromParticipantId: draft.fromParticipantId,
      toParticipantId: draft.toParticipantId,
      amount: parsedAmount.amount,
      ...(trimmedNote.length > 0 ? { note: trimmedNote } : {}),
      updatedAt: (options.now ?? new Date()).toISOString(),
    },
  };
}

/**
 * Returns true if the error object contains any active validation error.
 */
export function hasSettlementFormErrors(errors: SettlementFormErrors): boolean {
  return (
    errors.amount !== undefined ||
    errors.fromParticipantId !== undefined ||
    errors.toParticipantId !== undefined ||
    errors.date !== undefined ||
    errors.note !== undefined
  );
}
