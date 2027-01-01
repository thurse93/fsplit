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
