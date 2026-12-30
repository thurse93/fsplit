import { describe, expect, it } from 'vitest';
import { MAX_AMOUNT, formatMinorUnitsToInput, parseMoneyInput } from './index';

describe('parseMoneyInput & formatMinorUnitsToInput', () => {
  it('parses valid inputs with dot or comma without floating-point drift', () => {
    expect(parseMoneyInput('19.99', 2)).toEqual({ ok: true, amount: 1999 });
    expect(parseMoneyInput('19,99', 2)).toEqual({ ok: true, amount: 1999 });
    expect(parseMoneyInput('45,5', 2)).toEqual({ ok: true, amount: 4550 });
    expect(parseMoneyInput('45', 2)).toEqual({ ok: true, amount: 4500 });
    expect(parseMoneyInput('  0.01  ', 2)).toEqual({ ok: true, amount: 1 });
    expect(parseMoneyInput('.5', 2)).toEqual({ ok: true, amount: 50 });
    expect(parseMoneyInput(',05', 2)).toEqual({ ok: true, amount: 5 });
    expect(parseMoneyInput('1000', 0)).toEqual({ ok: true, amount: 1000 });
    expect(parseMoneyInput('1.2345', 4)).toEqual({ ok: true, amount: 12345 });
    expect(parseMoneyInput('9999999999.99', 2)).toEqual({ ok: true, amount: MAX_AMOUNT });
  });

  it('rejects thousands separators, excess decimals, and malformed strings explicitly', () => {
    expect(parseMoneyInput('1.200,50', 2)).toEqual({
      ok: false,
      error: 'multiple_separators',
    });
    expect(parseMoneyInput('1,200.50', 2)).toEqual({
      ok: false,
      error: 'multiple_separators',
    });
    expect(parseMoneyInput('1.200', 2)).toEqual({ ok: false, error: 'too_many_decimals' });
    expect(parseMoneyInput('12,345', 2)).toEqual({ ok: false, error: 'too_many_decimals' });
    expect(parseMoneyInput('100.5', 0)).toEqual({
      ok: false,
      error: 'decimals_not_allowed',
    });
    expect(parseMoneyInput('1.200', 0)).toEqual({
      ok: false,
      error: 'decimals_not_allowed',
    });
    expect(parseMoneyInput('', 2)).toEqual({ ok: false, error: 'empty' });
    expect(parseMoneyInput('   ', 2)).toEqual({ ok: false, error: 'empty' });
    expect(parseMoneyInput('-10.00', 2)).toEqual({ ok: false, error: 'negative' });
    expect(parseMoneyInput('12.', 2)).toEqual({ ok: false, error: 'invalid_format' });
    expect(parseMoneyInput('.', 2)).toEqual({ ok: false, error: 'invalid_format' });
    expect(parseMoneyInput('1 200', 2)).toEqual({ ok: false, error: 'invalid_format' });
    expect(parseMoneyInput('12 EUR', 2)).toEqual({ ok: false, error: 'invalid_format' });
    expect(parseMoneyInput('0', 2)).toEqual({ ok: false, error: 'zero_not_allowed' });
    expect(parseMoneyInput('0.00', 2, { allowZero: true })).toEqual({
      ok: true,
      amount: 0,
    });
    expect(parseMoneyInput('10000000000.00', 2)).toEqual({
      ok: false,
      error: 'exceeds_max',
    });
  });

  it('formats minor units back to editable decimal strings', () => {
    expect(formatMinorUnitsToInput(4550, 2)).toBe('45.50');
    expect(formatMinorUnitsToInput(4550, 2, ',')).toBe('45,50');
    expect(formatMinorUnitsToInput(5, 2)).toBe('0.05');
    expect(formatMinorUnitsToInput(0, 2)).toBe('0.00');
    expect(formatMinorUnitsToInput(1200, 0)).toBe('1200');
    expect(formatMinorUnitsToInput(12345, 4)).toBe('1.2345');
  });
});
