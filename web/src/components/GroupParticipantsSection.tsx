import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { MAX_ACTIVE_PARTICIPANTS, MAX_PARTICIPANT_NAME_LENGTH, type GroupState } from '../domain';
import { useI18n } from '../i18n';
import type { GroupRecord } from '../storage';
import {
  MIN_ACTIVE_PARTICIPANTS,
  canDeleteParticipant,
  getParticipantDeleteBlockReason,
  validateAddParticipant,
  validateParticipantName,
  type AddParticipantValidationError,
  type ParticipantNameValidationError,
} from './groupSettingsValidation';
import { AlertCircleIcon, CheckIcon, CloseIcon, PencilIcon, PlusIcon, TrashIcon } from './Icons';

export interface GroupParticipantsSectionProps {
  readonly open: boolean;
  readonly group: GroupRecord;
  readonly state: GroupState;
  readonly busy: boolean;
  readonly actionError: string | null;
  readonly onBusyChange: (busy: boolean) => void;
  readonly onActionErrorChange: (error: string | null) => void;
  readonly onAddParticipant: (name: string) => Promise<void>;
  readonly onRenameParticipant: (participantId: string, name: string) => Promise<void>;
  readonly onDeleteParticipant: (participantId: string) => Promise<void>;
  readonly onSetSelfParticipant: (participantId: string) => Promise<void>;
}

const PARTICIPANT_NAME_COUNTER_THRESHOLD = Math.floor(MAX_PARTICIPANT_NAME_LENGTH * 0.8);

export function GroupParticipantsSection({
  open,
  group,
  state,
  busy,
  actionError,
  onBusyChange,
  onActionErrorChange,
  onAddParticipant,
  onRenameParticipant,
  onDeleteParticipant,
  onSetSelfParticipant,
}: GroupParticipantsSectionProps) {
  const { t } = useI18n();

  const selfSelectId = useId();
  const selfSelectHintId = useId();
  const addParticipantInputId = useId();
  const addParticipantErrorId = useId();
  const renameErrorId = useId();

  const addParticipantInputRef = useRef<HTMLInputElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);

  const [newParticipantDraft, setNewParticipantDraft] = useState('');
  const [addParticipantError, setAddParticipantError] =
    useState<AddParticipantValidationError | null>(null);
  const [editingParticipantId, setEditingParticipantId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [renameError, setRenameError] = useState<ParticipantNameValidationError | null>(null);

  const isExpired = group.status === 'expired';
  const activeCount = state.activeParticipants.length;
  const atLimit = activeCount >= MAX_ACTIVE_PARTICIPANTS;

  useEffect(() => {
    if (!open) return;
    setNewParticipantDraft('');
    setAddParticipantError(null);
    setEditingParticipantId(null);
    setRenameDraft('');
    setRenameError(null);
  }, [open]);

  useEffect(() => {
    if (editingParticipantId !== null) {
      renameInputRef.current?.focus();
    }
  }, [editingParticipantId]);

  const clearActionError = () => {
    if (actionError) onActionErrorChange(null);
  };

  const handleNewParticipantInput = (value: string) => {
    setNewParticipantDraft(value);
    if (addParticipantError && validateAddParticipant(value, activeCount) === null) {
      setAddParticipantError(null);
    }
    clearActionError();
  };

  const handleAddParticipantSubmit = async (event: Event) => {
    event.preventDefault();
    if (busy || isExpired) return;

    const validationError = validateAddParticipant(newParticipantDraft, activeCount);
    if (validationError) {
      setAddParticipantError(validationError);
      addParticipantInputRef.current?.focus();
      return;
    }

    onBusyChange(true);
    onActionErrorChange(null);
    try {
      await onAddParticipant(newParticipantDraft.trim());
      setNewParticipantDraft('');
      setAddParticipantError(null);
      addParticipantInputRef.current?.focus();
    } catch {
      onActionErrorChange(t('groupSettings.actionError'));
    } finally {
      onBusyChange(false);
    }
  };

  const startRename = (participantId: string, currentName: string) => {
    setEditingParticipantId(participantId);
    setRenameDraft(currentName);
    setRenameError(null);
    clearActionError();
  };

  const cancelRename = () => {
    setEditingParticipantId(null);
    setRenameDraft('');
    setRenameError(null);
  };

  const handleRenameInput = (value: string) => {
    setRenameDraft(value);
    if (renameError && validateParticipantName(value) === null) {
      setRenameError(null);
    }
    clearActionError();
  };

  const handleSaveRename = async (event: Event, participantId: string, currentName: string) => {
    event.preventDefault();
    if (busy || isExpired) return;

    const validationError = validateParticipantName(renameDraft);
    if (validationError) {
      setRenameError(validationError);
      renameInputRef.current?.focus();
      return;
    }

    const trimmed = renameDraft.trim();
    if (trimmed === currentName) {
      cancelRename();
      return;
    }

    onBusyChange(true);
    onActionErrorChange(null);
    try {
      await onRenameParticipant(participantId, trimmed);
      cancelRename();
    } catch {
      onActionErrorChange(t('groupSettings.actionError'));
    } finally {
      onBusyChange(false);
    }
  };

  const handleSetSelf = async (participantId: string) => {
    if (busy || isExpired || !participantId || participantId === group.selfParticipantId) {
      return;
    }
    onBusyChange(true);
    onActionErrorChange(null);
    try {
      await onSetSelfParticipant(participantId);
    } catch {
      onActionErrorChange(t('groupSettings.actionError'));
    } finally {
      onBusyChange(false);
    }
  };

  const handleDelete = async (participantId: string) => {
    if (
      busy ||
      isExpired ||
      !canDeleteParticipant(participantId, state.referencedParticipantIds, activeCount)
    ) {
      return;
    }

    onBusyChange(true);
    onActionErrorChange(null);
    try {
      if (editingParticipantId === participantId) cancelRename();
      await onDeleteParticipant(participantId);
    } catch {
      onActionErrorChange(t('groupSettings.actionError'));
    } finally {
      onBusyChange(false);
    }
  };

  const addParticipantErrorText =
    addParticipantError === 'required'
      ? t('groupSettings.participantErrorRequired')
      : addParticipantError === 'too_long'
        ? t('groupSettings.participantErrorTooLong', { max: MAX_PARTICIPANT_NAME_LENGTH })
        : addParticipantError === 'max_reached'
          ? t('groupSettings.participantErrorMax', { max: MAX_ACTIVE_PARTICIPANTS })
          : null;

  const renameErrorText =
    renameError === 'required'
      ? t('groupSettings.participantErrorRequired')
      : renameError === 'too_long'
        ? t('groupSettings.participantErrorTooLong', { max: MAX_PARTICIPANT_NAME_LENGTH })
        : null;

  return (
    <section aria-label={t('groupSettings.participantsSection')} class="space-y-4">
      <div class="flex items-baseline justify-between gap-2">
        <h3 class="text-xs font-semibold tracking-wider text-zinc-500 uppercase dark:text-zinc-400">
          {t('groupSettings.participantsSection')}
        </h3>
        <span class="text-xs font-medium text-zinc-500 tabular-nums dark:text-zinc-400">
          {t('groupSettings.participantsCount', {
            count: activeCount,
            max: MAX_ACTIVE_PARTICIPANTS,
          })}
        </span>
      </div>

      {!isExpired && activeCount > 0 ? (
        <div class="space-y-1">
          <label
            htmlFor={selfSelectId}
            class="block text-sm font-medium text-zinc-900 dark:text-zinc-100"
          >
            {t('groupSettings.selfSelectLabel')}
          </label>
          <select
            id={selfSelectId}
            value={group.selfParticipantId ?? ''}
            disabled={busy}
            aria-describedby={selfSelectHintId}
            onChange={(event) => void handleSetSelf(event.currentTarget.value)}
            class="min-h-11 w-full rounded-xl border border-zinc-300 bg-zinc-50 px-3.5 py-2.5 text-sm text-zinc-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-950/60 dark:text-zinc-100"
          >
            {state.activeParticipants.map((participant) => (
              <option key={participant.participantId} value={participant.participantId}>
                {participant.name}
              </option>
            ))}
          </select>
          <p id={selfSelectHintId} class="text-xs text-zinc-500 dark:text-zinc-400">
            {t('groupSettings.selfSelectHint')}
          </p>
        </div>
      ) : null}

      <div class="space-y-3">
        {!isExpired ? (
          <form onSubmit={handleAddParticipantSubmit} noValidate class="space-y-1.5">
            <label htmlFor={addParticipantInputId} class="sr-only">
              {t('groupSettings.addParticipantLabel')}
            </label>
            <div class="flex items-center gap-2">
              <input
                ref={addParticipantInputRef}
                id={addParticipantInputId}
                type="text"
                value={newParticipantDraft}
                maxLength={MAX_PARTICIPANT_NAME_LENGTH}
                disabled={busy || atLimit}
                placeholder={
                  atLimit
                    ? t('groupSettings.participantLimitReached', { max: MAX_ACTIVE_PARTICIPANTS })
                    : t('groupSettings.addParticipantPlaceholder')
                }
                aria-invalid={addParticipantErrorText ? 'true' : undefined}
                aria-describedby={addParticipantErrorText ? addParticipantErrorId : undefined}
                onInput={(event) => handleNewParticipantInput(event.currentTarget.value)}
                class={`min-h-11 min-w-0 flex-1 rounded-xl border bg-zinc-50 px-3.5 py-2.5 text-sm text-zinc-900 placeholder:text-zinc-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 disabled:opacity-50 dark:bg-zinc-950/60 dark:text-zinc-100 dark:placeholder:text-zinc-500 ${
                  addParticipantErrorText
                    ? 'border-red-500 dark:border-red-500/80'
                    : 'border-zinc-300 dark:border-zinc-700'
                }`}
              />
              <button
                type="submit"
                disabled={busy || atLimit}
                aria-label={t('groupSettings.addParticipantAriaLabel')}
                class="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl border border-zinc-300 bg-zinc-100 text-zinc-900 transition-colors hover:bg-zinc-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700"
              >
                <PlusIcon />
              </button>
            </div>
            {newParticipantDraft.length >= PARTICIPANT_NAME_COUNTER_THRESHOLD ? (
              <p class="text-end text-xs text-zinc-500 tabular-nums dark:text-zinc-400">
                {newParticipantDraft.length} / {MAX_PARTICIPANT_NAME_LENGTH}
              </p>
            ) : null}
            {addParticipantErrorText ? (
              <p
                id={addParticipantErrorId}
                role="alert"
                class="flex items-center gap-1.5 text-xs text-red-600 dark:text-red-400"
              >
                <AlertCircleIcon class="size-3.5 shrink-0" />
                <span>{addParticipantErrorText}</span>
              </p>
            ) : null}
          </form>
        ) : null}

        <ul class="space-y-2">
          {state.activeParticipants.map((participant) => {
            const isSelf = group.selfParticipantId === participant.participantId;
            const isEditing = editingParticipantId === participant.participantId;
            const deleteBlockReason = getParticipantDeleteBlockReason(
              participant.participantId,
              state.referencedParticipantIds,
              activeCount,
            );
            const deletable = deleteBlockReason === null;
            const deleteBlockedTitle =
              deleteBlockReason === 'referenced'
                ? t('groupSettings.deleteBlockedHint')
                : deleteBlockReason === 'min_participants'
                  ? t('groupSettings.deleteMinParticipantsHint', {
                      min: MIN_ACTIVE_PARTICIPANTS,
                    })
                  : undefined;

            return (
              <li
                key={participant.participantId}
                class="rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 dark:border-zinc-800 dark:bg-zinc-800/40"
              >
                {isEditing ? (
                  <form
                    onSubmit={(event) =>
                      void handleSaveRename(event, participant.participantId, participant.name)
                    }
                    noValidate
                    class="space-y-1.5"
                  >
                    <div class="flex items-center gap-1.5">
                      <input
                        ref={renameInputRef}
                        type="text"
                        value={renameDraft}
                        maxLength={MAX_PARTICIPANT_NAME_LENGTH}
                        disabled={busy}
                        aria-label={t('groupSettings.renameInputAriaLabel', {
                          name: participant.name,
                        })}
                        aria-invalid={renameErrorText ? 'true' : undefined}
                        aria-describedby={renameErrorText ? renameErrorId : undefined}
                        onInput={(event) => handleRenameInput(event.currentTarget.value)}
                        class={`min-h-11 min-w-0 flex-1 rounded-lg border bg-white px-3 py-2 text-sm text-zinc-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:bg-zinc-900 dark:text-zinc-100 ${
                          renameErrorText
                            ? 'border-red-500 dark:border-red-500/80'
                            : 'border-zinc-300 dark:border-zinc-700'
                        }`}
                      />
                      <button
                        type="submit"
                        disabled={busy}
                        aria-label={t('groupSettings.saveRenameAriaLabel')}
                        class="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg bg-emerald-600 text-white transition-colors hover:bg-emerald-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
                      >
                        <CheckIcon class="size-4" />
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={cancelRename}
                        aria-label={t('groupSettings.cancelRenameAriaLabel')}
                        class="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg text-zinc-600 transition-colors hover:bg-zinc-200/70 hover:text-zinc-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:text-zinc-400 dark:hover:bg-zinc-700/60 dark:hover:text-zinc-100"
                      >
                        <CloseIcon class="size-4" />
                      </button>
                    </div>
                    {renameErrorText ? (
                      <p
                        id={renameErrorId}
                        role="alert"
                        class="flex items-center gap-1.5 text-xs text-red-600 dark:text-red-400"
                      >
                        <AlertCircleIcon class="size-3.5 shrink-0" />
                        <span>{renameErrorText}</span>
                      </p>
                    ) : null}
                  </form>
                ) : (
                  <div class="space-y-1">
                    <div class="flex items-center justify-between gap-2">
                      <div class="flex min-w-0 flex-1 items-center gap-2">
                        <span class="truncate text-sm font-medium text-zinc-900 dark:text-zinc-100">
                          {participant.name}
                        </span>
                        {isSelf ? (
                          <span class="shrink-0 rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300">
                            {t('common.you')}
                          </span>
                        ) : null}
                      </div>
                      {!isExpired ? (
                        <div class="flex shrink-0 items-center gap-0.5">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => startRename(participant.participantId, participant.name)}
                            aria-label={t('groupSettings.renameAriaLabel', {
                              name: participant.name,
                            })}
                            class="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-zinc-600 transition-colors hover:bg-zinc-200/70 hover:text-zinc-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 disabled:opacity-40 dark:text-zinc-400 dark:hover:bg-zinc-700/60 dark:hover:text-zinc-100"
                          >
                            <PencilIcon />
                          </button>
                          <button
                            type="button"
                            disabled={busy || !deletable}
                            onClick={() => void handleDelete(participant.participantId)}
                            aria-label={t('groupSettings.deleteAriaLabel', {
                              name: participant.name,
                            })}
                            title={deleteBlockedTitle}
                            class="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-red-100 hover:text-red-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-500 disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-zinc-500 dark:text-zinc-400 dark:hover:bg-red-950/50 dark:hover:text-red-400 dark:disabled:hover:bg-transparent dark:disabled:hover:text-zinc-400"
                          >
                            <TrashIcon />
                          </button>
                        </div>
                      ) : null}
                    </div>
                    {!isExpired && deleteBlockReason === 'referenced' ? (
                      <p class="text-xs text-zinc-500 dark:text-zinc-400">
                        {t('groupSettings.deleteBlockedHint')}
                      </p>
                    ) : null}
                  </div>
                )}
              </li>
            );
          })}
        </ul>

        {!isExpired && activeCount <= MIN_ACTIVE_PARTICIPANTS ? (
          <p class="text-xs text-zinc-500 dark:text-zinc-400">
            {t('groupSettings.deleteMinParticipantsHint', { min: MIN_ACTIVE_PARTICIPANTS })}
          </p>
        ) : null}
      </div>
    </section>
  );
}
