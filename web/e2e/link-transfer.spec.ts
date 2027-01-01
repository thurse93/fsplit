import fs from 'node:fs';
import { expect, test } from '@playwright/test';
import {
  addExpense,
  attachErrorCollectors,
  createDeviceContext,
  createGroup,
  waitForControllingServiceWorker,
  waitForHeaderStatus,
} from './helpers';

interface ExportedGroupLink {
  readonly name?: string;
  readonly v: number;
  readonly secret: string;
  readonly selfParticipantId?: string;
}

interface ExportedLinksFile {
  readonly format: string;
  readonly version: number;
  readonly origin: string;
  readonly exportedAt: string;
  readonly groups: readonly ExportedGroupLink[];
}

test('exports and imports group links across devices with origin validation, selfParticipantId, and deduplication', async ({
  browser,
  page: pageA,
  baseURL,
}, testInfo) => {
  const errorsA = attachErrorCollectors(pageA);

  await pageA.goto('/');

  // Create two synced groups on Device A so both transfer together.
  await createGroup(pageA, {
    name: 'Transfer Alpha',
    selfName: 'Alex',
    otherParticipants: ['Sam'],
  });
  await waitForHeaderStatus(pageA, 'Synced');
  await addExpense(pageA, { amount: '20.00', description: 'Alpha Lunch' });
  await waitForHeaderStatus(pageA, 'Synced');

  await pageA.getByRole('button', { name: 'Back to group overview' }).click();
  await expect(pageA.getByText('Transfer Alpha')).toBeVisible();

  await createGroup(pageA, {
    name: 'Transfer Beta',
    selfName: 'Alex',
    otherParticipants: ['Jordan'],
  });
  await waitForHeaderStatus(pageA, 'Synced');

  await pageA.getByRole('button', { name: 'Back to group overview' }).click();
  await expect(pageA.getByText('Transfer Beta')).toBeVisible();

  // Export links as a .json file from App settings.
  await pageA.getByRole('button', { name: 'Open app settings' }).click();
  const settingsA = pageA.getByRole('dialog', { name: 'App settings' });
  await expect(settingsA).toBeVisible();

  const downloadPromise = pageA.waitForEvent('download');
  await settingsA.getByRole('button', { name: 'Save as file (.json)' }).click();
  const download = await downloadPromise;
  const downloadPath = await download.path();
  if (!downloadPath) {
    throw new Error('Expected downloaded export file path.');
  }

  const exportJson = fs.readFileSync(downloadPath, 'utf8');
  const parsedExport = JSON.parse(exportJson) as ExportedLinksFile;
  expect(parsedExport.format).toBe('fsplit-links');
  expect(parsedExport.version).toBe(1);
  expect(parsedExport.origin).toBe(baseURL);
  expect(parsedExport.groups).toHaveLength(2);
  for (const item of parsedExport.groups) {
    expect(typeof item.selfParticipantId).toBe('string');
    expect(item.selfParticipantId?.length).toBeGreaterThan(0);
  }

  const contextB = await createDeviceContext(browser, testInfo, { serviceWorkers: 'allow' });
  try {
    const pageB = await contextB.newPage();
    const errorsB = attachErrorCollectors(pageB);

    await pageB.goto('/');
    await waitForControllingServiceWorker(pageB);
    await pageB.getByRole('button', { name: 'Import groups from another device' }).click();
    const settingsB = pageB.getByRole('dialog', { name: 'App settings' });
    await expect(settingsB).toBeVisible();

    // Negative check: reject an export belonging to a foreign origin completely.
    const foreignOriginJson = JSON.stringify({
      ...parsedExport,
      origin: 'https://other-instance.example',
    });
    await settingsB.getByLabel('Or paste exported JSON').fill(foreignOriginJson);
    await settingsB.getByRole('button', { name: 'Import', exact: true }).click();
    await expect(settingsB.getByRole('alert')).toContainText(
      'Imports are only allowed for the same instance.',
    );

    // Positive check: import the real exported .json file.
    const fileBuffer = Buffer.from(exportJson, 'utf8');
    await settingsB.locator('input[type="file"]').setInputFiles({
      name: 'fsplit-links.json',
      mimeType: 'application/json',
      buffer: fileBuffer,
    });
    await expect(settingsB.getByRole('status')).toContainText('2 groups imported.');

    // Re-importing the same file must report duplicates without overwriting.
    await settingsB.locator('input[type="file"]').setInputFiles({
      name: 'fsplit-links.json',
      mimeType: 'application/json',
      buffer: fileBuffer,
    });
    await expect(settingsB.getByRole('status')).toContainText(
      'All 2 groups were already on this device.',
    );

    await settingsB.getByRole('button', { name: 'Close' }).click();
    await expect(settingsB).toBeHidden();

    await expect(pageB.getByText('Transfer Alpha')).toBeVisible();
    await expect(pageB.getByText('Transfer Beta')).toBeVisible();

    // Opening an imported group must skip "Who are you?" thanks to transferred selfParticipantId.
    await pageB.locator('main').getByText('Transfer Alpha', { exact: true }).click();
    await expect(pageB.getByRole('heading', { name: 'Transfer Alpha' })).toBeVisible();
    await expect(pageB.getByText('Alpha Lunch')).toBeVisible();
    await expect(pageB.getByRole('dialog', { name: 'Who are you?' })).toHaveCount(0);

    await pageB.getByRole('tab', { name: 'Balances' }).click();
    const balances = pageB.locator('section[aria-label="Balances by participant"]');
    const alexRow = balances.locator('li', { hasText: 'Alex' });
    await expect(alexRow).toContainText('You');

    errorsB.expectNoErrors();
  } finally {
    await contextB.close();
  }

  errorsA.expectNoErrors();
});

test('keeps an interrupted imported group non-editable and retries the full download', async ({
  browser,
  page: pageA,
  baseURL,
}, testInfo) => {
  await pageA.goto('/');
  const groupUrl = await createGroup(pageA, {
    name: 'Interrupted Transfer',
    selfName: 'Alex',
    otherParticipants: ['Sam'],
  });
  await waitForHeaderStatus(pageA, 'Synced');

  const contextB = await createDeviceContext(browser, testInfo, { serviceWorkers: 'block' });
  try {
    const pageB = await contextB.newPage();
    const errors = attachErrorCollectors(pageB);
    let interrupt = true;
    let notifyInterrupted: (() => void) | undefined;
    const interrupted = new Promise<void>((resolve) => {
      notifyInterrupted = resolve;
    });
    await contextB.route('**/api/v1/groups/*/events?*', async (route) => {
      if (route.request().method() !== 'GET') {
        await route.continue();
        return;
      }
      const url = new URL(route.request().url());
      if (interrupt && Number(url.searchParams.get('after')) > 0) {
        notifyInterrupted?.();
        await route.abort('failed');
        return;
      }
      url.searchParams.set('limit', '1');
      await route.continue({ url: url.toString() });
    });

    await pageB.goto('/');
    await pageB.getByRole('button', { name: 'Import groups from another device' }).click();
    const settings = pageB.getByRole('dialog', { name: 'App settings' });
    await settings.getByLabel('Or paste exported JSON').fill(
      JSON.stringify({
        format: 'fsplit-links',
        version: 1,
        origin: baseURL,
        exportedAt: new Date().toISOString(),
        groups: [{ name: 'Interrupted Transfer', v: 1, secret: new URL(groupUrl).hash.slice(4) }],
      }),
    );
    await settings.getByRole('button', { name: 'Import', exact: true }).click();
    await expect(settings.getByRole('status')).toContainText(/1 group.*imported/i);
    await interrupted;
    await settings.getByRole('button', { name: 'Close' }).click();
    await pageB.locator('main').getByText('Interrupted Transfer', { exact: true }).click();
    await expect(pageB.getByRole('heading', { name: 'No connection' })).toBeVisible();
    await expect(pageB.getByRole('button', { name: 'Add expense' })).toHaveCount(0);

    interrupt = false;
    await pageB.getByRole('button', { name: 'Try again' }).click();
    const identity = pageB.getByRole('dialog', { name: 'Who are you?' });
    await identity.getByRole('button', { name: 'Alex' }).click();
    await expect(identity).toBeHidden();
    await expect(pageB.getByRole('heading', { name: 'Interrupted Transfer' })).toBeVisible();
    await addExpense(pageB, { amount: '2.00', description: 'After retry' });
    await waitForHeaderStatus(pageB, 'Synced');
    errors.expectNoPageErrors();
  } finally {
    await contextB.close();
  }
});

test('imported pending group becomes active after creator syncs', async ({
  browser,
  page: pageA,
  baseURL,
}, testInfo) => {
  const errorsA = attachErrorCollectors(pageA);

  await pageA.goto('/');
  await expect(pageA.getByRole('button', { name: 'Open app settings' })).toBeVisible();

  // Take Device A offline so the newly created group stays local_pending and does not exist on the server yet.
  await pageA.context().setOffline(true);

  await createGroup(pageA, {
    name: 'Pending Transfer',
    selfName: 'Alex',
    otherParticipants: ['Sam'],
  });
  await expect(pageA.getByRole('heading', { name: 'Pending Transfer' })).toBeVisible();
  await addExpense(pageA, { amount: '15.00', description: 'Offline Coffee' });
  await expect(pageA.getByText('Offline Coffee')).toBeVisible();

  await pageA.getByRole('button', { name: 'Back to group overview' }).click();
  await expect(pageA.getByText('Pending Transfer')).toBeVisible();

  // Export links as a .json file while Device A is still offline.
  await pageA.getByRole('button', { name: 'Open app settings' }).click();
  const settingsA = pageA.getByRole('dialog', { name: 'App settings' });
  await expect(settingsA).toBeVisible();

  const downloadPromise = pageA.waitForEvent('download');
  await settingsA.getByRole('button', { name: 'Save as file (.json)' }).click();
  const download = await downloadPromise;
  const downloadPath = await download.path();
  if (!downloadPath) {
    throw new Error('Expected downloaded export file path.');
  }

  const exportJson = fs.readFileSync(downloadPath, 'utf8');
  const parsedExport = JSON.parse(exportJson) as ExportedLinksFile;
  expect(parsedExport.format).toBe('fsplit-links');
  expect(parsedExport.version).toBe(1);
  expect(parsedExport.origin).toBe(baseURL);
  expect(parsedExport.groups).toHaveLength(1);

  await settingsA.getByRole('button', { name: 'Close' }).click();
  await expect(settingsA).toBeHidden();

  const contextB = await createDeviceContext(browser, testInfo);
  try {
    const pageB = await contextB.newPage();
    const errorsB = attachErrorCollectors(pageB);

    await pageB.goto('/');
    await pageB.getByRole('button', { name: 'Import groups from another device' }).click();
    const settingsB = pageB.getByRole('dialog', { name: 'App settings' });
    await expect(settingsB).toBeVisible();

    // Wait for Device B's initial sync attempt to hit 404 while the group is still local_pending on Device A.
    const initialNotFoundPromise = pageB.waitForResponse(
      (response) =>
        response.request().method() === 'GET' &&
        /\/api\/v1\/groups\/[^/]+\/events(?:\?|$)/.test(response.url()) &&
        response.status() === 404,
    );

    await settingsB.locator('input[type="file"]').setInputFiles({
      name: 'fsplit-links.json',
      mimeType: 'application/json',
      buffer: Buffer.from(exportJson, 'utf8'),
    });
    await expect(settingsB.getByRole('status')).toContainText(/1 group.*imported/i);

    await settingsB.getByRole('button', { name: 'Close' }).click();
    await expect(settingsB).toBeHidden();
    await expect(pageB.getByText('Pending Transfer')).toBeVisible();

    await initialNotFoundPromise;

    // Bring Device A back online and sync the pending group to the server.
    await pageA.context().setOffline(false);
    await pageA.locator('main').getByText('Pending Transfer', { exact: true }).click();
    await waitForHeaderStatus(pageA, 'Synced');

    // Device B must still be able to sync the imported group cleanly (not stuck in expired).
    await pageB.locator('main').getByText('Pending Transfer', { exact: true }).click();
    await expect(pageB.getByRole('heading', { name: 'Pending Transfer' })).toBeVisible();
    await waitForHeaderStatus(pageB, 'Synced');
    await expect(pageB.getByText('Offline Coffee')).toBeVisible();
    await expect(pageB.getByRole('dialog', { name: 'Who are you?' })).toHaveCount(0);

    await pageB.getByRole('tab', { name: 'Balances' }).click();
    const balances = pageB.locator('section[aria-label="Balances by participant"]');
    const alexRow = balances.locator('li', { hasText: 'Alex' });
    await expect(alexRow).toContainText('You');

    errorsB.expectNoPageErrors();
  } finally {
    await contextB.close();
  }

  errorsA.expectNoPageErrors();
});
