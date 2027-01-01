import { hkdfSync } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  expect,
  type Browser,
  type BrowserContext,
  type Page,
  type TestInfo,
} from '@playwright/test';

const GROUP_SECRET_RE = /^[A-Za-z0-9_-]{43}$/;
const GROUP_ID_INFO = Buffer.from('fsplit:v1:group-id', 'utf8');
const HKDF_ZERO_SALT = Buffer.alloc(32);

export interface ErrorCollectors {
  readonly consoleErrors: string[];
  readonly pageErrors: string[];
  expectNoErrors(): void;
  expectNoPageErrors(): void;
}

export function attachErrorCollectors(page: Page): ErrorCollectors {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });
  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });

  return {
    consoleErrors,
    pageErrors,
    expectNoErrors() {
      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    },
    expectNoPageErrors() {
      expect(pageErrors).toEqual([]);
    },
  };
}

/**
 * Opens an isolated browser context (separate IndexedDB, Cache Storage, and Service Worker)
 * inheriting the active project's mobile viewport and locale settings.
 */
export async function createDeviceContext(
  browser: Browser,
  testInfo: TestInfo,
  options: { readonly serviceWorkers?: 'allow' | 'block' } = {},
): Promise<BrowserContext> {
  const {
    baseURL,
    locale,
    timezoneId,
    viewport,
    isMobile,
    hasTouch,
    deviceScaleFactor,
    userAgent,
  } = testInfo.project.use;

  return browser.newContext({
    baseURL,
    locale: locale ?? 'en-US',
    timezoneId: timezoneId ?? 'UTC',
    viewport,
    isMobile,
    hasTouch,
    deviceScaleFactor,
    userAgent,
    serviceWorkers: options.serviceWorkers ?? 'block',
  });
}

export async function waitForControllingServiceWorker(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await expect
    .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)))
    .toBe(true);
}

export async function waitForHeaderStatus(
  page: Page,
  status: string | RegExp,
  timeout = 10_000,
): Promise<void> {
  await expect(
    page.locator('header').getByText(status, { exact: typeof status === 'string' }),
  ).toBeVisible({ timeout });
}

/**
 * Triggers a manual sync from the group header and waits for the pull request
 * and subsequent UI reload to settle in the `Synced` state.
 */
export async function triggerManualSync(page: Page): Promise<void> {
  const syncButton = page.locator('header').getByRole('button', { name: /Tap to synchronize/ });
  await expect(syncButton).toBeVisible({ timeout: 10_000 });

  const pullResponse = page.waitForResponse(
    (res) =>
      res.url().includes('/api/v1/groups/') &&
      res.url().includes('/events') &&
      res.request().method() === 'GET',
  );
  await syncButton.click();
  await pullResponse;
  await waitForHeaderStatus(page, 'Synced');
}

export interface CreateGroupOptions {
  readonly name: string;
  readonly selfName: string;
  readonly otherParticipants: readonly string[];
}

export async function createGroup(page: Page, options: CreateGroupOptions): Promise<string> {
  const emptyCreateButton = page.getByRole('button', { name: 'Create new group' });
  const fabButton = page.getByRole('button', { name: 'New group' });
  await expect(emptyCreateButton.or(fabButton)).toBeVisible();

  if (await emptyCreateButton.isVisible()) {
    await emptyCreateButton.click();
  } else {
    await fabButton.click();
  }

  const dialog = page.getByRole('dialog', { name: 'New group' });
  await expect(dialog).toBeVisible();

  await dialog.getByLabel('Group name').fill(options.name);
  await dialog.getByLabel('Your name').fill(options.selfName);

  const participantInput = dialog.getByLabel('Other participants');
  const addButton = dialog.getByRole('button', { name: 'Add participant' });
  for (const participant of options.otherParticipants) {
    await participantInput.fill(participant);
    await addButton.click();
  }

  await dialog.getByRole('button', { name: 'Create' }).click();
  await expect(page).toHaveURL(/#v1\./);
  await expect(page.getByRole('heading', { name: options.name })).toBeVisible();
  return page.url();
}

export interface AddExpenseOptions {
  readonly amount: string;
  readonly description: string;
  readonly sharesByName?: Readonly<Record<string, string>>;
  readonly exactByName?: Readonly<Record<string, string>>;
}

export async function addExpense(page: Page, options: AddExpenseOptions): Promise<void> {
  await page.getByRole('button', { name: 'Add expense' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add expense' });
  await expect(dialog).toBeVisible();

  await dialog.getByLabel('Amount').fill(options.amount);
  await dialog.getByLabel('Description').fill(options.description);

  if (options.sharesByName) {
    await dialog.locator('[aria-label="Split mode"]').getByText('Shares', { exact: true }).click();
    for (const [name, shares] of Object.entries(options.sharesByName)) {
      await dialog.getByRole('textbox', { name: `Shares for ${name}`, exact: true }).fill(shares);
    }
  }

  if (options.exactByName) {
    await dialog.locator('[aria-label="Split mode"]').getByText('Exact', { exact: true }).click();
    for (const [name, exactAmount] of Object.entries(options.exactByName)) {
      await dialog
        .getByRole('textbox', { name: `Exact amount for ${name}`, exact: true })
        .fill(exactAmount);
    }
  }

  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText(options.description)).toBeVisible();
}

export async function openGroupAndSelectIdentity(
  page: Page,
  groupUrl: string,
  participantName: string,
): Promise<void> {
  await page.goto(groupUrl);
  const identityDialog = page.getByRole('dialog', { name: 'Who are you?' });
  await expect(identityDialog).toBeVisible();
  await identityDialog.getByRole('button', { name: participantName }).click();
  await expect(identityDialog).toBeHidden();
}

export async function expectTotalExpenses(
  page: Page,
  expectedText: string | RegExp,
): Promise<void> {
  const totalBar = page.getByText('Total expenses', { exact: true }).locator('..');
  await expect(totalBar).toContainText(expectedText);
}

/**
 * Derives the API `groupId` from a `#v1.<secret>` URL following docs/protocol.md §2.2
 * (HKDF-SHA-256 with a 32-byte zero salt and 16-byte Base64URL output).
 */
export function deriveGroupIdFromUrl(groupUrl: string): string {
  const hash = new URL(groupUrl).hash;
  if (!hash.startsWith('#v1.')) {
    throw new Error(`Expected #v1.<secret> fragment in group URL, got: ${groupUrl}`);
  }

  const secret = hash.slice('#v1.'.length);
  if (!GROUP_SECRET_RE.test(secret)) {
    throw new Error(
      `Expected 43-character Base64URL secret in group URL, got length ${secret.length}.`,
    );
  }

  const ikm = Buffer.from(secret, 'base64url');
  const derived = hkdfSync('sha256', ikm, HKDF_ZERO_SALT, GROUP_ID_INFO, 16);
  const groupId = Buffer.from(derived).toString('base64url');
  if (groupId.length !== 22) {
    throw new Error(`Expected 22-character groupId, got length ${groupId.length}.`);
  }
  return groupId;
}

/**
 * Expires a synced group directly in the temporary E2E SQLite database so tests exercise
 * the real Go backend TTL check (404 + zombie-group protection) without waiting for
 * FSPLIT_GROUP_TTL_DAYS. Requires Node.js with built-in `node:sqlite` support.
 *
 * Sets `last_activity_at = 1` (1970-01-01T00:00:01Z), which exceeds any positive TTL.
 */
export function expireGroupInSqlite(groupUrl: string): void {
  setGroupLastActivityInSqlite(groupUrl, 1);
}

export function setGroupLastActivityInSqlite(groupUrl: string, lastActivityAt: number): void {
  const sqlitePath = process.env.FSPLIT_E2E_SQLITE_PATH;
  if (!sqlitePath) {
    throw new Error('FSPLIT_E2E_SQLITE_PATH is not set; run tests via Playwright config.');
  }

  const groupId = deriveGroupIdFromUrl(groupUrl);
  const db = new DatabaseSync(sqlitePath);
  try {
    // Match the Go server's WAL busy timeout so parallel workers do not hit SQLITE_BUSY.
    db.exec('PRAGMA busy_timeout = 5000;');
    const stmt = db.prepare('UPDATE groups SET last_activity_at = ? WHERE group_id = ?');
    const result = stmt.run(lastActivityAt, groupId);
    if (Number(result.changes) !== 1) {
      throw new Error(
        `Expected to update 1 group row for groupId "${groupId}", updated ${String(result.changes)}.`,
      );
    }
  } finally {
    db.close();
  }
}

/**
 * Rewinds one E2E group's event history atomically to emulate a consistent older database
 * snapshot. This does not replace the open SQLite file or test the operational restore process.
 */
export function rewindGroupHistoryInSqlite(groupUrl: string, lastSeq: number): void {
  if (!Number.isSafeInteger(lastSeq) || lastSeq < 0) {
    throw new Error(`Expected lastSeq to be a non-negative safe integer, got ${lastSeq}.`);
  }

  const sqlitePath = process.env.FSPLIT_E2E_SQLITE_PATH;
  if (!sqlitePath) {
    throw new Error('FSPLIT_E2E_SQLITE_PATH is not set; run tests via Playwright config.');
  }

  const groupId = deriveGroupIdFromUrl(groupUrl);
  const db = new DatabaseSync(sqlitePath);
  try {
    db.exec('PRAGMA busy_timeout = 5000;');
    db.exec('BEGIN IMMEDIATE;');

    try {
      const current = db.prepare('SELECT last_seq FROM groups WHERE group_id = ?').get(groupId);
      if (!current) {
        throw new Error(`Expected group "${groupId}" to exist in the E2E SQLite database.`);
      }
      if (lastSeq > Number(current.last_seq)) {
        throw new Error(
          `Cannot rewind group "${groupId}" to seq ${lastSeq}; current last_seq is ${String(current.last_seq)}.`,
        );
      }

      db.prepare('DELETE FROM events WHERE group_id = ? AND seq > ?').run(groupId, lastSeq);
      const result = db
        .prepare('UPDATE groups SET last_seq = ?, last_activity_at = ? WHERE group_id = ?')
        .run(lastSeq, Math.floor(Date.now() / 1000), groupId);
      if (Number(result.changes) !== 1) {
        throw new Error(
          `Expected to update 1 group row for groupId "${groupId}", updated ${String(result.changes)}.`,
        );
      }

      db.exec('COMMIT;');
    } catch (error) {
      db.exec('ROLLBACK;');
      throw error;
    }
  } finally {
    db.close();
  }
}
