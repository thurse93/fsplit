import { expect, test } from '@playwright/test';
import { attachErrorCollectors, waitForControllingServiceWorker } from './helpers';

test('omits legal footer by default, shows About fsplit, and opens licenses drill-in', async ({
  page,
}) => {
  const errors = attachErrorCollectors(page);

  await page.goto('/');
  await expect(page.locator('footer')).toHaveCount(0);

  await page.getByRole('button', { name: 'Open app settings' }).click();
  const settingsDialog = page.getByRole('dialog', { name: 'App settings' });
  await expect(settingsDialog).toBeVisible();

  const aboutSection = settingsDialog.locator('section[aria-label="About fsplit"]');
  await expect(aboutSection).toBeVisible();
  await expect(aboutSection).toContainText(/Version\s+\S+/);
  await expect(aboutSection.getByText('MIT', { exact: true })).toBeVisible();

  const sourceLink = aboutSection.getByRole('link', { name: 'Source code' });
  await expect(sourceLink).toHaveAttribute('href', 'https://github.com/thurse93/fsplit');
  await expect(sourceLink).toHaveAttribute('referrerpolicy', 'no-referrer');
  await expect(sourceLink).not.toHaveAttribute('target', '_blank');

  await expect(aboutSection.getByRole('link', { name: 'Privacy' })).toHaveCount(0);
  await expect(aboutSection.getByRole('link', { name: 'Legal' })).toHaveCount(0);

  // Drill into third-party license notices.
  await aboutSection.getByRole('button', { name: 'Open-source licenses' }).click();
  const licensesDialog = page.getByRole('dialog', { name: 'Open-source licenses' });
  await expect(licensesDialog).toBeVisible();
  await expect(licensesDialog.locator('pre')).toContainText('Third-Party Notices');

  // Escape closes the drill-in first and returns to App settings.
  await page.keyboard.press('Escape');
  await expect(settingsDialog).toBeVisible();

  // Second Escape closes the settings sheet completely.
  await page.keyboard.press('Escape');
  await expect(settingsDialog).toBeHidden();

  errors.expectNoErrors();
});

test.describe('operator legal links configured through the API', () => {
  // The metadata mock must intercept the request before the PWA worker does.
  test.use({ serviceWorkers: 'block' });

  test('renders operator legal links in Home footer and About section when configured', async ({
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

    const footer = page.locator('footer');
    await expect(footer).toBeVisible();

    const footerPrivacy = footer.getByRole('link', { name: 'Privacy' });
    await expect(footerPrivacy).toHaveAttribute('href', 'https://example.org/privacy');
    await expect(footerPrivacy).toHaveAttribute('referrerpolicy', 'no-referrer');
    await expect(footerPrivacy).not.toHaveAttribute('target', '_blank');

    const footerLegal = footer.getByRole('link', { name: 'Legal' });
    await expect(footerLegal).toHaveAttribute('href', 'https://example.org/legal');
    await expect(footerLegal).toHaveAttribute('referrerpolicy', 'no-referrer');
    await expect(footerLegal).not.toHaveAttribute('target', '_blank');

    // Verify links are mirrored in App settings -> About fsplit.
    await page.getByRole('button', { name: 'Open app settings' }).click();
    const aboutSection = page
      .getByRole('dialog', { name: 'App settings' })
      .locator('section[aria-label="About fsplit"]');

    await expect(aboutSection.getByRole('link', { name: 'Privacy' })).toHaveAttribute(
      'href',
      'https://example.org/privacy',
    );
    await expect(aboutSection.getByRole('link', { name: 'Legal' })).toHaveAttribute(
      'href',
      'https://example.org/legal',
    );

    errors.expectNoErrors();
  });
});

test.describe(() => {
  test.use({ serviceWorkers: 'allow' });

  test('serves /THIRD_PARTY_NOTICES.txt offline via Service Worker precache', async ({
    context,
    page,
  }) => {
    const errors = attachErrorCollectors(page);

    await page.goto('/');
    await waitForControllingServiceWorker(page);

    await context.setOffline(true);
    try {
      await page.getByRole('button', { name: 'Open app settings' }).click();
      await page.getByRole('button', { name: 'Open-source licenses' }).click();

      const licensesDialog = page.getByRole('dialog', { name: 'Open-source licenses' });
      await expect(licensesDialog).toBeVisible();
      await expect(licensesDialog.locator('pre')).toContainText('Third-Party Notices');
    } finally {
      await context.setOffline(false);
    }

    errors.expectNoPageErrors();
  });
});
