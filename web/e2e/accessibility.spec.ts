import { expect, type Locator, test } from '@playwright/test';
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

test('interactive controls meet 44px touch target minimum (except compact home footer)', async ({
  page,
}) => {
  const errors = attachErrorCollectors(page);

  await page.route('**/api/v1/meta', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        protocolVersion: 1,
        announcement: null,
        legal: {
          privacyUrl: 'https://example.org/privacy',
          imprintUrl: 'https://example.org/imprint',
        },
      }),
    });
  });

  await page.goto('/');

  // Home footer stays intentionally compact and is explicitly exempted from the 44px check.
  const footer = page.locator('footer');
  await expect(footer).toBeVisible();
  await expectTouchTargetsAtLeast44Px(page.locator('body'), { exemptHomeFooter: true });

  // Mirrored operator links in App settings -> About fsplit must reach at least 44px.
  await page.getByRole('button', { name: 'Open app settings' }).click();
  const settingsDialog = page.getByRole('dialog', { name: 'App settings' });
  await expect(settingsDialog).toBeVisible();
  await expectTouchTargetsAtLeast44Px(settingsDialog);

  const aboutSection = settingsDialog.locator('section[aria-label="About fsplit"]');
  for (const linkName of ['Privacy', 'Imprint'] as const) {
    const link = aboutSection.getByRole('link', { name: linkName });
    await link.scrollIntoViewIfNeeded();
    await expect(link).toBeVisible();
    const box = await link.boundingBox();
    expect(box, `Expected bounding box for mirrored ${linkName} link`).not.toBeNull();
    expect(box!.width).toBeGreaterThanOrEqual(44);
    expect(box!.height).toBeGreaterThanOrEqual(44);
  }

  await settingsDialog.getByRole('button', { name: 'Close' }).click();
  await expect(settingsDialog).toBeHidden();

  // Create a group and verify the group header sync touch target and both tabs.
  await createGroup(page, {
    name: 'A11y Touch Targets',
    selfName: 'Alex',
    otherParticipants: ['Sam'],
  });
  await waitForHeaderStatus(page, 'Synced');

  const header = page.locator('header');
  const syncButton = header.getByRole('button', {
    name: /Sync status:.*Tap to synchronize\./,
  });
  await expect(syncButton).toBeVisible();

  // Heading semantics stay separated from the interactive overlay button.
  await expect(syncButton.locator('h1')).toHaveCount(0);
  const heading = header.locator('h1');
  await expect(heading).toHaveText('A11y Touch Targets');

  const syncBox = await syncButton.boundingBox();
  const headingBox = await heading.boundingBox();
  expect(syncBox).not.toBeNull();
  expect(headingBox).not.toBeNull();
  expect(syncBox!.width).toBeGreaterThanOrEqual(44);
  expect(syncBox!.height).toBeGreaterThanOrEqual(44);
  expect(syncBox!.y).toBeLessThanOrEqual(headingBox!.y + 1);
  expect(syncBox!.y + syncBox!.height).toBeGreaterThanOrEqual(
    headingBox!.y + headingBox!.height - 1,
  );

  // Clicking the expanded header area triggers a manual sync.
  const manualSyncResponse = page.waitForResponse(
    (response) =>
      response.request().method() === 'GET' &&
      /\/api\/v1\/groups\/[^/]+\/events(?:\?|$)/.test(response.url()) &&
      response.status() === 200,
  );
  await syncButton.click();
  await manualSyncResponse;
  await waitForHeaderStatus(page, 'Synced');

  await expectTouchTargetsAtLeast44Px(page.locator('body'));

  await page.getByRole('tab', { name: 'Balances' }).click();
  await expectTouchTargetsAtLeast44Px(page.locator('body'));

  // Return to non-empty Home screen (with group row, FAB, and compact operator footer).
  await page.getByRole('button', { name: 'Back to group overview' }).click();
  await expect(footer).toBeVisible();
  await expectTouchTargetsAtLeast44Px(page.locator('body'), { exemptHomeFooter: true });

  errors.expectNoErrors();
});
async function expectTouchTargetsAtLeast44Px(
  root: Locator,
  options: { readonly exemptHomeFooter?: boolean } = {},
): Promise<void> {
  const exemptHomeFooter = options.exemptHomeFooter ?? false;
  const violations = await root.evaluate(
    (container, { exemptFooter }) => {
      const selector =
        'button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="tab"], [role="link"]';
      const elements = Array.from(container.querySelectorAll<HTMLElement>(selector));
      const results: Array<{
        tag: string;
        role: string | null;
        name: string;
        width: number;
        height: number;
      }> = [];

      for (const el of elements) {
        if (exemptFooter && el.closest('footer')) {
          continue;
        }
        if (el.closest('[aria-hidden="true"]')) {
          continue;
        }

        const style = window.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden') {
          continue;
        }

        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) {
          continue;
        }
        if (
          rect.width <= 1 &&
          rect.height <= 1 &&
          (style.overflow === 'hidden' || style.clip !== 'auto' || style.clipPath !== 'none')
        ) {
          continue;
        }

        if (rect.width < 44 || rect.height < 44) {
          results.push({
            tag: el.tagName.toLowerCase(),
            role: el.getAttribute('role'),
            name: (
              el.getAttribute('aria-label') ||
              el.textContent?.replace(/\s+/g, ' ').trim() ||
              ''
            ).slice(0, 80),
            width: Math.round(rect.width * 100) / 100,
            height: Math.round(rect.height * 100) / 100,
          });
        }
      }

      return results;
    },
    { exemptFooter: exemptHomeFooter },
  );

  expect(violations).toEqual([]);
}
