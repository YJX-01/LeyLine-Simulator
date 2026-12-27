import { expect, test } from '@playwright/test';
import {
  createSampleEnkaResponse,
  createSampleMonaExport,
  serializeMonaExport,
} from '../../helpers/test-fixtures';
import { clearBrowserState, readActiveAccount } from '../../helpers/vault-browser';

test.beforeEach(async ({ page }) => {
  await clearBrowserState(page);
  await page.reload();
});

test('imports generated Mona JSON with preview, filtering, sorting, density toggle, and IndexedDB persistence', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));

  const monaDoc = createSampleMonaExport(20);
  const monaBuffer = serializeMonaExport(monaDoc);
  const featherCount = monaDoc.feather.length;

  await page.getByTestId('workspace-nav-artifacts').click();
  await page.getByRole('button', { name: '莫娜导入', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '导入莫娜圣遗物', exact: true });
  await expect(dialog).toBeVisible();

  const fileInput = dialog.getByLabel('导入莫娜圣遗物文件', { exact: true });
  await fileInput.dispatchEvent('cancel', { bubbles: true });
  await expect(dialog).toBeVisible();

  await fileInput.setInputFiles({
    name: 'sample-mona.json',
    mimeType: 'application/json',
    buffer: monaBuffer,
  });

  const preview = dialog.getByLabel('莫娜导入预览', { exact: true });
  await expect(preview).toContainText('新增 20 件');
  await expect(preview).toContainText('1 件套装待核对');
  expect((await readActiveAccount(page)).artifacts).toHaveLength(0);

  const slotGroup = dialog.getByRole('group', { name: '预览部位筛选', exact: true });
  await slotGroup.getByRole('button', { name: '死之羽', exact: true }).click();
  await expect(dialog.getByTestId('library-result-count')).toContainText(`${featherCount} 件圣遗物`);
  await slotGroup.getByRole('button', { name: '全部', exact: true }).click();

  await dialog.getByRole('button', { name: '确认导入 20 件圣遗物', exact: true }).click();
  await expect(dialog).toHaveCount(0);

  await expect.poll(async () => (await readActiveAccount(page)).artifacts.length).toBe(20);
  const saved = await readActiveAccount(page);
  expect(saved.artifacts).toHaveLength(20);
  expect(saved.artifacts.filter(item => item.mona?.setIdentityPending)).toHaveLength(1);

  const mainSlotTabs = page.getByRole('group', { name: '筛选圣遗物部位', exact: true });
  await mainSlotTabs.getByRole('button', { name: '死之羽', exact: true }).click();
  const inventoryRegion = page.getByRole('region', { name: '圣遗物库存浏览', exact: true });
  await expect(inventoryRegion.getByTestId('library-result-count')).toContainText(`${featherCount} 件圣遗物`);
  await mainSlotTabs.getByRole('button', { name: '全部部位', exact: true }).click();

  await page.getByRole('button', { name: '排序', exact: true }).click();
  const sortDialog = page.getByRole('dialog', { name: '圣遗物排序', exact: true });
  await sortDialog.getByRole('button', { name: '等级', exact: true }).click();
  await sortDialog.getByRole('button', { name: '完成', exact: true }).click();

  const density = page.getByRole('group', { name: '卡片密度', exact: true });
  await density.getByRole('button', { name: '紧凑', exact: true }).click();
  await expect(page.getByTestId('inventory-card').first()).toHaveAttribute('data-density', 'compact');
  await density.getByRole('button', { name: '疏松', exact: true }).click();
  await expect(page.getByTestId('inventory-card').first()).toHaveAttribute('data-density', 'relaxed');

  await page.reload();
  await page.getByTestId('workspace-nav-artifacts').click();
  await expect(inventoryRegion.getByTestId('library-result-count')).toContainText('20 件圣遗物');
  expect((await readActiveAccount(page)).artifacts).toHaveLength(20);

  await page.getByRole('button', { name: '莫娜导入', exact: true }).click();
  await fileInput.setInputFiles({
    name: 'sample-mona.json',
    mimeType: 'application/json',
    buffer: monaBuffer,
  });
  await expect(preview).toContainText('已存在 20 件');
  await expect(dialog.getByRole('button', { name: '确认导入 0 件圣遗物', exact: true })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('intercepts Enka showcase API and imports snapshot characters without touching inventory', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));

  const uid = '100000001';
  const payload = createSampleEnkaResponse(uid);
  await page.route(`**/api/enka/${uid}`, route => route.fulfill({ json: payload }));

  await page.getByTestId('workspace-nav-characters').click();
  await page.getByRole('button', { name: '展柜导入', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '从角色展柜导入', exact: true });
  await dialog.getByLabel('游戏 UID', { exact: true }).fill(uid);
  await dialog.getByRole('button', { name: '查询角色展柜', exact: true }).click();

  await expect(dialog.getByTestId('enka-import-row')).toHaveCount(4);
  await dialog.getByRole('button', { name: '清空选择', exact: true }).click();
  await expect(dialog.getByRole('button', { name: '确认导入 0 位角色', exact: true })).toBeDisabled();
  await dialog.getByRole('button', { name: '全选', exact: true }).click();
  await expect(dialog.locator('[data-testid="enka-import-row"][aria-pressed="true"]')).toHaveCount(4);

  await dialog.getByRole('button', { name: '仅保存展柜', exact: true }).click();
  expect((await readActiveAccount(page)).characters).toHaveLength(0);

  await dialog.getByRole('button', { name: '确认导入 4 位角色', exact: true }).click();
  await expect(dialog).toHaveCount(0);

  await expect.poll(async () => (await readActiveAccount(page)).characters.length).toBe(4);
  const saved = await readActiveAccount(page);
  expect(saved.characters).toHaveLength(4);
  expect(saved.artifacts).toHaveLength(0);
  await expect(page.getByTestId('character-card')).toHaveCount(4);
  expect(errors).toEqual([]);
});

test('validates empty manual artifact form and saves a legal five-star piece', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));

  await page.getByTestId('workspace-nav-artifacts').click();
  await page.getByRole('button', { name: '手动添加圣遗物', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '手动添加圣遗物', exact: true });

  await dialog.getByRole('button', { name: '预览词条', exact: true }).click();
  await expect(dialog).toBeVisible();
  expect((await readActiveAccount(page)).artifacts).toHaveLength(0);

  await dialog.getByRole('button', { name: '选择套装', exact: true }).click();
  const setDialog = page.getByRole('dialog', { name: '选择套装', exact: true });
  await setDialog.getByLabel('搜索套装', { exact: true }).fill('绝缘之旗印');
  await setDialog.getByRole('button', { name: '绝缘之旗印', exact: true }).click();

  await dialog.getByLabel('部位', { exact: true }).click();
  await dialog.getByRole('group', { name: '部位选项', exact: true }).getByRole('button', { name: '生之花', exact: true }).click();
  await dialog.getByLabel('副词条 1', { exact: true }).click();
  await dialog.getByRole('group', { name: '副词条 1选项', exact: true }).getByRole('button', { name: '暴击率', exact: true }).click();
  await dialog.getByLabel('副词条 1 数值', { exact: true }).fill('7.0');
  await dialog.getByLabel('圣遗物别名', { exact: true }).fill('手动测试花');

  await dialog.getByRole('button', { name: '预览词条', exact: true }).click();
  await expect(dialog.getByRole('button', { name: '确认入库', exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: '确认入库', exact: true }).click();
  await expect(dialog).toHaveCount(0);

  await expect.poll(async () => (await readActiveAccount(page)).artifacts.length).toBe(1);
  const saved = await readActiveAccount(page);
  expect(saved.artifacts).toHaveLength(1);
  expect(saved.artifacts[0].alias).toBe('手动测试花');
  expect(saved.artifacts[0].real?.mainStat).toBe('hp');
  await expect(page.getByTestId('inventory-card')).toHaveCount(1);
  expect(errors).toEqual([]);
});
