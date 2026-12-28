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

test('resolves concurrent offline edits on the same entry deterministically (LWW)', async ({
  browser,
  context: contextA,
  page: pageA,
}, testInfo) => {
  const errorsA = attachErrorCollectors(pageA);

  await pageA.goto('/');
  const groupUrl = await createGroup(pageA, {
    name: 'Conflict LWW Trip',
    selfName: 'Alex',
    otherParticipants: ['Sam'],
  });
  await waitForHeaderStatus(pageA, 'Synced');

  await addExpense(pageA, { amount: '40.00', description: 'Shared Dinner' });
  await waitForHeaderStatus(pageA, 'Synced');

  const contextB = await createDeviceContext(browser, testInfo);
  try {
    const pageB = await contextB.newPage();
    const errorsB = attachErrorCollectors(pageB);

    await openGroupAndSelectIdentity(pageB, groupUrl, 'Sam');
    await expect(pageB.getByText('Shared Dinner')).toBeVisible();

    // Both devices go offline and edit the exact same expense differently.
    await contextA.setOffline(true);
    await contextB.setOffline(true);

    await pageA.getByRole('button', { name: /Shared Dinner/ }).click();
    const editA = pageA.getByRole('dialog', { name: 'Edit expense' });
    await expect(editA).toBeVisible();
    await editA.getByLabel('Amount').fill('50.00');
    await editA.getByLabel('Description').fill('Dinner Edited By Alex');
    await editA.getByRole('button', { name: 'Save' }).click();
    await expect(editA).toBeHidden();
    await waitForHeaderStatus(pageA, /1 pending/);

    await pageB.getByRole('button', { name: /Shared Dinner/ }).click();
    const editB = pageB.getByRole('dialog', { name: 'Edit expense' });
    await expect(editB).toBeVisible();
    await editB.getByLabel('Amount').fill('80.00');
    await editB.getByLabel('Description').fill('Dinner Edited By Sam');
    await editB.getByRole('button', { name: 'Save' }).click();
    await expect(editB).toBeHidden();
    await waitForHeaderStatus(pageB, /1 pending/);

    // Device A syncs first, then Device B syncs second -> Device B gets the higher seq and wins.
    await contextA.setOffline(false);
    await waitForHeaderStatus(pageA, 'Synced');

    await contextB.setOffline(false);
    await waitForHeaderStatus(pageB, 'Synced');
    await expect(pageB.getByText('Dinner Edited By Sam')).toBeVisible();
    await expectTotalExpenses(pageB, '$80.00');

    // Device A pulls and converges to identical state and balances.
    await triggerManualSync(pageA);
    await expect(pageA.getByText('Dinner Edited By Sam')).toBeVisible();
    await expect(pageA.getByText('Dinner Edited By Alex')).toHaveCount(0);
    await expectTotalExpenses(pageA, '$80.00');

    for (const currentPage of [pageA, pageB]) {
      await currentPage.getByRole('tab', { name: 'Balances' }).click();
      const settlements = currentPage.locator('section[aria-label="Suggested settlements"]');
      await expect(settlements).toContainText('Sam pays Alex');
      await expect(settlements).toContainText('$40.00');
    }

    errorsB.expectNoPageErrors();
  } finally {
    await contextB.close();
  }

  errorsA.expectNoPageErrors();
});

test('keeps entries intact with (removed) marker when a participant is deleted concurrently offline', async ({
  browser,
  context: contextA,
  page: pageA,
}, testInfo) => {
  const errorsA = attachErrorCollectors(pageA);

  await pageA.goto('/');
  const groupUrl = await createGroup(pageA, {
    name: 'Participant Conflict',
    selfName: 'Alex',
    otherParticipants: ['Sam', 'Charlie'],
  });
  await waitForHeaderStatus(pageA, 'Synced');

  const contextB = await createDeviceContext(browser, testInfo);
  try {
    const pageB = await contextB.newPage();
    const errorsB = attachErrorCollectors(pageB);

    await openGroupAndSelectIdentity(pageB, groupUrl, 'Sam');

    await contextA.setOffline(true);
    await contextB.setOffline(true);

    // Device A deletes unreferenced participant Charlie offline.
    await pageA.getByRole('button', { name: 'Open group settings' }).click();
    const settingsA = pageA.getByRole('dialog', { name: 'Group settings' });
    await expect(settingsA).toBeVisible();
    await settingsA.getByRole('button', { name: 'Delete Charlie' }).click();
    await expect(settingsA.getByRole('button', { name: 'Delete Charlie' })).toHaveCount(0);
    await settingsA.getByRole('button', { name: 'Close' }).click();
    await expect(settingsA).toBeHidden();

    // Device B records an expense involving all 3 participants (including Charlie) offline.
    await addExpense(pageB, { amount: '30.00', description: 'Museum Tickets' });
    await waitForHeaderStatus(pageB, /1 pending/);

    // Sync Device A first (participant.delete), then Device B (entry.upsert), then pull on A.
    await contextA.setOffline(false);
    await waitForHeaderStatus(pageA, 'Synced');

    await contextB.setOffline(false);
    await waitForHeaderStatus(pageB, 'Synced');

    await triggerManualSync(pageA);

    // Both devices must preserve the expense and display Charlie with the (removed) marker.
    for (const currentPage of [pageA, pageB]) {
      await expect(currentPage.getByText('Museum Tickets')).toBeVisible();
      await expectTotalExpenses(currentPage, '$30.00');

      await currentPage.getByRole('tab', { name: 'Balances' }).click();
      const balances = currentPage.locator('section[aria-label="Balances by participant"]');
      const charlieRow = balances.locator('li', { hasText: 'Charlie' });
      await expect(charlieRow).toBeVisible();
      await expect(charlieRow).toContainText('(removed)');
      await expect(charlieRow).toContainText(/[-−]\$10\.00/);
    }

    errorsB.expectNoPageErrors();
  } finally {
    await contextB.close();
  }

  errorsA.expectNoPageErrors();
});

test('supports undo after deleting an expense and persists permanent deletes after dismissal', async ({
  browser,
  page: pageA,
}, testInfo) => {
  const errorsA = attachErrorCollectors(pageA);

  await pageA.goto('/');
  const groupUrl = await createGroup(pageA, {
    name: 'Undo Flow',
    selfName: 'Alex',
    otherParticipants: ['Sam'],
  });
  await waitForHeaderStatus(pageA, 'Synced');

  await addExpense(pageA, { amount: '20.00', description: 'Keep via Undo' });
  await waitForHeaderStatus(pageA, 'Synced');

  await addExpense(pageA, { amount: '15.00', description: 'Delete Forever' });
  await waitForHeaderStatus(pageA, 'Synced');

  const contextB = await createDeviceContext(browser, testInfo);
  try {
    const pageB = await contextB.newPage();
    const errorsB = attachErrorCollectors(pageB);

    await openGroupAndSelectIdentity(pageB, groupUrl, 'Sam');
    await expect(pageB.getByText('Keep via Undo')).toBeVisible();
    await expect(pageB.getByText('Delete Forever')).toBeVisible();

    // Delete first expense and immediately restore it via the Undo snackbar.
    await pageA.getByRole('button', { name: /Keep via Undo/ }).click();
    const editKeep = pageA.getByRole('dialog', { name: 'Edit expense' });
    await expect(editKeep).toBeVisible();
    await editKeep.getByRole('button', { name: 'Delete expense' }).click();
    await expect(editKeep).toBeHidden();

    await expect(pageA.getByText('Keep via Undo')).toHaveCount(0);
    await expect(pageA.getByText('Expense deleted')).toBeVisible();
    await pageA.getByRole('button', { name: 'Undo', exact: true }).click();

    await expect(pageA.getByText('Keep via Undo')).toBeVisible();
    await waitForHeaderStatus(pageA, 'Synced');

    // Confirm restored entry survives reload and syncs to Device B.
    await pageA.reload();
    await expect(pageA.getByText('Keep via Undo')).toBeVisible();
    await expectTotalExpenses(pageA, '$35.00');

    await triggerManualSync(pageB);
    await expect(pageB.getByText('Keep via Undo')).toBeVisible();
    await expectTotalExpenses(pageB, '$35.00');

    // Delete second expense and dismiss snackbar without undo -> permanently deleted.
    await pageA.getByRole('button', { name: /Delete Forever/ }).click();
    const editDrop = pageA.getByRole('dialog', { name: 'Edit expense' });
    await expect(editDrop).toBeVisible();
    await editDrop.getByRole('button', { name: 'Delete expense' }).click();
    await expect(editDrop).toBeHidden();

    await expect(pageA.getByText('Expense deleted')).toBeVisible();
    await pageA.getByRole('button', { name: 'Dismiss notification' }).click();
    await expect(pageA.getByText('Expense deleted')).toHaveCount(0);
    await waitForHeaderStatus(pageA, 'Synced');

    await pageA.reload();
    await expect(pageA.getByText('Delete Forever')).toHaveCount(0);
    await expect(pageA.getByText('Keep via Undo')).toBeVisible();
    await expectTotalExpenses(pageA, '$20.00');

    await triggerManualSync(pageB);
    await expect(pageB.getByText('Delete Forever')).toHaveCount(0);
    await expect(pageB.getByText('Keep via Undo')).toBeVisible();
    await expectTotalExpenses(pageB, '$20.00');

    errorsB.expectNoErrors();
  } finally {
    await contextB.close();
  }

  errorsA.expectNoErrors();
});
