import type { ComponentChildren } from 'preact';

export interface AppShellHeaderCenterAction {
  readonly onClick: () => void;
  readonly ariaLabel: string;
}

export interface AppShellProps {
  /** Optional non-sticky banner rendered above the header (e.g. operator announcement). */
  readonly banner?: ComponentChildren;
  readonly headerStart?: ComponentChildren;
  readonly headerTitle: ComponentChildren;
  readonly headerSubtitle?: ComponentChildren;
  /** Optional interactive action spanning the full title/subtitle region (≥ 44 px touch target). */
  readonly headerCenterAction?: AppShellHeaderCenterAction;
  readonly headerEnd?: ComponentChildren;
  /** Optional non-sticky footer landmark rendered below main (e.g. operator legal links). */
  readonly footer?: ComponentChildren;
  /** Optional floating primary action anchored in the thumb zone on the logical end side. */
  readonly fab?: ComponentChildren;
  readonly children: ComponentChildren;
}

/**
 * Unified mobile-first single-column application shell (max-w-lg / 512px).
 * Uses strictly logical CSS properties for future RTL compatibility.
 */
export function AppShell({
  banner,
  headerStart,
  headerTitle,
  headerSubtitle,
  headerCenterAction,
  headerEnd,
  footer,
  fab,
  children,
}: AppShellProps) {
  return (
    <div class="mx-auto flex min-h-dvh w-full max-w-lg flex-col bg-white sm:border-x sm:border-zinc-200 dark:bg-zinc-900 dark:sm:border-zinc-800">
      {banner ? <div class="pt-safe">{banner}</div> : null}

      <header class="pt-safe sticky top-0 z-20 border-b border-zinc-200/80 bg-white/95 backdrop-blur-sm dark:border-zinc-800 dark:bg-zinc-900/95">
        <div class="flex min-h-14 items-center gap-2 px-3 py-2">
          {headerStart ? <div class="flex shrink-0 items-center">{headerStart}</div> : null}

          <div class="relative flex min-h-11 min-w-0 flex-1 flex-col justify-center rounded-xl px-1.5 text-start">
            {headerCenterAction ? (
              <button
                type="button"
                onClick={headerCenterAction.onClick}
                aria-label={headerCenterAction.ariaLabel}
                class="absolute inset-0 cursor-pointer rounded-xl transition-colors hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 dark:hover:bg-zinc-800"
              />
            ) : null}

            <div
              class={`truncate text-lg font-semibold tracking-tight text-zinc-900 dark:text-zinc-50 ${
                headerCenterAction ? 'pointer-events-none relative' : ''
              }`}
            >
              {headerTitle}
            </div>
            {headerSubtitle ? (
              <div
                class={`truncate text-xs text-zinc-600 dark:text-zinc-400 ${
                  headerCenterAction ? 'pointer-events-none relative' : ''
                }`}
              >
                {headerSubtitle}
              </div>
            ) : null}
          </div>

          {headerEnd ? <div class="flex shrink-0 items-center gap-1">{headerEnd}</div> : null}
        </div>
      </header>

      <div
        class={`flex flex-1 flex-col ${
          footer
            ? fab
              ? 'pb-3'
              : 'pb-4'
            : fab
              ? 'pb-[calc(1rem+env(safe-area-inset-bottom,0px))]'
              : 'pb-[calc(2rem+env(safe-area-inset-bottom,0px))]'
        }`}
      >
        <main class={`flex-1 px-4 pt-4 ${fab ? 'pb-4' : ''}`}>{children}</main>

        {fab ? (
          <div class="pointer-events-none sticky bottom-[calc(1rem+env(safe-area-inset-bottom,0px))] z-30 flex shrink-0 justify-end px-4">
            <div class="pointer-events-auto">{fab}</div>
          </div>
        ) : null}
      </div>

      {footer ? (
        <footer class="px-4 pb-[calc(0.5rem+env(safe-area-inset-bottom,0px))]">{footer}</footer>
      ) : null}
    </div>
  );
}
