import { expect, test } from '@playwright/test';
import {
  addExpense,
  attachErrorCollectors,
  createDeviceContext,
  createGroup,
  openGroupAndSelectIdentity,
  rewindGroupHistoryInSqlite,
  triggerManualSync,
  waitForHeaderStatus,
} from './helpers';

test('rebuilds two clients from changed server history and discards only the stale outbox', async ({
  browser,
  page: pageA,
}, testInfo) => {
  const errorsA = attachErrorCollectors(pageA);

  await pageA.goto('/');
  const groupUrl = await createGroup(pageA, {
    name: 'Restore Recovery',
    selfName: 'Alex',
    otherParticipants: ['Sam'],
  });
  await waitForHeaderStatus(pageA, 'Synced');

  const contextB = await createDeviceContext(browser, testInfo);
  try {
    const pageB = await contextB.newPage();
    const errorsB = attachErrorCollectors(pageB);

    await openGroupAndSelectIdentity(pageB, groupUrl, 'Sam');
    await waitForHeaderStatus(pageB, 'Synced');

    await addExpense(pageA, { amount: '10.00', description: 'Lost confirmed expense A' });
    await waitForHeaderStatus(pageA, 'Synced');
    await triggerManualSync(pageB);

    await addExpense(pageA, { amount: '20.00', description: 'Lost confirmed expense B' });
    await waitForHeaderStatus(pageA, 'Synced');

    await contextB.setOffline(true);
    await addExpense(pageB, { amount: '7.00', description: 'Discarded offline expense' });
    await waitForHeaderStatus(pageB, /1 pending/);

    // Keep seq 1..3 as a consistent older server history; this is a fixture rewind,
    // not a test of replacing a SQLite database file or restoring a PostgreSQL backup.
    rewindGroupHistoryInSqlite(groupUrl, 3);

    await triggerManualSync(pageA);
    const noticeA = pageA.getByRole('status').filter({ hasText: 'Server history changed' });
    await expect(noticeA).toContainText('Previously confirmed events may be missing.');
    await expect(pageA.getByText('Lost confirmed expense A')).toHaveCount(0);
    await expect(pageA.getByText('Lost confirmed expense B')).toHaveCount(0);
    await expect(pageA.getByText('Total expenses', { exact: true }).locator('..')).toContainText(
      '$0.00',
    );

    await contextB.setOffline(false);
    await waitForHeaderStatus(pageB, 'Synced');
    const noticeB = pageB.getByRole('status').filter({ hasText: 'Server history changed' });
    await expect(noticeB).toContainText('1 unsynced local changes were discarded');
    await expect(pageB.getByText('Lost confirmed expense A')).toHaveCount(0);
    await expect(pageB.getByText('Lost confirmed expense B')).toHaveCount(0);
    await expect(pageB.getByText('Discarded offline expense')).toHaveCount(0);
    await expect(pageB.getByText('Total expenses', { exact: true }).locator('..')).toContainText(
      '$0.00',
    );

    errorsB.expectNoPageErrors();
  } finally {
    await contextB.close();
  }

  errorsA.expectNoPageErrors();
});

test('discards an open draft when another tab rebuilds its history', async ({ page }) => {
  const errors = attachErrorCollectors(page);
  await page.goto('/');
  const groupUrl = await createGroup(page, {
    name: 'Stale draft',
    selfName: 'Alex',
    otherParticipants: ['Sam'],
  });
  await waitForHeaderStatus(page, 'Synced');
  await addExpense(page, { amount: '10.00', description: 'Restored away' });
  await waitForHeaderStatus(page, 'Synced');

  const otherTab = await page.context().newPage();
  try {
    await otherTab.goto(groupUrl);
    await waitForHeaderStatus(otherTab, 'Synced');

    await page.bringToFront();
    await page.getByRole('button', { name: 'Add expense' }).click();
    const draft = page.getByRole('dialog', { name: 'Add expense' });
    await draft.getByLabel('Amount').fill('7.00');
    await draft.getByLabel('Description').fill('Old draft');

    rewindGroupHistoryInSqlite(groupUrl, 3);
    await otherTab.bringToFront();
    await triggerManualSync(otherTab);
    await page.bringToFront();
    await expect(draft).toBeHidden();
    await expect(page.getByRole('alert')).toContainText('Your unsaved edit was not saved');
    await expect(page.getByText('Old draft')).toHaveCount(0);

    await addExpense(page, { amount: '8.00', description: 'Fresh expense' });
    await waitForHeaderStatus(page, 'Synced');
    await triggerManualSync(otherTab);
    await expect(otherTab.getByText('Fresh expense')).toBeVisible();
    await expect(otherTab.getByText('Old draft')).toHaveCount(0);
  } finally {
    await otherTab.close();
  }
  errors.expectNoPageErrors();
});
