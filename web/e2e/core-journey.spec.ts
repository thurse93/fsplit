import { expect, test } from '@playwright/test';
import {
  addExpense,
  attachErrorCollectors,
  createDeviceContext,
  createGroup,
  expectTotalExpenses,
  triggerManualSync,
  waitForHeaderStatus,
} from './helpers';

test('supports multi-device expenses, edits, unequal splits, link-sheet open, and settlement', async ({
  browser,
  page: pageA,
}, testInfo) => {
  const errorsA = attachErrorCollectors(pageA);

  await pageA.goto('/');
  const groupUrl = await createGroup(pageA, {
    name: 'Alps Cabin 2026',
    selfName: 'Alex',
    otherParticipants: ['Sam'],
  });
  await waitForHeaderStatus(pageA, 'Synced');

  // Record an equal-split expense and a weighted shares-split expense.
  await addExpense(pageA, { amount: '60.00', description: 'Groceries' });
  await waitForHeaderStatus(pageA, 'Synced');

  await addExpense(pageA, {
    amount: '90.00',
    description: 'Lift Passes',
    sharesByName: { Alex: '2', Sam: '1' },
  });
  await waitForHeaderStatus(pageA, 'Synced');

  // Edit the first expense (60 -> 80) so total expenses = $170.00 and Sam owes $40 + $30 = $70.00.
  await pageA.getByRole('button', { name: /Groceries/ }).click();
  const editDialog = pageA.getByRole('dialog', { name: 'Edit expense' });
  await expect(editDialog).toBeVisible();
  await editDialog.getByLabel('Amount').fill('80.00');
  await editDialog.getByLabel('Description').fill('Mountain Groceries');
  await editDialog.getByRole('button', { name: 'Save' }).click();
  await expect(editDialog).toBeHidden();

  await waitForHeaderStatus(pageA, 'Synced');
  await expectTotalExpenses(pageA, '$170.00');

  // Device B opens the group using the in-app "Open group via link" sheet.
  const contextB = await createDeviceContext(browser, testInfo);
  try {
    const pageB = await contextB.newPage();
    const errorsB = attachErrorCollectors(pageB);

    await pageB.goto('/');
    await pageB.getByRole('button', { name: 'Open group via link' }).click();

    const openLinkDialog = pageB.getByRole('dialog', { name: 'Open group via link' });
    await expect(openLinkDialog).toBeVisible();
    await openLinkDialog.getByLabel('Group link').fill(groupUrl);
    await openLinkDialog.getByRole('button', { name: 'Open', exact: true }).click();

    const identityDialog = pageB.getByRole('dialog', { name: 'Who are you?' });
    await expect(identityDialog).toBeVisible();
    await identityDialog.getByRole('button', { name: 'Sam' }).click();
    await expect(identityDialog).toBeHidden();

    await expect(pageB.getByRole('heading', { name: 'Alps Cabin 2026' })).toBeVisible();
    await expect(pageB.getByText('Mountain Groceries')).toBeVisible();
    await expect(pageB.getByText('Lift Passes')).toBeVisible();
    await expectTotalExpenses(pageB, '$170.00');

    // Verify suggested settlement and record the prefilled transfer.
    await pageB.getByRole('tab', { name: 'Balances' }).click();
    const settlementsSection = pageB.locator('section[aria-label="Suggested settlements"]');
    await expect(settlementsSection).toContainText('Sam pays Alex');
    await expect(settlementsSection).toContainText('$70.00');

    await settlementsSection.getByRole('button', { name: 'Settle', exact: true }).click();
    const settlementDialog = pageB.getByRole('dialog', { name: 'Record settlement' });
    await expect(settlementDialog).toBeVisible();
    await expect(settlementDialog.getByLabel('Amount')).toHaveValue('70.00');
    await settlementDialog.getByLabel('Note (optional)').fill('Bank transfer');
    await settlementDialog.getByRole('button', { name: 'Save' }).click();
    await expect(settlementDialog).toBeHidden();

    await waitForHeaderStatus(pageB, 'Synced');
    await expect(pageB.getByText('Everyone is settled up.')).toBeVisible();

    // Sync Device A and confirm balances are settled while total expenses exclude settlements.
    await triggerManualSync(pageA);
    await expect(pageA.getByText('Bank transfer')).toBeVisible();
    await expectTotalExpenses(pageA, '$170.00');

    await pageA.getByRole('tab', { name: 'Balances' }).click();
    await expect(pageA.getByText('Everyone is settled up.')).toBeVisible();

    errorsB.expectNoErrors();
  } finally {
    await contextB.close();
  }

  errorsA.expectNoErrors();
});
