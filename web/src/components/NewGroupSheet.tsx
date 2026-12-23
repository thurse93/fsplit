import { useEffect, useId, useMemo, useRef, useState } from 'preact/hooks';
import { useAppServices } from '../context/appContext';
import {
  COMMON_CURRENCIES,
  DEFAULT_CURRENCY_CODE,
  OTHER_CURRENCIES,
  getCurrencyByCode,
  getLocalizedCurrencyName,
  searchCurrencies,
  type CurrencyInfo,
} from '../data/currencies';
import { MAX_ACTIVE_PARTICIPANTS } from '../domain';
import { MAX_GROUP_NAME_LENGTH, MAX_PARTICIPANT_NAME_LENGTH } from '../domain/types';
import { useI18n } from '../i18n';
import type { CreatedLocalGroup } from '../sync/engine';
import { BottomSheet } from './BottomSheet';
import { AlertCircleIcon, CheckIcon, CloseIcon, PlusIcon, SearchIcon } from './Icons';
import {
  MIN_GROUP_PARTICIPANTS,
  validateGroupName,
  validateNewGroupSubmission,
  validateParticipantAddition,
  type DraftParticipant,
  type NewGroupValidationErrors,
} from './newGroupValidation';

export interface NewGroupSheetProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onCreated: (created: CreatedLocalGroup) => void;
}

const GROUP_NAME_COUNTER_THRESHOLD = Math.floor(MAX_GROUP_NAME_LENGTH * 0.8);
const PARTICIPANT_NAME_COUNTER_THRESHOLD = Math.floor(MAX_PARTICIPANT_NAME_LENGTH * 0.8);

/**
 * Bottom sheet for creating a new group offline-first (name, immutable ISO-4217
 * currency, and 2..50 initial participants with optional "This is me" marker).
 */
export function NewGroupSheet({ open, onClose, onCreated }: NewGroupSheetProps) {
  const { engine } = useAppServices();
  const { locale, t } = useI18n();

  const formId = useId();
  const nameInputId = useId();
  const nameErrorId = useId();
  const currencySearchId = useId();
  const participantInputId = useId();
  const participantErrorId = useId();

  const nameInputRef = useRef<HTMLInputElement>(null);
  const participantInputRef = useRef<HTMLInputElement>(null);
  const nextParticipantSeq = useRef(1);

  const [name, setName] = useState('');
  const [currencyCode, setCurrencyCode] = useState(DEFAULT_CURRENCY_CODE);
  const [currencyQuery, setCurrencyQuery] = useState('');
  const [participants, setParticipants] = useState<readonly DraftParticipant[]>([]);
  const [participantDraft, setParticipantDraft] = useState('');
  const [selfParticipantId, setSelfParticipantId] = useState<string | null>(null);
  const [errors, setErrors] = useState<NewGroupValidationErrors>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Reset form state whenever the sheet is freshly opened.
  useEffect(() => {
    if (!open) return;
    setName('');
    setCurrencyCode(DEFAULT_CURRENCY_CODE);
    setCurrencyQuery('');
    setParticipants([]);
    setParticipantDraft('');
    setSelfParticipantId(null);
    setErrors({});
    setSubmitError(null);
    setSubmitting(false);
  }, [open]);

  const trimmedCurrencyQuery = currencyQuery.trim();
  const filteredCurrencies = useMemo(
    () => (trimmedCurrencyQuery ? searchCurrencies(trimmedCurrencyQuery, locale) : []),
    [trimmedCurrencyQuery, locale],
  );

  const selectedCurrency = getCurrencyByCode(currencyCode) ?? COMMON_CURRENCIES[0];
  const atParticipantLimit = participants.length >= MAX_ACTIVE_PARTICIPANTS;

  const handleNameChange = (value: string) => {
    setName(value);
    if (errors.name && validateGroupName(value) === null) {
      setErrors((prev) => ({ ...prev, name: undefined }));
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
      participants.length + (value.trim().length > 0 ? 1 : 0) >= MIN_GROUP_PARTICIPANTS
    ) {
      setErrors((prev) => ({ ...prev, participants: undefined }));
    }
  };

  const handleAddParticipant = () => {
    const additionError = validateParticipantAddition(participantDraft, participants.length);
    if (additionError) {
      setErrors((prev) => ({ ...prev, participantInput: additionError }));
      participantInputRef.current?.focus();
      return;
    }

    const id = `draft-p-${nextParticipantSeq.current}`;
    nextParticipantSeq.current += 1;
    const nextList = [...participants, { id, name: participantDraft.trim() }];
    setParticipants(nextList);
    setParticipantDraft('');
    setErrors((prev) => ({
      ...prev,
      participantInput: undefined,
      participants:
        prev.participants === 'min_required' && nextList.length >= MIN_GROUP_PARTICIPANTS
          ? undefined
          : prev.participants,
    }));
    participantInputRef.current?.focus();
  };

  const handleRemoveParticipant = (id: string) => {
    const nextList = participants.filter((p) => p.id !== id);
    setParticipants(nextList);
    if (selfParticipantId === id) {
      setSelfParticipantId(null);
    }
    if (errors.participantInput === 'max_reached' && nextList.length < MAX_ACTIVE_PARTICIPANTS) {
      setErrors((prev) => ({ ...prev, participantInput: undefined }));
    }
    if (errors.participants === 'max_exceeded' && nextList.length <= MAX_ACTIVE_PARTICIPANTS) {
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
      participants,
      rawDraftParticipant: participantDraft,
      selfParticipantId,
    });

    if (!validation.ok) {
      setErrors(validation.errors);
      if (validation.errors.name) {
        nameInputRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        nameInputRef.current?.focus();
      } else if (validation.errors.participantInput || validation.errors.participants) {
        participantInputRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        participantInputRef.current?.focus();
      }
      return;
    }

    const currency = getCurrencyByCode(currencyCode);
    if (!currency) {
      setSubmitError(t('newGroup.createError'));
      return;
    }

    setSubmitting(true);
    setSubmitError(null);

    try {
      const created = await engine.createLocalGroup({
        name: validation.value.name,
        currencyCode: currency.code,
        minorUnitDigits: currency.minorUnitDigits,
        participantNames: validation.value.participantNames,
        ...(validation.value.selfParticipantIndex !== undefined
          ? { selfParticipantIndex: validation.value.selfParticipantIndex }
          : {}),
      });
      onCreated(created);
    } catch {
      setSubmitError(t('newGroup.createError'));
      setSubmitting(false);
    }
  };

  const renderCurrencyOption = (item: CurrencyInfo) => {
    const selected = item.code === currencyCode;
    const displayName = getLocalizedCurrencyName(item.code, locale);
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
          <span class="truncate text-zinc-600 dark:text-zinc-400">{displayName}</span>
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

  const participantErrorText =
    errors.participantInput === 'empty'
      ? t('newGroup.participantErrorNameEmpty')
      : errors.participantInput === 'too_long'
        ? t('newGroup.participantErrorNameTooLong', { max: MAX_PARTICIPANT_NAME_LENGTH })
        : errors.participantInput === 'max_reached'
          ? t('newGroup.participantErrorMax', { max: MAX_ACTIVE_PARTICIPANTS })
          : errors.participants === 'min_required'
            ? t('newGroup.participantErrorMin', { min: MIN_GROUP_PARTICIPANTS })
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
            {selectedCurrency ? (
              <span class="rounded-md bg-emerald-100 px-2 py-0.5 text-xs font-semibold text-emerald-900 tabular-nums dark:bg-emerald-950/60 dark:text-emerald-200">
                {selectedCurrency.code}
              </span>
            ) : null}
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
                <div>
                  <p class="px-2.5 py-1 text-[11px] font-semibold tracking-wider text-zinc-500 uppercase dark:text-zinc-400">
                    {t('newGroup.currencyCommonHeading')}
                  </p>
                  <div class="space-y-0.5">{COMMON_CURRENCIES.map(renderCurrencyOption)}</div>
                </div>
                <div class="border-t border-zinc-200/80 pt-1.5 dark:border-zinc-800">
                  <p class="px-2.5 py-1 text-[11px] font-semibold tracking-wider text-zinc-500 uppercase dark:text-zinc-400">
                    {t('newGroup.currencyAllHeading')}
                  </p>
                  <div class="space-y-0.5">{OTHER_CURRENCIES.map(renderCurrencyOption)}</div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* 3. Participants (2..50 + optional "This is me") */}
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
                count: participants.length,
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
              disabled={atParticipantLimit}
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
              disabled={atParticipantLimit}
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

          {participants.length > 0 ? (
            <ul class="space-y-1.5 pt-1">
              {participants.map((participant) => {
                const isSelf = selfParticipantId === participant.id;
                return (
                  <li
                    key={participant.id}
                    class="flex items-center justify-between gap-2 rounded-xl border border-zinc-200 bg-zinc-50 py-1 ps-3.5 pe-1 dark:border-zinc-800 dark:bg-zinc-800/40"
                  >
                    <span class="min-w-0 flex-1 truncate text-sm font-medium text-zinc-900 dark:text-zinc-100">
                      {participant.name}
                    </span>

                    <div class="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        aria-pressed={isSelf}
                        onClick={() =>
                          setSelfParticipantId((prev) =>
                            prev === participant.id ? null : participant.id,
                          )
                        }
                        class={`min-h-11 rounded-lg px-2.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 ${
                          isSelf
                            ? 'bg-emerald-100 text-emerald-900 dark:bg-emerald-950/70 dark:text-emerald-200'
                            : 'text-zinc-600 hover:bg-zinc-200/70 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-700/60 dark:hover:text-zinc-100'
                        }`}
                      >
                        {t('newGroup.participantThisIsMe')}
                      </button>

                      <button
                        type="button"
                        onClick={() => handleRemoveParticipant(participant.id)}
                        aria-label={t('newGroup.participantRemoveAriaLabel', {
                          name: participant.name,
                        })}
                        class="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-zinc-200/70 hover:text-zinc-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:text-zinc-400 dark:hover:bg-zinc-700/60 dark:hover:text-zinc-100"
                      >
                        <CloseIcon class="size-4" />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </div>
      </form>
    </BottomSheet>
  );
}
