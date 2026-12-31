import { expect, test } from '@playwright/test';
import { addExpense, createGroup, waitForHeaderStatus } from './helpers';

test('renders the expense feed in batches of 100', async ({ context, page }) => {
  test.setTimeout(600_000); // 10 minutes

  await page.goto('/');
  await createGroup(page, {
    name: 'Windowed Feed',
    selfName: 'Alex',
    otherParticipants: ['Sam'],
  });
  await waitForHeaderStatus(page, 'Synced');

  await context.setOffline(true);
  for (let index = 1; index <= 100; index += 1) {
    await addExpense(page, {
      amount: '1.00',
      description: `Windowed Entry ${String(index).padStart(3, '0')}`,
    });
  }

  const entryButtons = page.getByRole('button', { name: /Windowed Entry \d{3}/ });
  const showOlderButton = page.getByRole('button', {
    name: 'Show older entries',
    exact: true,
  });

  await expect(entryButtons).toHaveCount(100);
  await expect(showOlderButton).toHaveCount(0);

  await addExpense(page, { amount: '1.00', description: 'Windowed Entry 101' });

  await expect(entryButtons).toHaveCount(100);
  await expect(page.getByRole('button', { name: /Windowed Entry 101/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Windowed Entry 001/ })).toHaveCount(0);
  await expect(showOlderButton).toBeVisible();
  await expect(showOlderButton).toHaveCSS('min-height', '44px');
  await expect(page.getByText('Total expenses', { exact: true }).locator('..')).toContainText(
    '$101.00',
  );

  await showOlderButton.click();

  await expect(entryButtons).toHaveCount(101);
  await expect(page.getByRole('button', { name: /Windowed Entry 001/ })).toBeVisible();
  await expect(showOlderButton).toHaveCount(0);

  await page.getByRole('tab', { name: 'Balances' }).click();
  await page.getByRole('tab', { name: 'Expenses' }).click();
  await expect(entryButtons).toHaveCount(101);
  await expect(page.getByRole('button', { name: /Windowed Entry 001/ })).toBeVisible();
  await expect(showOlderButton).toHaveCount(0);
});
