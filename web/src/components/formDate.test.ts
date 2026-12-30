import { describe, expect, it } from 'vitest';
import { isValidIsoDate } from '../domain';
import { getTodayLocalIsoDate } from './formDate';

describe('form date helpers', () => {
  it('formats local dates as YYYY-MM-DD', () => {
    expect(getTodayLocalIsoDate(new Date(2026, 2, 5))).toBe('2026-03-05');
  });

  it('uses domain validation for real calendar dates', () => {
    expect(isValidIsoDate('2026-05-14')).toBe(true);
    expect(isValidIsoDate('2024-02-29')).toBe(true);
    expect(isValidIsoDate('2026-02-29')).toBe(false);
    expect(isValidIsoDate('2026-02-31')).toBe(false);
    expect(isValidIsoDate('2026-13-01')).toBe(false);
    expect(isValidIsoDate('14.05.2026')).toBe(false);
  });
});
