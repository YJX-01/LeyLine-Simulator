import { createDefaultEnemy } from '@leyline/engine';
import { expect, test } from '@playwright/test';
import {
  createLegalArtifact,
  createSampleAccount,
  loadTestBuild,
} from '../../helpers/test-fixtures';
import { seedVaultAccount } from '../../helpers/vault-browser';

async function seedOptimizerAccount() {
  const sample = await createSampleAccount({
    artifactCount: 15,
    characterIds: ['jean', 'bennett', 'kaeya'],
  });
  const slots = ['flower', 'plume', 'sands', 'goblet', 'circlet'] as const;
  const mains = {
    flower: 'hp',
    plume: 'attack',
    sands: 'attackPercent',
    goblet: 'anemoBonus',
    circlet: 'critRate',
  } as const;
  const sets = [
    { setId: 'gladiatorsfinale', name: '角斗士的终幕礼' },
    { setId: 'shimenawasreminiscence', name: '追忆之注连' },
  ] as const;

  let seq = 1;
  for (const setInfo of sets) {
    for (const slot of slots) {
      const piece = createLegalArtifact({
        id: `art-opt-${setInfo.setId}-${slot}`,
        setId: setInfo.setId,
        slot,
        rarity: 5,
        level: 20,
        mainStat: mains[slot],
        substats: ['critRate', 'critDamage', 'attackPercent', 'energyRecharge'],
        seed: 7100 + seq * 31,
      });
      sample.account.artifacts.push({
        id: piece.id,
        name: `${setInfo.name} · ${slot}`,
        slot,
        attack: 0,
        rollSource: 'manual',
        real: piece,
      });
      seq += 1;
    }
  }
  return sample;
}

async function loadJeanInCalculator(page: import('@playwright/test').Page) {
  const build = await loadTestBuild('jean', 'primordialjadecutter', {
    level: 90,
    ascension: 6,
    weaponLevel: 90,
    weaponAscension: 6,
    refinement: 1,
    talents: { normal: 9, skill: 9, burst: 9 },
  });
  const enemy = createDefaultEnemy();
  await page.evaluate(async ({ payload, baseEnemy }) => {
    // @ts-expect-error Vite browser source URL.
    const { createDamageCalculation } = await import('/src/entities/combat/index.ts');
    // @ts-expect-error Vite browser source URL.
    const { useAccountStore } = await import('/src/entities/account/stores/account.ts');
    // @ts-expect-error Vite browser source URL.
    const { useCalculatorSessionStore } = await import('/src/entities/project/stores/calculator-session.ts');
    const hit = {
      definition: { group: 'characters', id: 'jean', namespace: 'builtin' },
      hitId: 'jean.skill.param1',
    };
    const accountStore = useAccountStore();
    await accountStore.hydrate();
    const doc = createDamageCalculation(payload, { hit, crit: 'expected', reaction: 'none' }, baseEnemy);
    useCalculatorSessionStore().requestImport(accountStore.account.id, doc);
  }, { payload: build, baseEnemy: enemy });

  await page.getByTestId('workspace-nav-calculator').click();
  const calc = page.getByRole('region', { name: '伤害计算', exact: true });
  await expect(calc.getByTestId('calculator-expected')).toHaveText(/[1-9]/, { timeout: 25000 });
  return calc;
}

test('applies an optimized build to the new calculator after restoring the same account ID', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await seedVaultAccount(page, await seedOptimizerAccount());
  const firstCalc = await loadJeanInCalculator(page);
  const enemyLevel = firstCalc.getByLabel('怪物等级', { exact: true });
  await enemyLevel.fill('95');
  await enemyLevel.dispatchEvent('change');
  await expect(firstCalc.getByText('已暂存', { exact: true })).toBeVisible();
  await page.getByTestId('workspace-nav-account').click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出全部账号', exact: true }).click();
  await page.getByLabel('导入账号资料文件', { exact: true }).setInputFiles(await (await download).path());
  const dialog = page.getByRole('dialog', { name: '导入账号', exact: true });
  await dialog.getByRole('button', { name: '替换全部本地账号', exact: true }).click();
  await dialog.getByRole('button', { name: '确认替换为 1 个账号', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const blockedUnload = await page.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(blockedUnload).toBe(false);

  const calc = await loadJeanInCalculator(page);
  const expected = calc.getByTestId('calculator-expected');
  const initial = await expected.innerText();
  await page.getByTestId('workspace-nav-optimizer').click();
  await page.getByRole('button', { name: '开始优化', exact: true }).click();
  await page.getByRole('button', { name: '应用到计算器', exact: true }).first().click({ timeout: 25000 });
  await expect(page.locator('[data-testid="analysis-status-notice"][role="status"]')).toContainText('应用到伤害计算器');
  await page.getByTestId('workspace-nav-calculator').click();
  await expect(expected).toHaveText(/[1-9]/);
  await expect(expected).not.toHaveText(initial);
  expect(errors).toEqual([]);
});

test('renders damage analysis marginals and runs small-pool optimizer with compare, save, and apply', async ({ page }) => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on('console', message => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', error => pageErrors.push(error.message));

  await seedVaultAccount(page, await seedOptimizerAccount());
  const calc = await loadJeanInCalculator(page);
  const initialExpected = await calc.getByTestId('calculator-expected').textContent();

  await page.getByTestId('workspace-nav-analysis').click();
  const analysis = page.getByRole('region', { name: '伤害分析', exact: true });
  await expect(analysis.getByRole('region', { name: '分析对象', exact: true })).toContainText('琴');

  const statGain = analysis.getByRole('region', { name: '词条边际收益', exact: true });
  await expect(statGain.getByTestId('stat-gain-rank-row').first()).toBeVisible({ timeout: 20000 });
  const buffPanel = analysis.getByRole('region', { name: '增益边际贡献', exact: true });
  await expect(buffPanel.getByTestId('buff-contribution-row').first()).toBeVisible();
  const multiplierPanel = analysis.getByRole('region', { name: '乘区归因与双暴', exact: true });
  await multiplierPanel.getByRole('button', { name: '展开乘区明细', exact: true }).click();
  await expect(multiplierPanel.getByTestId('formula-cascade')).toBeVisible();

  await page.getByTestId('workspace-nav-optimizer').click();
  const optimizer = page.getByRole('region', { name: '圣遗物优化', exact: true });
  await expect(optimizer.getByTestId('optimizer-candidate-count')).toContainText('候选圣遗物 25 件');
  await optimizer.getByRole('combobox', { name: '指定 4 件套', exact: true }).selectOption('gladiatorsfinale');
  await optimizer.getByRole('button', { name: '开始优化', exact: true }).click();

  const topCard = optimizer.getByTestId('optimizer-candidate-card').first();
  await expect(topCard).toBeVisible({ timeout: 25000 });
  await topCard.getByRole('button', { name: '归因对比', exact: true }).click();
  const previewBanner = analysis.getByRole('region', { name: '候选方案对比', exact: true });
  await expect(previewBanner).toBeVisible();
  await previewBanner.getByRole('button', { name: '退出对比', exact: true }).click();
  await expect(previewBanner).toHaveCount(0);

  await page.getByTestId('workspace-nav-optimizer').click();
  await topCard.getByRole('button', { name: '存为圣遗物组合', exact: true }).click();
  await expect(page.locator('[data-testid="analysis-status-notice"][role="status"]')).toContainText('圣遗物组合');

  await topCard.getByRole('button', { name: '应用到计算器', exact: true }).click();
  await expect(page.locator('[data-testid="analysis-status-notice"][role="status"]')).toContainText('应用到伤害计算器');
  await page.getByTestId('workspace-nav-calculator').click();
  await expect(calc.getByTestId('calculator-expected')).not.toHaveText(initialExpected!);

  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('completes artifact projection and damage reverse core calculation loops without errors', async ({ page }) => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on('console', message => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', error => pageErrors.push(error.message));

  await seedVaultAccount(page, await seedOptimizerAccount());
  await loadJeanInCalculator(page);

  await page.getByTestId('workspace-nav-projection').click();
  const projection = page.getByRole('region', { name: '圣遗物推演', exact: true });
  await expect(projection.getByRole('region', { name: '分析对象', exact: true })).toContainText('琴');

  await projection.getByRole('button', { name: '圣遗物生成', exact: true }).click();
  const generatorPanel = projection.getByRole('region', { name: '圣遗物生成', exact: true });
  await generatorPanel.getByRole('button', { name: '生成圣遗物', exact: true }).click();
  const generatedResult = generatorPanel.getByRole('region', { name: '生成结果', exact: true });
  await expect(generatedResult.getByTestId('projection-piece-card')).toHaveCount(5, { timeout: 25000 });
  await expect(generatedResult.getByTestId('projection-generated-damage')).toHaveText(/[1-9]/);

  await projection.getByRole('button', { name: '刷本推演', exact: true }).click();
  const evolutionPanel = projection.getByRole('region', { name: '刷本推演', exact: true });
  const maxRuns = evolutionPanel.getByRole('spinbutton', { name: '最大刷本次数', exact: true });
  await maxRuns.fill('20');
  await maxRuns.press('Enter');
  await evolutionPanel.getByRole('button', { name: '开始推演', exact: true }).click();
  await expect(evolutionPanel.getByTestId('projection-kpi-card')).toHaveCount(6, { timeout: 25000 });
  await expect(evolutionPanel.getByRole('img', { name: '圣遗物成长演化曲线', exact: true }).locator('canvas').first()).toBeVisible();

  await page.getByTestId('workspace-nav-reverse').click();
  const reverse = page.getByRole('region', { name: '伤害反推', exact: true });
  await reverse.getByRole('button', { name: '从计算器载入', exact: true }).click();
  await reverse.getByLabel('实测伤害值', { exact: true }).fill('1200');
  await reverse.getByRole('button', { name: '开始反推', exact: true }).click();
  const bestMatch = reverse.locator('[data-testid="reverse-match-card"][data-best="true"]');
  await expect(bestMatch).toBeVisible({ timeout: 25000 });
  await expect(bestMatch.getByTestId('reverse-predicted-value')).toHaveText(/[1-9]/);

  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});
