import { MAX_AMOUNT, MAX_MINOR_UNIT_DIGITS, MIN_MINOR_UNIT_DIGITS } from './types';

export type MoneyParseErrorCode =
  | 'empty'
  | 'negative'
  | 'invalid_format'
  | 'multiple_separators'
  | 'decimals_not_allowed'
  | 'too_many_decimals'
  | 'zero_not_allowed'
  | 'exceeds_max';

export type MoneyParseResult =
  | { readonly ok: true; readonly amount: number }
  | { readonly ok: false; readonly error: MoneyParseErrorCode };

export interface ParseMoneyOptions {
  readonly allowZero?: boolean;
}

export function isValidMinorUnitDigits(value: number): boolean {
  return (
    Number.isInteger(value) && value >= MIN_MINOR_UNIT_DIGITS && value <= MAX_MINOR_UNIT_DIGITS
  );
}

/**
 * Strictly parses a user-entered monetary string into integer minor units
 * without floating-point arithmetic. Accepts either '.' or ',' as the single
 * decimal separator and rejects thousands separators explicitly.
 */
export function parseMoneyInput(
  raw: string,
  minorUnitDigits: number,
  options: ParseMoneyOptions = {},
): MoneyParseResult {
  if (!isValidMinorUnitDigits(minorUnitDigits)) {
    throw new RangeError(
      `minorUnitDigits must be an integer between ${MIN_MINOR_UNIT_DIGITS} and ${MAX_MINOR_UNIT_DIGITS}`,
    );
  }

  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: 'empty' };
  }

  if (trimmed.startsWith('-')) {
    return { ok: false, error: 'negative' };
  }

  if (!/^[0-9.,]+$/.test(trimmed)) {
    return { ok: false, error: 'invalid_format' };
  }

  const separatorMatches = trimmed.match(/[.,]/g);
  const separatorCount = separatorMatches ? separatorMatches.length : 0;

  if (separatorCount > 1) {
    return { ok: false, error: 'multiple_separators' };
  }

  if (separatorCount === 1 && minorUnitDigits === 0) {
    return { ok: false, error: 'decimals_not_allowed' };
  }

  let wholePart: string;
  let fracPart: string;

  if (separatorCount === 0) {
    wholePart = trimmed;
    fracPart = '';
  } else {
    const parts = trimmed.split(/[.,]/);
    wholePart = parts[0] ?? '';
    fracPart = parts[1] ?? '';

    // Require at least one fractional digit after a separator (rejects "." or "12.").
    if (fracPart.length === 0) {
      return { ok: false, error: 'invalid_format' };
    }

    if (fracPart.length > minorUnitDigits) {
      return { ok: false, error: 'too_many_decimals' };
    }
  }

  if (wholePart.length === 0 && fracPart.length === 0) {
    return { ok: false, error: 'invalid_format' };
  }

  const scale = 10n ** BigInt(minorUnitDigits);
  const whole = wholePart.length > 0 ? BigInt(wholePart) : 0n;
  const frac = minorUnitDigits > 0 ? BigInt(fracPart.padEnd(minorUnitDigits, '0')) : 0n;
  const total = whole * scale + frac;

  if (total === 0n && !options.allowZero) {
    return { ok: false, error: 'zero_not_allowed' };
  }

  if (total > BigInt(MAX_AMOUNT)) {
    return { ok: false, error: 'exceeds_max' };
  }

  return { ok: true, amount: Number(total) };
}

/**
 * Formats integer minor units into a plain editable decimal string without
 * thousands separators (suitable for pre-filling amount input fields).
 */
export function formatMinorUnitsToInput(
  amount: number,
  minorUnitDigits: number,
  decimalSeparator: '.' | ',' = '.',
): string {
  if (!isValidMinorUnitDigits(minorUnitDigits)) {
    throw new RangeError(
      `minorUnitDigits must be an integer between ${MIN_MINOR_UNIT_DIGITS} and ${MAX_MINOR_UNIT_DIGITS}`,
    );
  }
  if (!Number.isSafeInteger(amount) || amount < 0 || amount > MAX_AMOUNT) {
    throw new RangeError('amount must be a non-negative integer within MAX_AMOUNT');
  }

  if (minorUnitDigits === 0) {
    return String(amount);
  }

  const digits = String(amount).padStart(minorUnitDigits + 1, '0');
  const splitIndex = digits.length - minorUnitDigits;
  return `${digits.slice(0, splitIndex)}${decimalSeparator}${digits.slice(splitIndex)}`;
}
