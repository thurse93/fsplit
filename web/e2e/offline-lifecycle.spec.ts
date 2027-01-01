import { expect, test } from '@playwright/test';
import {
  addExpense,
  attachErrorCollectors,
  createDeviceContext,
  createGroup,
  expireGroupInSqlite,
  waitForControllingServiceWorker,
  waitForHeaderStatus,
} from './helpers';

test.describe(() => {
  test.use({ serviceWorkers: 'allow' });

  test('handles offline group creation (local_pending), share warning, and not_found recovery', async ({
    browser,
    context: contextA,
    page: pageA,
  }, testInfo) => {
    const errorsA = attachErrorCollectors(pageA);

    await pageA.goto('/');
    await waitForControllingServiceWorker(pageA);

    // Create a group and an expense completely offline.
    await contextA.setOffline(true);
    const groupUrl = await createGroup(pageA, {
      name: 'Offline Created Group',
      selfName: 'Alex',
      otherParticipants: ['Sam'],
    });
    await waitForHeaderStatus(pageA, /Local only/);

    await addExpense(pageA, { amount: '12.00', description: 'Offline Coffee' });

    // Open Share dialog while still local_pending and verify warning + offline retry feedback.
    await pageA.getByRole('button', { name: 'Share group' }).click();
    const shareDialog = pageA.getByRole('dialog', { name: 'Share group' });
    await expect(shareDialog).toBeVisible();
    await expect(shareDialog.getByRole('alert')).toContainText('Not synced yet');
    await expect(shareDialog.getByLabel('Group link')).toHaveValue(groupUrl);
    await expect(
      shareDialog.getByRole('img', { name: 'QR code for group Offline Created Group' }),
    ).toBeVisible();

    await shareDialog.getByRole('button', { name: 'Sync now' }).click();
    await expect(shareDialog.getByText(/Still unable to reach the server/)).toBeVisible();

    // Device B opens the link before Device A has ever synced -> must see not_found screen.
    const contextB = await createDeviceContext(browser, testInfo);
    try {
      const pageB = await contextB.newPage();
      const errorsB = attachErrorCollectors(pageB);

      await pageB.goto(groupUrl);
      await expect(pageB.getByRole('heading', { name: 'Group not found' })).toBeVisible();
      await expect(
        pageB.getByText('The person who created the group has not synced online yet.'),
      ).toBeVisible();

      // Device A reconnects; Share dialog should clear the warning and show the synced notice.
      await contextA.setOffline(false);
      await expect(
        shareDialog.getByText('Group synchronized. The link is now active for others.'),
      ).toBeVisible({ timeout: 10_000 });
      await expect(shareDialog.getByRole('alert')).toHaveCount(0);

      await shareDialog.getByRole('button', { name: 'Close' }).click();
      await expect(shareDialog).toBeHidden();
      await waitForHeaderStatus(pageA, 'Synced');

      // Device B clicks "Try again" and now receives the group including the offline expense.
      await pageB.getByRole('button', { name: 'Try again' }).click();
      const identityDialog = pageB.getByRole('dialog', { name: 'Who are you?' });
      await expect(identityDialog).toBeVisible();
      await identityDialog.getByRole('button', { name: 'Sam' }).click();
      await expect(identityDialog).toBeHidden();

      await expect(pageB.getByRole('heading', { name: 'Offline Created Group' })).toBeVisible();
      await expect(pageB.getByText('Offline Coffee')).toBeVisible();

      errorsB.expectNoPageErrors();
    } finally {
      await contextB.close();
    }

    errorsA.expectNoPageErrors();
  });
});

test('transitions expired groups to read-only, prevents zombie recreation, and allows local removal', async ({
  browser,
  context: contextA,
  page: pageA,
}, testInfo) => {
  const errorsA = attachErrorCollectors(pageA);

  await pageA.goto('/');
  const groupUrl = await createGroup(pageA, {
    name: 'Expiring Weekend',
    selfName: 'Alex',
    otherParticipants: ['Sam'],
  });
  await waitForHeaderStatus(pageA, 'Synced');

  await addExpense(pageA, { amount: '120.00', description: 'Cabin Rental' });
  await waitForHeaderStatus(pageA, 'Synced');

  // Queue an unsynced local edit offline so we also prove expired groups cannot be resurrected.
  await contextA.setOffline(true);
  await addExpense(pageA, { amount: '9.50', description: 'Late Offline Snack' });
  await waitForHeaderStatus(pageA, /1 pending/);

  // Expire the group in the real temporary SQLite DB, then reconnect Device A.
  expireGroupInSqlite(groupUrl);
  await contextA.setOffline(false);

  await waitForHeaderStatus(pageA, 'Read-only');
  await expect(pageA.getByText('Group is read-only', { exact: true })).toBeVisible();
  await expect(
    pageA.getByText(
      'This group no longer exists on the server. Local entries remain available to view.',
    ),
  ).toBeVisible();

  // Editing actions and FAB must be hidden; entries open read-only.
  await expect(pageA.getByRole('button', { name: 'Add expense' })).toHaveCount(0);

  await pageA.getByRole('button', { name: /Cabin Rental/ }).click();
  const expenseDetails = pageA.getByRole('dialog', { name: 'Expense details' });
  await expect(expenseDetails).toBeVisible();
  await expect(
    expenseDetails.getByText('This group is read-only. Entries can no longer be edited.'),
  ).toBeVisible();
  await expect(expenseDetails.getByRole('button', { name: 'Save' })).toHaveCount(0);
  await expect(expenseDetails.getByRole('button', { name: 'Delete expense' })).toHaveCount(0);
  await expenseDetails.getByRole('button', { name: 'Close' }).last().click();
  await expect(expenseDetails).toBeHidden();

  // Balances tab must hide settle actions.
  await pageA.getByRole('tab', { name: 'Balances' }).click();
  await expect(pageA.getByRole('button', { name: 'Settle' })).toHaveCount(0);
  await expect(pageA.getByRole('button', { name: 'Record custom settlement' })).toHaveCount(0);

  // Share dialog must show expired notice and omit QR code.
  await pageA.getByRole('button', { name: 'Share group' }).click();
  const shareDialog = pageA.getByRole('dialog', { name: 'Share group' });
  await expect(shareDialog).toBeVisible();
  await expect(shareDialog.getByText('Group is read-only', { exact: true })).toBeVisible();
  await expect(shareDialog.getByRole('img')).toHaveCount(0);
  await shareDialog.getByRole('button', { name: 'Close' }).click();
  await expect(shareDialog).toBeHidden();

  // Verify on a fresh device that Device A's pending outbox did NOT recreate a zombie group.
  const contextB = await createDeviceContext(browser, testInfo);
  try {
    const pageB = await contextB.newPage();
    await pageB.goto(groupUrl);
    await expect(pageB.getByRole('heading', { name: 'Group not found' })).toBeVisible();
  } finally {
    await contextB.close();
  }

  // Reloading an expired group must stay read-only locally and issue zero group API requests.
  const postExpireGroupRequests: string[] = [];
  pageA.on('request', (req) => {
    if (req.url().includes('/api/v1/groups/')) {
      postExpireGroupRequests.push(`${req.method()} ${req.url()}`);
    }
  });

  await pageA.reload();
  await expect(pageA.getByRole('heading', { name: 'Expiring Weekend' })).toBeVisible();
  await waitForHeaderStatus(pageA, 'Read-only');
  await expect(pageA.getByText('Cabin Rental')).toBeVisible();
  expect(postExpireGroupRequests).toEqual([]);

  // Group settings must lock name/participants while still allowing local removal.
  await pageA.getByRole('button', { name: 'Open group settings' }).click();
  const settingsDialog = pageA.getByRole('dialog', { name: 'Group settings' });
  await expect(settingsDialog).toBeVisible();
  await expect(settingsDialog.getByLabel('Group name')).not.toBeEditable();
  await expect(settingsDialog.getByLabel('You are')).toHaveCount(0);
  await expect(settingsDialog.getByLabel('Add participant')).toHaveCount(0);

  await settingsDialog.getByRole('button', { name: 'Remove group from this device' }).click();
  const confirmDialog = pageA.getByRole('alertdialog', {
    name: 'Remove group from this device?',
  });
  await expect(confirmDialog).toBeVisible();
  await expect(confirmDialog).toContainText('is read-only');
  await confirmDialog.getByRole('button', { name: 'Remove group' }).click();

  await expect(pageA.getByRole('heading', { name: 'No groups yet' })).toBeVisible();
  errorsA.expectNoPageErrors();
});
