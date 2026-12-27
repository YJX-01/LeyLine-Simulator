import { expect, test } from '@playwright/test';
import { assertLoadedImages } from '../../helpers/e2e-browser';
import { createSampleAccount } from '../../helpers/test-fixtures';
import { seedVaultAccount } from '../../helpers/vault-browser';

const NAV_PAGES = [
  ['characters', '角色'],
  ['loadouts', '角色配置'],
  ['artifacts', '圣遗物'],
  ['combinations', '圣遗物组合'],
  ['team', '队伍'],
  ['timeline', '时间轴'],
  ['calculator', '伤害计算'],
  ['analysis', '伤害分析'],
  ['optimizer', '圣遗物优化'],
  ['projection', '圣遗物推演'],
  ['reverse', '伤害反推'],
  ['account', '账号'],
  ['settings', '设置'],
] as const;

for (const [entry, dependency, level, regionName] of [
  ['/#axis', 'app/WorkspaceShell.vue', 1, '剪辑式时间轴编辑'],
  ['/#axis', 'entities/project/stores/timeline-project.ts', 2, '剪辑式时间轴编辑'],
  ['/', 'features/account/AccountLibrary.vue', 2, '角色'],
] as const) {
  test(`recovers from a failed module on ${entry}: ${dependency}`, async ({ page }) => {
    const routePattern = `**/src/${dependency}*`;
    await page.route(routePattern, route => route.abort('failed'));
    await page.goto(entry);
    // Initial account hydration can remount the timeline and retry its dependency.
    await page.waitForLoadState('networkidle');
    await expect(page.getByRole('heading', { level, name: '页面未能加载' })).toBeVisible();
    await expect(page.getByRole('alert')).toContainText('页面资源加载失败');
    const card = page.getByTestId('page-load-error');
    const reloadButton = card.getByRole('button', { name: '重新加载页面', exact: true });
    await expect(reloadButton).toHaveCSS('height', '40px');
    const [cardBox, buttonBox] = await Promise.all([card.boundingBox(), reloadButton.boundingBox()]);
    expect(cardBox && buttonBox && buttonBox.width < cardBox.width - 32).toBe(true);
    await page.unroute(routePattern);
    await reloadButton.click({ timeout: 10000 });
    await expect(page.getByRole('region', { name: regionName, exact: true })).toBeVisible({ timeout: 25000 });
  });
}

test('navigates all workspace pages, toggles sidebar, and loads visible images without page errors', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));

  await seedVaultAccount(page, await createSampleAccount({ artifactCount: 15 }));

  for (const [id, title] of NAV_PAGES) {
    const button = page.getByTestId(`workspace-nav-${id}`);
    await expect(button).toHaveAttribute('title', title);
    await button.click();
    await expect(button).toHaveAttribute('aria-current', 'page');
    await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible({ timeout: 20000 });
    if (['characters', 'loadouts', 'artifacts', 'combinations', 'team'].includes(id)) {
      await expect(page.getByRole('main').locator('img').first()).toBeVisible({ timeout: 25000 });
    }
    await expect.poll(async () => {
      try {
        await assertLoadedImages(page);
        return true;
      } catch {
        return false;
      }
    }, { timeout: 25000 }).toBe(true);
  }

  const workspace = page.getByTestId('workspace-shell');
  const toggle = page.getByTestId('sidebar-toggle');
  await toggle.click();
  await expect(workspace).toHaveAttribute('data-sidebar-compact', 'true');
  await toggle.click();
  await expect(workspace).toHaveAttribute('data-sidebar-compact', 'false');

  expect(errors).toEqual([]);
});

test('supports 390x844 mobile drawer navigation, modal escape dismissal, and no horizontal overflow', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));

  await seedVaultAccount(page, await createSampleAccount({ artifactCount: 15 }));
  await page.setViewportSize({ width: 390, height: 844 });

  const menuButton = page.getByRole('button', { name: '打开功能导航', exact: true });
  await expect(menuButton).toHaveAttribute('aria-expanded', 'false');
  await menuButton.click();
  await expect(menuButton).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#workspace-navigation')).not.toHaveAttribute('inert');

  await page.getByTestId('workspace-nav-settings').click();
  await expect(menuButton).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByTestId('mobile-page-label')).toHaveText('设置');

  for (const navId of ['characters', 'artifacts', 'calculator', 'account'] as const) {
    await menuButton.click();
    await page.getByTestId(`workspace-nav-${navId}`).click();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    expect(overflow, `Horizontal overflow on ${navId} at 390x844`).toBe(false);
  }

  await menuButton.click();
  await page.getByTestId('workspace-nav-characters').click();
  await page.getByRole('button', { name: '手动添加', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '手动添加角色', exact: true });
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  expect(errors).toEqual([]);
});
