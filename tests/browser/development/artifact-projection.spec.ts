import { createRuntimeCatalog } from '../../../tools/lib/catalog/runtime-catalog.mjs';
import { catalogSnapshotFields } from '../../helpers/catalog-snapshot-fields';
import { expect, test } from '@playwright/test';
import type { Build, StatKey } from '@leyline/schema';

function makeArtifact(
  id: string,
  slot: Build['artifacts'][number]['slot'],
  setId: string,
  mainStat: StatKey,
  substats: { stat: StatKey; value: number }[] = [],
): Build['artifacts'][number] {
  return {
    id,
    slot,
    setId,
    rarity: 5,
    level: 20,
    mainStat,
    substats,
    inventory: null,
    sourceRefs: [],
  };
}

test('artifact projection navigates from calculator, generates legal 5-star sets, evaluates elixir and simulates farming evolution', async ({ page }) => {
  test.setTimeout(90000);
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on('console', message => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', error => {
    pageErrors.push(error.message);
  });

  const runtime = await createRuntimeCatalog();
  const [baseFields, gladiatorsSet] = await Promise.all([
    catalogSnapshotFields('jean', 'primordialjadecutter'),
    runtime.get('sets', 'gladiatorsfinale'),
  ]);

  const candidateBuild: Build = {
    ...baseFields,
    level: 90,
    ascension: 6,
    constellation: 0,
    weaponLevel: 90,
    weaponAscension: 6,
    refinement: 1,
    talents: { normal: 9, skill: 9, burst: 9 },
    sets: [gladiatorsSet],
    artifacts: [
      makeArtifact('proj-flower', 'flower', 'gladiatorsfinale', 'hp', [
        { stat: 'critRate', value: 0.066 },
        { stat: 'critDamage', value: 0.14 },
        { stat: 'hpPercent', value: 0.099 },
      ]),
      makeArtifact('proj-plume', 'plume', 'gladiatorsfinale', 'attack', [
        { stat: 'attackPercent', value: 0.149 },
        { stat: 'critRate', value: 0.066 },
      ]),
      makeArtifact('proj-sands', 'sands', 'gladiatorsfinale', 'attackPercent', [
        { stat: 'critDamage', value: 0.14 },
      ]),
      makeArtifact('proj-circlet', 'circlet', 'gladiatorsfinale', 'critDamage', [
        { stat: 'critRate', value: 0.066 },
      ]),
    ],
  };

  await page.goto('/');
  const content = await page.evaluate(async ({ candidateBuild }) => {
    // @ts-expect-error Vite browser source URL.
    const { createDamageCalculation } = await import('/src/domain/calculator/index.ts');
    // @ts-expect-error Vite browser source URL.
    const { defaultEnemy } = await import('/src/domain/workbench/project-mutations.ts');
    // @ts-expect-error Vite browser source URL.
    const { packDocument } = await import('/src/domain/shared/content-document.ts');
    const hit = { definition: { group: 'characters', id: 'jean', namespace: 'builtin' }, hitId: 'jean.normal.param1' };
    const doc = createDamageCalculation(candidateBuild, { hit, crit: 'expected', reaction: 'none' }, defaultEnemy());
    return JSON.stringify(packDocument('damage-calculator', doc));
  }, { candidateBuild });

  // a) Open calculator and load character + hit
  await page.getByTestId('workspace-nav-calculator').click();
  const calc = page.getByRole('region', { name: '伤害计算', exact: true });
  await expect(calc).toBeVisible({ timeout: 25000 });
  await calc.getByLabel('打开伤害计算文件', { exact: true }).setInputFiles({
    name: 'jean-projection.json',
    mimeType: 'application/json',
    buffer: Buffer.from(content),
  });
  await expect(calc.getByTestId('calculator-expected')).toHaveText(/[1-9]/);

  // b) Navigate to 圣遗物推演
  await page.getByTestId('workspace-nav-projection').click();
  const projection = page.getByRole('region', { name: '圣遗物推演', exact: true });
  await expect(projection).toBeVisible({ timeout: 25000 });

  // c) Verify AnalysisContextBar, baseline damage and the 4 sub-view tabs
  const contextBar = projection.getByRole('region', { name: '分析对象', exact: true });
  await expect(contextBar).toContainText('琴');
  await expect(contextBar.locator('.expected-stat dd')).toHaveText(/[1-9]/);

  const tabEvolution = projection.getByRole('button', { name: '成长推演', exact: true });
  const tabRoi = projection.getByRole('button', { name: '刷本收益', exact: true });
  const tabReroll = projection.getByRole('button', { name: '重塑与强化', exact: true });
  const tabGenerator = projection.getByRole('button', { name: '圣遗物生成', exact: true });
  await expect(tabEvolution).toBeVisible();
  await expect(tabRoi).toBeVisible();
  await expect(tabReroll).toBeVisible();
  await expect(tabGenerator).toBeVisible();

  // d) Switch to 圣遗物生成, run 生成圣遗物 in 标准词条预算 mode, verify 5 artifact cards & expected damage
  await tabGenerator.click();
  const generatorPanel = projection.getByRole('region', { name: '圣遗物生成', exact: true });
  await expect(generatorPanel).toBeVisible();
  await expect(generatorPanel.locator('.panel-head')).toHaveCSS('display', 'flex');
  await expect(generatorPanel.locator('.panel-title-group')).toHaveCSS('display', 'flex');
  const budgetModeBtn = generatorPanel.getByRole('button', { name: '标准词条预算', exact: true });
  if ((await budgetModeBtn.getAttribute('aria-pressed')) !== 'true') {
    await budgetModeBtn.click();
  }
  await generatorPanel.getByRole('button', { name: '生成圣遗物', exact: true }).click();
  const generatedResult = generatorPanel.getByRole('region', { name: '生成结果', exact: true });
  await expect(generatedResult).toBeVisible({ timeout: 30000 });
  await expect(generatedResult.locator('.piece-card')).toHaveCount(5);
  await expect(generatedResult.locator('.summary-metric .metric-value').first()).toHaveText(/[1-9]/);

  // e) Switch to 重塑与强化 -> 祝圣之霜, run 评估各部位收益, verify ranked table renders
  await tabReroll.click();
  const rerollPanel = projection.getByRole('region', { name: '重塑与强化', exact: true });
  await expect(rerollPanel).toBeVisible();
  await rerollPanel.getByRole('button', { name: '祝圣之霜', exact: true }).click();
  await rerollPanel.getByRole('button', { name: '评估各部位收益', exact: true }).click();
  const elixirTable = rerollPanel.getByRole('table', { name: '祝圣之霜各部位收益对比', exact: true });
  await expect(elixirTable).toBeVisible({ timeout: 30000 });
  expect(await elixirTable.locator('tbody tr').count()).toBeGreaterThan(0);
  await expect(rerollPanel.locator('.panel-head')).toHaveCSS('display', 'flex');
  await expect(rerollPanel.locator('.panel-title-group')).toHaveCSS('display', 'flex');

  // f) Switch to 成长推演, verify default FORM analytic solver runs directly and KPI cards + ECharts canvas render
  await tabEvolution.click();
  const evolutionPanel = projection.getByRole('region', { name: '成长推演', exact: true });
  await expect(evolutionPanel).toBeVisible();
  await expect(evolutionPanel.locator('.panel-head')).toHaveCSS('display', 'flex');
  await expect(evolutionPanel.locator('.panel-title-group')).toHaveCSS('display', 'flex');
  const maxRunsInput = evolutionPanel.getByRole('spinbutton', { name: '最大刷本次数', exact: true });
  await maxRunsInput.fill('30');
  await maxRunsInput.press('Enter');
  await expect(evolutionPanel.getByRole('button', { name: '快速推算', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await evolutionPanel.getByRole('button', { name: '开始推演', exact: true }).click();

  await expect(evolutionPanel.locator('.kpi-grid .kpi-card')).toHaveCount(6, { timeout: 30000 });
  await expect(evolutionPanel.locator('.kpi-grid .kpi-card').first()).toContainText('当前基准伤害');
  const fanChart = evolutionPanel.getByRole('img', { name: '圣遗物成长演化曲线', exact: true });
  await expect(fanChart).toBeVisible({ timeout: 20000 });
  await expect(fanChart.locator('canvas').first()).toBeVisible({ timeout: 20000 });

  // g) Verify zero uncaught page errors or console errors
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});
