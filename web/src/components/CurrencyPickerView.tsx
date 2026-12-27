import { useCallback, useEffect, useId, useMemo, useState } from 'preact/hooks';
import {
  getPartitionedCurrencies,
  searchCurrencies,
  type CurrencyOption,
} from '../data/currencies';
import { useI18n } from '../i18n';
import {
  buildCurrencyPickerModel,
  mapKeyToNavigationAction,
  moveActiveIndex,
  resolveEnterSelection,
  resolveInitialActiveIndex,
  type CurrencyPickerModel,
} from './currencyPickerNavigation';
import { CheckIcon, CloseIcon, SearchIcon } from './Icons';

export interface UseCurrencyPickerParams {
  readonly active: boolean;
  readonly selectedCode: string;
  readonly popularCurrencyCodes?: readonly string[];
  readonly scrollContainerRef: { readonly current: HTMLDivElement | null };
  readonly onSelect: (currencyCode: string) => void;
}

export interface CurrencyPickerController {
  readonly query: string;
  readonly model: CurrencyPickerModel;
  readonly listboxId: string;
  readonly optionIdPrefix: string;
  readonly activeOptionId: string | undefined;
  readonly activeCode: string | null;
  readonly liveStatusText: string;
  readonly setQuery: (nextQuery: string) => void;
  readonly resetQuery: () => void;
  readonly handleSearchKeyDown: (event: KeyboardEvent) => void;
}

/**
 * Manages search filtering, WAI-ARIA active-descendant keyboard navigation,
 * scroll positioning, and screen-reader status updates for the in-sheet currency picker.
 */
export function useCurrencyPicker({
  active,
  selectedCode,
  popularCurrencyCodes,
  scrollContainerRef,
  onSelect,
}: UseCurrencyPickerParams): CurrencyPickerController {
  const { locale, t } = useI18n();
  const listboxId = useId();
  const optionIdPrefix = useId();

  const [query, setQueryState] = useState('');
  const [navState, setNavState] = useState<{
    readonly queryKey: string;
    readonly index: number;
  } | null>(null);

  const partitioned = useMemo(
    () => getPartitionedCurrencies(locale, popularCurrencyCodes),
    [locale, popularCurrencyCodes],
  );

  const trimmedQuery = query.trim();
  const filtered = useMemo(
    () => (trimmedQuery ? searchCurrencies(trimmedQuery, locale, popularCurrencyCodes) : []),
    [trimmedQuery, locale, popularCurrencyCodes],
  );

  const model = useMemo(
    () => buildCurrencyPickerModel(trimmedQuery, partitioned, filtered),
    [trimmedQuery, partitioned, filtered],
  );

  const queryKey = `${locale}|${trimmedQuery}`;
  const defaultActiveIndex = resolveInitialActiveIndex(
    model.flatOptions,
    model.isSearching,
    selectedCode,
  );
  const activeIndex =
    navState && navState.queryKey === queryKey && navState.index < model.flatOptions.length
      ? navState.index
      : defaultActiveIndex;

  const activeOption = activeIndex >= 0 ? model.flatOptions[activeIndex] : undefined;
  const activeCode = activeOption?.code ?? null;
  const activeOptionId = activeCode ? `${optionIdPrefix}-${activeCode}` : undefined;

  const setQuery = useCallback((nextQuery: string) => {
    setQueryState(nextQuery);
    setNavState(null);
  }, []);

  const resetQuery = useCallback(() => {
    setQueryState('');
    setNavState(null);
  }, []);

  // Reset scroll to the top whenever the search term changes while the picker is open.
  useEffect(() => {
    if (!active) return;
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0;
    }
  }, [active, trimmedQuery, scrollContainerRef]);

  // Keep the keyboard-active (or initially selected) option visible inside the sheet body.
  useEffect(() => {
    if (!active || !activeOptionId) return;
    const activeElement = document.getElementById(activeOptionId);
    if (activeElement && typeof activeElement.scrollIntoView === 'function') {
      activeElement.scrollIntoView({ block: 'nearest' });
    }
  }, [active, activeOptionId]);

  const handleSearchKeyDown = useCallback(
    (event: KeyboardEvent) => {
      const action = mapKeyToNavigationAction(event.key);
      if (action) {
        event.preventDefault();
        const nextIndex = moveActiveIndex(activeIndex, model.flatOptions.length, action);
        setNavState({ queryKey, index: nextIndex });
        return;
      }

      if (event.key === 'Enter') {
        event.preventDefault();
        const chosen = resolveEnterSelection(model.flatOptions, activeIndex);
        if (chosen) {
          onSelect(chosen.code);
        }
      }
    },
    [activeIndex, model.flatOptions, onSelect, queryKey],
  );

  const liveStatusText = !model.isSearching
    ? ''
    : model.flatOptions.length === 0
      ? t('newGroup.currencyNoResults')
      : model.flatOptions.length === 1
        ? t('newGroup.currencyResultsOne')
        : t('newGroup.currencyResultsMany', { count: model.flatOptions.length });

  return {
    query,
    model,
    listboxId,
    optionIdPrefix,
    activeOptionId,
    activeCode,
    liveStatusText,
    setQuery,
    resetQuery,
    handleSearchKeyDown,
  };
}

export interface CurrencyPickerSearchProps {
  readonly inputRef: { readonly current: HTMLInputElement | null };
  readonly controller: CurrencyPickerController;
}

/**
 * Fixed WAI-ARIA combobox search input rendered in the BottomSheet sub-header.
 */
export function CurrencyPickerSearch({ inputRef, controller }: CurrencyPickerSearchProps) {
  const { t } = useI18n();

  const handleClear = () => {
    controller.setQuery('');
    inputRef.current?.focus();
  };

  return (
    <div class="relative">
      <span class="pointer-events-none absolute inset-y-0 start-3 flex items-center text-zinc-400 dark:text-zinc-500">
        <SearchIcon />
      </span>
      <input
        ref={inputRef}
        type="text"
        role="combobox"
        aria-expanded="true"
        aria-autocomplete="list"
        aria-haspopup="listbox"
        aria-controls={controller.listboxId}
        aria-activedescendant={controller.activeOptionId}
        aria-label={t('newGroup.currencySearchAriaLabel')}
        value={controller.query}
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect="off"
        spellcheck={false}
        enterKeyHint="done"
        placeholder={t('newGroup.currencySearchPlaceholder')}
        onInput={(event) => controller.setQuery(event.currentTarget.value)}
        onKeyDown={controller.handleSearchKeyDown}
        class="min-h-11 w-full rounded-xl border border-zinc-300 bg-zinc-50 py-2.5 ps-9 pe-11 text-sm text-zinc-900 placeholder:text-zinc-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:border-zinc-700 dark:bg-zinc-950/60 dark:text-zinc-100 dark:placeholder:text-zinc-500"
      />
      {controller.query.length > 0 ? (
        <button
          type="button"
          onClick={handleClear}
          aria-label={t('newGroup.currencySearchClearAriaLabel')}
          class="absolute inset-y-0 end-0 inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl text-zinc-500 transition-colors hover:text-zinc-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:text-zinc-400 dark:hover:text-zinc-100"
        >
          <CloseIcon class="size-4" />
        </button>
      ) : null}
      <p class="sr-only" aria-live="polite" aria-atomic="true">
        {controller.liveStatusText}
      </p>
    </div>
  );
}

export interface CurrencyPickerListProps {
  readonly controller: CurrencyPickerController;
  readonly selectedCode: string;
  readonly onSelect: (currencyCode: string) => void;
}

/**
 * Scrollable currency listbox paired with `CurrencyPickerSearch` via `aria-controls`
 * and `aria-activedescendant`.
 */
export function CurrencyPickerList({
  controller,
  selectedCode,
  onSelect,
}: CurrencyPickerListProps) {
  const { t } = useI18n();
  const commonHeadingId = useId();
  const allHeadingId = useId();

  const renderOption = (item: CurrencyOption) => {
    const isSelected = item.code === selectedCode;
    const isActive = item.code === controller.activeCode;

    const stateClass =
      isSelected && isActive
        ? 'bg-emerald-50 text-emerald-950 ring-1 ring-inset ring-emerald-500 dark:bg-emerald-950/60 dark:text-emerald-50 dark:ring-emerald-400'
        : isSelected
          ? 'bg-emerald-50/80 text-emerald-950 dark:bg-emerald-950/40 dark:text-emerald-100'
          : isActive
            ? 'bg-zinc-100 text-zinc-950 ring-1 ring-inset ring-emerald-500/70 dark:bg-zinc-800 dark:text-zinc-50 dark:ring-emerald-400/60'
            : 'text-zinc-900 hover:bg-zinc-100 dark:text-zinc-100 dark:hover:bg-zinc-800/70';

    return (
      <div
        key={item.code}
        id={`${controller.optionIdPrefix}-${item.code}`}
        role="option"
        aria-selected={isSelected}
        onClick={() => onSelect(item.code)}
        class={`flex min-h-11 w-full cursor-pointer items-center justify-between gap-2 rounded-xl px-3 py-2 text-start text-sm transition-colors ${stateClass}`}
      >
        <span class="flex min-w-0 items-baseline gap-2.5">
          <span class="w-10 shrink-0 font-semibold tabular-nums">{item.code}</span>
          <span class="truncate text-zinc-600 dark:text-zinc-400">{item.name}</span>
        </span>
        {isSelected ? (
          <CheckIcon class="size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
        ) : null}
      </div>
    );
  };

  return (
    <div
      id={controller.listboxId}
      role="listbox"
      aria-label={t('newGroup.currencyLabel')}
      class="space-y-3"
    >
      {controller.model.isSearching ? (
        controller.model.flatOptions.length > 0 ? (
          <div class="space-y-0.5">{controller.model.flatOptions.map(renderOption)}</div>
        ) : (
          <p class="px-3 py-8 text-center text-sm text-zinc-500 dark:text-zinc-400">
            {t('newGroup.currencyNoResults')}
          </p>
        )
      ) : (
        <>
          {controller.model.popular.length > 0 ? (
            <div role="group" aria-labelledby={commonHeadingId} class="space-y-1">
              <p
                id={commonHeadingId}
                class="px-3 py-1 text-[11px] font-semibold tracking-wider text-zinc-500 uppercase dark:text-zinc-400"
              >
                {t('newGroup.currencyCommonHeading')}
              </p>
              <div class="space-y-0.5">{controller.model.popular.map(renderOption)}</div>
            </div>
          ) : null}

          {controller.model.other.length > 0 ? (
            <div
              role="group"
              aria-labelledby={allHeadingId}
              class={`space-y-1 ${
                controller.model.popular.length > 0
                  ? 'border-t border-zinc-200/80 pt-3 dark:border-zinc-800'
                  : ''
              }`}
            >
              <p
                id={allHeadingId}
                class="px-3 py-1 text-[11px] font-semibold tracking-wider text-zinc-500 uppercase dark:text-zinc-400"
              >
                {t('newGroup.currencyAllHeading')}
              </p>
              <div class="space-y-0.5">{controller.model.other.map(renderOption)}</div>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
