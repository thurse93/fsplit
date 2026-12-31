import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { useI18n } from '../i18n';
import { BottomSheet } from './BottomSheet';
import { AlertCircleIcon } from './Icons';
import { parseAndValidateGroupLink, type OpenGroupLinkError } from './openGroupLinkValidation';

export interface OpenGroupLinkSheetProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onOpenGroup: (secret: string) => void;
}

/**
 * Compact modal bottom sheet allowing users to open a shared full group URL
 * directly inside the app (particularly helpful for iOS standalone PWAs).
 */
export function OpenGroupLinkSheet({ open, onClose, onOpenGroup }: OpenGroupLinkSheetProps) {
  const { t } = useI18n();
  const formId = useId();
  const inputId = useId();
  const hintId = useId();
  const errorId = useId();
  const inputRef = useRef<HTMLInputElement>(null);

  const [rawLink, setRawLink] = useState('');
  const [error, setError] = useState<OpenGroupLinkError | null>(null);

  useEffect(() => {
    if (!open) {
      setRawLink('');
      setError(null);
    }
  }, [open]);

  const formatErrorMessage = (err: OpenGroupLinkError): string => {
    switch (err.code) {
      case 'empty':
        return t('openLink.errorEmpty');
      case 'invalid_url':
        return t('openLink.errorInvalidUrl', { origin: window.location.origin });
      case 'origin_mismatch':
        return t('openLink.errorOriginMismatch', {
          linkOrigin: err.linkOrigin,
          expectedOrigin: err.expectedOrigin,
        });
      case 'missing_key':
        return t('openLink.errorMissingKey');
      case 'unsupported_version':
        return t('openLink.errorUnsupportedVersion', { version: err.version });
      case 'invalid_key':
        return t('openLink.errorInvalidKey');
    }
  };

  const handleSubmit = (event: Event) => {
    event.preventDefault();
    const result = parseAndValidateGroupLink(rawLink, window.location.origin);
    if (!result.ok) {
      setError(result);
      inputRef.current?.focus();
      return;
    }

    setError(null);
    onOpenGroup(result.secret);
  };

  const errorMessage = error ? formatErrorMessage(error) : null;

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title={t('openLink.title')}
      initialFocusRef={inputRef}
      footer={
        <div class="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            class="inline-flex min-h-11 items-center justify-center rounded-xl px-4 py-2.5 text-sm font-medium text-zinc-700 transition-colors hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            {t('common.cancel')}
          </button>
          <button
            type="submit"
            form={formId}
            class="inline-flex min-h-11 items-center justify-center rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-emerald-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
          >
            {t('openLink.submitButton')}
          </button>
        </div>
      }
    >
      <form id={formId} onSubmit={handleSubmit} noValidate class="space-y-3">
        <p id={hintId} class="text-sm text-zinc-600 dark:text-zinc-400">
          {t('openLink.description')}
        </p>

        <div class="space-y-1.5">
          <label
            htmlFor={inputId}
            class="block text-sm font-medium text-zinc-900 dark:text-zinc-100"
          >
            {t('openLink.inputLabel')}
          </label>

          <input
            ref={inputRef}
            id={inputId}
            type="url"
            inputMode="url"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellcheck={false}
            value={rawLink}
            onInput={(event) => {
              setRawLink(event.currentTarget.value);
              if (error) {
                setError(null);
              }
            }}
            placeholder={`${window.location.origin}/#v1.…`}
            aria-invalid={errorMessage ? 'true' : undefined}
            aria-describedby={errorMessage ? `${errorId} ${hintId}` : hintId}
            class={`min-h-11 w-full rounded-xl border bg-white px-3.5 py-2.5 text-sm text-zinc-900 placeholder:text-zinc-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-500 ${
              errorMessage
                ? 'border-red-500 dark:border-red-400'
                : 'border-zinc-300 dark:border-zinc-700'
            }`}
          />

          {errorMessage ? (
            <p
              id={errorId}
              role="alert"
              class="flex items-start gap-1.5 text-xs text-red-600 dark:text-red-400"
            >
              <AlertCircleIcon class="mt-0.5 size-4 shrink-0" />
              <span>{errorMessage}</span>
            </p>
          ) : null}
        </div>
      </form>
    </BottomSheet>
  );
}
