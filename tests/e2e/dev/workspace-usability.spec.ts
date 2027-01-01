import { expect, test } from '@playwright/test';
import { assertLoadedImages } from '../../helpers/e2e-browser';
import { createSampleAccount } from '../../helpers/test-fixtures';
import { readActiveVaultRecord, seedVaultAccount } from '../../helpers/vault-browser';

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
  ['compendium', '图鉴'],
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
    if (['characters', 'loadouts', 'artifacts', 'combinations', 'team', 'compendium'].includes(id)) {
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

test('browses character, weapon, and artifact compendium dialogs with live scaling and zero account mutations', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));

  await seedVaultAccount(page, await createSampleAccount({ artifactCount: 15 }));
  const accountBefore = await readActiveVaultRecord(page);

  const utilityButtons = page.locator('.nav-utilities > button');
  await expect(utilityButtons.nth(0)).toHaveAttribute('data-testid', 'workspace-nav-compendium');
  await expect(utilityButtons.nth(1)).toHaveAttribute('data-testid', 'workspace-nav-account');
  await utilityButtons.nth(0).click();
  await expect(page.getByRole('heading', { level: 1, name: '图鉴' })).toBeVisible({ timeout: 20000 });

  const characterCatalog = page.locator('.catalog-browser').filter({ has: page.getByRole('textbox', { name: '搜索角色' }) });
  const characterCount = characterCatalog.getByTestId('catalog-browser-count');
  await expect(characterCount).toHaveText(/^\d+ 角色$/, { timeout: 20000 });

  const hydroShortcut = characterCatalog.getByRole('group', { name: '按元素筛选' }).getByRole('button', { name: '水元素', exact: true });
  await hydroShortcut.click();
  const characterSearch = characterCatalog.getByRole('textbox', { name: '搜索角色' });
  await characterSearch.fill('芙宁娜');
  await expect(characterCount).toHaveText(/^1 角色 \/ 共 \d+ 角色$/);

  const furinaTrigger = characterCatalog.getByRole('button', { name: '查看芙宁娜', exact: true });
  await furinaTrigger.click();
  const charDialog = page.getByRole('dialog', { name: '芙宁娜', exact: true });
  await expect(charDialog).toBeVisible();

  const hpValue = charDialog.locator('.compendium-stat-cell').filter({ hasText: '生命值' }).locator('strong');
  const hpLv90 = (await hpValue.innerText()).trim();
  await charDialog.locator('summary[aria-label="角色等级"]').click();
  await charDialog.getByRole('button', { name: '角色等级 80', exact: true }).click();
  await expect(hpValue).not.toHaveText(hpLv90);

  const normalSection = charDialog.getByTestId('compendium-skill-normal');
  const skillSection = charDialog.getByTestId('compendium-skill-skill');
  const burstSection = charDialog.getByTestId('compendium-skill-burst');
  await expect(burstSection.locator('.compendium-buff-card').first()).toBeVisible();

  const skillTable = skillSection.locator('.compendium-detail-table');
  const skillTableLv10 = await skillTable.innerText();
  await skillSection.getByRole('button', { name: '提高孤心沙龙等级', exact: true }).click();
  await expect(skillSection.getByRole('spinbutton', { name: '孤心沙龙等级', exact: true })).toHaveValue('11');
  await expect(normalSection.getByRole('spinbutton', { name: '独舞之邀等级', exact: true })).toHaveValue('10');
  await expect.poll(() => skillTable.innerText()).not.toBe(skillTableLv10);

  const actionToggle = normalSection.getByRole('button', { name: '展开详情', exact: true }).first();
  const actionDetailId = await actionToggle.getAttribute('aria-controls');
  const stableToggle = normalSection.locator(`button[aria-controls="${actionDetailId}"]`);
  await stableToggle.click();
  await expect(stableToggle).toHaveAttribute('aria-expanded', 'true');
  await expect(normalSection.locator(`[id="${actionDetailId}"]`)).toContainText('取消帧矩阵');

  await page.keyboard.press('Escape');
  await expect(charDialog).toHaveCount(0);
  await expect(furinaTrigger).toBeFocused();

  const tabs = page.getByRole('group', { name: '图鉴分类' });
  await tabs.getByRole('button', { name: '武器', exact: true }).click();
  const weaponCatalog = page.locator('.catalog-browser').filter({ has: page.getByRole('textbox', { name: '搜索武器' }) });
  await weaponCatalog.getByRole('group', { name: '按武器类型筛选' }).getByRole('button', { name: '长柄武器', exact: true }).click();
  await weaponCatalog.getByRole('textbox', { name: '搜索武器' }).fill('护摩之杖');
  await weaponCatalog.getByRole('button', { name: '查看护摩之杖', exact: true }).click();
  const weaponDialog = page.getByRole('dialog', { name: '护摩之杖', exact: true });
  const weaponBuffGrid = weaponDialog.locator('.compendium-buff-grid');
  await expect(weaponBuffGrid).toBeVisible();
  const r1BuffText = await weaponBuffGrid.innerText();
  await weaponDialog.getByRole('group', { name: '武器精炼' }).getByRole('button', { name: '精炼5阶', exact: true }).click();
  await expect.poll(() => weaponBuffGrid.innerText()).not.toBe(r1BuffText);
  await page.keyboard.press('Escape');

  await tabs.getByRole('button', { name: '角色', exact: true }).click();
  await expect(characterSearch).toHaveValue('芙宁娜');
  await expect(hydroShortcut).toHaveAttribute('aria-pressed', 'true');

  await tabs.getByRole('button', { name: '圣遗物', exact: true }).click();
  const artifactCatalog = page.locator('.catalog-browser').filter({ has: page.getByRole('textbox', { name: '搜索圣遗物' }) });
  await artifactCatalog.getByRole('textbox', { name: '搜索圣遗物' }).fill('黄金剧团');
  await artifactCatalog.getByRole('button', { name: '查看黄金剧团', exact: true }).click();
  const artifactDialog = page.getByRole('dialog', { name: '黄金剧团', exact: true });
  await expect(artifactDialog.locator('.compendium-piece-chip')).toHaveCount(5);
  await expect(artifactDialog.locator('.compendium-section')).toHaveCount(2);
  await expect(artifactDialog.locator('.compendium-buff-card').first()).toBeVisible();
  await assertLoadedImages(page, '[role="dialog"] img');
  await page.keyboard.press('Escape');

  expect(errors).toEqual([]);
  expect(await readActiveVaultRecord(page)).toEqual(accountBefore);
});
