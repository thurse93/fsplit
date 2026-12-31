import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import {
  addExpense,
  attachErrorCollectors,
  createDeviceContext,
  createGroup,
  expectTotalExpenses,
  openGroupAndSelectIdentity,
  triggerManualSync,
  waitForHeaderStatus,
} from './helpers';

test('skips undecryptable confirmed events during sync and first open with a non-blocking warning', async ({
  browser,
  page: pageA,
}, testInfo) => {
  const errorsA = attachErrorCollectors(pageA);

  await pageA.goto('/');
  const groupUrl = await createGroup(pageA, {
    name: 'Corrupt Event Trip',
    selfName: 'Alex',
    otherParticipants: ['Sam'],
  });
  await waitForHeaderStatus(pageA, 'Synced');

  await addExpense(pageA, { amount: '25.00', description: 'Valid Lunch' });
  await waitForHeaderStatus(pageA, 'Synced');

  // Capture the real group events endpoint and Bearer token from a manual sync.
  const syncButton = pageA.locator('header').getByRole('button', { name: /Tap to synchronize/ });
  await expect(syncButton).toBeVisible({ timeout: 10_000 });

  const [capturedReq, capturedRes] = await Promise.all([
    pageA.waitForRequest(
      (req) =>
        req.url().includes('/api/v1/groups/') &&
        req.url().includes('/events') &&
        req.method() === 'GET',
    ),
    pageA.waitForResponse(
      (res) =>
        res.url().includes('/api/v1/groups/') &&
        res.url().includes('/events') &&
        res.request().method() === 'GET',
    ),
    syncButton.click(),
  ]);
  expect(capturedRes.status()).toBe(200);
  await waitForHeaderStatus(pageA, 'Synced');

  const authHeader = capturedReq.headers()['authorization'];
  expect(authHeader).toBeTruthy();

  const eventsUrl = new URL(capturedReq.url());
  eventsUrl.search = '';

  // Push a syntactically valid but undecryptable envelope to the real Zero-Knowledge-Server.
  const injectRes = await pageA.request.post(eventsUrl.toString(), {
    headers: { Authorization: authHeader! },
    data: {
      events: [
        {
          eventId: randomUUID(),
          v: 1,
          iv: 'AAAAAAAAAAAAAAAA',
          payload: 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB',
        },
      ],
    },
  });
  expect(injectRes.status()).toBe(200);

  // Syncing on Device A skips the corrupt event, advances lastSyncedSeq, and shows a warning banner.
  await triggerManualSync(pageA);

  const warningBannerA = pageA.getByRole('status').filter({
    hasText: 'Some entries could not be read',
  });
  await expect(warningBannerA).toBeVisible();
  await expect(warningBannerA).toContainText('1 corrupted entry was skipped during sync.');
  await expect(pageA.getByText('Valid Lunch')).toBeVisible();
  await expectTotalExpenses(pageA, '$25.00');

  // Warning is non-blocking and dismissible.
  await warningBannerA.getByRole('button', { name: 'Dismiss warning' }).click();
  await expect(warningBannerA).toHaveCount(0);

  // Group remains fully editable and syncs further events cleanly.
  await addExpense(pageA, { amount: '5.00', description: 'Valid Coffee' });
  await waitForHeaderStatus(pageA, 'Synced');
  await expectTotalExpenses(pageA, '$30.00');

  // Reloading Device A opens cleanly without endless loading or re-triggering the skipped event.
  await pageA.reload();
  await expect(pageA.getByRole('heading', { name: 'Corrupt Event Trip' })).toBeVisible();
  await waitForHeaderStatus(pageA, 'Synced');
  await expect(pageA.getByText('Valid Lunch')).toBeVisible();
  await expect(pageA.getByText('Valid Coffee')).toBeVisible();
  await expectTotalExpenses(pageA, '$30.00');
  await expect(warningBannerA).toHaveCount(0);

  // Device B opens the same link for the first time: skips the corrupt event and remains usable.
  const contextB = await createDeviceContext(browser, testInfo);
  try {
    const pageB = await contextB.newPage();
    const errorsB = attachErrorCollectors(pageB);

    await openGroupAndSelectIdentity(pageB, groupUrl, 'Sam');

    const warningBannerB = pageB.getByRole('status').filter({
      hasText: 'Some entries could not be read',
    });
    await expect(warningBannerB).toBeVisible();
    await expect(pageB.getByText('Valid Lunch')).toBeVisible();
    await expect(pageB.getByText('Valid Coffee')).toBeVisible();
    await expectTotalExpenses(pageB, '$30.00');

    // Reloading Device B also opens cleanly without endless loading.
    await pageB.reload();
    await expect(pageB.getByRole('heading', { name: 'Corrupt Event Trip' })).toBeVisible();
    await waitForHeaderStatus(pageB, 'Synced');
    await expect(pageB.getByText('Valid Lunch')).toBeVisible();
    await expect(pageB.getByText('Valid Coffee')).toBeVisible();
    await expectTotalExpenses(pageB, '$30.00');

    errorsB.expectNoErrors();
  } finally {
    await contextB.close();
  }

  errorsA.expectNoErrors();
});

test('shows corrupted status screen instead of endless loading when group.init cannot be decrypted on first open', async ({
  browser,
  page: pageA,
}, testInfo) => {
  const errorsA = attachErrorCollectors(pageA);

  await pageA.goto('/');
  const groupUrl = await createGroup(pageA, {
    name: 'Broken Init Trip',
    selfName: 'Alex',
    otherParticipants: ['Sam'],
  });
  await waitForHeaderStatus(pageA, 'Synced');

  // Ensure Playwright intercepts the first events request instead of the PWA worker.
  const contextB = await createDeviceContext(browser, testInfo, { serviceWorkers: 'block' });
  try {
    const pageB = await contextB.newPage();
    const errorsB = attachErrorCollectors(pageB);

    // Tamper with seq 1 (group.init) on first open.
    await pageB.route('**/api/v1/groups/*/events*', async (route) => {
      if (route.request().method() !== 'GET') {
        await route.continue();
        return;
      }
      const response = await route.fetch();
      const body = (await response.json()) as {
        events: Array<{ seq: number; payload: string }>;
        lastSeq: number;
        hasMore: boolean;
      };
      const mutated = {
        ...body,
        events: body.events.map((ev) =>
          ev.seq === 1 ? { ...ev, payload: 'EEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE' } : ev,
        ),
      };
      await route.fulfill({
        status: response.status(),
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify(mutated),
      });
    });

    await pageB.goto(groupUrl);
    await expect(pageB.getByRole('heading', { name: 'Unable to decrypt group' })).toBeVisible();
    await expect(pageB.getByRole('button', { name: 'Try again' })).toBeVisible();

    await pageB.locator('main').getByRole('button', { name: 'Back to overview' }).click();
    await expect(pageB.getByRole('heading', { name: 'No groups yet' })).toBeVisible();

    errorsB.expectNoErrors();
  } finally {
    await contextB.close();
  }

  errorsA.expectNoErrors();
});
