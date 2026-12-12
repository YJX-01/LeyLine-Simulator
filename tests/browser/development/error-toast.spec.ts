import { expect, test } from '@playwright/test';

test('unreadable account cache is auto-purged on load without blocking alert', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('leyline-account-0.6.0', '{"invalid":true}');
  });
  await page.goto('/');

  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.locator('.account-error')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('leyline-account-0.6.0'))).not.toBe('{"invalid":true}');

  const toolbar = page.locator('.character-library-list .library-toolbar');
  await expect(toolbar).toBeVisible();

  await page.getByTestId('workspace-nav-account').click();
  await expect(page.getByRole('region', { name: '账号管理', exact: true })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
});
