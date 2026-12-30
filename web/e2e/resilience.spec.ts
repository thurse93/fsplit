import { expect, test, type Route } from '@playwright/test';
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

const EVENTS_ROUTE_RE = /\/api\/v1\/groups\/[^/]+\/events(?:\?|$)/;

// Block the Service Worker in this spec so page.route() reliably intercepts
// fetch() calls across both Chromium and WebKit.
test.use({ serviceWorkers: 'block' });

test('recovers from aborted pull/append', async ({ browser, page: pageA }, testInfo) => {
  const errorsA = attachErrorCollectors(pageA);

  await pageA.goto('/');
  const groupUrl = await createGroup(pageA, {
    name: 'Resilience Trip',
    selfName: 'Alex',
    otherParticipants: ['Sam'],
  });
  await waitForHeaderStatus(pageA, 'Synced');

  const contextB = await createDeviceContext(browser, testInfo);
  try {
    const pageB = await contextB.newPage();
    const errorsB = attachErrorCollectors(pageB);

    await openGroupAndSelectIdentity(pageB, groupUrl, 'Sam');
    await expect(pageB.getByRole('heading', { name: 'Resilience Trip' })).toBeVisible();

    // Device B records a remote expense and syncs it to the server.
    await addExpense(pageB, { amount: '30.00', description: 'Remote Breakfast' });
    await waitForHeaderStatus(pageB, 'Synced');

    // Phase 1: Abort a pull (GET /events) mid-flight on Device A and recover on retry.
    let abortedPullCount = 0;
    const abortPullHandler = async (route: Route) => {
      if (route.request().method() === 'GET' && abortedPullCount === 0) {
        abortedPullCount += 1;
        await route.abort('failed');
        return;
      }
      await route.continue();
    };

    await pageA.route(EVENTS_ROUTE_RE, abortPullHandler);
    try {
      const syncButtonA = pageA.locator('header').getByRole('button', {
        name: /Tap to synchronize/,
      });
      await expect(syncButtonA).toBeVisible();
      await syncButtonA.click();

      await expect.poll(() => abortedPullCount).toBe(1);
      await waitForHeaderStatus(pageA, /Offline/);
      await expect(pageA.getByText('Remote Breakfast')).toHaveCount(0);
    } finally {
      await pageA.unroute(EVENTS_ROUTE_RE, abortPullHandler);
    }

    await triggerManualSync(pageA);
    await expect(pageA.getByText('Remote Breakfast')).toBeVisible();
    await expectTotalExpenses(pageA, '$30.00');

    // Phase 2: Abort an append (POST /events) before it reaches the server -> outbox retains it.
    let abortedAppendCount = 0;
    const abortAppendHandler = async (route: Route) => {
      if (route.request().method() === 'POST' && abortedAppendCount === 0) {
        abortedAppendCount += 1;
        await route.abort('failed');
        return;
      }
      await route.continue();
    };

    await pageA.route(EVENTS_ROUTE_RE, abortAppendHandler);
    try {
      await addExpense(pageA, { amount: '18.50', description: 'Recovered Coffee' });
      await expect.poll(() => abortedAppendCount).toBe(1);
      await waitForHeaderStatus(pageA, /1 pending/);
    } finally {
      await pageA.unroute(EVENTS_ROUTE_RE, abortAppendHandler);
    }

    await triggerManualSync(pageA);
    await expect(pageA.getByText('Recovered Coffee')).toHaveCount(1);
    await expectTotalExpenses(pageA, '$48.50');

    // Phase 3: Drop the response after the server persisted POST /events -> idempotent recovery.
    let droppedAppendResponseCount = 0;
    const dropAppendResponseHandler = async (route: Route) => {
      if (route.request().method() === 'POST' && droppedAppendResponseCount === 0) {
        droppedAppendResponseCount += 1;
        const serverResponse = await route.fetch();
        expect(serverResponse.status()).toBe(200);
        await route.abort('failed');
        return;
      }
      await route.continue();
    };

    await pageA.route(EVENTS_ROUTE_RE, dropAppendResponseHandler);
    try {
      await addExpense(pageA, { amount: '11.50', description: 'Idempotent Snack' });
      await expect.poll(() => droppedAppendResponseCount).toBe(1);
      await waitForHeaderStatus(pageA, /1 pending/);
    } finally {
      await pageA.unroute(EVENTS_ROUTE_RE, dropAppendResponseHandler);
    }

    await triggerManualSync(pageA);

    // Confirm reload on Device A and pull on Device B converge with zero duplicates.
    await pageA.reload();
    await expect(pageA.getByRole('heading', { name: 'Resilience Trip' })).toBeVisible();
    await waitForHeaderStatus(pageA, 'Synced');
    await expect(pageA.getByText('Remote Breakfast')).toHaveCount(1);
    await expect(pageA.getByText('Recovered Coffee')).toHaveCount(1);
    await expect(pageA.getByText('Idempotent Snack')).toHaveCount(1);
    await expectTotalExpenses(pageA, '$60.00');

    await triggerManualSync(pageB);
    await expect(pageB.getByText('Remote Breakfast')).toHaveCount(1);
    await expect(pageB.getByText('Recovered Coffee')).toHaveCount(1);
    await expect(pageB.getByText('Idempotent Snack')).toHaveCount(1);
    await expectTotalExpenses(pageB, '$60.00');

    errorsB.expectNoErrors();
  } finally {
    await contextB.close();
  }

  errorsA.expectNoPageErrors();
});
