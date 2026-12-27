import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { createSampleAccount } from '../../helpers/test-fixtures';
import { clearBrowserState, readActiveAccount, seedVaultAccount } from '../../helpers/vault-browser';

test('isolates multi-account data in IndexedDB and round-trips exported account bundles', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));

  const primary = await createSampleAccount({
    id: 'acct-primary',
    name: '主账号',
    uid: '100000001',
    artifactCount: 15,
  });
  await seedVaultAccount(page, primary);

  await page.getByTestId('workspace-nav-account').click();
  const region = page.getByRole('region', { name: '账号管理', exact: true });
  await expect(region.locator('h2')).toHaveText('主账号');

  await page.getByRole('button', { name: '新建账号', exact: true }).click();
  await region.getByLabel('账号名称', { exact: true }).fill('隔离副号');
  await region.getByLabel('账号名称', { exact: true }).press('Enter');
  await expect(region.locator('h2')).toHaveText('隔离副号');

  await expect.poll(async () => (await readActiveAccount(page)).name, { timeout: 15000 }).toBe('隔离副号');
  const secondaryState = await readActiveAccount(page);
  expect(secondaryState.id).not.toBe('acct-primary');
  expect(secondaryState.artifacts).toHaveLength(0);

  await page.getByRole('button', { name: '切换账号（2）', exact: true }).click();
  const listDialog = page.getByRole('dialog', { name: '账号列表', exact: true });
  await listDialog.getByRole('button', { name: '切换账号 主账号', exact: true }).click();
  await expect(region.locator('h2')).toHaveText('主账号');

  await expect.poll(async () => (await readActiveAccount(page)).id, { timeout: 15000 }).toBe('acct-primary');
  const backToPrimary = await readActiveAccount(page);
  expect(backToPrimary.artifacts).toHaveLength(15);

  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出全部账号', exact: true }).click();
  const bundlePath = info.outputPath('accounts-bundle.json');
  await (await downloadPromise).saveAs(bundlePath);
  const bundleBytes = await readFile(bundlePath);

  await page.getByRole('button', { name: '清空全部账号', exact: true }).click();
  await page.getByRole('dialog', { name: '清空全部账号？', exact: true })
    .getByRole('button', { name: '确认清空全部', exact: true })
    .click();
  await expect(page.getByRole('button', { name: '切换账号（1）', exact: true })).toBeVisible();

  await page.getByLabel('导入账号资料文件', { exact: true }).setInputFiles({
    name: 'accounts-bundle.json',
    mimeType: 'application/json',
    buffer: bundleBytes,
  });
  const importDialog = page.getByRole('dialog', { name: '导入账号', exact: true });
  await importDialog.getByRole('button', { name: '替换全部本地账号', exact: true }).click();
  await importDialog.getByRole('button', { name: '确认替换为 2 个账号', exact: true }).click();
  await expect(page.getByRole('button', { name: '切换账号（2）', exact: true })).toBeVisible();

  await page.reload();
  await page.getByTestId('workspace-nav-account').click();
  await expect(page.getByRole('button', { name: '切换账号（2）', exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test('handles corrupt calculator and timeline documents safely without crashing', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));

  await clearBrowserState(page);
  await page.reload();

  const broken = Buffer.from('{ "broken": true, ', 'utf8');

  await page.getByTestId('workspace-nav-calculator').click();
  const calc = page.getByRole('region', { name: '伤害计算', exact: true });
  await calc.getByLabel('打开伤害计算文件', { exact: true }).setInputFiles({
    name: 'corrupt-calc.json',
    mimeType: 'application/json',
    buffer: broken,
  });
  await expect(page.getByRole('alert').or(page.getByTestId('toast-item')).first()).toBeVisible();
  await expect(page.getByTestId('workspace-nav-characters')).toBeVisible();

  await page.getByTestId('workspace-nav-timeline').click();
  await page.getByLabel('导入轴项目文件', { exact: true }).setInputFiles({
    name: 'corrupt-axis.json',
    mimeType: 'application/json',
    buffer: broken,
  });
  await expect(page.getByRole('alert').or(page.getByTestId('toast-item')).first()).toBeVisible();
  await expect(page.getByLabel('剪辑式时间轴编辑', { exact: true })).toBeVisible();

  expect(errors).toEqual([]);
});
