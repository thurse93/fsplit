import { isValidMinorUnitDigits } from './money';
import {
  MAX_AMOUNT,
  MAX_DESCRIPTION_LENGTH,
  MAX_GROUP_NAME_LENGTH,
  MAX_NOTE_LENGTH,
  MAX_PARTICIPANT_NAME_LENGTH,
  MIN_DESCRIPTION_LENGTH,
  MIN_GROUP_NAME_LENGTH,
  MIN_PARTICIPANT_NAME_LENGTH,
  MIN_POSITIVE_AMOUNT,
  type Entry,
  type EntryDeleteData,
  type EqualSplitParticipant,
  type ExactSplitParticipant,
  type ExpenseEntry,
  type ExpensePayer,
  type ExpenseSplit,
  type GroupInitData,
  type GroupMetaUpdateData,
  type ParticipantDeleteData,
  type ParticipantUpsertData,
  type SettlementEntry,
  type SharesSplitParticipant,
} from './types';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPositiveSafeAmount(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= MIN_POSITIVE_AMOUNT &&
    value <= MAX_AMOUNT
  );
}

function isNonNegativeSafeAmount(value: unknown): value is number {
  return (
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= MAX_AMOUNT
  );
}

function parseTrimmedString(value: unknown, minLen: number, maxLen: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length < minLen || trimmed.length > maxLen) return null;
  return trimmed;
}

export function isValidCurrencyCode(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Z]{3}$/.test(value);
}

export function isValidIsoDate(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;

  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

export function parseGroupInitData(raw: unknown): GroupInitData | null {
  if (!isRecord(raw)) return null;
  const name = parseTrimmedString(raw.name, MIN_GROUP_NAME_LENGTH, MAX_GROUP_NAME_LENGTH);
  const currencyCode = isValidCurrencyCode(raw.currencyCode) ? raw.currencyCode : null;
  const minorUnitDigits =
    typeof raw.minorUnitDigits === 'number' && isValidMinorUnitDigits(raw.minorUnitDigits)
      ? raw.minorUnitDigits
      : null;
  const createdAt = parseTrimmedString(raw.createdAt, 1, 64);

  if (name === null || currencyCode === null || minorUnitDigits === null || createdAt === null) {
    return null;
  }

  return { name, currencyCode, minorUnitDigits, createdAt };
}

export function parseGroupMetaUpdateData(raw: unknown): GroupMetaUpdateData | null {
  if (!isRecord(raw)) return null;
  const name = parseTrimmedString(raw.name, MIN_GROUP_NAME_LENGTH, MAX_GROUP_NAME_LENGTH);
  if (name === null) return null;
  return { name };
}

export function parseParticipantUpsertData(raw: unknown): ParticipantUpsertData | null {
  if (!isRecord(raw)) return null;
  const participantId = parseTrimmedString(raw.participantId, 1, 128);
  const name = parseTrimmedString(
    raw.name,
    MIN_PARTICIPANT_NAME_LENGTH,
    MAX_PARTICIPANT_NAME_LENGTH,
  );
  if (participantId === null || name === null) return null;
  return { participantId, name };
}

export function parseParticipantDeleteData(raw: unknown): ParticipantDeleteData | null {
  if (!isRecord(raw)) return null;
  const participantId = parseTrimmedString(raw.participantId, 1, 128);
  if (participantId === null) return null;
  return { participantId };
}

function parseExpensePayers(raw: unknown, expectedAmount: number): ExpensePayer[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;

  const seen = new Set<string>();
  const payers: ExpensePayer[] = [];
  let sum = 0n;

  for (const item of raw) {
    if (!isRecord(item)) return null;
    const participantId = parseTrimmedString(item.participantId, 1, 128);
    if (participantId === null || seen.has(participantId)) return null;
    if (!isPositiveSafeAmount(item.amount)) return null;

    seen.add(participantId);
    sum += BigInt(item.amount);
    payers.push({ participantId, amount: item.amount });
  }

  if (sum !== BigInt(expectedAmount)) return null;
  return payers;
}

function parseExpenseSplit(raw: unknown, expectedAmount: number): ExpenseSplit | null {
  if (!isRecord(raw) || !Array.isArray(raw.participants) || raw.participants.length === 0) {
    return null;
  }

  const seen = new Set<string>();

  if (raw.mode === 'equal') {
    const participants: EqualSplitParticipant[] = [];
    for (const item of raw.participants) {
      if (!isRecord(item)) return null;
      const participantId = parseTrimmedString(item.participantId, 1, 128);
      if (participantId === null || seen.has(participantId)) return null;
      seen.add(participantId);
      participants.push({ participantId });
    }
    return { mode: 'equal', participants };
  }

  if (raw.mode === 'exact') {
    const participants: ExactSplitParticipant[] = [];
    let sum = 0n;
    for (const item of raw.participants) {
      if (!isRecord(item)) return null;
      const participantId = parseTrimmedString(item.participantId, 1, 128);
      if (participantId === null || seen.has(participantId)) return null;
      if (!isNonNegativeSafeAmount(item.amount)) return null;
      seen.add(participantId);
      sum += BigInt(item.amount);
      participants.push({ participantId, amount: item.amount });
    }
    if (sum !== BigInt(expectedAmount)) return null;
    return { mode: 'exact', participants };
  }

  if (raw.mode === 'shares') {
    const participants: SharesSplitParticipant[] = [];
    for (const item of raw.participants) {
      if (!isRecord(item)) return null;
      const participantId = parseTrimmedString(item.participantId, 1, 128);
      if (participantId === null || seen.has(participantId)) return null;
      if (
        typeof item.shares !== 'number' ||
        !Number.isSafeInteger(item.shares) ||
        item.shares < 1
      ) {
        return null;
      }
      seen.add(participantId);
      participants.push({ participantId, shares: item.shares });
    }
    return { mode: 'shares', participants };
  }

  return null;
}

export function parseExpenseEntry(raw: unknown): ExpenseEntry | null {
  if (!isRecord(raw) || raw.kind !== 'expense') return null;

  const entryId = parseTrimmedString(raw.entryId, 1, 128);
  const description = parseTrimmedString(
    raw.description,
    MIN_DESCRIPTION_LENGTH,
    MAX_DESCRIPTION_LENGTH,
  );
  const date = isValidIsoDate(raw.date) ? raw.date : null;
  const amount = isPositiveSafeAmount(raw.amount) ? raw.amount : null;
  const updatedAt = parseTrimmedString(raw.updatedAt, 1, 64);

  if (
    entryId === null ||
    description === null ||
    date === null ||
    amount === null ||
    updatedAt === null
  ) {
    return null;
  }

  const payers = parseExpensePayers(raw.payers, amount);
  const split = parseExpenseSplit(raw.split, amount);
  if (payers === null || split === null) return null;

  return {
    entryId,
    kind: 'expense',
    description,
    date,
    amount,
    payers,
    split,
    updatedAt,
  };
}

export function parseSettlementEntry(raw: unknown): SettlementEntry | null {
  if (!isRecord(raw) || raw.kind !== 'settlement') return null;

  const entryId = parseTrimmedString(raw.entryId, 1, 128);
  const date = isValidIsoDate(raw.date) ? raw.date : null;
  const fromParticipantId = parseTrimmedString(raw.fromParticipantId, 1, 128);
  const toParticipantId = parseTrimmedString(raw.toParticipantId, 1, 128);
  const amount = isPositiveSafeAmount(raw.amount) ? raw.amount : null;
  const updatedAt = parseTrimmedString(raw.updatedAt, 1, 64);

  if (
    entryId === null ||
    date === null ||
    fromParticipantId === null ||
    toParticipantId === null ||
    fromParticipantId === toParticipantId ||
    amount === null ||
    updatedAt === null
  ) {
    return null;
  }

  let trimmedNote: string | undefined;
  if (raw.note !== undefined) {
    if (typeof raw.note !== 'string') return null;
    const normalized = raw.note.trim();
    if (normalized.length > MAX_NOTE_LENGTH) return null;
    if (normalized.length > 0) {
      trimmedNote = normalized;
    }
  }

  return trimmedNote !== undefined
    ? {
        entryId,
        kind: 'settlement',
        date,
        fromParticipantId,
        toParticipantId,
        amount,
        note: trimmedNote,
        updatedAt,
      }
    : {
        entryId,
        kind: 'settlement',
        date,
        fromParticipantId,
        toParticipantId,
        amount,
        updatedAt,
      };
}

export function parseEntry(raw: unknown): Entry | null {
  if (!isRecord(raw)) return null;
  if (raw.kind === 'expense') return parseExpenseEntry(raw);
  if (raw.kind === 'settlement') return parseSettlementEntry(raw);
  return null;
}

export function parseEntryDeleteData(raw: unknown): EntryDeleteData | null {
  if (!isRecord(raw)) return null;
  const entryId = parseTrimmedString(raw.entryId, 1, 128);
  if (entryId === null) return null;
  return { entryId };
}
