import { expect, test } from '@playwright/test';
import {
  addExpense,
  attachErrorCollectors,
  createGroup,
  expectTotalExpenses,
  waitForHeaderStatus,
} from './helpers';

test('supports an exact-split expense without changing the equal default', async ({ page }) => {
  const errors = attachErrorCollectors(page);

  await page.goto('/');
  await createGroup(page, {
    name: 'Exact Split Trip',
    selfName: 'Alex',
    otherParticipants: ['Sam'],
  });
  await waitForHeaderStatus(page, 'Synced');

  await addExpense(page, {
    amount: '50.00',
    description: 'Exact dinner',
    exactByName: { Alex: '30.00', Sam: '20.00' },
  });
  await waitForHeaderStatus(page, 'Synced');

  await expectTotalExpenses(page, '$50.00');
  await expect(page.getByText('Exact dinner')).toBeVisible();

  errors.expectNoErrors();
});
