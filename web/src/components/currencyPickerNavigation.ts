import type { CurrencyOption, PartitionedCurrencies } from '../data/currencies';

export type CurrencyListNavigationAction = 'next' | 'prev';

export interface CurrencyPickerModel {
  readonly isSearching: boolean;
  readonly popular: readonly CurrencyOption[];
  readonly other: readonly CurrencyOption[];
  readonly flatOptions: readonly CurrencyOption[];
}

/**
 * Builds the display and keyboard-navigation model for the currency picker.
 * When `trimmedQuery` is empty, options remain partitioned into popular and other
 * sections while `flatOptions` provides the linear order for arrow-key navigation.
 */
export function buildCurrencyPickerModel(
  trimmedQuery: string,
  partitioned: PartitionedCurrencies,
  filtered: readonly CurrencyOption[],
): CurrencyPickerModel {
  if (trimmedQuery.length > 0) {
    return {
      isSearching: true,
      popular: [],
      other: [],
      flatOptions: filtered,
    };
  }

  return {
    isSearching: false,
    popular: partitioned.popular,
    other: partitioned.other,
    flatOptions: [...partitioned.popular, ...partitioned.other],
  };
}

/**
 * Resolves the active option index whenever the visible option list changes.
 * - Active search: activates index 0 so Enter immediately confirms the top match.
 * - Empty search: activates the currently selected currency if present, otherwise index 0.
 * - Empty result list: returns -1.
 */
export function resolveInitialActiveIndex(
  flatOptions: readonly CurrencyOption[],
  isSearching: boolean,
  selectedCode: string,
): number {
  if (flatOptions.length === 0) {
    return -1;
  }

  if (isSearching) {
    return 0;
  }

  const normalizedSelected = selectedCode.trim().toUpperCase();
  const selectedIdx = flatOptions.findIndex((item) => item.code === normalizedSelected);
  return selectedIdx >= 0 ? selectedIdx : 0;
}

/**
 * Computes the next active option index for vertical arrow-key navigation,
 * clamping cleanly at the start and end of the list.
 */
export function moveActiveIndex(
  currentIndex: number,
  optionCount: number,
  action: CurrencyListNavigationAction,
): number {
  if (optionCount <= 0) {
    return -1;
  }

  switch (action) {
    case 'next':
      if (currentIndex < 0) {
        return 0;
      }
      return Math.min(optionCount - 1, currentIndex + 1);
    case 'prev':
      if (currentIndex < 0) {
        return optionCount - 1;
      }
      return Math.max(0, currentIndex - 1);
  }
}

/**
 * Returns the option to confirm on Enter, or `null` if no valid option is active.
 */
export function resolveEnterSelection(
  flatOptions: readonly CurrencyOption[],
  activeIndex: number,
): CurrencyOption | null {
  if (activeIndex < 0 || activeIndex >= flatOptions.length) {
    return null;
  }
  return flatOptions[activeIndex] ?? null;
}

/**
 * Maps combobox keydown keys to vertical list navigation actions.
 * Leaves horizontal text-editing keys (`Home`, `End`, `ArrowLeft`, `ArrowRight`)
 * untouched so users can edit their search query naturally.
 */
export function mapKeyToNavigationAction(key: string): CurrencyListNavigationAction | null {
  switch (key) {
    case 'ArrowDown':
      return 'next';
    case 'ArrowUp':
      return 'prev';
    default:
      return null;
  }
}
