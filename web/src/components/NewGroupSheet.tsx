import { useEffect, useId, useMemo, useRef, useState } from 'preact/hooks';
import { useAppServices } from '../context/appContext';
import {
  getCurrencyMinorUnitDigits,
  getDefaultCurrencyCode,
  getPartitionedCurrencies,
  isSupportedCurrencyCode,
  searchCurrencies,
  type CurrencyOption,
} from '../data/currencies';
import { MAX_ACTIVE_PARTICIPANTS } from '../domain';
import { MAX_GROUP_NAME_LENGTH, MAX_PARTICIPANT_NAME_LENGTH } from '../domain/types';
import { useI18n } from '../i18n';
import type { CreatedLocalGroup } from '../sync/engine';
import { BottomSheet } from './BottomSheet';
import { AlertCircleIcon, CheckIcon, CloseIcon, PlusIcon, SearchIcon } from './Icons';
import {
  MAX_OTHER_PARTICIPANTS,
  MIN_OTHER_PARTICIPANTS,
  validateGroupName,
  validateNewGroupSubmission,
  validateOtherParticipantAddition,
  validateSelfName,
  type DraftParticipant,
  type NewGroupValidationErrors,
} from './newGroupValidation';

export interface NewGroupSheetProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onCreated: (created: CreatedLocalGroup) => void;
  /** Optional operator-configured popular ISO-4217 codes (first valid code becomes default). */
  readonly popularCurrencyCodes?: readonly string[];
}

const GROUP_NAME_COUNTER_THRESHOLD = Math.floor(MAX_GROUP_NAME_LENGTH * 0.8);
const PARTICIPANT_NAME_COUNTER_THRESHOLD = Math.floor(MAX_PARTICIPANT_NAME_LENGTH * 0.8);

/**
 * Bottom sheet for creating a new group offline-first (name, immutable ISO-4217
 * currency, required creator name as participant #1 / selfParticipantId, and
 * 1..49 additional participants).
 */
export function NewGroupSheet({
  open,
  onClose,
  onCreated,
  popularCurrencyCodes,
}: NewGroupSheetProps) {
  const { engine } = useAppServices();
  const { locale, t } = useI18n();

  const formId = useId();
  const nameInputId = useId();
  const nameErrorId = useId();
  const currencySearchId = useId();
  const selfNameInputId = useId();
  const selfNameErrorId = useId();
  const participantInputId = useId();
  const participantErrorId = useId();

  const nameInputRef = useRef<HTMLInputElement>(null);
  const selfNameInputRef = useRef<HTMLInputElement>(null);
  const participantInputRef = useRef<HTMLInputElement>(null);
  const nextParticipantSeq = useRef(1);

  const defaultCurrencyCode = useMemo(
    () => getDefaultCurrencyCode(popularCurrencyCodes),
    [popularCurrencyCodes],
  );
  const defaultCurrencyCodeRef = useRef(defaultCurrencyCode);
  defaultCurrencyCodeRef.current = defaultCurrencyCode;

  const [name, setName] = useState('');
  const [currencyCode, setCurrencyCode] = useState(() => defaultCurrencyCode);
  const [currencyQuery, setCurrencyQuery] = useState('');
  const [selfName, setSelfName] = useState('');
  const [otherParticipants, setOtherParticipants] = useState<readonly DraftParticipant[]>([]);
  const [participantDraft, setParticipantDraft] = useState('');
  const [errors, setErrors] = useState<NewGroupValidationErrors>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Reset form state whenever the sheet is freshly opened without disturbing active input.
  useEffect(() => {
    if (!open) return;
    setName('');
    setCurrencyCode(defaultCurrencyCodeRef.current);
    setCurrencyQuery('');
    setSelfName('');
    setOtherParticipants([]);
    setParticipantDraft('');
    setErrors({});
    setSubmitError(null);
    setSubmitting(false);
  }, [open]);

  const partitionedCurrencies = useMemo(
    () => getPartitionedCurrencies(locale, popularCurrencyCodes),
    [locale, popularCurrencyCodes],
  );

  const trimmedCurrencyQuery = currencyQuery.trim();
  const filteredCurrencies = useMemo(
    () =>
      trimmedCurrencyQuery
        ? searchCurrencies(trimmedCurrencyQuery, locale, popularCurrencyCodes)
        : [],
    [trimmedCurrencyQuery, locale, popularCurrencyCodes],
  );

  const selectedCurrencyCode = isSupportedCurrencyCode(currencyCode)
    ? currencyCode.trim().toUpperCase()
    : defaultCurrencyCode;
  const atOtherParticipantLimit = otherParticipants.length >= MAX_OTHER_PARTICIPANTS;
  const totalParticipantCount = (selfName.trim().length > 0 ? 1 : 0) + otherParticipants.length;

  const handleNameChange = (value: string) => {
    setName(value);
    if (errors.name && validateGroupName(value) === null) {
      setErrors((prev) => ({ ...prev, name: undefined }));
    }
    if (submitError) {
      setSubmitError(null);
    }
  };

  const handleSelfNameChange = (value: string) => {
    setSelfName(value);
    if (errors.selfName && validateSelfName(value) === null) {
      setErrors((prev) => ({ ...prev, selfName: undefined }));
    }
    if (submitError) {
      setSubmitError(null);
    }
  };

  const handleParticipantDraftChange = (value: string) => {
    setParticipantDraft(value);
    if (errors.participantInput) {
      setErrors((prev) => ({ ...prev, participantInput: undefined }));
    }
    if (
      errors.participants === 'min_required' &&
      otherParticipants.length + (value.trim().length > 0 ? 1 : 0) >= MIN_OTHER_PARTICIPANTS
    ) {
      setErrors((prev) => ({ ...prev, participants: undefined }));
    }
    if (submitError) {
      setSubmitError(null);
    }
  };

  const handleAddParticipant = () => {
    const additionError = validateOtherParticipantAddition(
      participantDraft,
      otherParticipants.length,
    );
    if (additionError) {
      setErrors((prev) => ({ ...prev, participantInput: additionError }));
      participantInputRef.current?.focus();
      return;
    }

    const id = `draft-p-${nextParticipantSeq.current}`;
    nextParticipantSeq.current += 1;
    const nextList = [...otherParticipants, { id, name: participantDraft.trim() }];
    setOtherParticipants(nextList);
    setParticipantDraft('');
    setErrors((prev) => ({
      ...prev,
      participantInput: undefined,
      participants:
        prev.participants === 'min_required' && nextList.length >= MIN_OTHER_PARTICIPANTS
          ? undefined
          : prev.participants,
    }));
    participantInputRef.current?.focus();
  };

  const handleRemoveParticipant = (id: string) => {
    const nextList = otherParticipants.filter((p) => p.id !== id);
    setOtherParticipants(nextList);
    if (errors.participantInput === 'max_reached' && nextList.length < MAX_OTHER_PARTICIPANTS) {
      setErrors((prev) => ({ ...prev, participantInput: undefined }));
    }
    if (errors.participants === 'max_exceeded' && nextList.length <= MAX_OTHER_PARTICIPANTS) {
      setErrors((prev) => ({ ...prev, participants: undefined }));
    }
  };

  const handleParticipantKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      handleAddParticipant();
    }
  };

  const handleSubmit = async (event: Event) => {
    event.preventDefault();
    if (submitting) return;

    const validation = validateNewGroupSubmission({
      rawName: name,
      rawSelfName: selfName,
      otherParticipants,
      rawDraftParticipant: participantDraft,
    });

    if (!validation.ok) {
      setErrors(validation.errors);
      if (validation.errors.name) {
        nameInputRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        nameInputRef.current?.focus();
      } else if (validation.errors.selfName) {
        selfNameInputRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        selfNameInputRef.current?.focus();
      } else if (validation.errors.participantInput || validation.errors.participants) {
        participantInputRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        participantInputRef.current?.focus();
      }
      return;
    }

    if (!isSupportedCurrencyCode(selectedCurrencyCode)) {
      setSubmitError(t('newGroup.createError'));
      return;
    }

    const minorUnitDigits = getCurrencyMinorUnitDigits(selectedCurrencyCode);

    setSubmitting(true);
    setSubmitError(null);

    try {
      const created = await engine.createLocalGroup({
        name: validation.value.name,
        currencyCode: selectedCurrencyCode,
        minorUnitDigits,
        participantNames: validation.value.participantNames,
        selfParticipantIndex: validation.value.selfParticipantIndex,
      });
      onCreated(created);
    } catch {
      setSubmitError(t('newGroup.createError'));
      setSubmitting(false);
    }
  };

  const renderCurrencyOption = (item: CurrencyOption) => {
    const selected = item.code === selectedCurrencyCode;
    return (
      <button
        key={item.code}
        type="button"
        role="option"
        aria-selected={selected}
        onClick={() => setCurrencyCode(item.code)}
        class={`flex min-h-11 w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-start text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 ${
          selected
            ? 'bg-emerald-50 text-emerald-950 dark:bg-emerald-950/50 dark:text-emerald-100'
            : 'text-zinc-900 hover:bg-zinc-100 dark:text-zinc-100 dark:hover:bg-zinc-800/80'
        }`}
      >
        <span class="flex min-w-0 items-baseline gap-2.5">
          <span class="w-10 shrink-0 font-semibold tabular-nums">{item.code}</span>
          <span class="truncate text-zinc-600 dark:text-zinc-400">{item.name}</span>
        </span>
        {selected ? (
          <CheckIcon class="size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
        ) : null}
      </button>
    );
  };

  const nameErrorText =
    errors.name === 'required'
      ? t('newGroup.nameErrorRequired')
      : errors.name === 'too_long'
        ? t('newGroup.nameErrorTooLong', { max: MAX_GROUP_NAME_LENGTH })
        : null;

  const selfNameErrorText =
    errors.selfName === 'required'
      ? t('newGroup.selfNameErrorRequired')
      : errors.selfName === 'too_long'
        ? t('newGroup.selfNameErrorTooLong', { max: MAX_PARTICIPANT_NAME_LENGTH })
        : null;

  const participantErrorText =
    errors.participantInput === 'empty'
      ? t('newGroup.participantErrorNameEmpty')
      : errors.participantInput === 'too_long'
        ? t('newGroup.participantErrorNameTooLong', { max: MAX_PARTICIPANT_NAME_LENGTH })
        : errors.participantInput === 'max_reached'
          ? t('newGroup.participantErrorMax', { max: MAX_ACTIVE_PARTICIPANTS })
          : errors.participants === 'min_required'
            ? t('newGroup.participantErrorMin')
            : errors.participants === 'max_exceeded'
              ? t('newGroup.participantErrorMax', { max: MAX_ACTIVE_PARTICIPANTS })
              : null;

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title={t('newGroup.title')}
      initialFocusRef={nameInputRef}
      footer={
        <button
          type="submit"
          form={formId}
          disabled={submitting}
          class="min-h-11 w-full rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-emerald-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 disabled:opacity-60 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
        >
          {submitting ? t('newGroup.submittingButton') : t('newGroup.submitButton')}
        </button>
      }
    >
      <form id={formId} onSubmit={handleSubmit} noValidate class="space-y-6">
        {submitError ? (
          <div
            role="alert"
            class="flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 px-3.5 py-3 text-start text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200"
          >
            <AlertCircleIcon class="mt-0.5 size-4 shrink-0" />
            <span>{submitError}</span>
          </div>
        ) : null}

        {/* 1. Group name */}
        <div class="space-y-1.5 text-start">
          <div class="flex items-baseline justify-between gap-2">
            <label
              htmlFor={nameInputId}
              class="text-sm font-semibold text-zinc-900 dark:text-zinc-100"
            >
              {t('newGroup.nameLabel')}
            </label>
            {name.length >= GROUP_NAME_COUNTER_THRESHOLD ? (
              <span class="text-xs text-zinc-500 tabular-nums dark:text-zinc-400">
                {name.length} / {MAX_GROUP_NAME_LENGTH}
              </span>
            ) : null}
          </div>

          <input
            ref={nameInputRef}
            id={nameInputId}
            type="text"
            value={name}
            maxLength={MAX_GROUP_NAME_LENGTH}
            autoComplete="off"
            placeholder={t('newGroup.namePlaceholder')}
            aria-invalid={nameErrorText ? 'true' : undefined}
            aria-describedby={nameErrorText ? nameErrorId : undefined}
            onInput={(event) => handleNameChange(event.currentTarget.value)}
            class={`min-h-11 w-full rounded-xl border bg-zinc-50 px-3.5 py-2.5 text-sm text-zinc-900 placeholder:text-zinc-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:bg-zinc-950/60 dark:text-zinc-100 dark:placeholder:text-zinc-500 ${
              nameErrorText
                ? 'border-red-500 dark:border-red-500/80'
                : 'border-zinc-300 dark:border-zinc-700'
            }`}
          />

          {nameErrorText ? (
            <p
              id={nameErrorId}
              role="alert"
              class="flex items-center gap-1.5 text-xs text-red-600 dark:text-red-400"
            >
              <AlertCircleIcon class="size-3.5 shrink-0" />
              <span>{nameErrorText}</span>
            </p>
          ) : null}
        </div>

        {/* 2. Currency (ISO-4217, immutable) */}
        <div class="space-y-2 text-start">
          <div class="flex items-baseline justify-between gap-2">
            <label
              htmlFor={currencySearchId}
              class="text-sm font-semibold text-zinc-900 dark:text-zinc-100"
            >
              {t('newGroup.currencyLabel')}
            </label>
            <span class="rounded-md bg-emerald-100 px-2 py-0.5 text-xs font-semibold text-emerald-900 tabular-nums dark:bg-emerald-950/60 dark:text-emerald-200">
              {selectedCurrencyCode}
            </span>
          </div>
          <p class="text-xs text-zinc-600 dark:text-zinc-400">{t('newGroup.currencyHint')}</p>

          <div class="relative">
            <span class="pointer-events-none absolute inset-y-0 start-3 flex items-center text-zinc-400 dark:text-zinc-500">
              <SearchIcon />
            </span>
            <input
              id={currencySearchId}
              type="search"
              value={currencyQuery}
              autoComplete="off"
              aria-label={t('newGroup.currencySearchAriaLabel')}
              placeholder={t('newGroup.currencySearchPlaceholder')}
              onInput={(event) => setCurrencyQuery(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                }
              }}
              class="min-h-11 w-full rounded-xl border border-zinc-300 bg-zinc-50 py-2.5 ps-9 pe-3.5 text-sm text-zinc-900 placeholder:text-zinc-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:border-zinc-700 dark:bg-zinc-950/60 dark:text-zinc-100 dark:placeholder:text-zinc-500"
            />
          </div>

          <div
            role="listbox"
            aria-label={t('newGroup.currencyLabel')}
            class="max-h-44 overflow-y-auto rounded-xl border border-zinc-200 bg-zinc-50/70 p-1.5 dark:border-zinc-800 dark:bg-zinc-950/50"
          >
            {trimmedCurrencyQuery ? (
              filteredCurrencies.length > 0 ? (
                <div class="space-y-0.5">{filteredCurrencies.map(renderCurrencyOption)}</div>
              ) : (
                <p class="px-3 py-4 text-center text-xs text-zinc-500 dark:text-zinc-400">
                  {t('newGroup.currencyNoResults')}
                </p>
              )
            ) : (
              <div class="space-y-2">
                {partitionedCurrencies.popular.length > 0 ? (
                  <div>
                    <p class="px-2.5 py-1 text-[11px] font-semibold tracking-wider text-zinc-500 uppercase dark:text-zinc-400">
                      {t('newGroup.currencyCommonHeading')}
                    </p>
                    <div class="space-y-0.5">
                      {partitionedCurrencies.popular.map(renderCurrencyOption)}
                    </div>
                  </div>
                ) : null}
                {partitionedCurrencies.other.length > 0 ? (
                  <div
                    class={
                      partitionedCurrencies.popular.length > 0
                        ? 'border-t border-zinc-200/80 pt-1.5 dark:border-zinc-800'
                        : undefined
                    }
                  >
                    <p class="px-2.5 py-1 text-[11px] font-semibold tracking-wider text-zinc-500 uppercase dark:text-zinc-400">
                      {t('newGroup.currencyAllHeading')}
                    </p>
                    <div class="space-y-0.5">
                      {partitionedCurrencies.other.map(renderCurrencyOption)}
                    </div>
                  </div>
                ) : null}
              </div>
            )}
          </div>
        </div>

        {/* 3. Your name (required, becomes participant #1 / selfParticipantId) */}
        <div class="space-y-1.5 text-start">
          <div class="flex items-baseline justify-between gap-2">
            <label
              htmlFor={selfNameInputId}
              class="text-sm font-semibold text-zinc-900 dark:text-zinc-100"
            >
              {t('newGroup.selfNameLabel')}
            </label>
            {selfName.length >= PARTICIPANT_NAME_COUNTER_THRESHOLD ? (
              <span class="text-xs text-zinc-500 tabular-nums dark:text-zinc-400">
                {selfName.length} / {MAX_PARTICIPANT_NAME_LENGTH}
              </span>
            ) : null}
          </div>
          <p class="text-xs text-zinc-600 dark:text-zinc-400">{t('newGroup.selfNameHint')}</p>

          <input
            ref={selfNameInputRef}
            id={selfNameInputId}
            type="text"
            value={selfName}
            maxLength={MAX_PARTICIPANT_NAME_LENGTH}
            autoComplete="name"
            placeholder={t('newGroup.selfNamePlaceholder')}
            aria-invalid={selfNameErrorText ? 'true' : undefined}
            aria-describedby={selfNameErrorText ? selfNameErrorId : undefined}
            onInput={(event) => handleSelfNameChange(event.currentTarget.value)}
            class={`min-h-11 w-full rounded-xl border bg-zinc-50 px-3.5 py-2.5 text-sm text-zinc-900 placeholder:text-zinc-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:bg-zinc-950/60 dark:text-zinc-100 dark:placeholder:text-zinc-500 ${
              selfNameErrorText
                ? 'border-red-500 dark:border-red-500/80'
                : 'border-zinc-300 dark:border-zinc-700'
            }`}
          />

          {selfNameErrorText ? (
            <p
              id={selfNameErrorId}
              role="alert"
              class="flex items-center gap-1.5 text-xs text-red-600 dark:text-red-400"
            >
              <AlertCircleIcon class="size-3.5 shrink-0" />
              <span>{selfNameErrorText}</span>
            </p>
          ) : null}
        </div>

        {/* 4. Other participants (1..49; total 2..50 including creator) */}
        <div class="space-y-2.5 text-start">
          <div class="flex items-baseline justify-between gap-2">
            <label
              htmlFor={participantInputId}
              class="text-sm font-semibold text-zinc-900 dark:text-zinc-100"
            >
              {t('newGroup.participantsLabel')}
            </label>
            <span class="text-xs text-zinc-500 tabular-nums dark:text-zinc-400">
              {t('newGroup.participantsCount', {
                count: totalParticipantCount,
                max: MAX_ACTIVE_PARTICIPANTS,
              })}
            </span>
          </div>

          <div class="flex items-center gap-2">
            <input
              ref={participantInputRef}
              id={participantInputId}
              type="text"
              value={participantDraft}
              maxLength={MAX_PARTICIPANT_NAME_LENGTH}
              disabled={atOtherParticipantLimit}
              autoComplete="off"
              placeholder={t('newGroup.participantPlaceholder')}
              aria-invalid={participantErrorText ? 'true' : undefined}
              aria-describedby={participantErrorText ? participantErrorId : undefined}
              onInput={(event) => handleParticipantDraftChange(event.currentTarget.value)}
              onKeyDown={handleParticipantKeyDown}
              class={`min-h-11 min-w-0 flex-1 rounded-xl border bg-zinc-50 px-3.5 py-2.5 text-sm text-zinc-900 placeholder:text-zinc-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 disabled:opacity-50 dark:bg-zinc-950/60 dark:text-zinc-100 dark:placeholder:text-zinc-500 ${
                participantErrorText
                  ? 'border-red-500 dark:border-red-500/80'
                  : 'border-zinc-300 dark:border-zinc-700'
              }`}
            />
            <button
              type="button"
              disabled={atOtherParticipantLimit}
              onClick={handleAddParticipant}
              aria-label={t('newGroup.participantAddAriaLabel')}
              class="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl border border-zinc-300 bg-zinc-100 text-zinc-900 transition-colors hover:bg-zinc-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700"
            >
              <PlusIcon />
            </button>
          </div>

          {participantDraft.length >= PARTICIPANT_NAME_COUNTER_THRESHOLD ? (
            <p class="text-end text-xs text-zinc-500 tabular-nums dark:text-zinc-400">
              {participantDraft.length} / {MAX_PARTICIPANT_NAME_LENGTH}
            </p>
          ) : null}

          {participantErrorText ? (
            <p
              id={participantErrorId}
              role="alert"
              class="flex items-center gap-1.5 text-xs text-red-600 dark:text-red-400"
            >
              <AlertCircleIcon class="size-3.5 shrink-0" />
              <span>{participantErrorText}</span>
            </p>
          ) : null}

          {otherParticipants.length > 0 ? (
            <ul class="space-y-1.5 pt-1">
              {otherParticipants.map((participant) => (
                <li
                  key={participant.id}
                  class="flex items-center justify-between gap-2 rounded-xl border border-zinc-200 bg-zinc-50 py-1 ps-3.5 pe-1 dark:border-zinc-800 dark:bg-zinc-800/40"
                >
                  <span class="min-w-0 flex-1 truncate text-sm font-medium text-zinc-900 dark:text-zinc-100">
                    {participant.name}
                  </span>

                  <button
                    type="button"
                    onClick={() => handleRemoveParticipant(participant.id)}
                    aria-label={t('newGroup.participantRemoveAriaLabel', {
                      name: participant.name,
                    })}
                    class="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-zinc-200/70 hover:text-zinc-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:text-zinc-400 dark:hover:bg-zinc-700/60 dark:hover:text-zinc-100"
                  >
                    <CloseIcon class="size-4" />
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </form>
    </BottomSheet>
  );
}
