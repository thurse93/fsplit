import { expect, test } from '@playwright/test';
import { attachErrorCollectors, createGroup, waitForHeaderStatus } from './helpers';

test('Escape closes only the confirm dialog and restores focus', async ({ page }) => {
  const errors = attachErrorCollectors(page);

  await page.goto('/');
  await createGroup(page, {
    name: 'A11y Confirm Dialog',
    selfName: 'Alex',
    otherParticipants: ['Sam'],
  });
  await waitForHeaderStatus(page, 'Synced');

  await page.getByRole('button', { name: 'Open group settings' }).click();
  const settingsDialog = page.getByRole('dialog', { name: 'Group settings' });
  await expect(settingsDialog).toBeVisible();

  const removeGroupButton = settingsDialog.getByRole('button', {
    name: 'Remove group from this device',
  });
  await removeGroupButton.click();

  const confirmDialog = page.getByRole('alertdialog', {
    name: 'Remove group from this device?',
  });
  await expect(confirmDialog).toBeVisible();

  const cancelButton = confirmDialog.getByRole('button', { name: 'Cancel' });
  const confirmButton = confirmDialog.getByRole('button', { name: 'Remove group' });
  await expect(cancelButton).toBeFocused();

  // Tab and Shift+Tab must wrap strictly inside the confirm dialog.
  await page.keyboard.press('Tab');
  await expect(confirmButton).toBeFocused();

  await page.keyboard.press('Tab');
  await expect(cancelButton).toBeFocused();

  await page.keyboard.press('Shift+Tab');
  await expect(confirmButton).toBeFocused();

  // First Escape closes only the confirm dialog and restores focus to its trigger.
  await page.keyboard.press('Escape');
  await expect(confirmDialog).toBeHidden();
  await expect(settingsDialog).toBeVisible();
  await expect(removeGroupButton).toBeFocused();

  // Second Escape closes the underlying Group settings sheet.
  await page.keyboard.press('Escape');
  await expect(settingsDialog).toBeHidden();

  errors.expectNoErrors();
});

test('Arrow keys move focus between group tabs', async ({ page }) => {
  const errors = attachErrorCollectors(page);

  await page.goto('/');
  await createGroup(page, {
    name: 'A11y Group Tabs',
    selfName: 'Alex',
    otherParticipants: ['Sam'],
  });
  await waitForHeaderStatus(page, 'Synced');

  const expensesTab = page.getByRole('tab', { name: 'Expenses' });
  const balancesTab = page.getByRole('tab', { name: 'Balances' });

  // Initial roving tabIndex state: active tab is 0, inactive tab is -1.
  await expect(expensesTab).toHaveAttribute('aria-selected', 'true');
  await expect(expensesTab).toHaveAttribute('tabindex', '0');
  await expect(balancesTab).toHaveAttribute('aria-selected', 'false');
  await expect(balancesTab).toHaveAttribute('tabindex', '-1');

  await expensesTab.focus();
  await expect(expensesTab).toBeFocused();

  // ArrowRight activates Balances and moves keyboard focus onto it.
  await page.keyboard.press('ArrowRight');
  await expect(balancesTab).toHaveAttribute('aria-selected', 'true');
  await expect(balancesTab).toHaveAttribute('tabindex', '0');
  await expect(expensesTab).toHaveAttribute('aria-selected', 'false');
  await expect(expensesTab).toHaveAttribute('tabindex', '-1');
  await expect(balancesTab).toBeFocused();
  await expect(page.getByRole('tabpanel', { name: 'Balances' })).toBeVisible();

  // ArrowLeft moves selection and focus back to Expenses.
  await page.keyboard.press('ArrowLeft');
  await expect(expensesTab).toHaveAttribute('aria-selected', 'true');
  await expect(expensesTab).toHaveAttribute('tabindex', '0');
  await expect(balancesTab).toHaveAttribute('aria-selected', 'false');
  await expect(balancesTab).toHaveAttribute('tabindex', '-1');
  await expect(expensesTab).toBeFocused();
  await expect(page.getByRole('tabpanel', { name: 'Expenses' })).toBeVisible();

  // ArrowLeft wraps from first to last tab.
  await page.keyboard.press('ArrowLeft');
  await expect(balancesTab).toHaveAttribute('aria-selected', 'true');
  await expect(balancesTab).toBeFocused();

  // Home and End jump to first and last tab respectively.
  await page.keyboard.press('Home');
  await expect(expensesTab).toHaveAttribute('aria-selected', 'true');
  await expect(expensesTab).toBeFocused();

  await page.keyboard.press('End');
  await expect(balancesTab).toHaveAttribute('aria-selected', 'true');
  await expect(balancesTab).toBeFocused();

  errors.expectNoErrors();
});
