import { expect, test } from '@playwright/test';

test('isolates calculator, analysis, and timeline sessions when switching accounts', async ({ page }) => {
  test.setTimeout(60000);
  page.setDefaultTimeout(10000);
  await page.goto('/');

  // Account 1: configure a damage calculation (Amber + hit) and name a timeline project.
  await page.getByTestId('workspace-nav-calculator').click();
  const calculator = page.getByRole('region', { name: '伤害计算', exact: true });
  await calculator.getByRole('button', { name: '选择角色', exact: true }).click();
  await calculator.getByLabel('搜索游戏角色', { exact: true }).fill('安柏');
  await calculator.getByRole('button', { name: '选择安柏', exact: true }).click();
  const amberDialog = page.getByRole('dialog', { name: '安柏', exact: true });
  await amberDialog.getByRole('button', { name: '暂存', exact: true }).click();
  await expect(calculator.getByRole('region', { name: '基础信息', exact: true })).toContainText('安柏');

  await calculator.getByRole('button', { name: '选择伤害', exact: true }).click();
  const hitDialog = page.getByRole('dialog', { name: '选择伤害', exact: true });
  await hitDialog.locator('.hit-options button').first().click();
  await expect(hitDialog).toHaveCount(0);

  // Confirm Analysis in Account 1 sees Account 1's active calculation.
  await page.getByTestId('workspace-nav-analysis').click();
  await expect(page.getByText('暂无可分析的伤害')).toHaveCount(0);
  await expect(page.getByRole('region', { name: '伤害分析', exact: true })).toContainText('安柏');

  // Name a timeline project in Account 1.
  await page.getByTestId('workspace-nav-timeline').click();
  const axisName = page.getByLabel('轴名称', { exact: true });
  await expect(axisName).toBeVisible();
  await axisName.fill('主号时间轴');
  await expect(axisName).toHaveValue('主号时间轴');

  // Switch to a brand new Account 2.
  await page.getByTestId('workspace-nav-account').click();
  await page.getByRole('button', { name: '新建账号', exact: true }).click();
  await expect(page.getByRole('region', { name: '账号管理', exact: true }).locator('h2')).toHaveText('新账号');

  // Calculator in Account 2 must be clean (not showing Account 1's Amber).
  await page.getByTestId('workspace-nav-calculator').click();
  await expect(page.getByRole('button', { name: '选择角色', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: '基础信息', exact: true })).not.toContainText('安柏');

  // Analysis in Account 2 must be empty (not showing Account 1's snapshot).
  await page.getByTestId('workspace-nav-analysis').click();
  await expect(page.getByText('暂无可分析的伤害')).toBeVisible();

  // Timeline in Account 2 must be blank (not showing Account 1's axis name).
  await page.getByTestId('workspace-nav-timeline').click();
  await expect(page.getByLabel('轴名称', { exact: true })).toHaveValue('');

  // Switch back to Account 1: unfinished calculator, analysis, and timeline drafts are restored.
  await page.getByTestId('workspace-nav-account').click();
  await page.getByRole('button', { name: '切换账号（2）', exact: true }).click();
  await page.getByRole('dialog', { name: '账号列表', exact: true }).getByRole('button', { name: '切换账号 我的本地账号', exact: true }).click();

  await page.getByTestId('workspace-nav-calculator').click();
  await expect(page.getByRole('region', { name: '基础信息', exact: true })).toContainText('安柏');

  await page.getByTestId('workspace-nav-analysis').click();
  await expect(page.getByRole('region', { name: '伤害分析', exact: true })).toContainText('安柏');

  await page.getByTestId('workspace-nav-timeline').click();
  await expect(page.getByLabel('轴名称', { exact: true })).toHaveValue('主号时间轴');
});
