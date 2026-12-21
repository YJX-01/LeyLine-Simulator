import { expect, test } from '@playwright/test';

test('keeps workspace navigation metadata aligned on desktop and mobile', async ({ page }) => {
  await page.goto('/');

  const navigation = [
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

  for (const [id, title] of navigation) {
    const button = page.getByTestId(`workspace-nav-${id}`);
    await expect(button).toHaveAttribute('title', title);
    await expect(button).toHaveAttribute('aria-label', `导航 ${title}`);
  }
  await expect(page.getByTestId('workspace-nav-characters')).toHaveAttribute('aria-current', 'page');

  const sidebar = page.locator('.design-sidebar');
  await expect(sidebar).toHaveCSS('background-color', 'rgb(245, 247, 242)');
  await expect(sidebar).toHaveCSS('color', 'rgb(40, 58, 54)');
  await expect(sidebar).toHaveCSS('border-right-style', 'solid');
  await expect(sidebar).toHaveCSS('border-right-width', '1px');

  const activeAccountItem = page.locator('.nav-group[data-domain="account"] > button.active');
  await expect(activeAccountItem).toHaveCSS('color', 'rgb(36, 107, 88)');
  await expect(activeAccountItem).toHaveCSS('background-color', 'rgb(255, 254, 248)');
  await expect(activeAccountItem).toHaveCSS('font-weight', '600');

  await expect(page.locator('.sidebar-toggle')).toHaveCSS('color', 'rgb(40, 58, 54)');
  await expect(page.getByTestId('workspace-nav-account')).toHaveCSS('color', 'rgb(40, 58, 54)');

  const workspace = page.locator('.workspace-design');
  const toggle = page.locator('.sidebar-toggle');
  const edgeToggle = page.locator('.sidebar-edge-toggle');
  await toggle.click();
  await expect(workspace).toHaveClass(/compact/);
  await expect.poll(async () => (await sidebar.boundingBox())?.width ?? 0).toBeCloseTo(76, 0);
  await expect.poll(async () => (await edgeToggle.boundingBox())?.x ?? 0).toBeCloseTo(66, 0);
  await toggle.click();
  await expect(workspace).not.toHaveClass(/compact/);
  await expect.poll(async () => (await sidebar.boundingBox())?.width ?? 0).toBeCloseTo(232, 0);

  await page.setViewportSize({ width: 390, height: 844 });
  const menu = page.getByRole('button', { name: '打开功能导航', exact: true });
  await expect(menu).toHaveAttribute('aria-expanded', 'false');
  await menu.click();
  await expect(menu).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('.drawer-shade')).toBeVisible();
  await expect(page.locator('#workspace-navigation')).not.toHaveAttribute('inert');

  await page.getByTestId('workspace-nav-settings').click();
  await expect(menu).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('.mobile-page-label')).toHaveText('设置');
  await expect(page.getByTestId('workspace-nav-settings')).toHaveAttribute('aria-current', 'page');
});
