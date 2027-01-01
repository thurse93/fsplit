import { expect, test, type Page } from '@playwright/test';
import { attachErrorCollectors, waitForControllingServiceWorker } from './helpers';

test.use({ serviceWorkers: 'allow' });

interface WebAppManifestIcon {
  readonly src: string;
  readonly sizes?: string;
  readonly type?: string;
  readonly purpose?: string;
}

interface WebAppManifest {
  readonly name?: string;
  readonly short_name?: string;
  readonly display?: string;
  readonly start_url?: string;
  readonly theme_color?: string;
  readonly icons?: readonly WebAppManifestIcon[];
}

async function getAllCachedPaths(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const cacheNames = await caches.keys();
    const paths: string[] = [];
    for (const cacheName of cacheNames) {
      const cache = await caches.open(cacheName);
      const requests = await cache.keys();
      for (const req of requests) {
        paths.push(new URL(req.url).pathname);
      }
    }
    return paths;
  });
}

function expectNoApiPathsInCache(cachedPaths: readonly string[]): void {
  expect(cachedPaths.some((p) => p === '/api' || p.startsWith('/api/') || p === '/healthz')).toBe(
    false,
  );
}

test('serves manifest, icons, sw.js cache headers, and precaches static assets without API routes', async ({
  page,
  request,
  baseURL,
}) => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });
  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });

  const swRes = await request.get('/sw.js');
  expect(swRes.status()).toBe(200);
  expect(swRes.headers()['cache-control']).toBe('no-cache');
  expect(swRes.headers()['content-security-policy']).toContain("worker-src 'self'");
  expect(swRes.headers()['content-security-policy']).toContain("manifest-src 'self'");

  const manifestRes = await request.get('/manifest.webmanifest');
  expect(manifestRes.status()).toBe(200);
  expect(manifestRes.headers()['cache-control']).toBe('no-cache');

  const manifest = (await manifestRes.json()) as WebAppManifest;
  expect(manifest.name).toBe('fsplit');
  expect(manifest.display).toBe('standalone');
  expect(manifest.start_url).toBe('/');
  expect(manifest.theme_color).toBe('#09090b');
  expect(manifest.icons?.some((icon) => icon.sizes === '192x192')).toBe(true);
  expect(manifest.icons?.some((icon) => icon.sizes === '512x512' && icon.purpose === 'any')).toBe(
    true,
  );
  expect(
    manifest.icons?.some((icon) => icon.sizes === '512x512' && icon.purpose === 'maskable'),
  ).toBe(true);

  for (const icon of manifest.icons ?? []) {
    const iconPath = new URL(icon.src, baseURL).pathname;
    const iconRes = await request.get(iconPath);
    expect(iconRes.status()).toBe(200);
    expect(iconRes.headers()['content-type']).toContain('image/png');
  }

  const faviconRes = await request.get('/favicon.svg');
  expect(faviconRes.status()).toBe(200);

  const appleTouchRes = await request.get('/apple-touch-icon.png');
  expect(appleTouchRes.status()).toBe(200);
  expect(appleTouchRes.headers()['content-type']).toContain('image/png');

  const healthRes = await request.get('/healthz');
  expect(healthRes.status()).toBe(200);
  expect(healthRes.headers()['cache-control']).toBe('no-store');

  const metaRes = await request.get('/api/v1/meta');
  expect(metaRes.status()).toBe(200);
  expect(metaRes.headers()['cache-control']).toBe('no-store');

  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'fsplit' })).toBeVisible();
  await expect(page.locator('link[rel="manifest"]')).toHaveCount(1);
  await expect(
    page.locator('meta[name="theme-color"][media="(prefers-color-scheme: light)"]'),
  ).toHaveAttribute('content', '#ffffff');
  await expect(
    page.locator('meta[name="theme-color"][media="(prefers-color-scheme: dark)"]'),
  ).toHaveAttribute('content', '#09090b');

  await waitForControllingServiceWorker(page);

  const cachedPaths = await getAllCachedPaths(page);
  expect(cachedPaths.some((p) => p === '/' || p === '/index.html')).toBe(true);
  expect(cachedPaths.some((p) => p.endsWith('.js'))).toBe(true);
  expect(cachedPaths.some((p) => p.endsWith('.css'))).toBe(true);
  expectNoApiPathsInCache(cachedPaths);

  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('supports offline cold reload on hash links, local edits, and auto-sync on reconnect', async ({
  browser,
  context,
  page,
  baseURL,
}) => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });
  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });

  // 1. Online start & Service Worker activation
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'fsplit' })).toBeVisible();
  await waitForControllingServiceWorker(page);

  // 2. Create a group and wait for initial server sync
  await page.getByRole('button', { name: 'Create new group' }).click();
  const newGroupDialog = page.getByRole('dialog', { name: 'New group' });
  await expect(newGroupDialog).toBeVisible();

  await newGroupDialog.getByLabel('Group name').fill('PWA Offline Trip');
  await newGroupDialog.getByLabel('Your name').fill('Alex');
  await newGroupDialog.getByLabel('Other participants').fill('Sam');
  await newGroupDialog.getByRole('button', { name: 'Add participant' }).click();
  await newGroupDialog.getByRole('button', { name: 'Create' }).click();

  await expect(page).toHaveURL(/#v1\./);
  const groupUrl = page.url();
  await expect(page.getByRole('heading', { name: 'PWA Offline Trip' })).toBeVisible();
  await expect(page.locator('header').getByText('Synced', { exact: true })).toBeVisible({
    timeout: 10_000,
  });

  expectNoApiPathsInCache(await getAllCachedPaths(page));
  expect(consoleErrors).toEqual([]);

  // 3. Go offline and verify cold reload on /#v1.<secret> + exclusion of /api/* & /healthz
  await context.setOffline(true);

  const probePage = await context.newPage();
  try {
    await expect(probePage.goto('/api/v1/meta')).rejects.toThrow();
    await expect(probePage.goto('/healthz')).rejects.toThrow();
  } finally {
    await probePage.close();
  }

  await page.reload();
  expect(page.url()).toBe(groupUrl);
  await expect(page.getByRole('heading', { name: 'PWA Offline Trip' })).toBeVisible();

  const fetchStatuses = await page.evaluate(async () => {
    const check = async (path: string) => {
      try {
        await fetch(path);
        return 'ok';
      } catch {
        return 'failed';
      }
    };
    return {
      healthz: await check('/healthz'),
      meta: await check('/api/v1/meta'),
    };
  });
  expect(fetchStatuses).toEqual({ healthz: 'failed', meta: 'failed' });

  // 4. Add an expense while offline and confirm persistence across another offline reload
  await page.getByRole('button', { name: 'Add expense' }).click();
  const expenseDialog = page.getByRole('dialog', { name: 'Add expense' });
  await expect(expenseDialog).toBeVisible();

  await expenseDialog.getByLabel('Amount').fill('24.50');
  await expenseDialog.getByLabel('Description').fill('Offline Train Tickets');
  await expenseDialog.getByRole('button', { name: 'Save' }).click();

  await expect(page.getByText('Offline Train Tickets')).toBeVisible();
  await expect(page.locator('header').getByText(/1 pending/)).toBeVisible();

  await page.reload();
  await expect(page.getByRole('heading', { name: 'PWA Offline Trip' })).toBeVisible();
  await expect(page.getByText('Offline Train Tickets')).toBeVisible();
  await expect(page.locator('header').getByText(/1 pending/)).toBeVisible();

  // 5. Reconnect without reloading; `window` online listener should sync automatically
  await context.setOffline(false);
  await expect(page.locator('header').getByText('Synced', { exact: true })).toBeVisible({
    timeout: 10_000,
  });

  // 6. Verify from a fresh, empty browser context that the expense reached the server
  const viewerContext = await browser.newContext({
    baseURL,
    locale: 'en-US',
    serviceWorkers: 'block',
  });
  try {
    const viewerPage = await viewerContext.newPage();
    await viewerPage.goto(groupUrl);

    const identityDialog = viewerPage.getByRole('dialog', { name: 'Who are you?' });
    await expect(identityDialog).toBeVisible();
    await identityDialog.getByRole('button', { name: 'Sam' }).click();

    await expect(viewerPage.getByRole('heading', { name: 'PWA Offline Trip' })).toBeVisible();
    await expect(viewerPage.getByText('Offline Train Tickets')).toBeVisible();
  } finally {
    await viewerContext.close();
  }

  expect(pageErrors).toEqual([]);
});

test.describe('announcement banner safe-area behavior', () => {
  // This test uses a mocked metadata response and does not exercise the service worker.
  test.use({ serviceWorkers: 'block' });

  test('sticky header keeps safe-area padding with announcement banner', async ({ page }) => {
    const errors = attachErrorCollectors(page);

    await page.route('**/api/v1/meta', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          protocolVersion: 1,
          announcement: {
            id: 'e2e-safe-area-announcement',
            text: 'Scheduled maintenance notice.',
          },
          legal: {
            privacyUrl: null,
            legalUrl: null,
          },
        }),
      });
    });

    await page.goto('/');

    const announcement = page.getByRole('complementary', { name: 'Announcement' });
    await expect(announcement).toBeVisible();
    await expect(announcement).toContainText('Scheduled maintenance notice.');

    const header = page.locator('header');
    await expect(header).toBeVisible();
    await expect(header).toHaveClass(/(?:^|\s)pt-safe(?:\s|$)/);

    const headerLayout = await header.evaluate((el) => {
      const style = window.getComputedStyle(el);
      return { position: style.position, top: style.top };
    });
    expect(headerLayout).toEqual({ position: 'sticky', top: '0px' });

    // Verify the bundled stylesheet binds .pt-safe to env(safe-area-inset-top) and matches <header>.
    const headerMatchesSafeAreaRule = await header.evaluate((el) => {
      const checkRules = (rules: CSSRuleList): boolean => {
        for (const rule of Array.from(rules)) {
          if (
            rule instanceof CSSStyleRule &&
            rule.selectorText === '.pt-safe' &&
            rule.style.paddingTop.includes('safe-area-inset-top') &&
            el.matches(rule.selectorText)
          ) {
            return true;
          }
          if ('cssRules' in rule && checkRules((rule as CSSGroupingRule).cssRules)) {
            return true;
          }
        }
        return false;
      };

      for (const sheet of Array.from(document.styleSheets)) {
        try {
          if (checkRules(sheet.cssRules)) {
            return true;
          }
        } catch {
          continue;
        }
      }
      return false;
    });
    expect(headerMatchesSafeAreaRule).toBe(true);

    // Dismissing the banner must leave sticky positioning and safe-area padding intact.
    await announcement.getByRole('button', { name: 'Dismiss announcement' }).click();
    await expect(announcement).toBeHidden();
    await expect(header).toHaveClass(/(?:^|\s)pt-safe(?:\s|$)/);

    errors.expectNoErrors();
  });
});
