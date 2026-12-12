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
    const { defaultEnemy } = await import('/src/domain/workbench/real-project.ts');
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

  await expect(page.locator('.nav-group[data-domain="project"] button')).toHaveText(['时间轴', '伤害计算', '伤害分析', '圣遗物优化']);
  await page.getByTestId('workspace-nav-analysis').click();
  const analysis = page.getByRole('region', { name: '伤害分析', exact: true });
  await expect(analysis.getByRole('region', { name: '分析对象', exact: true })).toContainText('琴');

  const statGain = analysis.getByRole('region', { name: '词条边际收益', exact: true });
  await expect(statGain.locator('.rank-row').first()).toBeVisible({ timeout: 20000 });
  await expect(statGain.getByRole('img', { name: '1至10条词条收益折线图', exact: true })).toBeVisible();
  const initialFirstGain = await statGain.locator('.rank-row .rank-gain').first().textContent();

  await statGain.getByRole('button', { name: '最高档', exact: true }).click();
  await expect(statGain.locator('.rank-row .rank-gain').first()).not.toHaveText(initialFirstGain!);
  await statGain.getByRole('group', { name: '选择追加词条数', exact: true }).getByRole('button', { name: '5', exact: true }).click();
  await expect(statGain.locator('.readout-title')).toHaveText('追加 5 条');
  await statGain.getByRole('button', { name: '暴击', exact: true }).click();
  await expect(statGain.locator('.rank-row').first()).toBeVisible();

  const buffPanel = analysis.getByRole('region', { name: '增益边际贡献', exact: true });
  await expect(buffPanel.locator('.buff-row').first()).toBeVisible();

  const multiplierPanel = analysis.getByRole('region', { name: '乘区归因与双暴', exact: true });
  await expect(multiplierPanel.getByText('双暴配比与伤害区间', { exact: true })).toBeVisible();
  await expect(multiplierPanel.getByText('对比基准已启用', { exact: true })).toBeVisible();
  await expect(multiplierPanel.locator('.diff-row').first()).toBeVisible();
  await multiplierPanel.getByRole('button', { name: '展开乘区明细', exact: true }).click();
  await expect(multiplierPanel.locator('.formula-cascade')).toBeVisible();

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
    const { defaultEnemy } = await import('/src/domain/workbench/real-project.ts');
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
