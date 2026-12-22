import { readFileSync } from 'node:fs';
import { createRuntimeCatalog } from '../../../tools/lib/catalog/runtime-catalog.mjs';
import { catalogSnapshotFields } from '../../helpers/catalog-snapshot-fields';
import { expect, test, type Page } from '@playwright/test';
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

async function expectAnalysisDesignContracts(page: Page, regionName = '伤害分析') {
  const root = page.getByRole('region', { name: regionName, exact: true });
  await expect(root).toBeVisible();

  const middleDots = await root.evaluate(el => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const hits: string[] = [];
    let node: Node | null;
    while ((node = walker.nextNode())) {
      const parent = node.parentElement;
      if (!parent || parent.closest('script,style')) continue;
      if (node.textContent?.includes('·')) hits.push(node.textContent.trim());
    }
    return hits;
  });
  expect(middleDots).toEqual([]);

  const tooSmall = await page.locator('.workspace-design').evaluate(el => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const failures: string[] = [];
    let node: Node | null;
    while ((node = walker.nextNode())) {
      const parent = node.parentElement;
      if (!parent || !node.textContent?.trim() || parent.closest('[data-ui-badge],script,style,option')) continue;
      const style = getComputedStyle(parent);
      const range = document.createRange();
      range.selectNodeContents(node);
      const box = range.getBoundingClientRect();
      if (box.width && box.height && style.visibility === 'visible' && parseFloat(style.fontSize) < 14) {
        failures.push(`${node.textContent.trim().slice(0, 35)}: ${style.fontSize}`);
      }
    }
    return failures;
  });
  expect(tooSmall).toEqual([]);

  const wrongSizes = await page.locator('.ui-action,.ui-muted-button,.ui-close,.disclosure-arrow,.choice-group.joined').evaluateAll(nodes =>
    nodes.filter(node => {
      const bounds = node.getBoundingClientRect();
      return bounds.width && bounds.height && ![24, 32, 40].some(height => Math.abs(bounds.height - height) < 0.5);
    }).map(node => `${node.textContent?.trim().slice(0, 20)}: ${node.getBoundingClientRect().height}`),
  );
  expect(wrongSizes).toEqual([]);
}

test('damage analysis renders substat marginals, buff attributions, crit balance, multiplier diff and formula drilldown', async ({ page }) => {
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
  const [baseFields, baselineFields, gladiatorsSet] = await Promise.all([
    catalogSnapshotFields('jean', 'primordialjadecutter'),
    catalogSnapshotFields('jean', 'favoniussword'),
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
      makeArtifact('art-flower', 'flower', 'gladiatorsfinale', 'hp', [
        { stat: 'critRate', value: 0.066 },
        { stat: 'critDamage', value: 0.14 },
        { stat: 'hpPercent', value: 0.099 },
      ]),
      makeArtifact('art-plume', 'plume', 'gladiatorsfinale', 'attack', [
        { stat: 'attackPercent', value: 0.149 },
        { stat: 'critRate', value: 0.066 },
      ]),
      makeArtifact('art-sands', 'sands', 'gladiatorsfinale', 'attackPercent', [
        { stat: 'critDamage', value: 0.14 },
      ]),
      makeArtifact('art-circlet', 'circlet', 'gladiatorsfinale', 'critDamage', [
        { stat: 'critRate', value: 0.066 },
      ]),
    ],
  };

  const baselineBuild: Build = {
    ...baselineFields,
    level: 90,
    ascension: 6,
    constellation: 0,
    weaponLevel: 90,
    weaponAscension: 6,
    refinement: 1,
    talents: { normal: 9, skill: 9, burst: 9 },
    sets: [gladiatorsSet],
    artifacts: [
      makeArtifact('base-flower', 'flower', 'gladiatorsfinale', 'hp', [
        { stat: 'critRate', value: 0.033 },
      ]),
      makeArtifact('base-plume', 'plume', 'gladiatorsfinale', 'attack', [
        { stat: 'critDamage', value: 0.07 },
      ]),
    ],
  };

  await page.goto('/');
  const content = await page.evaluate(async ({ candidateBuild, baselineBuild }) => {
    // @ts-expect-error Vite browser source URL.
    const { createDamageCalculation } = await import('/src/domain/calculator/index.ts');
    // @ts-expect-error Vite browser source URL.
    const { defaultEnemy } = await import('/src/domain/workbench/project-mutations.ts');
    // @ts-expect-error Vite browser source URL.
    const { packDocument } = await import('/src/domain/shared/content-document.ts');
    const hit = { definition: { group: 'characters', id: 'jean', namespace: 'builtin' }, hitId: 'jean.normal.param1' };
    const doc = createDamageCalculation(candidateBuild, { hit, crit: 'expected', reaction: 'none' }, defaultEnemy());
    const baselineProject = structuredClone(doc.project);
    baselineProject.candidate.actors[0].build = baselineBuild;
    doc.baseline = baselineProject;
    return JSON.stringify(packDocument('damage-calculator', doc));
  }, { candidateBuild, baselineBuild });

  await page.getByTestId('workspace-nav-calculator').click();
  const calc = page.getByRole('region', { name: '伤害计算', exact: true });
  await calc.getByLabel('打开伤害计算文件', { exact: true }).setInputFiles({
    name: 'jean-analysis.json',
    mimeType: 'application/json',
    buffer: Buffer.from(content),
  });
  await expect(calc.getByTestId('calculator-expected')).toHaveText(/[1-9]/);

  await expect(page.locator('.nav-group[data-domain="project"] button')).toHaveText(['时间轴', '伤害计算', '伤害分析', '圣遗物优化', '圣遗物推演', '伤害反推']);
  await page.getByTestId('workspace-nav-analysis').click();
  const analysis = page.getByRole('region', { name: '伤害分析', exact: true });
  await expect(analysis.getByRole('region', { name: '分析对象', exact: true })).toContainText('琴');

  // Verify single-hit ECharts composition & flow panel (Sankey -> Donut -> Treemap)
  const compositionPanel = analysis.getByRole('region', { name: '伤害构成与流向', exact: true });
  await expect(compositionPanel).toBeVisible({ timeout: 20000 });
  await expect(compositionPanel.locator('canvas').first()).toBeVisible({ timeout: 20000 });
  if (await compositionPanel.getByRole('button', { name: '环形图', exact: true }).count()) {
    await compositionPanel.getByRole('button', { name: '环形图', exact: true }).click();
    await expect(compositionPanel.getByRole('img', { name: '乘区来源构成环形图', exact: true })).toBeVisible();
    await compositionPanel.getByRole('button', { name: '矩形树图', exact: true }).click();
    await expect(compositionPanel.getByRole('img', { name: '乘区来源矩形树图', exact: true })).toBeVisible();
  }

  const statGain = analysis.getByRole('region', { name: '词条边际收益', exact: true });
  await expect(statGain.locator('.rank-row').first()).toBeVisible({ timeout: 20000 });
  await expect(statGain.getByRole('img', { name: '1至10条词条收益折线图', exact: true })).toBeVisible();
  await expect(statGain.getByRole('img', { name: '1至10条词条收益折线图', exact: true }).locator('canvas').first()).toBeVisible();
  const initialFirstGain = await statGain.locator('.rank-row .rank-gain').first().textContent();

  await statGain.getByRole('button', { name: '最高档', exact: true }).click();
  await expect(statGain.locator('.rank-row .rank-gain').first()).not.toHaveText(initialFirstGain!);
  await statGain.getByRole('group', { name: '选择追加词条数', exact: true }).getByRole('button', { name: '5', exact: true }).click();
  await expect(statGain.locator('.readout-title')).toHaveText('追加 5 条');
  await statGain.getByRole('button', { name: '双暴热力', exact: true }).click();
  await expect(statGain.getByRole('img', { name: '双暴配比期望倍率热力方格图', exact: true }).locator('canvas').first()).toBeVisible();
  await statGain.getByRole('button', { name: '收益曲线', exact: true }).click();
  await statGain.getByRole('button', { name: '暴击', exact: true }).click();
  await expect(statGain.locator('.rank-row').first()).toBeVisible();

  const buffChordPanel = analysis.getByRole('region', { name: '增益作用和弦图', exact: true });
  await expect(buffChordPanel.getByRole('img', { name: '增益作用关系和弦图', exact: true }).locator('canvas').first()).toBeVisible();

  const buffPanel = analysis.getByRole('region', { name: '增益边际贡献', exact: true });
  await expect(buffPanel.locator('.buff-row').first()).toBeVisible();
  await expect(buffPanel.locator('canvas')).toHaveCount(0);

  const multiplierPanel = analysis.getByRole('region', { name: '乘区归因与双暴', exact: true });
  await expect(multiplierPanel.getByText('双暴配比与伤害区间', { exact: true })).toBeVisible();
  await expect(multiplierPanel.getByText('对比基准已启用', { exact: true })).toBeVisible();
  await expect(multiplierPanel.locator('.diff-row').first()).toBeVisible();
  await multiplierPanel.getByRole('button', { name: '展开乘区明细', exact: true }).click();
  await expect(multiplierPanel.locator('.formula-cascade')).toBeVisible();

  // Shared analysis header styles are provided by the workspace design layer.
  for (const panel of [compositionPanel, statGain, buffChordPanel, buffPanel, multiplierPanel]) {
    await expect(panel.locator('.analysis-panel-head')).toHaveCSS('display', 'flex');
    await expect(panel.locator('.analysis-panel-head h2')).toHaveCSS('margin-top', '0px');
  }

  // Verify panel order customization dialog & live reordering
  await analysis.getByRole('button', { name: '区块顺序', exact: true }).click();
  const layoutDialog = page.getByRole('dialog', { name: '分析区块顺序', exact: true });
  await expect(layoutDialog).toBeVisible();
  await layoutDialog.getByRole('button', { name: '上移词条边际收益', exact: true }).click();
  await layoutDialog.getByRole('button', { name: '上移词条边际收益', exact: true }).click();
  await layoutDialog.getByRole('button', { name: '完成', exact: true }).click();
  await expect(layoutDialog).toHaveCount(0);
  await expect(analysis.locator('.analysis-visualizations > section').first()).toHaveAttribute('aria-label', '词条边际收益');

  await analysis.getByRole('button', { name: '区块顺序', exact: true }).click();
  const layoutDialogReset = page.getByRole('dialog', { name: '分析区块顺序', exact: true });
  await layoutDialogReset.getByRole('button', { name: '恢复默认', exact: true }).click();
  await layoutDialogReset.getByRole('button', { name: '完成', exact: true }).click();
  await expect(analysis.locator('.analysis-visualizations > section').first()).toHaveAttribute('aria-label', '伤害构成与流向');

  await expectAnalysisDesignContracts(page);

  await page.getByTestId('workspace-nav-optimizer').click();
  const optimizer = page.getByRole('region', { name: '圣遗物优化', exact: true });
  await expect(optimizer).toContainText('期望伤害');
  await expect(optimizer.getByRole('button', { name: '指定 4 件套', exact: true })).toHaveAttribute('aria-pressed', 'true');

  await page.getByTestId('workspace-nav-analysis').click();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  await expectAnalysisDesignContracts(page);

  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('artifact optimizer runs set4 and multi-pair 2+2 searches, compares multiplier diff, applies to calculator and saves combination', async ({ page }) => {
  test.setTimeout(90000);
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on('console', message => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', error => {
    pageErrors.push(error.message);
  });

  const mainTable = JSON.parse(readFileSync('src/game-data/data/tables/artifact-main.json', 'utf8')) as Record<string, Record<string, number[]>>;
  const monaStatName: Partial<Record<StatKey, string>> = {
    hp: 'lifeStatic',
    attack: 'attackStatic',
    attackPercent: 'attackPercentage',
    anemoBonus: 'windBonus',
    critRate: 'critical',
    critDamage: 'criticalDamage',
    energyRecharge: 'recharge',
    elementalMastery: 'elementalMastery',
  };
  const monaGroupName: Record<Build['artifacts'][number]['slot'], 'flower' | 'feather' | 'sand' | 'cup' | 'head'> = {
    flower: 'flower',
    plume: 'feather',
    sands: 'sand',
    goblet: 'cup',
    circlet: 'head',
  };
  let nextMonaId = 9001;
  const monaArtifact = (
    setName: string,
    slot: Build['artifacts'][number]['slot'],
    mainStat: StatKey,
    substats: { stat: StatKey; value: number }[],
  ) => ({
    id: nextMonaId++,
    setName,
    position: monaGroupName[slot],
    star: 5,
    level: 20,
    mainTag: { name: monaStatName[mainStat]!, value: mainTable['5'][mainStat][20] },
    normalTags: substats.map(entry => ({ name: monaStatName[entry.stat]!, value: entry.value })),
    omit: false,
  });

  const monaPayload = {
    version: '1',
    flower: [
      monaArtifact('gladiatorsfinale', 'flower', 'hp', [
        { stat: 'critRate', value: 0.093 },
        { stat: 'critDamage', value: 0.21 },
        { stat: 'attackPercent', value: 0.099 },
      ]),
      monaArtifact('shimenawasreminiscence', 'flower', 'hp', [
        { stat: 'critRate', value: 0.105 },
        { stat: 'critDamage', value: 0.187 },
        { stat: 'attackPercent', value: 0.111 },
      ]),
      monaArtifact('viridescentvenerer', 'flower', 'hp', [
        { stat: 'critRate', value: 0.07 },
        { stat: 'critDamage', value: 0.14 },
      ]),
    ],
    feather: [
      monaArtifact('gladiatorsfinale', 'plume', 'attack', [
        { stat: 'critRate', value: 0.074 },
        { stat: 'critDamage', value: 0.202 },
        { stat: 'attackPercent', value: 0.058 },
      ]),
      monaArtifact('shimenawasreminiscence', 'plume', 'attack', [
        { stat: 'critRate', value: 0.097 },
        { stat: 'critDamage', value: 0.194 },
        { stat: 'energyRecharge', value: 0.11 },
      ]),
      monaArtifact('viridescentvenerer', 'plume', 'attack', [
        { stat: 'critRate', value: 0.066 },
        { stat: 'critDamage', value: 0.155 },
      ]),
    ],
    sand: [
      monaArtifact('gladiatorsfinale', 'sands', 'attackPercent', [
        { stat: 'critRate', value: 0.07 },
        { stat: 'critDamage', value: 0.148 },
      ]),
      monaArtifact('shimenawasreminiscence', 'sands', 'attackPercent', [
        { stat: 'critRate', value: 0.101 },
        { stat: 'critDamage', value: 0.21 },
      ]),
      monaArtifact('viridescentvenerer', 'sands', 'attackPercent', [
        { stat: 'critRate', value: 0.078 },
        { stat: 'critDamage', value: 0.14 },
      ]),
    ],
    cup: [
      monaArtifact('gladiatorsfinale', 'goblet', 'attackPercent', [
        { stat: 'critRate', value: 0.066 },
        { stat: 'critDamage', value: 0.14 },
      ]),
      monaArtifact('shimenawasreminiscence', 'goblet', 'anemoBonus', [
        { stat: 'critRate', value: 0.097 },
        { stat: 'critDamage', value: 0.218 },
        { stat: 'attackPercent', value: 0.099 },
      ]),
      monaArtifact('viridescentvenerer', 'goblet', 'anemoBonus', [
        { stat: 'critRate', value: 0.074 },
        { stat: 'critDamage', value: 0.155 },
      ]),
    ],
    head: [
      monaArtifact('gladiatorsfinale', 'circlet', 'critDamage', [
        { stat: 'critRate', value: 0.078 },
        { stat: 'attackPercent', value: 0.099 },
      ]),
      monaArtifact('shimenawasreminiscence', 'circlet', 'critRate', [
        { stat: 'critDamage', value: 0.21 },
        { stat: 'attackPercent', value: 0.099 },
      ]),
      monaArtifact('viridescentvenerer', 'circlet', 'critDamage', [
        { stat: 'critRate', value: 0.105 },
        { stat: 'attackPercent', value: 0.111 },
      ]),
    ],
  };

  const runtime = await createRuntimeCatalog();
  const [baseFields, gladiatorsSet] = await Promise.all([
    catalogSnapshotFields('jean', 'primordialjadecutter'),
    runtime.get('sets', 'gladiatorsfinale'),
  ]);

  const initialBuild: Build = {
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
      makeArtifact('weak-flower', 'flower', 'gladiatorsfinale', 'hp', [{ stat: 'energyRecharge', value: 0.052 }]),
      makeArtifact('weak-plume', 'plume', 'gladiatorsfinale', 'attack', [{ stat: 'energyRecharge', value: 0.052 }]),
    ],
  };

  await page.goto('/');
  await page.getByTestId('workspace-nav-artifacts').click();
  await page.getByRole('button', { name: '莫娜导入', exact: true }).click();
  const monaDialog = page.getByRole('dialog', { name: '导入莫娜圣遗物', exact: true });
  await monaDialog.getByLabel('导入莫娜圣遗物文件', { exact: true }).setInputFiles({
    name: 'optimizer-test-mona.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(monaPayload)),
  });
  await monaDialog.getByRole('button', { name: '确认导入 15 件圣遗物', exact: true }).click();
  await expect(monaDialog).toHaveCount(0);

  const calcContent = await page.evaluate(async ({ initialBuild }) => {
    // @ts-expect-error Vite browser source URL.
    const { createDamageCalculation } = await import('/src/domain/calculator/index.ts');
    // @ts-expect-error Vite browser source URL.
    const { defaultEnemy } = await import('/src/domain/workbench/project-mutations.ts');
    // @ts-expect-error Vite browser source URL.
    const { packDocument } = await import('/src/domain/shared/content-document.ts');
    const hit = { definition: { group: 'characters', id: 'jean', namespace: 'builtin' }, hitId: 'jean.skill.param1' };
    const doc = createDamageCalculation(initialBuild, { hit, crit: 'expected', reaction: 'none' }, defaultEnemy());
    return JSON.stringify(packDocument('damage-calculator', doc));
  }, { initialBuild });

  await page.getByTestId('workspace-nav-calculator').click();
  const calc = page.getByRole('region', { name: '伤害计算', exact: true });
  await calc.getByLabel('打开伤害计算文件', { exact: true }).setInputFiles({
    name: 'jean-opt.json',
    mimeType: 'application/json',
    buffer: Buffer.from(calcContent),
  });
  await expect(calc.getByTestId('calculator-expected')).toHaveText(/[1-9]/);
  const initialExpectedText = await calc.getByTestId('calculator-expected').textContent();

  await page.getByTestId('workspace-nav-optimizer').click();

  const optimizer = page.getByRole('region', { name: '圣遗物优化', exact: true });
  await expect(optimizer).toContainText('优化目标：期望伤害');
  await expect(optimizer.getByRole('button', { name: '不限套装' })).toHaveCount(0);
  await expect(optimizer.locator('.candidate-count-badge')).toContainText('候选圣遗物 15 件');

  // 1) Set-4 optimization
  await optimizer.getByRole('combobox', { name: '指定 4 件套', exact: true }).selectOption('gladiatorsfinale');
  await optimizer.getByRole('button', { name: '开始优化', exact: true }).click();
  await expect(optimizer.locator('.candidate-card').first()).toBeVisible({ timeout: 25000 });
  await expect(optimizer.locator('.results-summary-bar')).toContainText('候选方案');

  // 2) Multi-pair 2+2 optimization
  await optimizer.getByRole('button', { name: '多组 2+2', exact: true }).click();
  await optimizer.getByLabel('第 1 组套装 A', { exact: true }).selectOption('gladiatorsfinale');
  await optimizer.getByLabel('第 1 组套装 B', { exact: true }).selectOption('shimenawasreminiscence');
  await optimizer.getByRole('button', { name: '添加 2+2 组合', exact: true }).click();
  await optimizer.getByLabel('第 2 组套装 A', { exact: true }).selectOption('shimenawasreminiscence');
  await optimizer.getByLabel('第 2 组套装 B', { exact: true }).selectOption('viridescentvenerer');
  await optimizer.getByRole('button', { name: '开始优化', exact: true }).click();
  await expect(optimizer.locator('.candidate-card').first()).toBeVisible({ timeout: 25000 });
  const top1DamageText = await optimizer.locator('.candidate-card').first().locator('.candidate-damage').textContent();

  // 3) Compare Top-1 in analysis page & exit preview cleanly
  await optimizer.locator('.candidate-card').first().getByRole('button', { name: '归因对比', exact: true }).click();
  const analysis = page.getByRole('region', { name: '伤害分析', exact: true });
  await expect(page.getByTestId('workspace-nav-analysis')).toHaveAttribute('aria-current', 'page');
  await expect(analysis.locator('.preview-banner')).toBeVisible();
  await expect(analysis.locator('.preview-banner')).toContainText('正在对比第 1 名候选方案');
  const multiplierPanel = analysis.getByRole('region', { name: '乘区归因与双暴', exact: true });
  await expect(multiplierPanel.getByText('对比基准已启用', { exact: true })).toBeVisible({ timeout: 20000 });
  await expect(multiplierPanel.locator('.diff-row').first()).toBeVisible();
  await expectAnalysisDesignContracts(page);

  await analysis.locator('.preview-banner').getByRole('button', { name: '退出对比', exact: true }).click();
  await expect(analysis.locator('.preview-banner')).toHaveCount(0);

  // 4) Switch back to optimizer via sidebar, verify Top-K persisted, save combination & apply to calculator
  await page.getByTestId('workspace-nav-optimizer').click();
  await expect(optimizer.locator('.candidate-card').first()).toBeVisible();
  await optimizer.locator('.candidate-card').first().getByRole('button', { name: '存为圣遗物组合', exact: true }).click();
  await expect(page.locator('.analysis-notice')).toContainText('圣遗物组合');

  await optimizer.locator('.candidate-card').first().getByRole('button', { name: '应用到计算器', exact: true }).click();
  await expect(page.locator('.analysis-notice')).toContainText('应用到伤害计算器');

  await page.getByTestId('workspace-nav-calculator').click();
  await expect(calc.getByTestId('calculator-expected')).not.toHaveText(initialExpectedText!);
  expect(top1DamageText?.trim().length).toBeGreaterThan(0);

  await page.getByTestId('workspace-nav-optimizer').click();
  await expectAnalysisDesignContracts(page, '圣遗物优化');

  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  await expectAnalysisDesignContracts(page, '圣遗物优化');

  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('reverse target fields split evenly and damage totals render element colors, reaction glow, lunar gradient, and black expected damage', async ({ page }) => {
  test.setTimeout(60000);
  const kaeyaFields = await catalogSnapshotFields('kaeya', 'favoniussword');
  const kaeyaBuild: Build = {
    ...kaeyaFields,
    level: 90,
    ascension: 6,
    constellation: 0,
    weaponLevel: 90,
    weaponAscension: 6,
    refinement: 1,
    talents: { normal: 9, skill: 9, burst: 9 },
    sets: [],
    artifacts: [],
  };

  await page.goto('/');

  // 1) DamageReverse: 实测伤害值 & 暴击状态 each take equal half-width
  await page.getByTestId('workspace-nav-reverse').click();
  const reverse = page.getByRole('region', { name: '伤害反推', exact: true });
  await expect(reverse).toBeVisible({ timeout: 25000 });
  const targetFields = reverse.locator('.target-grid > .target-field');
  await expect(targetFields).toHaveCount(2);
  const damageFieldBox = await targetFields.nth(0).boundingBox();
  const critFieldBox = await targetFields.nth(1).boundingBox();
  expect(damageFieldBox).not.toBeNull();
  expect(critFieldBox).not.toBeNull();
  expect(Math.abs(damageFieldBox!.width - critFieldBox!.width)).toBeLessThanOrEqual(2);

  // 2) DamageCalculator: labels are 暴击伤害 / 期望伤害, expected is black, critical reflects element + melt reaction glow
  const docs = await page.evaluate(async ({ kaeyaBuild }) => {
    // @ts-expect-error Vite browser source URL.
    const { createDamageCalculation } = await import('/src/domain/calculator/index.ts');
    // @ts-expect-error Vite browser source URL.
    const { defaultEnemy } = await import('/src/domain/workbench/project-mutations.ts');
    // @ts-expect-error Vite browser source URL.
    const { packDocument } = await import('/src/domain/shared/content-document.ts');
    const hit = { definition: { group: 'characters', id: 'kaeya', namespace: 'builtin' }, hitId: 'kaeya.skill.param1' };
    const cryoDoc = createDamageCalculation(kaeyaBuild, { hit, crit: 'expected', reaction: 'none' }, defaultEnemy());
    const meltDoc = createDamageCalculation(kaeyaBuild, { hit, crit: 'expected', reaction: { type: 'melt', trigger: 'record-owner' } }, defaultEnemy());
    return {
      cryo: JSON.stringify(packDocument('damage-calculator', cryoDoc)),
      melt: JSON.stringify(packDocument('damage-calculator', meltDoc)),
    };
  }, { kaeyaBuild });

  await page.getByTestId('workspace-nav-calculator').click();
  const calc = page.getByRole('region', { name: '伤害计算', exact: true });
  await expect(calc).toBeVisible({ timeout: 25000 });

  const fileInput = calc.getByLabel('打开伤害计算文件', { exact: true });
  const criticalOutput = calc.getByTestId('calculator-critical');
  const expectedOutput = calc.getByTestId('calculator-expected');

  // Cryo hit: 暴击伤害 title is cryo deep, value is cryo primary + 1px deep edge, upright 800 weight, same size as black 期望伤害
  await fileInput.setInputFiles({ name: 'kaeya-cryo.json', mimeType: 'application/json', buffer: Buffer.from(docs.cryo) });
  await expect(criticalOutput).toHaveText(/[1-9]/);
  const criticalLabel = calc.locator('.damage-totals .critical-total > span');
  await expect(criticalLabel).toHaveText('暴击伤害');
  await expect(criticalLabel).toHaveCSS('color', 'rgb(59, 108, 121)');
  await expect(calc.locator('.damage-totals .expected-total > span')).toHaveText('期望伤害');
  await expect(criticalOutput).toHaveAttribute('data-damage-element', 'cryo');
  await expect(criticalOutput).toHaveCSS('color', 'rgb(115, 173, 188)');
  await expect(criticalOutput).toHaveCSS('font-style', 'normal');
  await expect(criticalOutput).toHaveCSS('font-weight', '800');
  const sizeParity = await Promise.all([
    criticalOutput.evaluate(el => getComputedStyle(el).fontSize),
    expectedOutput.evaluate(el => getComputedStyle(el).fontSize),
  ]);
  expect(sizeParity[0]).toBe(sizeParity[1]);
  const cryoFilter = await criticalOutput.evaluate(el => getComputedStyle(el).filter);
  expect(cryoFilter).toContain('drop-shadow');
  await expect(expectedOutput).toHaveCSS('color', 'rgb(40, 58, 54)');

  // Cryo Melt hit: primary cryo color + crisp thin edge + pyro reaction glow (0px 1px 1px) in filter, no text-shadow
  await fileInput.setInputFiles({ name: 'kaeya-melt.json', mimeType: 'application/json', buffer: Buffer.from(docs.melt) });
  await expect(criticalOutput).toHaveAttribute('data-damage-reaction-glow', 'pyro');
  const meltStyle = await criticalOutput.evaluate(el => {
    const cs = getComputedStyle(el);
    return { textShadow: cs.textShadow, filter: cs.filter, fontStyle: cs.fontStyle };
  });
  expect(meltStyle.fontStyle).toBe('normal');
  expect(meltStyle.textShadow).toBe('none');
  expect(meltStyle.filter).toContain('0px 1px 1px');
  await expect(expectedOutput).toHaveCSS('color', 'rgb(40, 58, 54)');

  // Lunar-Charged reaction via real damage picker UI: italic 0-50-100 gradient + crisp thin edge, no glow, black expected
  await calc.getByRole('button', { name: '选择伤害', exact: true }).click();
  const damagePicker = page.getByRole('dialog', { name: '选择伤害', exact: true });
  await expect(damagePicker).toBeVisible();
  await damagePicker.getByRole('button', { name: '月曜反应', exact: true }).click();
  await damagePicker.getByRole('button', { name: /月感电/ }).click();
  await expect(criticalOutput).toHaveText(/[1-9]/);
  await expect(criticalOutput).toHaveAttribute('data-damage-gradient', 'lunar-charged');
  const lunarStyle = await criticalOutput.evaluate(el => {
    const cs = getComputedStyle(el);
    return { bgImage: cs.backgroundImage, fontStyle: cs.fontStyle, textShadow: cs.textShadow, filter: cs.filter };
  });
  expect(lunarStyle.bgImage).toContain('linear-gradient');
  expect(lunarStyle.fontStyle).toBe('italic');
  expect(lunarStyle.textShadow).toBe('none');
  expect(lunarStyle.filter).not.toContain('0px 1px 1px');
  await expect(expectedOutput).toHaveCSS('color', 'rgb(40, 58, 54)');

  // Cryo stellar-swirl and cryo stellar-conduct share identical gradient & outline styles
  const cryoStellarParity = await page.locator('.workspace-design').evaluate(root => {
    const a = document.createElement('span');
    a.className = 'damage-number-styled';
    a.dataset.damageGradient = 'stellar-swirl';
    a.dataset.damageElement = 'cryo';
    const b = document.createElement('span');
    b.className = 'damage-number-styled';
    b.dataset.damageGradient = 'stellar-conduct';
    b.dataset.damageElement = 'cryo';
    root.append(a, b);
    const sa = getComputedStyle(a);
    const sb = getComputedStyle(b);
    const out = { sameBg: sa.backgroundImage === sb.backgroundImage, sameFilter: sa.filter === sb.filter };
    a.remove();
    b.remove();
    return out;
  });
  expect(cryoStellarParity).toEqual({ sameBg: true, sameFilter: true });

  // 3) DamageAnalysis context bar inherits lunar gradient for critical and black for expected
  await page.getByTestId('workspace-nav-analysis').click();
  const analysis = page.getByRole('region', { name: '伤害分析', exact: true });
  const contextBar = analysis.getByRole('region', { name: '分析对象', exact: true });
  await expect(contextBar.locator('.critical-stat dd')).toHaveAttribute('data-damage-gradient', 'lunar-charged');
  await expect(contextBar.locator('.expected-stat dd')).toHaveCSS('color', 'rgb(40, 58, 54)');
});
