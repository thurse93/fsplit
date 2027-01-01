import { expect, test, type BrowserContext } from '@playwright/test';
import {
  addExpense,
  attachErrorCollectors,
  createDeviceContext,
  createGroup,
  expireGroupInSqlite,
  openGroupAndSelectIdentity,
  setGroupLastActivityInSqlite,
  waitForControllingServiceWorker,
  waitForHeaderStatus,
} from './helpers';

const BANNER_TITLE = 'Do you still need this group?';
const INACTIVITY_ONLY = /^It will soon be removed from the server due to inactivity/;
const EVENT_LIMIT_ONLY = /^It is almost full and will soon become read-only/;
const BOTH = /^It is almost full and will soon be removed/;

test('warns about approaching lifecycle limits until the group expires', async ({
  browser,
  page: pageA,
}, testInfo) => {
  const contexts: BrowserContext[] = [];
  let metaReachable = true;

  // The server runs with a 365 day TTL; a 5 event limit is only advertised to the client.
  const newDevice = async (serviceWorkers: 'allow' | 'block' = 'block') => {
    const context = await createDeviceContext(browser, testInfo, { serviceWorkers });
    contexts.push(context);
    await context.route('**/api/v1/meta', (route) =>
      metaReachable
        ? route.fulfill({
            json: {
              protocolVersion: 1,
              announcement: null,
              limits: { groupTtlDays: 365, groupMaxEvents: 5 },
            },
          })
        : route.abort(),
    );
    const page = await context.newPage();
    return { context, page, errors: attachErrorCollectors(page) };
  };
  const ageGroup = (groupUrl: string) =>
    setGroupLastActivityInSqlite(groupUrl, Math.floor(Date.now() / 1000) - 300 * 86_400);

  try {
    await pageA.goto('/');
    const groupUrl = await createGroup(pageA, {
      name: 'Lifecycle Trip',
      selfName: 'Alex',
      otherParticipants: ['Sam'],
    });

    await waitForHeaderStatus(pageA, 'Synced');
    ageGroup(groupUrl);

    const b = await newDevice('block');
    await openGroupAndSelectIdentity(b.page, groupUrl, 'Sam');
    await waitForHeaderStatus(b.page, 'Synced');
    await expect(b.page.getByText(BANNER_TITLE)).toBeVisible();
    await expect(b.page.getByText(INACTIVITY_ONLY)).toBeVisible();

    // A synced write resets inactivity and leaves only the event limit (4 of 5 used).
    await addExpense(b.page, { amount: '10.00', description: 'Keep Alive' });
    await waitForHeaderStatus(b.page, 'Synced');
    await expect(b.page.getByText(EVENT_LIMIT_ONLY)).toBeVisible();

    ageGroup(groupUrl);
    const c = await newDevice('allow');
    await openGroupAndSelectIdentity(c.page, groupUrl, 'Sam');
    await waitForHeaderStatus(c.page, 'Synced');
    await expect(c.page.getByText(BOTH)).toBeVisible();

    // The last observation survives an offline restart. This comes last because WebKit
    // cannot reliably mock requests once the service worker controls a reloaded page.
    await waitForControllingServiceWorker(c.page);
    metaReachable = false;
    await c.context.setOffline(true);
    await c.page.reload();
    await expect(c.page.getByText(BOTH)).toBeVisible();
    await c.page.getByRole('button', { name: 'Back to group overview' }).click();
    await expect(c.page.getByRole('img', { name: 'Needs your attention' })).toBeVisible();
    await c.page.getByRole('button', { name: /Lifecycle Trip/ }).click();

    expireGroupInSqlite(groupUrl);
    await c.context.setOffline(false);
    await c.page.reload();
    await expect(c.page.getByText('Group is read-only', { exact: true })).toBeVisible();
    await expect(c.page.getByText(BANNER_TITLE)).toHaveCount(0);
    await c.page.getByRole('button', { name: 'Back to group overview' }).click();
    await expect(c.page.getByText('Expired · Read-only')).toBeVisible();
    await expect(c.page.getByRole('img', { name: 'Needs your attention' })).toHaveCount(0);

    b.errors.expectNoPageErrors();
    c.errors.expectNoPageErrors();
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});

test('shows unconfirmed local changes at the event limit until synchronization succeeds', async ({
  browser,
}, testInfo) => {
  const context = await createDeviceContext(browser, testInfo, { serviceWorkers: 'block' });
  try {
    const page = await context.newPage();
    const errors = attachErrorCollectors(page);
    let limitReached = false;
    await context.route('**/api/v1/groups/*/events?*', async (route) => {
      if (route.request().method() !== 'GET') {
        await route.continue();
        return;
      }
      const response = await route.fetch();
      const body = (await response.json()) as Record<string, unknown>;
      await route.fulfill({ response, json: { ...body, limitReached } });
    });

    await page.goto('/');
    await createGroup(page, {
      name: 'Pending at limit',
      selfName: 'Alex',
      otherParticipants: ['Sam'],
    });
    await waitForHeaderStatus(page, 'Synced');
    await context.setOffline(true);
    await addExpense(page, { amount: '7.00', description: 'Unconfirmed expense' });
    await waitForHeaderStatus(page, /1 pending/);

    limitReached = true;
    await context.setOffline(false);
    await waitForHeaderStatus(page, 'Event limit · 1 unconfirmed');
    await expect(page.getByText('Unconfirmed local changes: 1.', { exact: false })).toBeVisible();
    await expect(page.getByText('Unconfirmed expense')).toBeVisible();
    await page.getByRole('button', { name: 'Back to group overview' }).click();
    await expect(page.getByText('Event limit · 1 unconfirmed')).toBeVisible();
    await expect(page.getByText('Local balances may differ from other devices.')).toBeVisible();

    limitReached = false;
    await page.getByRole('button', { name: /Pending at limit/ }).click();
    await waitForHeaderStatus(page, 'Synced');
    await expect(page.getByText('Unconfirmed expense')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add expense' })).toBeVisible();
    await expect(page.getByText('Unconfirmed local changes: 1.', { exact: false })).toHaveCount(0);

    limitReached = true;
    await page
      .locator('header')
      .getByRole('button', { name: /Tap to synchronize/ })
      .click();
    await waitForHeaderStatus(page, 'Event limit · Read-only');
    await expect(page.getByText('Unconfirmed local changes:', { exact: false })).toHaveCount(0);
    errors.expectNoPageErrors();
  } finally {
    await context.close();
  }
});
