import { expect, test } from '@playwright/test';

test('unreadable account draft shows floating toast without layout shift or technical details', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('leyline-account-0.5.0', '{"invalid":true}');
  });
  await page.goto('/');

  const alert = page.getByRole('alert');
  await expect(alert).toBeVisible();
  await expect(alert).toContainText('本地账号草稿无法读取，未覆盖原始草稿。');
  await expect(page.getByText('技术详情')).toHaveCount(0);
  await expect(page.locator('.account-error')).toHaveCount(0);

  const viewport = page.locator('.toast-viewport');
  await expect(viewport).toHaveCSS('position', 'fixed');

  const toolbar = page.locator('.character-library-list .library-toolbar');
  await expect(toolbar).toBeVisible();
  const topWhileToastVisible = (await toolbar.boundingBox())!.y;

  await alert.getByRole('button', { name: '关闭提示', exact: true }).click();
  await expect(alert).toHaveCount(0);

  const topAfterDismiss = (await toolbar.boundingBox())!.y;
  expect(topAfterDismiss).toBeCloseTo(topWhileToastVisible, 1);

  await page.getByTestId('workspace-nav-account').click();
  await expect(page.getByRole('region', { name: '账号管理', exact: true })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
});
