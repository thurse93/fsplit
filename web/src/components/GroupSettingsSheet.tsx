import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { getLocalizedCurrencyName } from '../data/currencies';
import { MAX_GROUP_NAME_LENGTH, type GroupState } from '../domain';
import { useI18n } from '../i18n';
import type { GroupRecord } from '../storage';
import { BottomSheet } from './BottomSheet';
import { ConfirmRemoveGroupDialog } from './ConfirmRemoveGroupDialog';
import { GroupParticipantsSection } from './GroupParticipantsSection';
import { validateEditedGroupName, type GroupNameValidationError } from './groupSettingsValidation';
import { AlertCircleIcon, CheckIcon, TrashIcon } from './Icons';

export interface GroupSettingsSheetProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly group: GroupRecord;
  readonly state: GroupState;
  readonly onRenameGroup: (name: string) => Promise<void>;
  readonly onAddParticipant: (name: string) => Promise<void>;
  readonly onRenameParticipant: (participantId: string, name: string) => Promise<void>;
  readonly onDeleteParticipant: (participantId: string) => Promise<void>;
  readonly onSetSelfParticipant: (participantId: string) => Promise<void>;
  readonly onRemoveGroup: () => Promise<void>;
}

const GROUP_NAME_COUNTER_THRESHOLD = Math.floor(MAX_GROUP_NAME_LENGTH * 0.8);
/**
 * Bottom sheet for editing group metadata, selecting the local "You are" identity,
 * managing participants (2..50 active, rename, guarded delete), and removing the group locally.
 */
export function GroupSettingsSheet({
  open,
  onClose,
  group,
  state,
  onRenameGroup,
  onAddParticipant,
  onRenameParticipant,
  onDeleteParticipant,
  onSetSelfParticipant,
  onRemoveGroup,
}: GroupSettingsSheetProps) {
  const { locale, t } = useI18n();

  const groupNameInputId = useId();
  const groupNameErrorId = useId();

  const groupNameInputRef = useRef<HTMLInputElement>(null);
  const removeGroupButtonRef = useRef<HTMLButtonElement>(null);

  const [groupNameDraft, setGroupNameDraft] = useState(state.name);
  const [groupNameError, setGroupNameError] = useState<GroupNameValidationError | null>(null);
  const [groupNameSaved, setGroupNameSaved] = useState(false);

  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmRemoveOpen, setConfirmRemoveOpen] = useState(false);

  const isExpired =
    group.status === 'expired' ||
    group.serverLimitReached === true ||
    group.rebuildRequired === true;
  const displayGroupName = state.name || group.cachedName || t('home.unnamedGroup');
  const currencyName = getLocalizedCurrencyName(state.currencyCode, locale);

  // Initialize local drafts only when opening the sheet so background syncs never wipe user input.
  useEffect(() => {
    if (!open) return;
    setGroupNameDraft(state.name || group.cachedName);
    setGroupNameError(null);
    setGroupNameSaved(false);
    setActionError(null);
    setBusy(false);
    setConfirmRemoveOpen(false);
  }, [open]);

  const handleGroupNameInput = (value: string) => {
    setGroupNameDraft(value);
    setGroupNameSaved(false);
    if (groupNameError && validateEditedGroupName(value) === null) {
      setGroupNameError(null);
    }
    if (actionError) {
      setActionError(null);
    }
  };

  const handleSaveGroupName = async (event: Event) => {
    event.preventDefault();
    if (busy || isExpired) return;

    const validationError = validateEditedGroupName(groupNameDraft);
    if (validationError) {
      setGroupNameError(validationError);
      groupNameInputRef.current?.focus();
      return;
    }

    const trimmed = groupNameDraft.trim();
    if (trimmed === state.name) {
      setGroupNameSaved(true);
      return;
    }

    setBusy(true);
    setActionError(null);
    try {
      await onRenameGroup(trimmed);
      setGroupNameDraft(trimmed);
      setGroupNameSaved(true);
    } catch {
      setActionError(t('groupSettings.actionError'));
    } finally {
      setBusy(false);
    }
  };

  const groupNameErrorText =
    groupNameError === 'required'
      ? t('groupSettings.nameErrorRequired')
      : groupNameError === 'too_long'
        ? t('groupSettings.nameErrorTooLong', { max: MAX_GROUP_NAME_LENGTH })
        : null;

  const groupNameChanged = groupNameDraft.trim() !== state.name;

  return (
    <>
      <BottomSheet
        open={open}
        onClose={onClose}
        suspended={confirmRemoveOpen}
        title={t('groupSettings.title')}
      >
        <div class="space-y-6 text-start">
          {actionError ? (
            <div
              role="alert"
              class="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200"
            >
              <AlertCircleIcon class="mt-0.5 size-4 shrink-0" />
              <span>{actionError}</span>
            </div>
          ) : null}

          {/* Section 1: Group metadata */}
          <section aria-label={t('groupSettings.groupSection')} class="space-y-4">
            <h3 class="text-xs font-semibold tracking-wider text-zinc-500 uppercase dark:text-zinc-400">
              {t('groupSettings.groupSection')}
            </h3>

            <form onSubmit={handleSaveGroupName} noValidate class="space-y-1.5">
              <div class="flex items-baseline justify-between gap-2">
                <label
                  htmlFor={groupNameInputId}
                  class="text-sm font-medium text-zinc-900 dark:text-zinc-100"
                >
                  {t('groupSettings.nameLabel')}
                </label>
                {!isExpired && groupNameDraft.length >= GROUP_NAME_COUNTER_THRESHOLD ? (
                  <span class="text-xs text-zinc-500 tabular-nums dark:text-zinc-400">
                    {groupNameDraft.length} / {MAX_GROUP_NAME_LENGTH}
                  </span>
                ) : null}
              </div>

              <div class="flex items-center gap-2">
                <input
                  ref={groupNameInputRef}
                  id={groupNameInputId}
                  type="text"
                  value={groupNameDraft}
                  maxLength={MAX_GROUP_NAME_LENGTH}
                  readOnly={isExpired}
                  disabled={busy}
                  placeholder={t('groupSettings.namePlaceholder')}
                  aria-invalid={groupNameErrorText ? 'true' : undefined}
                  aria-describedby={groupNameErrorText ? groupNameErrorId : undefined}
                  onInput={(event) => handleGroupNameInput(event.currentTarget.value)}
                  class={`min-h-11 min-w-0 flex-1 rounded-xl border bg-zinc-50 px-3.5 py-2.5 text-sm text-zinc-900 placeholder:text-zinc-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 read-only:opacity-75 disabled:opacity-60 dark:bg-zinc-950/60 dark:text-zinc-100 dark:placeholder:text-zinc-500 ${
                    groupNameErrorText
                      ? 'border-red-500 dark:border-red-500/80'
                      : 'border-zinc-300 dark:border-zinc-700'
                  }`}
                />

                {!isExpired ? (
                  <button
                    type="submit"
                    disabled={busy || !groupNameChanged}
                    class="min-h-11 shrink-0 rounded-xl bg-emerald-600 px-3.5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-emerald-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 disabled:opacity-45 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
                  >
                    {t('common.save')}
                  </button>
                ) : null}
              </div>

              {groupNameErrorText ? (
                <p
                  id={groupNameErrorId}
                  role="alert"
                  class="flex items-center gap-1.5 text-xs text-red-600 dark:text-red-400"
                >
                  <AlertCircleIcon class="size-3.5 shrink-0" />
                  <span>{groupNameErrorText}</span>
                </p>
              ) : null}

              {groupNameSaved ? (
                <p
                  role="status"
                  aria-live="polite"
                  class="flex items-center gap-1.5 text-xs text-emerald-700 dark:text-emerald-400"
                >
                  <CheckIcon class="size-3.5 shrink-0" />
                  <span>{t('groupSettings.nameSaved')}</span>
                </p>
              ) : null}
            </form>

            {/* Read-only currency */}
            <div class="space-y-1">
              <div class="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                {t('groupSettings.currencyLabel')}
              </div>
              <div class="flex min-h-11 items-center justify-between gap-2 rounded-xl border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 text-sm dark:border-zinc-800 dark:bg-zinc-950/40">
                <span class="font-semibold text-zinc-900 tabular-nums dark:text-zinc-100">
                  {state.currencyCode}
                </span>
                <span class="truncate text-zinc-600 dark:text-zinc-400">{currencyName}</span>
              </div>
              <p class="text-xs text-zinc-500 dark:text-zinc-400">
                {t('groupSettings.currencyImmutableHint')}
              </p>
            </div>
          </section>

          <hr class="border-zinc-200/80 dark:border-zinc-800" />

          <GroupParticipantsSection
            open={open}
            group={group}
            state={state}
            busy={busy}
            actionError={actionError}
            onBusyChange={setBusy}
            onActionErrorChange={setActionError}
            onAddParticipant={onAddParticipant}
            onRenameParticipant={onRenameParticipant}
            onDeleteParticipant={onDeleteParticipant}
            onSetSelfParticipant={onSetSelfParticipant}
          />

          <hr class="border-zinc-200/80 dark:border-zinc-800" />

          {/* Section 3: Danger zone */}
          <section aria-label={t('groupSettings.dangerSection')} class="space-y-2.5">
            <h3 class="text-xs font-semibold tracking-wider text-red-600 uppercase dark:text-red-400">
              {t('groupSettings.dangerSection')}
            </h3>
            <p class="text-xs text-zinc-600 dark:text-zinc-400">
              {t('groupSettings.removeGroupHint')}
            </p>
            <button
              ref={removeGroupButtonRef}
              type="button"
              disabled={busy}
              onClick={() => setConfirmRemoveOpen(true)}
              class="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-red-300 bg-red-50 px-4 py-2.5 text-sm font-semibold text-red-700 transition-colors hover:bg-red-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-500 disabled:opacity-60 dark:border-red-900/70 dark:bg-red-950/35 dark:text-red-300 dark:hover:bg-red-950/60"
            >
              <TrashIcon />
              <span>{t('groupSettings.removeGroupButton')}</span>
            </button>
          </section>
        </div>
      </BottomSheet>

      <ConfirmRemoveGroupDialog
        open={confirmRemoveOpen}
        groupName={displayGroupName}
        groupStatus={group.status}
        returnFocusRef={removeGroupButtonRef}
        onCancel={() => setConfirmRemoveOpen(false)}
        onConfirm={onRemoveGroup}
      />
    </>
  );
}
