import { expect, test, type Page } from '@playwright/test';
import { createSampleAccount } from '../../helpers/test-fixtures';
import { readActiveAccount, readActiveVaultRecord, seedVaultAccount } from '../../helpers/vault-browser';

async function cssColor(page: Page, token: string) {
  return page.evaluate(name => {
    const probe = document.createElement('span');
    probe.style.color = `var(${name})`;
    document.body.append(probe);
    const resolved = getComputedStyle(probe).color;
    probe.remove();
    return resolved;
  }, token);
}

test.beforeEach(async ({ page }) => {
  const sample = await createSampleAccount({ artifactCount: 30 });
  await seedVaultAccount(page, sample);
});

test('filters, searches, persists character favorites, and updates weapon configuration', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));

  await page.getByTestId('workspace-nav-characters').click();
  await expect(page.getByTestId('character-card').first()).toBeVisible();

  const search = page.getByLabel('搜索账号角色', { exact: true });
  await search.fill('安柏');
  await expect(page.getByTestId('character-card')).toHaveCount(1);
  await search.fill('');

  const anemoEdge = await cssColor(page, '--element-anemo-primary');
  const hydroEdge = await cssColor(page, '--element-hydro-primary');
  const filterButton = page.getByRole('button', { name: /^筛选/ });
  await filterButton.hover();
  await expect(filterButton).toHaveCSS('border-top-color', anemoEdge);
  await filterButton.click();
  const filterDialog = page.getByRole('dialog', { name: '筛选角色', exact: true });
  const pyroChoice = filterDialog.getByRole('button', { name: '火', exact: true });
  await pyroChoice.hover();
  await expect(pyroChoice).toHaveCSS('border-top-color', anemoEdge);
  await pyroChoice.click();
  await filterDialog.getByRole('button', { name: '完成', exact: true }).click();
  await expect(page.getByTestId('character-card')).toHaveCount(3);

  await page.getByRole('button', { name: /^筛选/ }).click();
  await filterDialog.getByRole('button', { name: '重置筛选', exact: true }).click();
  await filterDialog.getByRole('button', { name: '完成', exact: true }).click();

  await page.getByRole('button', { name: '查看安柏详情', exact: true }).click();
  const roleDialog = page.getByRole('dialog', { name: '安柏', exact: true });
  const weaponButton = roleDialog.getByRole('button', { name: '更换武器', exact: true });
  await weaponButton.hover();
  await expect(weaponButton.getByTestId('card-replace-layer')).toHaveCSS('visibility', 'visible');
  const flowerCard = roleDialog.getByTestId('equipment-artifact-card').first();
  await flowerCard.getByRole('button', { name: '查看生之花详情', exact: true }).hover({ position: { x: 140, y: 20 } });
  await expect(flowerCard).toHaveCSS('border-top-color', anemoEdge);
  const flowerReplace = flowerCard.getByRole('button', { name: '替换生之花', exact: true });
  await flowerReplace.hover();
  await expect(flowerCard).toHaveCSS('border-top-color', hydroEdge);
  await expect(flowerReplace.getByTestId('card-replace-layer')).toHaveCSS('visibility', 'visible');
  const favorite = roleDialog.getByRole('button', { name: '设置安柏收藏', exact: true });
  await favorite.click();
  await expect(favorite).toHaveAttribute('aria-description', '1级收藏');

  await roleDialog.getByRole('button', { name: '更换武器', exact: true }).click();
  const weaponDialog = page.getByRole('dialog', { name: '选择武器', exact: true });
  await weaponDialog.getByLabel('搜索装备武器', { exact: true }).fill('天空之翼');
  await weaponDialog.getByRole('button', { name: '天空之翼', exact: true }).click();
  await roleDialog.getByRole('button', { name: '保存', exact: true }).click();
  await expect(roleDialog.getByRole('button', { name: '保存', exact: true })).toBeDisabled();
  await expect.poll(async () =>
    (await readActiveAccount(page)).characters.find(entry => entry.id === 'char-amber')?.build?.weapon?.id, { timeout: 20000 }).toBe('skywardharp');
  await page.keyboard.press('Escape');

  await page.reload();
  await page.getByTestId('workspace-nav-characters').click();
  await expect(page.getByTestId('character-card').nth(0)).toContainText('薇斯纳');
  await expect(page.getByTestId('character-card').nth(1)).toContainText('枫原万叶');
  await expect(page.getByTestId('character-card').nth(2)).toContainText('安柏');
  await page.getByRole('button', { name: '查看安柏详情', exact: true }).click();
  await expect(roleDialog.getByRole('button', { name: '设置安柏收藏', exact: true })).toHaveAttribute('aria-description', '1级收藏');

  const saved = await readActiveAccount(page);
  const amber = saved.characters.find(entry => entry.id === 'char-amber');
  expect(amber?.build?.weapon?.id).toBe('skywardharp');
  expect(errors).toEqual([]);
});

test('manages artifact combinations, inspects artifact references, saves detached copies, and applies combos', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));

  await page.getByTestId('workspace-nav-combinations').click();
  await expect(page.getByTestId('combination-row')).toHaveCount(2);

  await page.getByTestId('combination-open').first().click();
  const comboDialog = page.getByRole('dialog', { name: '编辑组合', exact: true });
  const comboFavorite = comboDialog.getByRole('button', { name: '设置组合收藏', exact: true });
  await comboFavorite.click();
  await expect(comboFavorite).toHaveAttribute('aria-description', '1级收藏');
  await expect(page.getByTestId('combination-row').getByTestId('combination-favorite').first()).toBeVisible();
  await expect.poll(async () =>
    (await readActiveVaultRecord(page)).extras.combinations.some(item => item.favorite === 1)).toBe(true);
  await page.keyboard.press('Escape');

  await page.reload();
  await page.getByTestId('workspace-nav-combinations').click();
  await expect(page.getByTestId('combination-row').getByTestId('combination-favorite').first()).toBeVisible();

  await page.getByTestId('workspace-nav-artifacts').click();
  await page.getByRole('button', { name: '手动添加圣遗物', exact: true }).click();
  const manualDialog = page.getByRole('dialog', { name: '手动添加圣遗物', exact: true });
  const catalogTrigger = manualDialog.getByTestId('catalog-trigger');
  const hydroEdge = await cssColor(page, '--element-hydro-primary');
  await catalogTrigger.hover();
  await expect(catalogTrigger).toHaveCSS('border-top-color', hydroEdge);
  await expect(catalogTrigger).toHaveCSS('cursor', 'pointer');
  const disabledCursor = await catalogTrigger.evaluate(el => {
    const btn = el as HTMLButtonElement;
    btn.disabled = true;
    const value = getComputedStyle(btn).cursor;
    btn.disabled = false;
    return value;
  });
  expect(disabledCursor).toBe('default');
  await page.keyboard.press('Escape');
  await expect(manualDialog).toHaveCount(0);

  const amberFlower = page.locator('[data-testid="inventory-card"][data-artifact-id="art-amber-flower"]');
  await amberFlower.click();
  const detailDialog = page.locator('dialog[data-testid="artifact-detail-dialog"][open]');
  await expect(detailDialog.getByRole('group', { name: '角色', exact: true }).getByRole('button', { name: '安柏', exact: true })).toBeVisible();
  await expect(detailDialog.getByRole('group', { name: '圣遗物组合', exact: true }).getByRole('button')).toHaveCount(1);

  const countBefore = (await readActiveAccount(page)).artifacts.length;
  await detailDialog.getByRole('button', { name: '另存', exact: true }).click();
  await expect(detailDialog).toHaveCount(0);
  await expect.poll(async () => (await readActiveAccount(page)).artifacts.length).toBe(countBefore + 1);

  await page.getByTestId('workspace-nav-characters').click();
  await page.getByRole('button', { name: '查看琴详情', exact: true }).click();
  const jeanDialog = page.getByRole('dialog', { name: '琴', exact: true });
  await jeanDialog.getByRole('button', { name: '应用组合', exact: true }).click();
  const picker = page.getByRole('dialog', { name: '选择圣遗物组合', exact: true });
  await picker.getByRole('button', { name: '应用组合', exact: true }).first().click();
  await expect(picker).toHaveCount(0);
  await expect(jeanDialog.getByRole('button', { name: '查看生之花详情', exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test('creates, edits, and deletes a saved team with reload persistence', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));

  await page.getByTestId('workspace-nav-team').click();
  const library = page.getByRole('region', { name: '队伍', exact: true });
  await expect(library.getByTestId('team-row')).toHaveCount(2);

  await library.getByTestId('library-toolbar').getByRole('button', { name: '新建队伍', exact: true }).click();
  const newTeam = page.getByRole('dialog', { name: '新建队伍', exact: true });
  await newTeam.getByRole('button', { name: '选择队员1', exact: true }).click();
  const picker = page.getByRole('dialog', { name: '选择队员', exact: true });
  await picker.getByLabel('搜索角色配置', { exact: true }).fill('安柏');
  await picker.getByRole('button', { name: '选择安柏首选配置', exact: true }).click();
  await expect(picker).toHaveCount(0);
  await expect(newTeam.getByLabel('队伍名称', { exact: true })).toHaveValue('安柏');
  await newTeam.getByLabel('队伍名称', { exact: true }).fill('测试新建队');
  await newTeam.getByRole('button', { name: '保存', exact: true }).click();

  const detail = page.getByRole('dialog', { name: '队伍详情', exact: true });
  const anemoEdge = await cssColor(page, '--element-anemo-primary');
  const hydroEdge = await cssColor(page, '--element-hydro-primary');
  const memberCard = detail.locator('[data-testid="team-slot"][data-slot="1"]').getByTestId('configuration-row');
  await memberCard.getByRole('button', { name: '查看安柏的配置详情', exact: true }).hover({ position: { x: 180, y: 12 } });
  await expect(memberCard).toHaveCSS('border-top-color', anemoEdge);
  const memberReplace = memberCard.getByRole('button', { name: '选择安柏的角色配置', exact: true });
  await memberReplace.hover();
  await expect(memberCard).toHaveCSS('border-top-color', hydroEdge);
  await expect(memberReplace.getByTestId('card-replace-layer')).toHaveCSS('visibility', 'visible');
  const emptySlot = detail.getByRole('button', { name: '选择队员2', exact: true });
  await emptySlot.hover();
  await expect(emptySlot).toHaveCSS('border-top-color', hydroEdge);
  await expect(detail.getByLabel('队伍名称', { exact: true })).toHaveValue('测试新建队');
  await detail.getByLabel('队伍名称', { exact: true }).fill('测试已改名');
  await detail.getByRole('button', { name: '保存', exact: true }).click();
  await detail.getByRole('button', { name: '关闭队伍详情', exact: true }).click();

  await expect(library.getByTestId('team-row')).toHaveCount(3);
  await expect(library.getByTestId('team-row').first()).toContainText('测试已改名');
  await expect.poll(async () =>
    (await readActiveVaultRecord(page)).extras.teams.some(team => team.name === '测试已改名')).toBe(true);
  await page.reload();
  await page.getByTestId('workspace-nav-team').click();
  await expect(library.getByTestId('team-row')).toHaveCount(3);
  await expect(library.getByTestId('team-row').first()).toContainText('测试已改名');

  await library.getByTestId('team-row').filter({ hasText: '测试已改名' }).click();
  await expect(detail).toBeVisible();
  await detail.getByRole('button', { name: '删除', exact: true }).click();
  await page.getByRole('dialog', { name: '删除队伍？', exact: true }).getByRole('button', { name: '删除', exact: true }).click();
  await expect(library.getByTestId('team-row')).toHaveCount(2);
  expect(errors).toEqual([]);
});
