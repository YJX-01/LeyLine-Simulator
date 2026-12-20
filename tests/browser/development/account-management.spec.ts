import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';

test('supports modal account switching, team isolation, full-vault backup/clear, Mona JSON export, and responsive layout', async ({ page, context }, info) => {
  test.setTimeout(60000);
  await context.grantPermissions(['clipboard-read']);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));

  await page.goto('/');
  const accountNav = page.getByTestId('workspace-nav-account');
  await expect(accountNav).toHaveText('账号');

  await accountNav.click();
  const accountRegion = page.getByRole('region', { name: '账号管理', exact: true });
  await expect(accountRegion).toBeVisible();
  expect(await accountRegion.innerText()).not.toContain('·');

  await accountRegion.getByLabel('账号名称', { exact: true }).fill('官服主号');
  await accountRegion.getByLabel('账号名称', { exact: true }).press('Enter');
  await accountRegion.getByLabel('账号备注', { exact: true }).fill('深渊主力');
  await accountRegion.getByLabel('账号备注', { exact: true }).press('Enter');
  await expect(accountRegion.locator('h2')).toHaveText('官服主号');
  await expect(accountNav).toHaveText('账号');
  await expect(accountRegion.locator('.account-status')).toHaveCount(0);

  // Create one physical artifact and a team in account 1.
  await page.getByTestId('workspace-nav-artifacts').click();
  await page.getByRole('button', { name: '手动添加圣遗物', exact: true }).click();
  const artifactDialog = page.getByRole('dialog', { name: '手动添加圣遗物', exact: true });
  await artifactDialog.getByRole('button', { name: '选择套装', exact: true }).click();
  await page.getByLabel('搜索套装', { exact: true }).fill('绝缘之旗印');
  await page.getByRole('dialog', { name: '选择套装', exact: true }).getByRole('button', { name: '绝缘之旗印', exact: true }).click();
  await artifactDialog.getByLabel('副词条 1', { exact: true }).click();
  await artifactDialog.getByRole('group', { name: '副词条 1选项', exact: true }).getByRole('button', { name: '暴击率', exact: true }).click();
  await artifactDialog.getByLabel('副词条 1 数值', { exact: true }).fill('7.0');
  await artifactDialog.getByRole('button', { name: '预览词条', exact: true }).click();
  await artifactDialog.getByRole('button', { name: '确认入库', exact: true }).click();
  await expect(page.locator('.inventory-card')).toHaveCount(1);

  // Library filters are scoped to the active account and return with it.
  const artifactSearch = page.getByLabel('搜索圣遗物', { exact: true });
  await artifactSearch.fill('绝缘之旗印');
  await expect(artifactSearch).toHaveValue('绝缘之旗印');

  await page.getByTestId('workspace-nav-team').click();
  await page.locator('.library-empty').getByRole('button', { name: '新建队伍', exact: true }).click();
  const teamDialog = page.getByRole('dialog', { name: '新建队伍', exact: true });
  await teamDialog.getByRole('button', { name: '选择队员1', exact: true }).click();
  const picker = page.getByRole('dialog', { name: '选择队员', exact: true });
  await picker.getByLabel('搜索游戏角色', { exact: true }).fill('安柏');
  await picker.getByRole('button', { name: '选择安柏', exact: true }).click();
  const amberDialog = page.getByRole('dialog', { name: '安柏', exact: true });
  await amberDialog.getByRole('button', { name: '1命', exact: true }).click();
  await amberDialog.getByRole('button', { name: '保存', exact: true }).click();
  await teamDialog.getByRole('button', { name: '保存', exact: true }).click();
  await page.getByRole('dialog', { name: '队伍详情', exact: true }).getByRole('button', { name: '关闭队伍详情', exact: true }).click();
  await expect(page.locator('.team-row')).toHaveCount(1);

  // Switch to a second built-in account and confirm teams and artifacts are isolated.
  await accountNav.click();
  await page.getByRole('button', { name: '新建账号', exact: true }).click();
  await accountRegion.getByLabel('账号名称', { exact: true }).fill('小号');
  await accountRegion.getByLabel('账号名称', { exact: true }).press('Enter');
  await expect(accountRegion.locator('h2')).toHaveText('小号');
  await expect(accountNav).toHaveText('账号');
  await page.getByTestId('workspace-nav-team').click();
  await expect(page.locator('.team-row')).toHaveCount(0);
  await page.getByTestId('workspace-nav-artifacts').click();
  await expect(page.getByLabel('搜索圣遗物', { exact: true })).toHaveValue('');

  // Reload and verify IndexedDB multi-account state survives; switch via modal with search.
  await page.reload();
  await expect(page.getByTestId('workspace-nav-account')).toHaveText('账号');
  await page.getByTestId('workspace-nav-account').click();
  await expect(accountRegion.locator('h2')).toHaveText('小号');

  await page.getByRole('button', { name: '切换账号（2）', exact: true }).click();
  const listDialog = page.getByRole('dialog', { name: '账号列表', exact: true });
  await expect(listDialog).toBeVisible();
  await listDialog.getByLabel('搜索账号', { exact: true }).fill('深渊主力');
  await expect(listDialog.locator('.account-card')).toHaveCount(1);
  await listDialog.getByRole('button', { name: '切换账号 官服主号', exact: true }).click();
  await expect(listDialog).toHaveCount(0);
  await expect(accountRegion.locator('h2')).toHaveText('官服主号');
  await expect(accountRegion.getByLabel('账号备注', { exact: true })).toHaveValue('深渊主力');

  // Verify Mona JSON export (download & clipboard copy with inline feedback + permission-denied fallback).
  const artifactLibraryRow = accountRegion.locator('.operation-row', { hasText: '圣遗物库' });
  await expect(artifactLibraryRow.getByRole('button', { name: '导入圣遗物', exact: true })).toBeVisible();
  const monaDownloadPromise = page.waitForEvent('download');
  await artifactLibraryRow.getByRole('button', { name: '导出圣遗物', exact: true }).click();
  const monaPath = info.outputPath('exported-mona.json');
  await (await monaDownloadPromise).saveAs(monaPath);
  const monaJson = JSON.parse(await readFile(monaPath, 'utf8'));
  expect(monaJson.version).toBe('1');
  expect(monaJson.flower).toHaveLength(1);
  expect(monaJson.flower[0].setName).toBe('emblemOfSeveredFate');

  await page.evaluate(() => {
    Object.defineProperty(navigator.clipboard, 'writeText', {
      configurable: true,
      value: () => Promise.reject(new DOMException('Write permission denied.', 'NotAllowedError')),
    });
  });
  const copyMonaBtn = artifactLibraryRow.getByRole('button', { name: '复制圣遗物', exact: true });
  await copyMonaBtn.click();
  await expect(copyMonaBtn).toHaveText('已复制');
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(JSON.parse(copied).flower).toHaveLength(1);

  // Clone current account, verify copy, test granular clear (artifacts only), and delete without top toast.
  await page.getByRole('button', { name: '复制此账号', exact: true }).click();
  await expect(accountRegion.locator('h2')).toHaveText('官服主号 副本');
  await page.getByRole('button', { name: '清空此账号', exact: true }).click();
  const clearDialog = page.getByRole('dialog', { name: '清空「官服主号 副本」', exact: true });
  await clearDialog.getByLabel(/角色与备选配置/).uncheck();
  await clearDialog.getByLabel(/展柜快照/).uncheck();
  await clearDialog.getByLabel(/圣遗物组合/).uncheck();
  await clearDialog.getByLabel(/队伍/).uncheck();
  await clearDialog.getByRole('button', { name: '确认清空', exact: true }).click();
  await expect(artifactLibraryRow.getByRole('button', { name: '导出圣遗物', exact: true })).toBeDisabled();
  await expect(artifactLibraryRow.getByRole('button', { name: '复制圣遗物', exact: true })).toBeDisabled();
  await expect(accountRegion.getByRole('button', { name: '圣遗物 0', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '删除此账号', exact: true }).click();
  await page.getByRole('dialog', { name: '删除此账号？', exact: true }).getByRole('button', { name: '确认删除', exact: true }).click();
  await expect(accountRegion.locator('.account-status')).toHaveCount(0);

  // Export all accounts, clear all accounts, and restore via bundle import.
  const allDownloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出全部账号', exact: true }).click();
  const allPath = info.outputPath('all-accounts.json');
  await (await allDownloadPromise).saveAs(allPath);
  const allBytes = await readFile(allPath);

  await page.getByRole('button', { name: '清空全部账号', exact: true }).click();
  await page.getByRole('dialog', { name: '清空全部账号？', exact: true }).getByRole('button', { name: '确认清空全部', exact: true }).click();
  await expect(page.getByRole('button', { name: '切换账号（1）', exact: true })).toBeVisible();

  await page.getByLabel('导入账号资料文件', { exact: true }).setInputFiles({
    name: 'all-accounts.json',
    mimeType: 'application/json',
    buffer: allBytes,
  });
  const importDialog = page.getByRole('dialog', { name: '导入账号', exact: true });
  await importDialog.getByRole('button', { name: '替换全部本地账号', exact: true }).click();
  await importDialog.getByRole('button', { name: '确认替换为 2 个账号', exact: true }).click();
  await expect(page.getByRole('button', { name: '切换账号（2）', exact: true })).toBeVisible();

  // Check desktop and mobile layout widths without horizontal overflow.
  await page.setViewportSize({ width: 1280, height: 900 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(errors).toEqual([]);
});
