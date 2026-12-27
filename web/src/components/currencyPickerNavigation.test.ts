import { describe, expect, it } from 'vitest';
import type { CurrencyOption, PartitionedCurrencies } from '../data/currencies';
import {
  buildCurrencyPickerModel,
  mapKeyToNavigationAction,
  moveActiveIndex,
  resolveEnterSelection,
  resolveInitialActiveIndex,
} from './currencyPickerNavigation';

const USD: CurrencyOption = { code: 'USD', name: 'US Dollar', popular: true };
const EUR: CurrencyOption = { code: 'EUR', name: 'Euro', popular: true };
const JPY: CurrencyOption = { code: 'JPY', name: 'Japanese Yen', popular: false };
const THB: CurrencyOption = { code: 'THB', name: 'Thai Baht', popular: false };

const PARTITIONED: PartitionedCurrencies = {
  popular: [USD, EUR],
  other: [JPY, THB],
};

describe('buildCurrencyPickerModel', () => {
  it('returns partitioned groups and combined flat list when query is empty', () => {
    const model = buildCurrencyPickerModel('', PARTITIONED, []);

    expect(model.isSearching).toBe(false);
    expect(model.popular).toEqual([USD, EUR]);
    expect(model.other).toEqual([JPY, THB]);
    expect(model.flatOptions).toEqual([USD, EUR, JPY, THB]);
  });

  it('returns flat filtered results when query is non-empty', () => {
    const model = buildCurrencyPickerModel('yen', PARTITIONED, [JPY]);

    expect(model.isSearching).toBe(true);
    expect(model.popular).toEqual([]);
    expect(model.other).toEqual([]);
    expect(model.flatOptions).toEqual([JPY]);
  });
});

describe('resolveInitialActiveIndex', () => {
  it('returns -1 for an empty option list', () => {
    expect(resolveInitialActiveIndex([], true, 'EUR')).toBe(-1);
    expect(resolveInitialActiveIndex([], false, 'EUR')).toBe(-1);
  });

  it('always activates the first match during active search', () => {
    expect(resolveInitialActiveIndex([JPY, EUR], true, 'EUR')).toBe(0);
  });

  it('activates the currently selected currency when search is empty', () => {
    expect(resolveInitialActiveIndex([USD, EUR, JPY, THB], false, 'jpy')).toBe(2);
  });

  it('falls back to index 0 when selected currency is not present', () => {
    expect(resolveInitialActiveIndex([USD, EUR], false, 'CHF')).toBe(0);
  });
});

describe('moveActiveIndex', () => {
  it('returns -1 when option list is empty', () => {
    expect(moveActiveIndex(0, 0, 'next')).toBe(-1);
    expect(moveActiveIndex(0, 0, 'prev')).toBe(-1);
  });

  it('moves down and clamps at the last option', () => {
    expect(moveActiveIndex(-1, 3, 'next')).toBe(0);
    expect(moveActiveIndex(0, 3, 'next')).toBe(1);
    expect(moveActiveIndex(2, 3, 'next')).toBe(2);
  });

  it('moves up and clamps at the first option', () => {
    expect(moveActiveIndex(-1, 3, 'prev')).toBe(2);
    expect(moveActiveIndex(2, 3, 'prev')).toBe(1);
    expect(moveActiveIndex(0, 3, 'prev')).toBe(0);
  });
});

describe('resolveEnterSelection', () => {
  it('returns the active option for a valid index', () => {
    expect(resolveEnterSelection([USD, EUR], 1)).toEqual(EUR);
  });

  it('returns null when no option is active or index is out of range', () => {
    expect(resolveEnterSelection([], -1)).toBeNull();
    expect(resolveEnterSelection([USD], -1)).toBeNull();
    expect(resolveEnterSelection([USD], 5)).toBeNull();
  });
});

describe('mapKeyToNavigationAction', () => {
  it('maps ArrowDown and ArrowUp and ignores text-editing keys', () => {
    expect(mapKeyToNavigationAction('ArrowDown')).toBe('next');
    expect(mapKeyToNavigationAction('ArrowUp')).toBe('prev');
    expect(mapKeyToNavigationAction('Home')).toBeNull();
    expect(mapKeyToNavigationAction('End')).toBeNull();
    expect(mapKeyToNavigationAction('Enter')).toBeNull();
  });
});
