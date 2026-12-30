import { expect, test } from '@playwright/test';

test('built binary serves SPA, healthz, and security headers without CSP errors', async ({
  page,
  request,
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

  const healthRes = await request.get('/healthz');
  expect(healthRes.status()).toBe(200);
  expect(await healthRes.json()).toEqual({ status: 'ok' });

  const apiMissingRes = await request.get('/api/v1/does-not-exist');
  expect(apiMissingRes.status()).toBe(404);
  expect(await apiMissingRes.json()).toMatchObject({
    error: { code: 'not_found' },
  });

  const response = await page.goto('/');
  expect(response).not.toBeNull();
  expect(response!.status()).toBe(200);

  const headers = response!.headers();
  expect(headers['content-security-policy']).toContain("connect-src 'self'");
  expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(headers['x-content-type-options']).toBe('nosniff');
  expect(headers['access-control-allow-origin']).toBeUndefined();

  await expect(page.getByRole('heading', { name: 'fsplit' })).toBeVisible();
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});
