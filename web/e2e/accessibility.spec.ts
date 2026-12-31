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
  await expect
    .poll(() => settingsDialog.evaluate((element) => getComputedStyle(element).translate))
    .toBe('0px');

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
  await expect(settingsDialog).toBeVisible();
  await expect(settingsDialog).toBeHidden();

  errors.expectNoErrors();
});

test('dragging a bottom sheet tracks the pull, fades the backdrop, and closes past the threshold', async ({
  page,
}) => {
  const errors = attachErrorCollectors(page);

  await page.goto('/');
  await createGroup(page, {
    name: 'Bottom Sheet Pull To Close',
    selfName: 'Alex',
    otherParticipants: ['Sam'],
  });
  await waitForHeaderStatus(page, 'Synced');

  await page.getByRole('button', { name: 'Open group settings' }).click();
  const sheet = page.getByRole('dialog', { name: 'Group settings' });
  const backdrop = page.getByTestId('bottom-sheet-backdrop');
  await expect(sheet).toBeVisible();
  await expect
    .poll(() => sheet.evaluate((element) => getComputedStyle(element).translate))
    .toBe('0px');

  const initialTop = await sheet.evaluate((element) => element.getBoundingClientRect().top);
  const handleRowBox = await sheet.getByTestId('bottom-sheet-drag-handle').boundingBox();
  const pillBox = await sheet.getByTestId('bottom-sheet-drag-pill').boundingBox();
  const hitAreaBox = await sheet.getByTestId('bottom-sheet-drag-hit-area').boundingBox();
  const headerRowBox = await sheet
    .getByRole('button', { name: 'Close' })
    .evaluate((button) => button.parentElement?.getBoundingClientRect());
  if (!handleRowBox || !pillBox || !hitAreaBox || !headerRowBox) {
    throw new Error('Bottom sheet drag handle, header, or hit area is not visible');
  }
  expect(handleRowBox.height).toBe(20);
  expect(pillBox.height).toBe(4);
  expect(headerRowBox.height).toBe(53);
  expect(hitAreaBox.width).toBeGreaterThanOrEqual(44);
  expect(hitAreaBox.height).toBeGreaterThanOrEqual(44);

  const x = hitAreaBox.x + hitAreaBox.width / 2;
  const y = hitAreaBox.y + hitAreaBox.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 60, { steps: 4 });

  await expect
    .poll(() => sheet.evaluate((element) => element.getBoundingClientRect().top))
    .toBeGreaterThan(initialTop + 40);
  await expect(backdrop).toHaveCSS('background-color', 'rgba(0, 0, 0, 0.3)');
  await expect(backdrop).toHaveCSS('backdrop-filter', 'blur(0.5px)');

  await page.waitForTimeout(150);
  await page.mouse.up();
  await expect.poll(() => sheet.evaluate((element) => element.style.translate)).toBe('');
  await expect.poll(() => backdrop.evaluate((element) => element.style.backgroundColor)).toBe('');
  await expect.poll(() => sheet.evaluate((element) => element.style.transition)).toBe('');
  await expect(sheet).toBeVisible();

  const closingHitAreaBox = await sheet.getByTestId('bottom-sheet-drag-hit-area').boundingBox();
  if (!closingHitAreaBox) {
    throw new Error('Bottom sheet drag hit area is not visible after the short pull');
  }

  const closeX = closingHitAreaBox.x + closingHitAreaBox.width / 2;
  const closeY = closingHitAreaBox.y + closingHitAreaBox.height / 2;
  const closingStartTop = await sheet.evaluate((element) => element.getBoundingClientRect().top);
  await page.mouse.move(closeX, closeY);
  await page.mouse.down();
  await page.mouse.move(closeX, closeY + 140, { steps: 5 });
  await expect.poll(() => sheet.evaluate((element) => element.style.translate)).toBe('0px 140px');
  await expect
    .poll(() => sheet.evaluate((element) => element.getBoundingClientRect().top))
    .toBeGreaterThan(closingStartTop + 120);
  await page.mouse.up();

  await expect(sheet).toBeHidden();
  await expect(backdrop).toBeHidden();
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

test.describe('touch targets with mocked metadata', () => {
  // Keep the API mock ahead of the PWA worker without changing other accessibility tests.
  test.use({ serviceWorkers: 'block' });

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
            legalUrl: 'https://example.org/legal',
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
    await expect
      .poll(() => settingsDialog.evaluate((element) => getComputedStyle(element).translate))
      .toBe('0px');
    await expectTouchTargetsAtLeast44Px(settingsDialog);

    const aboutSection = settingsDialog.locator('section[aria-label="About fsplit"]');
    for (const linkName of ['Privacy', 'Legal'] as const) {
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
