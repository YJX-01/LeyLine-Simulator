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
