import { createRuntimeCatalog } from '../../../tools/lib/runtime-catalog.mjs';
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

async function expectAnalysisDesignContracts(page: Page) {
  const root = page.getByRole('region', { name: '伤害分析', exact: true });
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
    const { createDamageCalculation } = await import('/src/domain/calculator/damage-calculator.ts');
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

  await analysis.getByRole('button', { name: '圣遗物优化', exact: true }).click();
  const optimizer = analysis.getByRole('region', { name: '圣遗物优化', exact: true });
  await expect(optimizer).toContainText('期望伤害');
  await expect(optimizer.getByRole('button', { name: '指定 4 件', exact: true })).toHaveAttribute('aria-pressed', 'true');

  await analysis.getByRole('button', { name: '伤害可视化', exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  await expectAnalysisDesignContracts(page);

  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});
