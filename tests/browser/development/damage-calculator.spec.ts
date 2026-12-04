import { officialShowcase } from '../../helpers/recorded-reference';
import { readDocument } from '../../helpers/browser-document';
import { catalogSnapshotFields } from '../../helpers/catalog-snapshot-fields';
import { createRuntimeCatalog } from '../../../tools/lib/runtime-catalog.mjs';
import { existsSync, readFileSync } from 'node:fs';
import { chooseDamageCard, revealDamageCard, test } from '../../helpers/calculator-browser';
import { expect, type Locator, type Page } from '@playwright/test';
import type { AxisResponse, Build, DamageCalculatorDocument, LocalAccount, Project } from '@leyline/schema';
import { recordedVaresaPlunge, recordedVesnaDamage, vesnaRecording } from '../../helpers/recorded-vesna';

const buildEditor = (calculator: Locator) => calculator.locator('dialog.character-detail-dialog');
const editBuild = (calculator: Locator) => calculator.locator('.calculator-selections').getByRole('button', { name: /^查看.+详情$/ }).click();
const saveBuild = (calculator: Locator) => buildEditor(calculator).getByRole('button', { name: '暂存', exact: true }).click();
const saveCatalogCharacter = (calculator: Locator, name: string) => calculator.getByRole('dialog', { name, exact: true }).getByRole('button', { name: '保存到本地', exact: true }).click();

async function openSingleBuild(page: Page, build: Build, castSkill?: string, observedRadiance = false) {
  await page.goto('/');
  const content = await page.evaluate(async ({ build, castSkill, observedRadiance }) => {
    // @ts-expect-error Vite browser source URL.
    const { createDamageCalculation } = await import('/src/domain/calculator/damage-calculator.ts');
    // @ts-expect-error Vite browser source URL.
    const { defaultEnemy, addSkillAction } = await import('/src/domain/workbench/real-project.ts');
    // @ts-expect-error Vite browser source URL.
    const { packDocument } = await import('/src/domain/shared/content-document.ts');
    const { id, namespace } = build.character;
    const hit = { definition: { group: 'characters', id, namespace }, hitId: build.character.talents[0].hits[0].id };
    const file = createDamageCalculation(build, { hit, crit: 'noncritical', reaction: 'none' }, defaultEnemy());
    if (castSkill) {
      file.project.timeline[0].timeMs = 1000;
      addSkillAction(file.project, file.actorId, castSkill, 0);
    }
    if (observedRadiance) {
      const current = file.project.timeline[0];
      current.timeMs = 1000;
      const prior = structuredClone(current);
      prior.id = 'prior-radiance';
      prior.timeMs = 0;
      prior.damage!.facts = [{ subject: { kind: 'actor', id: file.actorId }, values: {
        radiance: { value: { kind: 'enum', value: 'stellar-swirl' }, provenance: 'explicit', sourceRefs: [] },
      } }];
      file.project.timeline.unshift(prior);
    }
    return JSON.stringify(packDocument('damage-calculator', file));
  }, { build, castSkill, observedRadiance });
  await page.getByTestId('workspace-nav-calculator').click();
  const calc = page.getByRole('region', { name: '伤害计算', exact: true });
  const open = calc.getByLabel('打开伤害计算文件', { exact: true });
  await open.setInputFiles({ name: build.character.id + '.json', mimeType: 'application/json', buffer: Buffer.from(content) });
  return { calc, open };
}

async function selectHit(calculator: Locator, skill: string, index = 0) {
  await calculator.getByRole('button', { name: '选择伤害', exact: true }).click();
  const dialog = calculator.getByRole('dialog', { name: '选择伤害', exact: true });
  await chooseDamageCard(dialog.locator('button[data-skill-id="' + skill + '"][data-hit-id]').nth(index));
}

async function selectHitById(calculator: Locator, hitId: string, group = '元素战技') {
  await calculator.getByRole('button', { name: '选择伤害', exact: true }).click();
  const dialog = calculator.getByRole('dialog', { name: '选择伤害', exact: true });
  await chooseDamageCard(dialog.getByRole('region', { name: group, exact: true }).locator('button[data-hit-id="' + hitId + '"]'));
}

for (const id of ['odette', 'sandrone']) test(id + ' shows the active radiance hit and talent scaling', async ({ page }) => {
  test.setTimeout(90000);
  const odette = id === 'odette';
  const build: Build = { ...await catalogSnapshotFields(id, odette ? 'dullblade' : 'wolfsgravestone'), level: 80, ascension: 5,
    constellation: 0, weaponLevel: 1, weaponAscension: 0, refinement: 1, talents: { normal: 1, skill: 1, burst: 1 }, artifacts: [], sets: [] };
  const { calc } = await openSingleBuild(page, build);
  if (odette) await selectHitById(calc, 'odette.skill.param5');
  const cascade = calc.locator('.formula-cascade');
  if (!odette) {
    await selectHit(calc, 'sandrone.burst', 1);
    await cascade.locator('[data-depth="0"] .formula-card', { hasText: '基础伤害区' }).click();
    await expect(cascade.locator('[data-depth="1"]')).toContainText('330.8%');
  }
  for (const [mode, hitId, hitIndex] of [['stellar-conduct', 'odette.skill.param6', 2], ['stellar-swirl', 'odette.skill.param7', 3]] as const) {
    if (odette) await selectHitById(calc, hitId);
    else await selectHit(calc, 'sandrone.burst', hitIndex);
    if (odette) {
      await expect(calc.getByTestId('calculator-radiance')).toHaveText('星辉状态：' + (mode === 'stellar-swirl' ? '星扩散' : '星超导'));
      await expect(calc.getByTestId('calculator-critical')).toHaveText(/[1-9]/);
    }
    const coreCard = cascade.locator('[data-depth="0"] .formula-card', { hasText: '星烁核心伤害区' });
    await expect(coreCard).toBeVisible();
    if (await coreCard.getAttribute('aria-expanded') !== 'true') await coreCard.click();
    const ratio = mode === 'stellar-swirl' ? (odette ? 0.40528 : 3.308) : (odette ? 0.27024 : 2.205333);
    const layer1 = cascade.locator('[data-depth="1"]');
    const expectedRatioText = (ratio * 100).toFixed(4).replace(/0+$/, '').replace(/\.$/, '') + '%';
    await expect(layer1.locator('.formula-card', { hasText: '攻击力倍率' }).locator('.card-value')).toHaveAttribute('data-exact-value', expectedRatioText);
    const number = (s: string) => Number(s.replace(/[×%+\s,]/g, ''));
    const attackCard = layer1.locator('button.formula-card', { hasText: '攻击力' }).first();
    const attack = number((await attackCard.locator('.card-value').getAttribute('data-exact-value'))!);
    const exactVals = await layer1.locator('.formula-card .card-value').evaluateAll(nodes =>
      nodes.map(node => node.getAttribute('data-exact-value') ?? node.textContent ?? ''),
    );
    const product = exactVals.slice(2).reduce((total, text) => total * number(text), attack * ratio);
    expect(number((await coreCard.locator('.card-value').getAttribute('data-exact-value'))!)).toBeCloseTo(product, 3);
    if (!odette) {
      await attackCard.click();
      const layer2 = cascade.locator('[data-depth="2"]');
      await expect(layer2).toBeVisible();
      await layer2.locator('.formula-card', { hasText: '百分比加成' }).click();
      await expect(cascade.locator('[data-depth="3"]')).toContainText('狼的末路');
      const baseFactorCard = layer1.locator('.formula-card', { hasText: '基础增伤' });
      await baseFactorCard.click();
      await expect(cascade.locator('[data-depth="2"]')).not.toContainText('狼的末路');
      await expect(cascade.locator('[data-depth="3"]')).toHaveCount(0);
      // Sandrone's talent grants 0.7% per 100 ATK, capped at 14%.
      expect(number((await baseFactorCard.locator('.card-value').getAttribute('data-exact-value'))!)).toBeCloseTo(1 + Math.min(attack * 0.00007, 0.14), 5);
    }
    await expect(calc.getByText('需要辉映·星超导或辉映·星扩散')).toHaveCount(0);
  }
  if (odette) {
    await selectHitById(calc, 'odette.skill.param9');
    await expect(calc.getByTestId('calculator-radiance')).toHaveText('星辉状态：星超导');
    await selectHitById(calc, 'odette.skill.param10');
    await expect(calc.getByTestId('calculator-radiance')).toHaveText('星辉状态：星扩散');
    await selectHitById(calc, 'odette.skill.param3');
    await expect(calc.getByRole('combobox', { name: '星辉状态', exact: true })).toHaveValue('none');
    await expect(calc.getByTestId('calculator-radiance')).toHaveCount(0);
    await expect(calc.getByTestId('calculator-critical')).toHaveText(/[1-9]/);
    await calc.getByRole('combobox', { name: '星辉状态', exact: true }).selectOption('stellar-conduct');
    await expect(calc.getByTestId('calculator-radiance')).toHaveText('星辉状态：星超导');
    const downloadPromise = page.waitForEvent('download');
    await calc.getByRole('button', { name: '导出计算文件', exact: true }).click();
    const content = readFileSync((await (await downloadPromise).path())!, 'utf8');
    const saved = await readDocument<DamageCalculatorDocument>(page, 'damage-calculator', content);
    expect(saved.project.timeline.find(entry => entry.id === saved.recordId)?.damage?.facts).toBeDefined();
    await calc.getByLabel('打开伤害计算文件', { exact: true }).setInputFiles({ name: 'radiance.json', mimeType: 'application/json', buffer: Buffer.from(content) });
    await expect(calc.getByTestId('calculator-radiance')).toHaveText('星辉状态：星超导');
    await calc.getByRole('button', { name: '计算伤害', exact: true }).click();
    await expect(calc.getByTestId('calculator-critical')).toHaveText(/[1-9]/);
    await expect(calc.getByText('需要辉映·星超导或辉映·星扩散')).toHaveCount(0);
  }
});

test('radiance selection does not inherit a prior hit fact', async ({ page }) => {
  const build: Build = { ...await catalogSnapshotFields('odette', 'dullblade'), level: 80, ascension: 5,
    constellation: 0, weaponLevel: 1, weaponAscension: 0, refinement: 1, talents: { normal: 1, skill: 1, burst: 1 }, artifacts: [], sets: [] };
  const { calc } = await openSingleBuild(page, build, undefined, true);
  await selectHitById(calc, 'odette.skill.param6');
  await expect(calc.getByTestId('calculator-radiance')).toHaveText('星辉状态：星超导');
  await expect(calc.getByRole('combobox', { name: '星辉状态', exact: true })).toHaveValue('stellar-conduct');
  await expect(calc.getByText('需要辉映·星超导或辉映·星扩散')).toHaveCount(0);
});

test('odette damage picker supports multi-select quick filters and shows common E > Q hits', async ({ page }) => {
  const build: Build = { ...await catalogSnapshotFields('odette', 'dullblade'), level: 80, ascension: 5,
    constellation: 0, weaponLevel: 1, weaponAscension: 0, refinement: 1, talents: { normal: 1, skill: 1, burst: 1 }, artifacts: [], sets: [] };
  delete build.character.metadata.calculator;
  const { calc } = await openSingleBuild(page, build);
  await calc.getByRole('button', { name: '选择伤害', exact: true }).click();
  const picker = page.getByRole('dialog', { name: '选择伤害', exact: true });

  const shortcuts = picker.getByRole('group', { name: '快捷定位伤害类型', exact: true });
  const allBtn = shortcuts.getByRole('button', { name: '全部', exact: true });
  await expect(allBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(shortcuts.getByRole('button')).toHaveText([
    '全部', '★常用', '元素战技', '元素爆发', '普通攻击', '重击', '下落攻击', '剧变反应', '月曜反应', '星烁反应',
  ]);

  const common = picker.getByRole('region', { name: '常用', exact: true });
  await expect(common.locator('.hit-options button')).toHaveCount(8);
  expect(await common.locator('.hit-options button').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-hit-id')))).toEqual([
    'odette.skill.param3', 'odette.skill.param4',
    'odette.skill.param6', 'odette.skill.param7',
    'odette.skill.param9', 'odette.skill.param10',
    'odette.burst.param2', 'odette.burst.param1',
  ]);
  await expect(common.locator('.hit-options button').first()).toContainText('强化E星超导');
  await expect(common.locator('.hit-options button').first()).toContainText('强化E共舞结束触发，视为星超导反应伤害');
  await expect(common.locator('.hit-options button').first().locator('.note strong')).toHaveText(['星超导']);
  await expect(common.locator('.hit-options button').nth(2)).toContainText('倒影小踢星超导');
  await expect(common.locator('.hit-options button').nth(6)).toContainText('Q冰伤尾段');
  await expect(common.locator('.hit-options button').nth(6)).toContainText('施放元素爆发的第4段冰伤');
  await expect(common.locator('.hit-options button').nth(6).locator('.note strong')).toHaveText(['元素爆发', '第4段']);

  const skill = picker.getByRole('region', { name: '元素战技', exact: true });
  await expect(skill.locator('.hit-options button')).toHaveCount(12);
  const skillCodes = await skill.locator('.hit-options .code').allTextContents();
  expect(skillCodes).toEqual(['e1', 'e2', 'e5', 'e8', 'e3', 'e4', 'e6', 'e7', 'e9', 'e10', '1命e3', '1命e4']);
  expect(new Set(skillCodes).size).toBe(12);

  const normalBtn = shortcuts.getByRole('button', { name: '普通攻击', exact: true });
  const burstBtn = shortcuts.getByRole('button', { name: '元素爆发', exact: true });
  const normal = picker.getByRole('region', { name: '普通攻击', exact: true });
  const burst = picker.getByRole('region', { name: '元素爆发', exact: true });
  const normalToggle = normal.getByRole('heading').getByRole('button');
  await expect(normalToggle).toHaveAttribute('aria-expanded', 'false');

  await normalBtn.click();
  await expect(allBtn).toHaveAttribute('aria-pressed', 'false');
  await expect(normalBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(picker.locator('section')).toHaveCount(1);
  await expect(normalToggle).toHaveAttribute('aria-expanded', 'true');

  await burstBtn.click();
  await expect(burstBtn).toHaveAttribute('aria-pressed', 'true');
  expect(await picker.locator('section').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label')))).toEqual(['元素爆发', '普通攻击']);
  await expect(burst.getByRole('heading').getByRole('button')).toHaveAttribute('aria-expanded', 'true');
  await expect(normalToggle).toHaveAttribute('aria-expanded', 'true');

  const search = picker.getByRole('textbox', { name: '搜索伤害', exact: true });
  await search.fill('强化E');
  await expect(picker.locator('section')).toHaveCount(0);
  await expect(picker.getByText('没有符合条件的伤害')).toBeVisible();
  await picker.getByRole('button', { name: '查看全部伤害', exact: true }).click();
  await expect(allBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(common.locator('.hit-options button')).toHaveCount(2);
  await expect(skill.locator('.hit-options button')).toHaveCount(5);

  await search.fill('');
  await expect(normalToggle).toHaveAttribute('aria-expanded', 'false');

  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await picker.locator('.hit-options button:visible').evaluateAll(nodes =>
      nodes.every(card => card.scrollHeight <= card.clientHeight + 1 && card.scrollWidth <= card.clientWidth + 1))).toBe(true);
    expect(await shortcuts.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  }
});

test('personal infusion switches directly on the main page without opening the buff picker', async ({ page }) => {
  const build: Build = { ...await catalogSnapshotFields('noelle', 'wastergreatsword'), level: 1, ascension: 0, constellation: 0,
    weaponLevel: 1, weaponAscension: 0, refinement: 1, talents: { normal: 1, skill: 1, burst: 1 }, artifacts: [], sets: [] };
  const { calc } = await openSingleBuild(page, build);
  const infusion = calc.getByRole('combobox', { name: '自身附魔', exact: true });
  await expect(infusion).toHaveValue('false');
  const monster = calc.getByRole('region', { name: '怪物属性' });
  await expect(monster.getByLabel('物理基础抗性（%）')).toBeVisible();
  await expect(monster.locator('.stat-entry[data-active="true"]')).toContainText('物理抗性');
  const geoRes = monster.getByLabel('岩基础抗性（%）');
  await geoRes.fill('-20');
  await geoRes.press('Tab');
  await calc.getByRole('button', { name: '计算伤害', exact: true }).click();
  const baseDamage = () => expect.poll(async () => Number(await calc.getByTestId('calculator-critical').getAttribute('data-exact-value')));
  await baseDamage().toBeGreaterThan(0);
  const physicalDamage = Number(await calc.getByTestId('calculator-critical').getAttribute('data-exact-value'));

  await calc.getByRole('button', { name: '选择增益', exact: true }).click();
  const picker = page.getByRole('dialog', { name: '选择增益' });
  await expect(picker.getByLabel(/大扫除的武器岩元素转化持续中/)).toHaveCount(0);
  await page.keyboard.press('Escape');

  await infusion.selectOption('true');
  await expect(monster.locator('.stat-entry[data-active="true"]')).toContainText('岩抗性');
  await baseDamage().toBeGreaterThan(physicalDamage);
});

test('damage cards fit their contents and applied buff icons retain searchable names', async ({ page }, info) => {
  test.setTimeout(60000);
  const build: Build = { ...await catalogSnapshotFields('bennett', 'blackclifflongsword'), level: 80, ascension: 5, constellation: 1,
    weaponLevel: 80, weaponAscension: 5, refinement: 1, talents: { normal: 3, skill: 5, burst: 7 }, artifacts: [], sets: [] };
  const { calc } = await openSingleBuild(page, build);
  const damage = calc.getByRole('button', { name: '选择伤害', exact: true });
  const buffs = calc.getByRole('button', { name: '选择增益', exact: true });
  const face = damage.locator('.choice-card');
  await face.scrollIntoViewIfNeeded();
  await expect.poll(() => face.locator('.portrait img').evaluateAll(images =>
    images.some(image => (image as HTMLImageElement).naturalWidth > 0))).toBe(true);
  await page.mouse.move(0, 0);
  const rest = await face.evaluate(node => {
    const css = getComputedStyle(node);
    return { image: css.backgroundImage, color: css.backgroundColor, border: css.borderTopColor };
  });
  const box = await face.boundingBox();
  await face.screenshot({ path: info.outputPath('damage-home-rest.png') });
  for (const part of ['.portrait', '.details strong', '.note', '.value']) {
    await face.locator(part).hover();
    await expect(face).toHaveCSS('background-image', rest.image);
    await expect(face).toHaveCSS('background-color', rest.color);
    await expect(face).not.toHaveCSS('border-top-color', rest.border);
    expect(await face.boundingBox()).toEqual(box);
  }
  await face.screenshot({ path: info.outputPath('damage-home-hover.png') });
  await page.mouse.move(0, 0);
  await expect(face).toHaveCSS('border-top-color', rest.border);
  await expect(face).toHaveCSS('background-image', rest.image);
  await expect(face).toHaveCSS('background-color', rest.color);
  await face.locator('.note').click();
  const picker = page.getByRole('dialog', { name: '选择伤害' });
  await expect.poll(() => picker.locator('.hit-options button').first().locator('img').evaluateAll(images =>
    images.some(image => (image as HTMLImageElement).naturalWidth > 0))).toBe(true);
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const cards = picker.locator('.hit-options button');
    expect(await cards.evaluateAll(nodes => nodes.every(card => card.scrollHeight <= card.clientHeight + 1
      && card.scrollWidth <= card.clientWidth + 1))).toBe(true);
    await picker.screenshot({ path: info.outputPath('damage-' + width + '.png') });
  }
  await picker.getByRole('textbox', { name: '搜索伤害', exact: true }).fill('美妙旅程');
  const burst = picker.getByRole('region', { name: '元素爆发', exact: true }).locator('[data-hit-id="bennett.burst.param1"]');
  const skillToggle = picker.getByRole('region', { name: '元素战技' }).getByRole('heading').getByRole('button');
  const normalToggle = picker.getByRole('region', { name: '普通攻击' }).getByRole('heading').getByRole('button');
  await expect(burst).toBeVisible();
  await picker.getByRole('textbox', { name: '搜索伤害', exact: true }).fill('');
  await expect(picker.getByRole('region', { name: '常用', exact: true })).toHaveCount(1);
  await expect(skillToggle).toHaveAttribute('aria-expanded', 'true');
  await expect(normalToggle).toHaveAttribute('aria-expanded', 'false');
  await skillToggle.click();
  await normalToggle.click();
  await picker.getByRole('textbox', { name: '搜索伤害', exact: true }).fill('元素战技');
  await expect(skillToggle).toHaveAttribute('aria-expanded', 'true');
  await picker.getByRole('textbox', { name: '搜索伤害', exact: true }).fill('');
  await expect(skillToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(normalToggle).toHaveAttribute('aria-expanded', 'true');
  const ratio = build.character.talents.find(t => t.category === 'burst')!.parameters.find(p => p.id === 'param1')!.values[6];
  await expect(burst).toContainText(new Intl.NumberFormat('zh-CN', { useGrouping: false, style: 'percent', maximumFractionDigits: 4 }).format(ratio));
  const picked = await burst.locator('.choice-card').innerText();
  const note = burst.locator('.note');
  await expect(note).not.toBeEmpty();
  expect((await note.boundingBox())!.height).toBeGreaterThan(12);
  const normalNote = picker.locator('[data-hit-id="bennett.normal.param1"] .note');
  await expect(normalNote).toBeEmpty();
  expect((await normalNote.boundingBox())!.height).toBeGreaterThan(12);
  await burst.click();
  await expect(damage.locator('.choice-card')).toBeVisible();
  expect(await damage.locator('.choice-card').innerText()).toBe(picked);
  await buffs.click();
  const dialog = page.getByRole('dialog', { name: '选择增益' });
  const search = dialog.getByRole('textbox', { name: '搜索增益', exact: true });
  await search.fill('班尼特加攻');
  const inspiration = dialog.getByRole('checkbox', { name: /班尼特加攻（美妙旅程）/ });
  await inspiration.check();
  await search.fill('');
  const blackcliff = dialog.getByRole('checkbox', { name: /黑岩长剑/ });
  await expect(blackcliff).not.toBeChecked();
  await expect(dialog.getByText(/第1层剩余时间|增加一层/)).toHaveCount(0);
  await blackcliff.check();
  await expect.poll(() => dialog.locator('.buff-entry:visible .game-icon').evaluateAll(icons => icons.every(icon =>
    (icon.querySelector('img')?.naturalWidth ?? 0) > 0))).toBe(true);
  await search.scrollIntoViewIfNeeded();
  await dialog.screenshot({ path: info.outputPath('buff-390.png') });
  await page.setViewportSize({ width: 1280, height: 900 });
  await dialog.screenshot({ path: info.outputPath('buff-1280.png') });
  await dialog.getByRole('button', { name: '应用增益' }).click();
  await expect(buffs.locator('.buff-icon[title*="班尼特加攻"]')).toHaveCount(1);
  await expect(buffs.locator('.buff-icon[title*="黑岩长剑"]')).toHaveCount(1);
  const firstTwo = await buffs.locator('.buff-icon').evaluateAll(nodes => nodes.slice(0, 2).map(node => node.getBoundingClientRect().y));
  expect(firstTwo[0]).toBe(firstTwo[1]);
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const slots = calc.locator('.calculator-selections');
    const heights = await slots.locator(':scope > *, .damage-slot .choice-card').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height));
    expect(heights).toEqual(Array(5).fill(width > 600 ? 140 : 114));
    expect(await slots.locator(':scope > *').evaluateAll(nodes => nodes.every(node => node.scrollHeight <= node.clientHeight + 1))).toBe(true);
    const lines = await damage.locator('.details > span').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON()));
    expect(lines[0].bottom).toBeLessThanOrEqual(lines[1].top);
    expect(lines[1].height).toBeGreaterThan(12);
    expect(lines[1].bottom).toBeLessThanOrEqual(lines[2].top);
    await slots.screenshot({ path: info.outputPath('filled-slots-' + width + '.png') });
  }
  await damage.focus();
  await page.keyboard.press('Tab');
  await expect(buffs).toBeFocused();
  await expect(buffs.getByRole('tooltip')).toContainText('班尼特加攻');
  await page.keyboard.press('Shift+Tab');
  await expect(damage).toBeFocused();
  await expect(damage).toHaveCSS('outline-style', 'solid');
  await page.keyboard.press('Enter');
  await expect(picker).toBeVisible();
  await page.keyboard.press('Escape');
  await calc.getByRole('button', { name: '设为比较基准', exact: true }).click();
  await expect(damage).toBeDisabled();
  await face.hover();
  await expect(face).toHaveCSS('border-top-color', rest.border);
  await expect(face).toHaveCSS('background-image', rest.image);
  await expect(face).toHaveCSS('background-color', rest.color);
});

test('Xinyan’s two burst hits keep their own crit rules through the buff picker and Worker replay', async ({ page }, info) => {
  const build: Build = { ...await catalogSnapshotFields('xinyan', 'blackcliffslasher'), level: 1, ascension: 0, constellation: 2,
    weaponLevel: 1, weaponAscension: 0, refinement: 1, talents: { normal: 1, skill: 1, burst: 1 }, artifacts: [], sets: [] };
  const { calc, open } = await openSingleBuild(page, build);
  const burst = build.character.metadata.talents.find(talent => talent.id === 'xinyan.burst')!;
  await expect(calc.getByRole('combobox', { name: '暴击', exact: true })).toHaveCount(0);
  const attack = build.character.attributes.base.attack + build.weapon!.baseAttack;
  const hitExpected = (parameter: string, rate: number) => {
    const talentRatio = burst.parameters.find(p => p.id === parameter)!.values[0];
    return attack * talentRatio * (101 / 291) * .9 * (1 + rate * .62);
  };
  const check = async (parameter: string, rate: number) => {
    const talentRatio = burst.parameters.find(p => p.id === parameter)!.values[0];
    const critDamage = attack * talentRatio * (101 / 291) * .9 * 1.62;
    const expectedDamage = hitExpected(parameter, rate);
    await expect.poll(async () => Number(await calc.getByTestId('calculator-critical').getAttribute('data-exact-value'))).toBeCloseTo(critDamage, 5);
    await expect.poll(async () => Number(await calc.getByTestId('calculator-expected').textContent())).toBe(
      Number(new Intl.NumberFormat('zh-CN', { useGrouping: false, minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(expectedDamage)),
    );
  };
  const cascade = calc.locator('.formula-cascade');
  await expect(calc.locator('details.factor-card')).toHaveCount(0);
  await expect(cascade).not.toContainText('暴击 ×');
  const critCard = cascade.locator('[data-depth="0"] .formula-card', { hasText: '暴击区' });
  const factor = critCard.locator('.card-value');
  await expect(factor).toHaveText('1.031');
  await critCard.click();
  await expect(cascade.locator('[data-depth="1"] .formula-card', { hasText: '暴击率' }).locator('.card-value')).toHaveText('5%');
  await expect(cascade.locator('[data-depth="1"] .formula-card', { hasText: '暴击伤害' }).locator('.card-value')).toHaveText('62%');
  await selectHit(calc, 'xinyan.burst');
  await calc.getByRole('button', { name: '选择增益', exact: true }).click();
  const picker = page.getByRole('dialog', { name: '选择增益' });
  const c2Entry = picker.locator('.buff-entry', { hasText: '开场即兴段' });
  await expect(c2Entry.locator('.buff-lock-icon')).toBeVisible();
  await expect(c2Entry.locator('.buff-lock-icon')).not.toHaveClass(/is-unlocked/);
  await expect(c2Entry.getByRole('checkbox')).toHaveCount(0);
  // First click unlocks (stays active); second click unchecks.
  await c2Entry.locator('.card-action-trigger').click();
  await expect(c2Entry.locator('.buff-lock-icon')).toHaveClass(/is-unlocked/);
  await expect(c2Entry.getByRole('checkbox')).toHaveCount(0);
  await c2Entry.locator('.buff-lock-icon').click();
  await expect(c2Entry.locator('.buff-lock-icon')).toHaveCount(0);
  await expect(c2Entry.getByRole('checkbox')).not.toBeChecked();
  await picker.getByRole('button', { name: '应用增益' }).click();
  await calc.getByRole('button', { name: '计算伤害', exact: true }).click();
  await check('param1', .05);
  await expect(factor).toHaveText('1.031');

  // Re-open picker and re-enable: immediately returns to closed lock state.
  await calc.getByRole('button', { name: '选择增益', exact: true }).click();
  await expect(c2Entry.getByRole('checkbox')).not.toBeChecked();
  await c2Entry.getByRole('checkbox').click();
  await expect(c2Entry.locator('.buff-lock-icon')).toBeVisible();
  await expect(c2Entry.locator('.buff-lock-icon')).not.toHaveClass(/is-unlocked/);
  await expect(c2Entry.getByRole('checkbox')).toHaveCount(0);
  await picker.getByRole('button', { name: '应用增益' }).click();
  await calc.getByRole('button', { name: '计算伤害', exact: true }).click();
  await check('param1', 1);
  await expect(factor).toHaveText('1.62');
  if (await critCard.getAttribute('aria-expanded') !== 'true') await critCard.click();
  const rateCard = cascade.locator('[data-depth="1"] .formula-card', { hasText: '暴击率' });
  const dmgCard = cascade.locator('[data-depth="1"] .formula-card', { hasText: '暴击伤害' });
  await expect(rateCard.locator('.card-value')).toHaveText('100%');
  await expect(dmgCard.locator('.card-value')).toHaveText('62%');
  await expect(rateCard.locator('.card-inline-note')).toHaveText('（合计 105%，按 100% 计算）');
  await rateCard.click();
  await expect(cascade.locator('[data-depth="2"] .formula-card', { hasText: '角色基础' }).locator('.card-value')).toHaveText('5%');
  await expect(cascade.locator('[data-depth="2"] .formula-card', { hasText: '开场即兴段' })).toHaveCount(1);
  await dmgCard.click();
  await expect(cascade.locator('[data-depth="2"] .formula-card', { hasText: '开场即兴段' })).toHaveCount(0);
  await cascade.screenshot({ path: info.outputPath('critical-breakdown.png') });
  const downloading = page.waitForEvent('download');
  await calc.getByRole('button', { name: '导出计算文件', exact: true }).click();
  const file = info.outputPath('xinyan-crit.json');
  await (await downloading).saveAs(file);
  await open.setInputFiles(file);
  await check('param1', 1);
  await selectHit(calc, 'xinyan.burst', 1);
  await check('param2', .05);
});

test('Messenger’s weak-point hit uses its guaranteed crit in the expectation breakdown', async ({ page }) => {
  const build: Build = { ...await catalogSnapshotFields('amber', 'messenger'), level: 1, ascension: 0, constellation: 0,
    weaponLevel: 1, weaponAscension: 0, refinement: 1, talents: { normal: 1, skill: 1, burst: 1 }, artifacts: [], sets: [] };
  const { calc } = await openSingleBuild(page, build);
  await selectHit(calc, 'messenger');
  await calc.getByRole('button', { name: '选择增益', exact: true }).click();
  const picker = page.getByRole('dialog', { name: '选择增益' });
  await picker.getByRole('combobox', { name: /重击命中要害/ }).selectOption('true');
  await picker.getByRole('button', { name: '应用增益' }).click();
  const cascade = calc.locator('.formula-cascade');
  const card = cascade.locator('[data-depth="0"] .formula-card', { hasText: '暴击区' });
  const cd = .5 + build.weapon!.baseStat * build.weapon!.statCurve[1];
  const n = (value: number) => value.toLocaleString('zh-CN', { useGrouping: false, maximumFractionDigits: 6 });
  await expect(card.locator('.card-value')).toHaveAttribute('data-exact-value', n(1 + cd));
  await card.click();
  await expect(cascade.locator('[data-depth="1"]')).toContainText('本击必定暴击');
  await expect(cascade.locator('[data-depth="1"] .formula-card', { hasText: '暴击伤害' }).locator('.card-value')).toHaveAttribute('data-exact-value', n(cd * 100) + '%');
});

test('calculator shares the team and character pickers and retains a four-member selection in its own file', async ({ page }, info) => {
  test.skip(!existsSync(vesnaRecording), 'Requires the authorized original showcase.');
  test.setTimeout(90000);
  await page.goto('/', { waitUntil: 'domcontentloaded', timeout: 30000 });
  const members = ['vesna','varesa','flins','raidenshogun'];
  // An explicitly selected calculation roster from one real showcase, without observed combat.
  const teamName = await page.evaluate(async ({ raw,members }) => {
    // @ts-expect-error Vite browser source URL.
    const { createAccount } = await import('/src/domain/account/account.ts');
    // @ts-expect-error Vite browser source URL.
    const { previewEnkaImport,confirmEnkaImport } = await import('/src/domain/imports/enka-import.ts');
    // @ts-expect-error Vite browser source URL.
    const { useAccountStore } = await import('/src/stores/account.ts');
    // @ts-expect-error Vite browser source URL.
    const { useSavedTeamsStore } = await import('/src/stores/saved-teams.ts');
    // @ts-expect-error Vite browser source URL.
    const { createEmptyProject } = await import('/src/domain/workbench/workbench-project.ts');
    // @ts-expect-error Vite browser source URL.
    const { addActorFromBuild } = await import('/src/domain/workbench/real-project.ts');
    const account = createAccount();
    const preview = await previewEnkaImport(raw,String(raw.uid),account);
    const rows = preview.rows.filter((row: { character: { showcase: { build: Build } } }) =>
      [...members,'nahida'].includes(row.character.showcase.build.character.id));
    confirmEnkaImport(account,preview,rows.map((row: { character: { id: string } }) => row.character.id),true);
    useAccountStore().commitEdit(account);
    const project = createEmptyProject(), names = [];
    for (const id of members) {
      const build: Build = rows.find((row: { character: { showcase: { build: Build } } }) => row.character.showcase.build.character.id === id).character.showcase.build;
      addActorFromBuild(project,build);
      names.push(build.character.identity.name);
    }
    const name = names.join(' / ');
    useSavedTeamsStore().save(name,project);
    return name;
  }, { raw: JSON.parse(readFileSync(vesnaRecording,'utf8')), members });
  const storage = () => page.evaluate(() => ['leyline-account-0.5.0','leyline-saved-teams-0.5.0','leyline-axis-recovery-0.5.0'].map(key => localStorage.getItem(key)));
  const before = await storage();
  const sizes = (card: Locator) => card.locator('.team-row-members > .game-icon').evaluateAll(nodes =>
    nodes.map(node => [node.getBoundingClientRect().width, node.getBoundingClientRect().height]));
  await page.getByTestId('workspace-nav-team').click();
  const libraryCard = page.getByRole('region', { name: '队伍', exact: true }).locator('.team-row').first();
  await expect(libraryCard).toBeVisible();
  await libraryCard.hover();
  await expect(libraryCard).toHaveCSS('border-top-color', 'rgb(76, 169, 139)');
  await expect(libraryCard.locator('.card-replace-mark')).toHaveCount(0);
  const desktopSizes = await sizes(libraryCard);
  expect(desktopSizes).toEqual(Array.from({ length: 4 }, () => [64, 64]));
  await page.setViewportSize({width:390,height:844});
  const mobileSizes = await sizes(libraryCard);
  expect(mobileSizes).toEqual(Array.from({ length: 4 }, () => [56, 56]));
  await page.setViewportSize({width:1280,height:960});
  await page.getByTestId('workspace-nav-calculator').click();
  const calculator = page.getByRole('region', { name: '伤害计算', exact:true });
  const button = (name:string) => calculator.getByRole('button',{ name,exact:true });
  const roles = page.getByRole('dialog',{ name:'选择角色',exact:true });
  await button('选择角色').click();
  await expect(roles.getByRole('button',{name:'选择纳西妲'})).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(button('选择角色')).toBeFocused();
  await button('选择队伍').click();
  const team = page.getByRole('dialog',{ name:'选择队伍' }).getByRole('button',{ name:'选择队伍 ' + teamName });
  await expect(team.locator('.team-row-members .game-icon')).toHaveCount(4);
  await team.hover();
  await expect(team).toHaveCSS('border-top-color', 'rgb(79, 145, 197)');
  expect(await sizes(team)).toEqual(desktopSizes);
  await page.setViewportSize({width:390,height:844});
  expect(await sizes(team)).toEqual(mobileSizes);
  await team.click();
  await button('选择角色').hover();
  await expect(button('选择队伍').locator('.card-replace-mark')).toBeHidden();
  await button('选择队伍').hover();
  await expect(button('选择队伍').locator('.team-row-members > .card-replace-layer .card-replace-mark')).toBeVisible();
  const portraits = await button('选择队伍').locator('.team-row-members > .game-icon').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON()));
  const teamBox = (await button('选择队伍').boundingBox())!;
  expect(teamBox.height).toBe(114);
  expect(portraits).toHaveLength(4);
  expect(portraits.every(box => box.y === portraits[0].y && box.width === box.height && box.right <= teamBox.x + teamBox.width)).toBe(true);
  await page.setViewportSize({width:1280,height:960});
  expect(await sizes(button('选择队伍'))).toEqual(desktopSizes);
  await expect(button('选择角色')).toHaveText(/选择角色/);
  await button('选择角色').click();
  await expect(roles.locator('.character-card')).toHaveCount(4);
  await expect(roles.getByRole('button',{name:'选择纳西妲'})).toHaveCount(0);
  await roles.getByRole('button',{name:'选择瓦雷莎'}).click();
  await button('选择伤害').click();
  const hits = page.getByRole('dialog',{name:'选择伤害',exact:true});
  const common = hits.getByRole('region', { name: '常用', exact: true });
  const plungeGroup = hits.getByRole('region', { name: '下落攻击', exact: true });
  await expect(common.locator('.hit-options button').first()).toContainText('小q');
  await expect(common.locator('.hit-options button').first()).toContainText('攻击力 ×');
  await expect(hits.getByRole('region',{name:'元素爆发'})).toContainText('大q');
  await expect(hits.locator('section').first()).toHaveAttribute('aria-label', '常用');
  await expect(hits.locator('section').nth(1)).toHaveAttribute('aria-label', '下落攻击');
  await expect(common.locator('[data-hit-id="varesa.burst.param5"]')).toHaveCount(1);
  await expect(plungeGroup.locator('[data-hit-id="varesa.burst.param5"]')).toHaveCount(1);
  await expect(common.locator('.hit-options button').first()).toContainText('按下落攻击伤害计算');
  await hits.screenshot({ path: info.outputPath('varesa-damage.png') });
  await hits.getByLabel('搜索伤害').pressSequentially('小q');
  await expect(common.locator('.hit-options button')).toHaveCount(1);
  await expect(plungeGroup.locator('.hit-options button')).toHaveCount(1);
  await expect(common.locator('.hit-options button')).toContainText('大火山崩落');
  await common.getByRole('button', { name: /大火山崩落/ }).click();
  await button('选择伤害').screenshot({ path: info.outputPath('varesa-home-card.png') });
  await button('保存伤害').click();
  const calculatorFactValue = () => expect.poll(async () => Number(await calculator.getByTestId('calculator-critical').getAttribute('data-exact-value')));
  const expectedValue = () => expect.poll(async () => Number(await calculator.getByTestId('calculator-expected').textContent()));
  await calculatorFactValue().toBeCloseTo(recordedVaresaPlunge('critical', 100), 5);
  await expectedValue().toBe(Number(recordedVaresaPlunge('expected', 100).toFixed(1)));
  await expect(calculator.getByText(/模型估算|计算条件与支持范围|补充增益条件|复制当前轴|独立捕获时刻|技能治疗|场景效果|角色元素附着|反应记录与微粒拾取/)).toHaveCount(0);
  await expect(calculator.getByRole('combobox', { name: '暴击', exact: true })).toHaveCount(0);
  await expect(calculator.getByLabel('命中时刻（秒）')).toHaveCount(0);
  await button('更换瓦雷莎').click();
  await roles.getByRole('button',{name:'选择薇斯纳'}).click();
  await button('选择伤害').click();
  const normal = hits.getByRole('region',{name:'普通攻击'});
  await expect(normal).toContainText('a1');
  await page.screenshot({path:info.outputPath('damage-picker.png')});
  await chooseDamageCard(hits.locator('button[data-hit-id="vesna.skill.param5"]'));
  await button('选择增益').click();
  for (const option of await page.getByRole('dialog', { name: '选择增益' }).getByRole('checkbox').all()) await option.check();
  await button('应用增益').click();
  const critical = recordedVesnaDamage(1, 1, true, 'critical', 3);
  const expected = recordedVesnaDamage(1, 1, true, 'expected', 3);
  await calculatorFactValue().toBeCloseTo(critical, 5);
  await expectedValue().toBe(Number(expected.toFixed(1)));
  await button('设为比较基准').click();
  await editBuild(calculator);
  await button('精炼2阶').click();
  await saveBuild(calculator);
  const critDifference = recordedVesnaDamage(2, 1, true, 'critical', 3) - critical;
  const expDifference = recordedVesnaDamage(2, 1, true, 'expected', 3) - expected;
  const critDelta = calculator.getByTestId('calculator-critical-delta');
  const expDelta = calculator.getByTestId('calculator-expected-delta');
  await expect.poll(async () => Number((await critDelta.textContent())?.replaceAll(',', ''))).toBe(Math.round(critDifference));
  await expect.poll(async () => Number((await expDelta.textContent())?.replaceAll(',', ''))).toBe(Number(expDifference.toFixed(1)));
  await button('结束对照').click();
  await editBuild(calculator);
  await button('精炼1阶').click();
  await saveBuild(calculator);
  await button('保存伤害').click();
  await expect(button('保存伤害')).toBeDisabled();
  const download = page.waitForEvent('download');
  await button('导出计算文件').click();
  const content = readFileSync((await (await download).path())!, 'utf8');
  const file = await readDocument<DamageCalculatorDocument>(page,'damage-calculator',content);
  expect(file.team?.name).toBe(teamName);
  expect(file.project.candidate.actors.map(member => member.build!.character.id)).toEqual(members);
  expect(file.project.timeline.find(entry => entry.id === file.recordId)?.actor).toBe(file.actorId);
  await calculator.getByLabel('打开伤害计算文件').setInputFiles({name:'队伍计算.json',mimeType:'application/json',buffer:Buffer.from(content)});
  await calculatorFactValue().toBeCloseTo(critical, 5);
  await expect(button('选择队伍')).toContainText(teamName);
  await button('更换薇斯纳').click();
  await expect(roles.locator('.character-card')).toHaveCount(4);
  await page.keyboard.press('Escape');
  await page.setViewportSize({width:390,height:844});
  await expect(button('选择伤害')).toBeVisible();
  expect(await calculator.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  const cascade = calculator.locator('.formula-cascade');
  const starCard = cascade.locator('[data-depth="0"] .formula-card', { hasText: '星烁核心伤害区' });
  const multiplier = starCard.locator('.card-value');
  expect(await multiplier.evaluate(node => {
    const range = document.createRange();
    range.selectNodeContents(node);
    return new Set(Array.from(range.getClientRects(), rect => rect.top)).size;
  })).toBe(1);
  await starCard.click();
  await cascade.locator('[data-depth="1"] .formula-card', { hasText: '星烁增伤' }).click();
  expect(await cascade.locator('[data-depth="2"] .formula-card .card-value').allTextContents()).toEqual(expect.arrayContaining(['20%', '36%', '40%']));
  await cascade.locator('[data-depth="2"] .formula-card', { hasText: '精通加成' }).click();
  const emCard = cascade.locator('[data-depth="3"] .is-numerator .formula-card', { hasText: '元素精通' });
  await expect(emCard.locator('.card-value')).toHaveText('159');
  await emCard.click();
  expect(await cascade.locator('[data-depth="4"] .formula-card .card-value').allTextContents()).toEqual(expect.arrayContaining(['84', '75']));
  await cascade.screenshot({ path: info.outputPath('team-stellar-mobile.png') });
  await page.screenshot({path:info.outputPath('team-calculator-mobile.png')});
  expect(await storage()).toEqual(before);
  await page.reload();
  await page.getByRole('button', { name: '打开功能导航' }).click();
  await page.getByTestId('workspace-nav-calculator').click();
  await button('伤害列表').click();
  const list = page.getByRole('dialog', { name: '伤害列表' });
  const plunge = list.getByRole('button', { name: /^瓦雷莎/ });
  await expect(plunge).toContainText('暴击 ' + Math.round(recordedVaresaPlunge('critical', 100)).toLocaleString('zh-CN', { useGrouping: false }));
  await expect(plunge).toContainText('期望 ' + recordedVaresaPlunge('expected', 100).toLocaleString('zh-CN', { useGrouping: false, minimumFractionDigits: 1, maximumFractionDigits: 1 }));
  await expect(list.getByText('模型估算伤害')).toHaveCount(0);
  await list.getByRole('button', { name: /^薇斯纳/ }).click();
  await calculatorFactValue().toBeCloseTo(critical, 5);
  await expect(button('选择队伍')).toContainText(teamName);
  await button('伤害列表').click();
  await list.getByRole('button', { name: /^删除 薇斯纳/ }).click();
  await page.getByRole('dialog', { name: '删除已保存的伤害？' }).getByRole('button', { name: '删除', exact: true }).click();
  await plunge.click();
  await expectedValue().toBe(Number(recordedVaresaPlunge('expected', 100).toFixed(1)));
  await button('伤害列表').click();
  await list.getByRole('button', { name: /^删除 瓦雷莎/ }).click();
  await page.getByRole('dialog', { name: '删除已保存的伤害？' }).getByRole('button', { name: '删除', exact: true }).click();
  await expect(list).toContainText('还没有保存的伤害');
});

test.describe('calculator character card on a touch-capable device', () => {
  test.use({ hasTouch: true });

  test('calculator uses the shared catalog character editor and saves to the local library', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    expect(await page.evaluate(() => matchMedia('(any-hover: hover)').matches)).toBe(false);
    await page.getByRole('button', { name: '打开功能导航' }).click();
    await page.getByTestId('workspace-nav-calculator').click();
    const calculator = page.getByRole('region', { name: '伤害计算', exact: true });
    const button = (name: string) => calculator.getByRole('button', { name, exact: true });
    const editor = buildEditor(calculator);
    const stored = () => page.evaluate(async () => {
      // @ts-expect-error Vite browser source URL.
      const { useAccountStore } = await import('/src/stores/account.ts');
      // @ts-expect-error Vite browser source URL.
      const { useCharacterLoadoutsStore } = await import('/src/stores/character-loadouts.ts');
      return {
        preferred: useAccountStore().account.characters.map((entry: { build?: Build }) => entry.build?.constellation),
        alternates: useCharacterLoadoutsStore().loadouts.map((entry: { snapshot: { characters: { build?: Build }[] } }) => entry.snapshot.characters[0].build?.constellation),
      };
    });
    await button('选择角色').click();
    const catalogSearch = calculator.getByLabel('搜索游戏角色', { exact: true });
    await catalogSearch.pressSequentially('凯亚');
    const kaeya = button('选择凯亚');
    await kaeya.click();
    const creation = calculator.getByRole('dialog', { name: '凯亚', exact: true });
    await expect(creation.getByRole('button', { name: '展开面板' })).toBeVisible();
    await expect(creation.getByRole('button', { name: '应用组合' })).toBeVisible();
    await expect(creation.getByRole('button', { name: '保存到本地', exact: true })).toBeVisible();
    await expect(creation.getByRole('button', { name: '另存到本地', exact: true })).toBeVisible();
    await expect(creation.getByRole('button', { name: '还原', exact: true })).toBeVisible();
    await expect(creation.getByRole('button', { name: '暂存', exact: true })).toBeEnabled();
    await expect(creation.getByRole('button', { name: '保存到本地库' })).toHaveCount(0);
    expect(await stored()).toEqual({ preferred: [], alternates: [] });
    await creation.getByRole('button', { name: '返回角色列表' }).click();
    await expect(kaeya).toBeFocused();
    await expect(catalogSearch).toHaveValue('凯亚');
    await kaeya.click();
    await creation.getByRole('button', { name: '暂存', exact: true }).click();
    await expect(creation).toHaveCount(0);
    await expect(calculator.getByRole('dialog', { name: '选择角色', exact: true })).toHaveCount(0);
    await expect(button('查看凯亚详情')).toBeVisible();
    expect(await stored()).toEqual({ preferred: [], alternates: [] });
    await button('更换凯亚').click();
    await calculator.getByLabel('搜索游戏角色', { exact: true }).pressSequentially('凯亚');
    await button('选择凯亚').click();
    await page.getByRole('dialog', { name: '有未保存的修改', exact: true }).getByRole('button', { name: '放弃修改', exact: true }).click();
    await saveCatalogCharacter(calculator, '凯亚');
    await expect(creation).toHaveCount(0);
    await expect(calculator.getByRole('dialog', { name: '选择角色', exact: true })).toHaveCount(0);
    await expect.poll(stored).toEqual({ preferred: [0], alternates: [] });
    const damage = button('选择伤害');
    const damagePicker = calculator.getByRole('dialog', { name: '选择伤害', exact: true });
    await damage.tap();
    await chooseDamageCard(damagePicker.locator('button[data-hit-id]').first());
    await damage.locator('.choice-card').tap();
    await expect(damagePicker).toBeVisible();
    await page.keyboard.press('Escape');
    const details = button('查看凯亚详情');
    const card = calculator.locator('.calculator-selections .configuration-row');
    const portrait = button('更换凯亚');
    const strip = card.locator('.configuration-portraits');
    await expect(card.getByText('临时角色', { exact: true })).toHaveCount(0);
    await expect(strip).toHaveAttribute('aria-label', '更换凯亚');
    await expect(strip.locator(':scope > .game-icon.characters')).toHaveCount(1);
    await expect(strip.locator(':scope > .card-sets')).toHaveCount(1);
    let desktopStripWidth = 0;
    for (const width of [1280, 451, 320, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await portrait.hover({ position: { x: 3, y: 6 } });
      const layer = portrait.locator('.card-replace-layer');
      await expect(layer).toBeVisible();
      const target = await portrait.boundingBox();
      expect(await layer.boundingBox()).toEqual(target);
      if (width === 1280) desktopStripWidth = target!.width;
      expect(await strip.evaluate(node => node.getBoundingClientRect().right <= node.closest('.configuration-row')!.getBoundingClientRect().right)).toBe(true);
    }
    await details.hover({ position: { x: 10, y: 8 } });
    await expect(portrait.locator('.card-replace-layer')).toBeHidden();
    await details.press('Enter');
    await expect(editor.getByRole('button', { name: '0命' })).toHaveAttribute('aria-pressed', 'true');
    await expect(editor.getByRole('button', { name: '展开面板' })).toBeVisible();
    await expect(editor.getByRole('button', { name: '保存到本地库' })).toHaveCount(0);
    expect(await editor.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    await page.keyboard.press('Escape');
    await expect(details).toBeFocused();
    await portrait.click({ position: { x: 3, y: 6 } });
    await expect(calculator.getByRole('dialog', { name: '选择角色', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(portrait).toBeFocused();
    const setBounds = await card.locator('.card-sets').boundingBox();
    await page.mouse.click(setBounds!.x + setBounds!.width / 2, setBounds!.y + setBounds!.height / 2);
    await expect(calculator.getByRole('dialog', { name: '选择角色', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(calculator.locator('.calculator-build .effective-roll-summary')).toBeVisible();
    const titleBounds = (await card.locator('.configuration-title').boundingBox())!;
    await page.mouse.click(titleBounds.x + titleBounds.width / 2, titleBounds.y + titleBounds.height / 2);
    await expect(editor).toBeVisible();
    await editor.getByRole('button', { name: '3命', exact: true }).click();
    await editor.getByRole('button', { name: '保存到本地', exact: true }).click();
    await expect.poll(stored).toEqual({ preferred: [3], alternates: [] });
    await expect(editor).toHaveCount(0);
    await details.press('Enter');
    await expect(editor.getByRole('button', { name: '3命' })).toHaveAttribute('aria-pressed', 'true');
    await expect(editor.getByRole('button', { name: '保存到本地', exact: true })).toBeDisabled();
    await expect(editor.getByRole('button', { name: '暂存', exact: true })).toBeDisabled();
    await expect(editor.getByRole('button', { name: '另存到本地', exact: true })).toBeEnabled();
    await editor.getByRole('button', { name: '4命', exact: true }).click();
    await editor.getByRole('button', { name: '另存到本地', exact: true }).click();
    await calculator.getByRole('dialog', { name: '另存角色配装方案' }).getByRole('button', { name: '确认另存' }).click();
    await expect.poll(stored).toEqual({ preferred: [3], alternates: [4] });
    await expect(editor).toHaveCount(0);
    await details.press('Enter');
    await expect(editor.getByRole('button', { name: '4命' })).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 1280, height: 844 });
    await page.getByTestId('workspace-nav-team').click();
    await page.locator('.library-empty').getByRole('button', { name: '新建队伍', exact: true }).click();
    const team = page.getByRole('dialog', { name: '新建队伍', exact: true });
    await team.getByRole('button', { name: '选择队员1', exact: true }).click();
    await page.getByRole('button', { name: '选择凯亚首选配置', exact: true }).click();
    await team.getByRole('button', { name: '保存', exact: true }).click();
    const teamDetail = page.getByRole('dialog', { name: '队伍详情', exact: true });
    const teamPortraits = teamDetail.getByRole('button', { name: '选择凯亚的角色配置', exact: true });
    await expect(teamPortraits.locator('.card-sets')).toHaveCount(1);
    await teamPortraits.hover({ position: { x: 3, y: 6 } });
    const teamLayer = teamPortraits.locator('.card-replace-layer');
    await expect(teamLayer).toBeVisible();
    const teamBounds = (await teamPortraits.boundingBox())!;
    expect(teamBounds.width).toBeCloseTo(desktopStripWidth, 0);
    expect(teamBounds.height).toBeGreaterThanOrEqual(48);
    expect(await teamLayer.boundingBox()).toEqual(teamBounds);
    await teamPortraits.click();
    await expect(page.getByRole('dialog', { name: '选择角色配置', exact: true })).toBeVisible();
  });
});

test('character library and calculator show equipped attack and crit without combat facts', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('workspace-nav-characters').click();
  await page.getByRole('button', { name: '手动添加', exact: true }).click();
  const catalog = page.getByRole('dialog', { name: '手动添加角色', exact: true });
  await catalog.getByLabel('搜索游戏角色').fill('诺艾尔');
  await catalog.getByRole('button', { name: '选择诺艾尔', exact: true }).click();
  const detail = page.getByRole('dialog', { name: '诺艾尔', exact: true });
  const action = (name: string) => detail.getByRole('button', { name, exact: true });
  await action('更换武器').click();
  const weapons = page.getByRole('dialog', { name: '选择武器', exact: true });
  await weapons.getByLabel('搜索装备武器').fill('焚曜千阳');
  await weapons.getByRole('button', { name: '焚曜千阳', exact: true }).click();
  for (const label of ['角色等级', '武器等级']) {
    await detail.getByLabel(label, { exact: true }).click();
    const level = detail.getByRole('spinbutton', { name: `自定义${label}`, exact: true });
    await level.fill('1');
    await level.blur();
    await level.press('Escape');
  }
  await action('保存').click();
  await action('关闭诺艾尔').click();
  await expect(detail).toHaveCount(0);
  await page.getByRole('button', { name: '查看诺艾尔详情', exact: true }).click();
  const stat = (key: string) => detail.locator(`[data-stat-value="${key}"]`);
  const expectPanel = async () => {
    await action('展开面板').click();
    await expect(stat('attack')).toHaveText('65'); // 16.0272 + 49.1377 at level 1.
    await expect(stat('critRate')).toHaveText('7.4%');
    await expect(stat('critDamage')).toHaveText('50.0%');
    await expect(detail.locator('[data-stat-value]')).toHaveCount(8);
  };
  await expectPanel();
  await page.keyboard.press('Escape');
  await page.getByTestId('workspace-nav-calculator').click();
  const calc = page.getByRole('region', { name: '伤害计算', exact: true });
  await calc.getByRole('button', { name: '选择角色', exact: true }).click();
  await calc.getByRole('button', { name: '选择诺艾尔', exact: true }).click();
  await editBuild(calc);
  await expectPanel();
});

// Source-based legal single-point calculations, separate from player records/game observations.
test('calculator uses formal Beidou damage, isolated candidates and saved-file Worker recomputation', async ({ page }) => {
  test.setTimeout(60000);
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({ width: 1500, height: 1100 });
  await page.goto('/', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.getByTestId('workspace-nav-calculator').click();
  const calculator = page.getByRole('region', { name: '伤害计算', exact: true });
  await calculator.getByRole('button', { name: '选择角色', exact: true }).click();
  await calculator.getByLabel('搜索游戏角色', { exact: true }).pressSequentially('北斗');
  await calculator.getByRole('button', { name: '选择北斗', exact: true }).click();
  await calculator.getByRole('button', { name: '更换武器', exact: true }).click();
  const weapons = page.getByRole('dialog', { name: '选择武器', exact: true });
  await weapons.getByLabel('搜索装备武器', { exact: true }).pressSequentially('训练大剑');
  await weapons.getByRole('button', { name: '训练大剑', exact: true }).click();
  await calculator.getByLabel('武器等级', { exact: true }).click();
  await calculator.getByRole('button', { name: '武器等级 70', exact: true }).click();
  await calculator.getByRole('spinbutton', { name: '战技', exact: true }).clear();
  await calculator.getByRole('spinbutton', { name: '战技', exact: true }).pressSequentially('9');
  await saveCatalogCharacter(calculator, '北斗');
  await selectHit(calculator, 'beidou.skill');
  await expect(calculator.getByRole('combobox', { name: '暴击', exact: true })).toHaveCount(0);
  await calculator.getByRole('combobox', { name: '反应', exact: true }).selectOption('none');
  await calculator.getByRole('button', { name: '计算伤害', exact: true }).click();
  const uncharged = (18.87648 * 8.349 + 67.54129 + 23.245 * 5.968 + 46.7) * 2.0672 * 1.24 * (190 / 390) * 0.9;
  await expect.poll(async () => Number(await calculator.getByTestId('calculator-critical').getAttribute('data-exact-value'))).toBeCloseTo(uncharged * 1.5, 5);
  const charge = calculator.getByRole('combobox', { name: '反击档位', exact: true });
  await expect(charge).toHaveValue('0');
  await expect(charge.getByText('待确认')).toHaveCount(0);
  await calculator.getByRole('combobox', { name: '反击档位', exact: true }).selectOption('2');
  await calculator.getByRole('button', { name: '计算伤害', exact: true }).click();
  const attack = 18.87648 * 8.349 + 67.54129 + 23.245 * 5.968 + 46.7;
  const expected = attack * 7.5072 * 1.24 * (190 / 390) * 0.9;
  await expect.poll(async () => Number(await calculator.getByTestId('calculator-critical').getAttribute('data-exact-value'))).toBeCloseTo(expected * 1.5, 5);
  const critical = calculator.getByTestId('calculator-critical');
  const mean = calculator.getByTestId('calculator-expected');
  const expectedLabel = (expected * (1 + 0.05 * 0.5)).toLocaleString('zh-CN', { useGrouping: false, minimumFractionDigits: 1, maximumFractionDigits: 1 });
  await expect(critical).toHaveText(Math.round(expected * 1.5).toLocaleString('zh-CN', { useGrouping: false }));
  await expect(mean).toHaveText(expectedLabel);
  await expect(calculator.getByText('配装属性与来源')).toHaveCount(0);
  await calculator.getByRole('button', { name: '收起伤害结果' }).click();
  await expect(calculator.getByRole('region', { name: '伤害乘区' })).toBeHidden();
  await expect(critical).toBeVisible();
  await expect(mean).toBeVisible();
  await calculator.getByRole('button', { name: '展开伤害结果' }).click();
  const checkTiles = async () => {
    const [team, role, damage, buff] = await calculator.locator('.calculator-selections > *').evaluateAll(nodes =>
      nodes.map(node => node.getBoundingClientRect().toJSON()));
    expect(new Set([team, role, damage, buff].map(box => box.height)).size).toBe(1);
    expect(team.x).toBe(damage.x);
    expect(role.x).toBe(buff.x);
    expect(team.y).toBe(role.y);
    expect(damage.y).toBe(buff.y);
    expect(damage.y).toBeGreaterThan(team.y);
  };
  await checkTiles();
  const grid = calculator.locator('.factor-grid');
  await expect(grid.locator('details')).toHaveCount(0);
  const cascade = grid.locator('.formula-cascade');
  await expect(cascade).not.toContainText('暴击 ×');
  expect(await grid.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  await expect(calculator.locator('.calculator-build .equipment-list > article')).toHaveCount(5);
  await cascade.locator('[data-depth="0"] .formula-card', { hasText: '基础伤害区' }).click();
  await expect(cascade.locator('[data-depth="1"]')).not.toContainText('多属性缩放和');
  await expect(cascade.locator('[data-depth="1"] .formula-card', { hasText: '攻击力缩放' })).toHaveCount(2);
  await cascade.locator('[data-depth="0"] .formula-card', { hasText: '防御区' }).click();
  await expect(cascade.locator('[data-depth="1"] .formula-fraction')).toContainText('目标等级 + 100');
  await cascade.locator('[data-depth="1"] .formula-card', { hasText: '目标等级 + 100' }).click();
  await expect(cascade.locator('[data-depth="2"] .formula-card', { hasText: '目标等级' }).locator('.card-value')).toHaveText('100');
  await calculator.getByRole('button', { name: '设为比较基准', exact: true }).click();
  await expect(calculator.getByRole('combobox', { name: '反击档位', exact: true })).toBeDisabled();
  await expect(calculator.locator('.calculator-selections .card-replace-mark')).toHaveCount(0);
  await editBuild(calculator);
  await calculator.getByRole('button', { name: '更换武器', exact: true }).click();
  await weapons.getByLabel('搜索装备武器', { exact: true }).pressSequentially('佣兵重剑');
  await weapons.getByRole('button', { name: '佣兵重剑', exact: true }).click();
  await saveBuild(calculator);
  await calculator.getByRole('button', { name: '重算候选', exact: true }).click();
  const candidateAttack = 18.87648 * 8.349 + 67.54129 + 32.93 * 5.968 + 46.7;
  await expect(calculator.locator('.calculator-build [data-stat-value="attack"]')).toHaveText(String(Math.round(candidateAttack)));
  const expectedAfter = (18.87648 * 8.349 + 67.54129 + 32.93 * 5.968 + 46.7) * 7.5072 * 1.24 * (190 / 390) * 0.9;
  await expect.poll(async () => Number((await calculator.getByTestId('calculator-critical-delta').textContent())?.replaceAll(',', ''))).toBe(Math.round((expectedAfter - expected) * 1.5));
  await expect.poll(async () => Number((await calculator.getByTestId('calculator-expected-delta').textContent())?.replaceAll(',', ''))).toBe(Number(((expectedAfter - expected) * 1.025).toFixed(1)));
  const downloadPromise = page.waitForEvent('download');
  await calculator.getByRole('button', { name: '导出计算文件', exact: true }).click();
  const download = await downloadPromise;
  const content = readFileSync((await download.path())!, 'utf8');
  const savedDocument: DamageCalculatorDocument = await readDocument(page, 'damage-calculator', content);
  expect(savedDocument.project.candidate.actors[0].build!.weapon?.id).toBe('oldmercspal');
  expect(savedDocument.baseline!.candidate.actors[0].build!.weapon?.id).toBe('wastergreatsword');
  await calculator.getByLabel('打开伤害计算文件', { exact: true }).setInputFiles({ name: '伤害计算.json', mimeType: 'application/json', buffer: Buffer.from(content) });
  await expect.poll(async () => Number(await calculator.getByTestId('calculator-critical').getAttribute('data-exact-value'))).toBeCloseTo(expectedAfter * 1.5, 5);
  await expect(calculator.getByText('已保存', { exact: true })).toBeVisible();
  await page.screenshot({ path: 'artifacts/r1-calculator-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await checkTiles();
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  await page.screenshot({ path: 'artifacts/r1-calculator-mobile.png', fullPage: true });
  expect(await page.evaluate(() => {
    const root = document.querySelector('.damage-calculator')!;
    return Array.from(root.querySelectorAll('p,th,td,label,select,summary')).filter(node => node.getClientRects().length).every(node => parseFloat(getComputedStyle(node).fontSize) >= 14);
  })).toBe(true);
  expect(errors).toEqual([]);
});

test('snapshot hits like Kaeya burst and Xiangling burst compute directly with zero capture UI shown', async ({ page }) => {
  test.setTimeout(60000);
  page.setDefaultTimeout(8000);
  await page.goto('/');
  await page.getByTestId('workspace-nav-calculator').click();
  const calculator = page.getByRole('region', { name: '伤害计算', exact: true });
  await calculator.getByRole('button', { name: '选择角色', exact: true }).click();
  await calculator.getByLabel('搜索游戏角色', { exact: true }).pressSequentially('凯亚');
  await calculator.getByRole('button', { name: '选择凯亚', exact: true }).click();
  await calculator.getByRole('button', { name: '更换武器', exact: true }).click();
  const weapons = page.getByRole('dialog', { name: '选择武器', exact: true });
  await weapons.getByLabel('搜索装备武器', { exact: true }).pressSequentially('无锋剑');
  await weapons.getByRole('button', { name: '无锋剑', exact: true }).click();
  await calculator.getByLabel('武器等级', { exact: true }).click();
  await calculator.getByRole('button', { name: '武器等级 70', exact: true }).click();
  await calculator.getByRole('button', { name: '1命', exact: true }).click();
  const talent = calculator.getByRole('spinbutton', { name: '爆发', exact: true });
  await talent.clear(); await talent.pressSequentially('9');
  await saveCatalogCharacter(calculator, '凯亚');
  await selectHit(calculator, 'kaeya.burst');
  await expect(calculator.getByLabel('命中时刻（秒）')).toHaveCount(0);
  await expect(calculator.getByLabel('独立捕获时刻（秒）')).toHaveCount(0);
  await expect(calculator.getByRole('button', { name: '添加属性捕获点' })).toHaveCount(0);
  await expect(calculator.getByRole('combobox', { name: /捕获时点|属性捕获来源|暴击/ })).toHaveCount(0);
  await expect(calculator.getByText(/模型估算|计算条件与支持范围|补充增益条件|复制当前轴|技能治疗|场景效果|角色元素附着|反应记录与微粒拾取/)).toHaveCount(0);
  await calculator.getByRole('combobox', { name: '反应', exact: true }).selectOption('none');
  await calculator.getByRole('button', { name: '计算伤害', exact: true }).click();
  const expected = (18.6984 * 8.349 + 66.90411 + 23.245 * 5.968 + 46.7) * 1.3192 * (190 / 390) * 0.9;
  await expect.poll(async () => Number(await calculator.getByTestId('calculator-critical').getAttribute('data-exact-value'))).toBeCloseTo(expected * 1.5, 5);
  await expect(calculator.getByTestId('calculator-critical')).toHaveText(Math.round(expected * 1.5).toLocaleString('zh-CN', { useGrouping: false }));
  await expect(calculator.getByTestId('calculator-expected')).toHaveText((expected * 1.025).toLocaleString('zh-CN', { useGrouping: false, minimumFractionDigits: 1, maximumFractionDigits: 1 }));
  await calculator.getByRole('button', { name: '设为比较基准', exact: true }).click();
  await editBuild(calculator);
  await calculator.getByRole('button', { name: '更换武器', exact: true }).click();
  await weapons.getByLabel('搜索装备武器', { exact: true }).pressSequentially('银剑');
  await weapons.getByRole('button', { name: '银剑', exact: true }).click();
  await saveBuild(calculator);
  await calculator.getByRole('button', { name: '重算候选', exact: true }).click();
  const changed = (18.6984 * 8.349 + 66.90411 + 32.93 * 5.968 + 46.7) * 1.3192 * (190 / 390) * 0.9;
  await expect.poll(async () => Number((await calculator.getByTestId('calculator-critical-delta').textContent())?.replaceAll(',', ''))).toBe(Math.round((changed - expected) * 1.5));
  await expect.poll(async () => Number((await calculator.getByTestId('calculator-expected-delta').textContent())?.replaceAll(',', ''))).toBe(Number(((changed - expected) * 1.025).toFixed(1)));
  const downloadPromise = page.waitForEvent('download');
  await calculator.getByRole('button', { name: '导出计算文件', exact: true }).click();
  const savedFile = readFileSync((await (await downloadPromise).path())!, 'utf8');
  const saved = await readDocument<DamageCalculatorDocument>(page, 'damage-calculator', savedFile);
  expect(saved.project.timeline.filter(record => record.kind === 'action')).toHaveLength(0);
  expect(saved.project.timeline.filter(record => record.kind === 'capture')).toHaveLength(1);
  expect(saved.project.timeline.filter(record => record.kind === 'damage')).toHaveLength(1);
  await calculator.getByLabel('打开伤害计算文件', { exact: true }).setInputFiles({ name: '独立捕获计算.json', mimeType: 'application/json', buffer: Buffer.from(savedFile) });
  await expect.poll(async () => Number(await calculator.getByTestId('calculator-critical').getAttribute('data-exact-value'))).toBeCloseTo(changed * 1.5, 5);

  // Xiangling Pyronado (capture-only snapshot) computes directly with zero capture UI.
  const xianglingBuild: Build = { ...await catalogSnapshotFields('xiangling', 'beginnersprotector'), level: 1, ascension: 0, constellation: 0,
    weaponLevel: 1, weaponAscension: 0, refinement: 1, talents: { normal: 1, skill: 1, burst: 1 }, artifacts: [], sets: [] };
  await openSingleBuild(page, xianglingBuild);
  await selectHit(calculator, 'xiangling.burst', 3);
  await expect(calculator.getByLabel('命中时刻（秒）')).toHaveCount(0);
  await expect(calculator.getByLabel('独立捕获时刻（秒）')).toHaveCount(0);
  await expect(calculator.getByRole('combobox', { name: /捕获时点|属性捕获来源|暴击/ })).toHaveCount(0);
  await expect.poll(async () => Number(await calculator.getByTestId('calculator-critical').getAttribute('data-exact-value'))).toBeGreaterThan(0);
  await expect(calculator.getByTestId('calculator-critical')).toHaveText(/^[1-9]\d*$/);
  await expect(calculator.getByTestId('calculator-expected')).toHaveText(/^[1-9]\d*\.\d$/);
});

test('Kaeya C3 sequential talent editing, dirty navigation and formal Worker result remain consistent', async ({ page }) => {
  test.setTimeout(45000);
  page.setDefaultTimeout(8000);
  await page.goto('/');
  await page.getByTestId('workspace-nav-calculator').click();
  const calculator = page.getByRole('region', { name: '伤害计算', exact: true });
  await calculator.getByRole('button', { name: '选择角色', exact: true }).click();
  await calculator.getByLabel('搜索游戏角色', { exact: true }).pressSequentially('凯亚');
  await calculator.getByRole('button', { name: '选择凯亚', exact: true }).click();
  await calculator.getByRole('button', { name: '更换武器', exact: true }).click();
  const weapons = page.getByRole('dialog', { name: '选择武器', exact: true });
  await weapons.getByLabel('搜索装备武器', { exact: true }).pressSequentially('无锋剑');
  await weapons.getByRole('button', { name: '无锋剑', exact: true }).click();
  await calculator.getByLabel('武器等级', { exact: true }).click();
  await calculator.getByRole('button', { name: '武器等级 70', exact: true }).click();
  await calculator.getByRole('button', { name: '3命', exact: true }).click();
  const talent = calculator.getByRole('spinbutton', { name: '战技', exact: true });
  await talent.clear(); await talent.pressSequentially('12');
  await expect(talent).toHaveValue('12');
  await page.keyboard.press('Escape');
  await page.getByRole('dialog', { name: '有未保存的修改', exact: true }).getByRole('button', { name: '继续编辑', exact: true }).click();
  await expect(talent).toHaveValue('12');
  await saveCatalogCharacter(calculator, '凯亚');
  await selectHit(calculator, 'kaeya.skill');
  await calculator.getByRole('combobox', { name: '反应', exact: true }).selectOption('none');
  await calculator.getByRole('button', { name: '计算伤害', exact: true }).click();
  const expected = (18.6984 * 8.349 + 66.90411 + 23.245 * 5.968 + 46.7) * 3.824 * (190 / 390) * 0.9;
  await expect.poll(async () => Number(await calculator.getByTestId('calculator-critical').getAttribute('data-exact-value'))).toBeCloseTo(expected * 1.5, 5);
  await calculator.getByRole('button', { name: '选择增益', exact: true }).click();
  await calculator.getByLabel('生命比例（%）', { exact: true }).click();
  await expect(calculator.getByLabel('生命比例（%）', { exact: true })).toBeFocused();
  await calculator.getByLabel('生命比例（%）', { exact: true }).fill('90');
  await calculator.getByRole('button', { name: '应用增益', exact: true }).click();
  await expect(calculator.getByTestId('calculator-critical')).toHaveCount(0); // Never leave a stale previous result visible.
});

test('actual comparison Worker recomputes Kaeya C3 after current document serialization', async ({ page }) => {
  const build: Build = {
    ...await catalogSnapshotFields('kaeya', 'dullblade'),
    sets: [], artifacts: [], level: 90, ascension: 6, constellation: 3, talents: { normal: 9, skill: 9, burst: 9 }, weaponLevel: 70, weaponAscension: 4, refinement: 1,
  };
  await page.goto('/');
  const output = await page.evaluate(async build => {
    // @ts-expect-error Vite browser source URL.
    const { createDamageCalculation, calculatorRequest, parseDamageCalculator } = await import('/src/domain/calculator/damage-calculator.ts');
    // @ts-expect-error Vite browser source URL.
    const { defaultEnemy } = await import('/src/domain/workbench/real-project.ts');
    const document = createDamageCalculation(build, { hit: { definition: { group: 'characters' as const, namespace: 'builtin', id: 'kaeya' }, hitId: 'kaeya.skill.param1' }, crit: 'noncritical', reaction: 'none' }, defaultEnemy());
    document.baseline = JSON.parse(JSON.stringify(document.project));
    const candidate = document.project.candidate.actors[0].build;
    candidate.talents.skill = 8;
    // @ts-expect-error Vite browser source URL.
    const { packDocument } = await import('/src/domain/shared/content-document.ts');
    const reopened = parseDamageCalculator(JSON.stringify(packDocument('damage-calculator', document)));
    const worker = new Worker('/src/workers/axis.worker.ts?worker_file&type=module', { type: 'module' });
    try {
      return await new Promise<AxisResponse>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Comparison Worker timeout')), 10000);
        worker.onmessage = event => { clearTimeout(timeout); resolve(event.data); };
        worker.onerror = event => { clearTimeout(timeout); reject(new Error(event.message)); };
        worker.postMessage(calculatorRequest(reopened, 1));
      });
    } finally { worker.terminate(); }
  }, build);
  expect(output.comparison?.baseline.status).toBe('complete');
  expect(output.comparison?.candidates[0].result.status).toBe('complete');
  const attack = 18.6984 * 8.349 + 66.90411 + 23.245 * 5.968 + 46.7;
  expect(output.comparison!.baseline.totalValue).toBeCloseTo(attack * 3.824 * 0.45, 8);
  expect(output.comparison!.candidates[0].result.totalValue).toBeCloseTo(attack * 3.6328 * 0.45, 8);
});

test('calculator reads the recorded public showcase explicitly without writing local equipment or the original axis', async ({ page }) => {
  test.skip(!existsSync(officialShowcase), 'Requires the authorized original public showcase response; no substitute.');
  page.setDefaultTimeout(8000);
  await page.goto('/');
  const before = await page.evaluate(async raw => {
    // @ts-expect-error Vite browser source URL.
    const { createAccount } = await import('/src/domain/account/account.ts');
    // @ts-expect-error Vite browser source URL.
    const { previewEnkaImport, confirmEnkaImport } = await import('/src/domain/imports/enka-import.ts');
    // @ts-expect-error Vite browser source URL.
    const { useAccountStore } = await import('/src/stores/account.ts');
    // @ts-expect-error Vite browser source URL.
    const { useAxisWorkspaceStore } = await import('/src/stores/axis-workspace.ts');
    const next = createAccount();
    const preview = await previewEnkaImport(raw, '618285856', next);
    const selected = preview.rows.find((row: { character: { showcase: { build: Build } } }) => row.character.showcase.build.character.id === 'xingqiu');
    confirmEnkaImport(next, preview, [selected.character.id], false);
    const store = useAccountStore();
    store.commitEdit(next);
    return { account: JSON.stringify(store.account), axis: JSON.stringify(useAxisWorkspaceStore().project), build: selected.character.showcase.build as Build };
  }, JSON.parse(readFileSync(officialShowcase, 'utf8')));
  await page.getByTestId('workspace-nav-calculator').click();
  const calculator = page.getByRole('region', { name: '伤害计算', exact: true });
  await calculator.getByRole('button', { name: '选择角色', exact: true }).click();
  await calculator.getByRole('button', { name: '展柜', exact: true }).click();
  await calculator.getByRole('button', { name: '选择行秋', exact: true }).click();
  await selectHit(calculator, 'xingqiu.skill');
  await expect(calculator.getByRole('combobox', { name: '暴击', exact: true })).toHaveCount(0);
  await calculator.getByRole('combobox', { name: '反应', exact: true }).selectOption('none');
  await calculator.getByRole('button', { name: '计算伤害', exact: true }).click();
  await expect(calculator.getByText(/模型估算|计算条件与支持范围|补充增益条件|复制当前轴/)).toHaveCount(0);
  await expect(calculator.getByTestId('calculator-critical')).toHaveText(/^[1-9][\d,]*$/);
  await expect(calculator.getByTestId('calculator-expected')).toHaveText(/^[1-9][\d,]*\.\d$/);
  const after = await page.evaluate(async () => {
    // @ts-expect-error Vite browser source URL.
    const { useAccountStore } = await import('/src/stores/account.ts');
    // @ts-expect-error Vite browser source URL.
    const { useAxisWorkspaceStore } = await import('/src/stores/axis-workspace.ts');
    return { account: JSON.stringify(useAccountStore().account), axis: JSON.stringify(useAxisWorkspaceStore().project) };
  });
  expect(after.account).toBe(before.account);
  expect(after.axis).toBe(before.axis);
  expect(before.build.constellation).toBe(6);
  expect(before.build.artifacts).toHaveLength(5);
});

test('missing-build derivative of the original account stays selectable and carries real wearing into the calculator copy', async ({ page }) => {
  test.skip(!existsSync(officialShowcase), 'Requires the original public showcase; no substitute.');
  test.setTimeout(45000);
  await page.goto('/');
  const before = await page.evaluate(async raw => {
    // @ts-expect-error Vite browser source URL.
    const { createAccount } = await import('/src/domain/account/account.ts');
    // @ts-expect-error Vite browser source URL.
    const { previewEnkaImport, confirmEnkaImport } = await import('/src/domain/imports/enka-import.ts');
    // @ts-expect-error Vite browser source URL.
    const { useAccountStore } = await import('/src/stores/account.ts');
    const next = createAccount();
    const preview = await previewEnkaImport(raw, '618285856', next);
    const row = preview.rows.find((row: { character: { showcase: { build: Build } } }) => row.character.showcase.build.character.id === 'xingqiu');
    confirmEnkaImport(next, preview, [row.character.id], true);
    // Missing-field format derivative, never a claim about the recorded player's missing cultivation.
    delete next.characters[0].build;
    useAccountStore().commitEdit(next);
    return { characterId: next.characters[0].id, equipment: next.characters[0].equipment };
  }, JSON.parse(readFileSync(officialShowcase, 'utf8')));
  await page.getByTestId('workspace-nav-calculator').click();
  const calculator = page.getByRole('region', { name: '伤害计算', exact: true });
  await calculator.getByRole('button', { name: '选择角色', exact: true }).click();
  await calculator.getByRole('button', { name: '选择行秋', exact: true }).click();
  await expect(calculator.getByRole('button', { name: '更换武器', exact: true })).toBeVisible();
  await calculator.getByRole('button', { name: '更换武器', exact: true }).click();
  const weapons = page.getByRole('dialog', { name: '选择武器', exact: true });
  await weapons.getByLabel('搜索装备武器', { exact: true }).pressSequentially('无锋剑');
  await weapons.getByRole('button', { name: '无锋剑', exact: true }).click();
  await calculator.getByLabel('武器等级', { exact: true }).click();
  await calculator.getByRole('button', { name: '武器等级 70', exact: true }).click();
  await saveBuild(calculator);
  await selectHit(calculator, 'xingqiu.skill');
  await calculator.getByRole('combobox', { name: '反应', exact: true }).selectOption('none');
  await calculator.getByRole('button', { name: '计算伤害', exact: true }).click();
  await expect(calculator.getByTestId('calculator-critical')).toHaveText(/^[1-9][\d,]*$/);
  const downloadPromise = page.waitForEvent('download');
  await calculator.getByRole('button', { name: '导出计算文件', exact: true }).click();
  const saved: DamageCalculatorDocument = await readDocument(page, 'damage-calculator', readFileSync((await (await downloadPromise).path())!, 'utf8'));
  const copied = saved.project.candidate.actors[0].build!;
  expect(copied.artifacts.map(item => item.id)).toEqual(Object.values(before.equipment));
  expect(copied.artifacts).toHaveLength(5);
  expect(copied.weapon?.id).toBe('dullblade');
  const storedAccount = await page.evaluate(() => localStorage.getItem('leyline-account-0.5.0')!);
  const linked = (await readDocument<LocalAccount>(page, 'account', storedAccount)).characters[0];
  expect(linked.id).toBe(before.characterId);
  expect(linked.equipment).toEqual(before.equipment);
  expect(linked.build?.weapon?.id).toBe('dullblade');
});

test('old saved content changes only after review and explicit adoption in the calculator copy', async ({ page }) => {
  const build: Build = {
    ...await catalogSnapshotFields('kaeya', 'dullblade'),
    sets: [], artifacts: [], level: 90, ascension: 6, constellation: 3, talents: { normal: 9, skill: 9, burst: 9 }, weaponLevel: 70, weaponAscension: 4, refinement: 1,
  };
  // Earlier multiplier values carried in a current-format derivative.
  for (const group of [build.character.talents, build.character.metadata.talents]) {
    const param = group.find(skill => skill.id === 'kaeya.skill')?.parameters.find(item => item.id === 'param1');
    if (param) param.values = param.values.map(value => value * 0.5);
  }
  await page.goto('/');
  const content = await page.evaluate(async build => {
    // @ts-expect-error Vite browser source URL.
    const { createDamageCalculation } = await import('/src/domain/calculator/damage-calculator.ts');
    // @ts-expect-error Vite browser source URL.
    const { defaultEnemy } = await import('/src/domain/workbench/real-project.ts');
    // @ts-expect-error Vite browser source URL.
    const { packDocument } = await import('/src/domain/shared/content-document.ts');
    return JSON.stringify(packDocument('damage-calculator', createDamageCalculation(build, { hit: { definition: { group: 'characters' as const, namespace: 'builtin', id: 'kaeya' }, hitId: 'kaeya.skill.param1' }, crit: 'noncritical', reaction: 'none' }, defaultEnemy())));
  }, build);
  await page.getByTestId('workspace-nav-calculator').click();
  const calculator = page.getByRole('region', { name: '伤害计算', exact: true });
  await calculator.getByLabel('打开伤害计算文件', { exact: true }).setInputFiles({ name: '内容快照.json', mimeType: 'application/json', buffer: Buffer.from(content) });
  const expected = (18.6984 * 8.349 + 66.90411 + 23.245 * 5.968 + 46.7) * 3.824 * 0.45;
  await expect(calculator.getByText(/模型估算|计算条件与支持范围/)).toHaveCount(0);
  await expect.poll(async () => Number(await calculator.getByTestId('calculator-critical').getAttribute('data-exact-value'))).toBeCloseTo(expected * 0.5 * 1.5, 5);
  await calculator.getByText('角色定义', { exact: true }).click();
  await calculator.getByRole('button', { name: '检查当前内容', exact: true }).click();
  const review = page.getByRole('dialog', { name: '更新计算副本内容', exact: true });
  await expect(review).toContainText('角色定义');
  await review.getByRole('button', { name: '关闭更新计算副本内容', exact: true }).click();
  await expect(calculator.getByText(/模型估算|计算条件与支持范围/)).toHaveCount(0);
  await expect.poll(async () => Number(await calculator.getByTestId('calculator-critical').getAttribute('data-exact-value'))).toBeCloseTo(expected * 0.5 * 1.5, 5);
  await calculator.getByRole('button', { name: '检查当前内容', exact: true }).click();
  await review.getByRole('button', { name: '采用当前内容并重算', exact: true }).click();
  await expect.poll(async () => Number(await calculator.getByTestId('calculator-critical').getAttribute('data-exact-value'))).toBeCloseTo(expected * 1.5, 5);
  await expect(calculator.getByText(/模型估算|计算条件与支持范围/)).toHaveCount(0);
});

for (const entry of [
  { id: 'noelle', name: '诺艾尔', weapon: '训练大剑', candidate: '佣兵重剑', skill: 'skill', constellation: 3, hitIndex: 0,
    expected: (66.95325 * 8.349 + 239.5575) * 1.3 * 2.4 * (190 / 390) * 0.9, delta: 0 },
  { id: 'xinyan', name: '辛焱', weapon: '训练大剑', candidate: '佣兵重剑', skill: 'skill', constellation: 3, hitIndex: 0,
    expected: (20.83536 * 8.349 + 74.55029 + 23.245 * 5.968 + 46.7) * 1.24 * 3.392 * (190 / 390) * 0.9, delta: (32.93 - 23.245) * 5.968 * 1.24 * 3.392 * (190 / 390) * 0.9 },
  { id: 'dehya', name: '迪希雅', weapon: '训练大剑', candidate: '佣兵重剑', skill: 'skill', constellation: 1, hitIndex: 0,
    expected: ((20.6682 * 8.739 + 84.8686 + 23.245 * 5.968 + 46.7) * 1.91896
      + (1220.2496 * 8.739 + 5011.0044) * (1 + .288 + .2) * .036) * (190 / 390) * .9,
    delta: (32.93 - 23.245) * 5.968 * 1.91896 * (190 / 390) * .9 },
  { id: 'razor', name: '雷泽', weapon: '训练大剑', candidate: '佣兵重剑', skill: 'skill', constellation: 0, hitIndex: 1,
    expected: (19.5888 * 8.349 + 70.09002 + 23.245 * 5.968 + 46.7) * 5.0184 * (190 / 390) * 0.9, delta: (32.93 - 23.245) * 5.968 * 5.0184 * (190 / 390) * 0.9 },
  { id: 'barbara', name: '芭芭拉', weapon: '学徒笔记', candidate: '口袋魔导书', skill: 'normal', constellation: 1, hitIndex: 4,
    expected: (13.356 * 8.349 + 47.78865 + 23.245 * 5.968 + 46.7) * 2.82608 * (190 / 390) * 0.9, delta: (32.93 - 23.245) * 5.968 * 2.82608 * (190 / 390) * 0.9 },
]) test(`${entry.name}: selectable calculator query, actual Worker, candidate and saved file`, async ({ page }) => {
  test.setTimeout(45000);
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.goto('/');
  await page.getByTestId('workspace-nav-calculator').click();
  const calculator = page.getByRole('region', { name: '伤害计算', exact: true });
  await calculator.getByRole('button', { name: '选择角色', exact: true }).click();
  await calculator.getByLabel('搜索游戏角色', { exact: true }).pressSequentially(entry.name);
  await calculator.getByRole('button', { name: '选择' + entry.name, exact: true }).click();
  await calculator.getByRole('button', { name: '更换武器', exact: true }).click();
  const weapons = page.getByRole('dialog', { name: '选择武器', exact: true });
  await weapons.getByLabel('搜索装备武器', { exact: true }).pressSequentially(entry.weapon);
  await weapons.getByRole('button', { name: entry.weapon, exact: true }).click();
  await calculator.getByLabel('武器等级', { exact: true }).click();
  await calculator.getByRole('button', { name: '武器等级 70', exact: true }).click();
  await calculator.getByRole('button', { name: `${entry.constellation}命`, exact: true }).click();
  const talent = calculator.getByRole('spinbutton', { name: entry.skill === 'normal' ? '普攻' : '战技', exact: true });
  await talent.clear(); await talent.pressSequentially(entry.constellation === 3 ? '12' : '9');
  // Mid-width panels must keep both stepper buttons visible and the whole value editable.
  expect(await talent.evaluate(input => {
    const stepper = input.closest('.number-stepper')!;
    const bounds = stepper.getBoundingClientRect();
    return Array.from(stepper.querySelectorAll('button,input')).every(node => { const box = node.getBoundingClientRect(); return box.left >= bounds.left && box.right <= bounds.right + 1; });
  })).toBe(true);
  await saveCatalogCharacter(calculator, entry.name);
  await selectHit(calculator, `${entry.id}.${entry.skill}`, entry.hitIndex);
  await expect(calculator.getByRole('combobox', { name: '暴击', exact: true })).toHaveCount(0);
  await calculator.getByRole('combobox', { name: '反应', exact: true }).selectOption('none');
  await calculator.getByRole('button', { name: '计算伤害', exact: true }).click();
  await expect.poll(async () => Number(await calculator.getByTestId('calculator-critical').getAttribute('data-exact-value'))).toBeCloseTo(entry.expected * 1.5, 5);
  await calculator.getByRole('button', { name: '设为比较基准', exact: true }).click();
  await editBuild(calculator);
  await calculator.getByRole('button', { name: '更换武器', exact: true }).click();
  await weapons.getByLabel('搜索装备武器', { exact: true }).pressSequentially(entry.candidate);
  await weapons.getByRole('button', { name: entry.candidate, exact: true }).click();
  await saveBuild(calculator);
  await calculator.getByRole('button', { name: '重算候选', exact: true }).click();
  await expect.poll(async () => Number(await calculator.getByTestId('calculator-critical-delta').textContent())).toBe(Math.round(entry.delta * 1.5));
  await expect.poll(async () => Number(await calculator.getByTestId('calculator-expected-delta').textContent())).toBe(Number((entry.delta * 1.025).toFixed(1)));
  const downloadPromise = page.waitForEvent('download');
  await calculator.getByRole('button', { name: '导出计算文件', exact: true }).click();
  const content = readFileSync((await (await downloadPromise).path())!, 'utf8');
  const saved = await readDocument<DamageCalculatorDocument>(page, 'damage-calculator', content);
  expect(saved.project.timeline).toHaveLength(1);
  await calculator.getByLabel('打开伤害计算文件', { exact: true }).setInputFiles({ name: `${entry.name}单次计算.json`, mimeType: 'application/json', buffer: Buffer.from(content) });
  await expect.poll(async () => Number(await calculator.getByTestId('calculator-critical').getAttribute('data-exact-value'))).toBeCloseTo((entry.expected + entry.delta) * 1.5, 5);
  if (entry.id === 'barbara') {
    await page.screenshot({ path: 'artifacts/r3-calculator-medium.png', fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    await page.screenshot({ path: 'artifacts/r3-calculator-mobile.png', fullPage: true });
  }
});

test('Nicole’s on-field dealer determines the projection damage, reaction choices and Worker output after reopening', async ({ page }) => {
  const levelOne = { artifacts: [], sets: [], level: 1, ascension: 0, weaponLevel: 1, weaponAscension: 0, constellation: 0, refinement: 1, talents: { normal: 1, skill: 1, burst: 1 } };
  const nicole: Build = { ...await catalogSnapshotFields('nicole', 'apprenticesnotes'), ...levelOne, level: 90, ascension: 6, talents: { normal: 1, skill: 1, burst: 10 } };
  const kaeya: Build = { ...await catalogSnapshotFields('kaeya', 'dullblade'), ...levelOne };
  await page.goto('/');
  const content = await page.evaluate(async ({ nicole, kaeya }) => {
    // @ts-expect-error Vite browser source URL.
    const { createDamageCalculation } = await import('/src/domain/calculator/damage-calculator.ts');
    // @ts-expect-error Vite browser source URL.
    const { defaultEnemy, addActorFromBuild } = await import('/src/domain/workbench/real-project.ts');
    // @ts-expect-error Vite browser source URL.
    const { packDocument } = await import('/src/domain/shared/content-document.ts');
    const enemy = defaultEnemy(); enemy.level = 1; enemy.resistances.cryo = .35; enemy.resistances.pyro = .7;
    const { id, namespace } = nicole.character;
    const file = createDamageCalculation(nicole, { hit: { definition: { id, namespace, group: 'characters' }, hitId: 'nicole.burst.projection' }, crit: 'noncritical', reaction: 'none' }, enemy);
    const dealer = addActorFromBuild(file.project, kaeya);
    const flag = (value: boolean) => ({ value: { kind: 'boolean', value }, provenance: 'explicit', sourceRefs: [] });
    file.project.timeline[0].damage.facts = [
      { subject: { kind: 'actor', id: file.actorId }, values: { onField: flag(false) } },
      { subject: { kind: 'actor', id: dealer }, values: { onField: flag(true), 'nicole.blessedDirection': flag(false) } },
      { subject: { kind: 'event' }, values: { 'nicole.projectionReady': flag(true) } },
    ];
    return JSON.stringify(packDocument('damage-calculator', file));
  }, { nicole, kaeya });
  await page.getByTestId('workspace-nav-calculator').click();
  const calculator = page.getByRole('region', { name: '伤害计算', exact: true });
  await calculator.getByLabel('打开伤害计算文件', { exact: true }).setInputFiles({ name: '造影.json', mimeType: 'application/json', buffer: Buffer.from(content) });
  const expected = (kaeya.character.attributes.base.attack + kaeya.weapon!.baseAttack) * 1.8 * .5 * .65;
  const shown = () => calculator.getByTestId('calculator-critical').getAttribute('data-exact-value');
  await expect.poll(async () => Number(await shown())).toBeCloseTo(expected * 1.5, 5);
  await expect.poll(async () => Number(await calculator.getByTestId('calculator-expected').textContent())).toBe(Number((expected * 1.025).toFixed(1)));
  const reactions = calculator.getByRole('combobox', { name: '反应', exact: true });
  await expect(reactions.locator('option[value="melt"]')).toHaveCount(1);
  await expect(reactions.locator('option[value="vaporize"]')).toHaveCount(0);
  const dealerSelect = calculator.getByRole('combobox', { name: '当前站场角色', exact: true });
  await expect(dealerSelect).toBeVisible();
  await expect(dealerSelect.locator('option:checked')).toHaveText('凯亚');
  await dealerSelect.selectOption({ label: '尼可' });
  await expect(reactions.locator('option[value="vaporize"]')).toHaveCount(1);
  await calculator.getByRole('button', { name: '计算伤害', exact: true }).click();
  await expect.poll(async () => Number(await shown())).toBeGreaterThan(expected * 1.5);
  await dealerSelect.selectOption({ label: '凯亚' });
  await expect(reactions.locator('option[value="melt"]')).toHaveCount(1);
  await expect(reactions.locator('option[value="vaporize"]')).toHaveCount(0);
  await calculator.getByRole('button', { name: '计算伤害', exact: true }).click();
  await expect.poll(async () => Number(await shown())).toBeCloseTo(expected * 1.5, 5);
});

test('party infusion changes Kaeya’s resistance and reaction choices and survives Worker replay', async ({ page }, info) => {
  const levelOne = { artifacts: [], sets: [], level: 1, ascension: 0, constellation: 0, weaponLevel: 1, weaponAscension: 0,
    refinement: 1, talents: { normal: 1, skill: 1, burst: 1 } };
  const members: Build[] = await Promise.all([['kaeya', 'dullblade'], ['candace', 'beginnersprotector'], ['chongyun', 'wastergreatsword']]
    .map(async ([id, weapon]) => ({ ...await catalogSnapshotFields(id, weapon), ...levelOne })));
  await page.goto('/');
  const content = await page.evaluate(async ([kaeya, ...party]) => {
    // @ts-expect-error Vite browser source URL.
    const { createDamageCalculation } = await import('/src/domain/calculator/damage-calculator.ts');
    // @ts-expect-error Vite browser source URL.
    const { defaultEnemy, addActorFromBuild } = await import('/src/domain/workbench/real-project.ts');
    // @ts-expect-error Vite browser source URL.
    const { packDocument } = await import('/src/domain/shared/content-document.ts');
    const enemy = defaultEnemy();
    enemy.level = 1;
    Object.assign(enemy.resistances, { physical: .1, hydro: .3, cryo: .4 });
    const { id, namespace } = kaeya.character;
    const doc = createDamageCalculation(kaeya, { hit: { definition: { group: 'characters', id, namespace },
      hitId: 'kaeya.normal.param1' }, crit: 'noncritical', reaction: 'none' }, enemy);
    for (const member of party) addActorFromBuild(doc.project, member);
    return JSON.stringify(packDocument('damage-calculator', doc));
  }, members);
  await page.getByTestId('workspace-nav-calculator').click();
  const calc = page.getByRole('region', { name: '伤害计算', exact: true });
  const open = calc.getByLabel('打开伤害计算文件', { exact: true });
  await open.setInputFiles({ name: '队伍附魔.json', mimeType: 'application/json', buffer: Buffer.from(content) });
  const infusion = calc.getByLabel('本击队伍附魔');
  const reaction = calc.getByRole('combobox', { name: '反应', exact: true });
  const baseDamage = (members[0].character.attributes.base.attack + members[0].weapon!.baseAttack) * .5375 * .5;
  const verify = async (factor: number) => {
    await expect.poll(async () => Number(await calc.getByTestId('calculator-critical').getAttribute('data-exact-value')))
      .toBeCloseTo(baseDamage * factor * 1.5, 5);
    await expect.poll(async () => Number(await calc.getByTestId('calculator-expected').textContent()))
      .toBe(Number((baseDamage * factor * 1.025).toFixed(1)));
  };
  for (const [element, factor] of [['none', .9], ['hydro', .7], ['cryo', .6]] as const) {
    await infusion.selectOption(element);
    await calc.getByRole('button', { name: '计算伤害', exact: true }).click();
    await verify(factor);
    await expect(reaction.locator('option[value="vaporize"]')).toHaveCount(element === 'hydro' ? 1 : 0);
    await expect(reaction.locator('option[value="melt"]')).toHaveCount(element === 'cryo' ? 1 : 0);
  }
  const waiting = page.waitForEvent('download');
  await calc.getByRole('button', { name: '导出计算文件', exact: true }).click();
  const file = info.outputPath('infusion.json');
  await (await waiting).saveAs(file);
  await open.setInputFiles(file);
  await expect(infusion).toHaveValue('cryo');
  await verify(.6);
});

test('a standalone swirl replaces the selected hit and reopens as one Worker occurrence', async ({page},info) => {
  const build: Build={...await catalogSnapshotFields('sucrose','apprenticesnotes'),artifacts:[],sets:[],level:1,ascension:0,
    weaponLevel:1,weaponAscension:0,constellation:0,refinement:1,talents:{normal:1,skill:1,burst:1}};
  await page.goto('/');
  const content=await page.evaluate(async build=>{
    // @ts-expect-error Vite browser source URL.
    const {createDamageCalculation}=await import('/src/domain/calculator/damage-calculator.ts');
    // @ts-expect-error Vite browser source URL.
    const {defaultEnemy}=await import('/src/domain/workbench/real-project.ts');
    // @ts-expect-error Vite browser source URL.
    const {packDocument}=await import('/src/domain/shared/content-document.ts');
    const enemy=defaultEnemy();enemy.resistances.pyro=.2;enemy.level=1;
    const {id,namespace}=build.character;
    const doc=createDamageCalculation(build,{hit:{definition:{group:'characters',id,namespace},hitId:build.character.talents[0].hits[0].id},crit:'noncritical',reaction:'none'},enemy);
    return JSON.stringify(packDocument('damage-calculator',doc));
  },build);
  await page.getByTestId('workspace-nav-calculator').click();
  const calc=page.getByRole('region',{name:'伤害计算',exact:true});
  const open=calc.getByLabel('打开伤害计算文件',{exact:true});
  await open.setInputFiles({name:'砂糖.json',mimeType:'application/json',buffer:Buffer.from(content)});
  await calc.getByRole('button',{name:'选择伤害',exact:true}).click();
  const swirl = calc.locator('button[data-reaction="swirl"]');
  const reactionGroup = calc.getByRole('region', { name: '剧变反应', exact: true });
  await revealDamageCard(swirl);
  const ingredients = {
    shatter: ['cryo','physical'], superconduct: ['cryo','electro'], swirl: ['anemo','pyro'],
    burning: ['dendro','pyro'], overloaded: ['pyro','electro'], 'electro-charged': ['hydro','electro'],
    bloom: ['hydro','dendro'], burgeon: ['hydro','dendro','pyro'], hyperbloom: ['hydro','dendro','electro'],
  };
  for (const [family, elements] of Object.entries(ingredients)) {
    const card = reactionGroup.locator('[data-reaction="' + family + '"]');
    await card.scrollIntoViewIfNeeded();
    expect(await card.locator('[data-element]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-element')))).toEqual(elements);
    await expect.poll(() => card.locator('img').evaluateAll(images => images.filter(image => image instanceof HTMLImageElement && image.naturalWidth > 0).length)).toBe(elements.length);
  }
  const picker = calc.getByRole('dialog', { name: '选择伤害' });
  const search = picker.getByRole('textbox', { name: '搜索伤害' });
  await page.setViewportSize({ width: 1280, height: 1080 });
  await search.fill('剧变反应');
  await search.scrollIntoViewIfNeeded();
  await picker.screenshot({ path: info.outputPath('reaction-cards.png') });
  await chooseDamageCard(swirl);
  const element = calc.getByRole('combobox', { name: '扩散元素', exact: true });
  await expect(element).toHaveValue('pyro');
  const monster = calc.getByRole('region', { name: '怪物属性' });
  await expect(monster.getByLabel('火基础抗性（%）')).toHaveValue('20');
  await element.selectOption('hydro');
  await expect(monster.getByLabel('水基础抗性（%）')).toBeVisible();
  const homeCard = calc.getByRole('button', { name: '选择伤害', exact: true });
  await expect(homeCard.locator('[data-element="hydro"]')).toBeVisible();
  await expect(homeCard.locator('.value')).toContainText('等级系数');
  await homeCard.click();
  await revealDamageCard(swirl);
  await expect(swirl.locator('[data-element="hydro"]')).toBeVisible();
  await swirl.click();
  await expect.poll(async () => Number(await calc.getByTestId('calculator-critical').getAttribute('data-exact-value'))).toBeCloseTo(17.165606 * .6 * .9, 5);
  await element.selectOption('pyro');
  const check=()=>expect.poll(async()=>Number(await calc.getByTestId('calculator-critical').getAttribute('data-exact-value'))).toBeCloseTo(17.165606*.6*.8,5);
  await check();
  const waiting=page.waitForEvent('download');
  await calc.getByRole('button',{name:'导出计算文件',exact:true}).click();
  const file=info.outputPath('reaction-calculation.json');
  await (await waiting).saveAs(file);
  const saved=await readDocument<DamageCalculatorDocument>(page,'damage-calculator',readFileSync(file,'utf8'));
  expect(saved.project.timeline.filter(r=>r.kind==='damage')).toHaveLength(1);
  expect(saved.project.timeline[0].reactionEvent).toMatchObject({family:'swirl',element:'pyro',triggerActorId:saved.actorId});
  await open.setInputFiles(file);
  await check();
});

test('single-contributor Lunar and Stellar reactions compute critical and expected Worker damage after reopening', async ({ page }) => {
  test.setTimeout(60000);
  const build: Build = { ...await catalogSnapshotFields('kaeya', 'dullblade'), level: 1, ascension: 0, constellation: 0,
    weaponLevel: 1, weaponAscension: 0, refinement: 1, talents: { normal: 1, skill: 1, burst: 1 }, artifacts: [], sets: [] };
  const { calc, open } = await openSingleBuild(page, build);
  const levelMultiplier = 17.165606;
  const recalculate = calc.getByRole('button', { name: '计算伤害', exact: true });
  const output = calc.getByTestId('calculator-critical');
  const expectedOutput = calc.getByTestId('calculator-expected');
  await expect(calc.getByRole('combobox', { name: '暴击', exact: true })).toHaveCount(0);
  const check = async (coefficient: number) => {
    // The sole qualified contribution takes the first weight in the adopted Lunar formula.
    const base = levelMultiplier * coefficient * 0.9 * 0.6;
    await expect.poll(async () => Number(await output.getAttribute('data-exact-value'))).toBeCloseTo(base * 1.5, 1);
    await expect.poll(async () => Number(await expectedOutput.textContent())).toBe(Number((base * 1.025).toFixed(1)));
  };
  for (const [family, coefficient] of [['lunar-charged', 3], ['lunar-crystallize', 1.6]] as const) {
    await calc.getByRole('button', { name: '选择伤害', exact: true }).click();
    const group = calc.getByRole('region', { name: '月曜反应', exact: true });
    await chooseDamageCard(group.locator(`button[data-reaction="${family}"]`));
    await check(coefficient);
  }
  const download = page.waitForEvent('download');
  await calc.getByRole('button', { name: '导出计算文件', exact: true }).click();
  const saved = readFileSync((await (await download).path())!);
  await open.setInputFiles({ name: 'lunar-crystallize.json', mimeType: 'application/json', buffer: saved });
  await recalculate.click();
  await check(1.6);
  await calc.getByRole('button', { name: '选择伤害', exact: true }).click();
  await chooseDamageCard(calc.locator('button[data-reaction="stellar-swirl"]'));
  const stage = calc.getByRole('combobox', { name: '星扩散伤害段' });
  await expect(stage).toHaveValue('initialAnemo');
  await check(0.75);
  await stage.selectOption('cryoLevel1');
  await check(2);
  await stage.selectOption('cryoLevel2');
  await check(3);
  const stellarDownload = page.waitForEvent('download');
  await calc.getByRole('button', { name: '导出计算文件', exact: true }).click();
  const stellar = readFileSync((await (await stellarDownload).path())!);
  await open.setInputFiles({ name: 'stellar.json', mimeType: 'application/json', buffer: stellar });
  await expect(stage).toHaveValue('cryoLevel2');
  await recalculate.click();
  await check(3);
});

test('Nahida C2 marked Bloom keeps its target condition and expected crit in a reopened calculator', async ({ page }, info) => {
  const build: Build = { ...await catalogSnapshotFields('nahida', 'apprenticesnotes'), artifacts: [], sets: [], level: 1,
    ascension: 0, constellation: 2, weaponLevel: 1, weaponAscension: 0, refinement: 1, talents: { normal: 1, skill: 1, burst: 1 } };
  await page.goto('/');
  const content = await page.evaluate(async build => {
    // @ts-expect-error Vite browser source URL.
    const { createDamageCalculation } = await import('/src/domain/calculator/damage-calculator.ts');
    // @ts-expect-error Vite browser source URL.
    const { defaultEnemy } = await import('/src/domain/workbench/real-project.ts');
    // @ts-expect-error Vite browser source URL.
    const { packDocument } = await import('/src/domain/shared/content-document.ts');
    const { id, namespace } = build.character;
    const enemy = defaultEnemy();
    enemy.resistances.dendro = .1;
    const doc = createDamageCalculation(build, { hit: { definition: { group: 'characters', id, namespace }, hitId: build.character.talents[0].hits[0].id }, crit: 'critical', reaction: 'none' }, enemy);
    return JSON.stringify(packDocument('damage-calculator', doc));
  }, build);
  await page.getByTestId('workspace-nav-calculator').click();
  const calc = page.getByRole('region', { name: '伤害计算', exact: true });
  const open = calc.getByLabel('打开伤害计算文件', { exact: true });
  await open.setInputFiles({ name: '纳西妲.json', mimeType: 'application/json', buffer: Buffer.from(content) });
  await calc.getByRole('button', { name: '选择伤害', exact: true }).click();
  await chooseDamageCard(calc.locator('button[data-reaction="bloom"]'));
  for (const [mark, critFactor, expFactor] of [['false', 1, 1], ['true', 2, 1.2]] as const) {
    await calc.getByRole('button', { name: '选择增益', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '选择增益' });
    const marks = dialog.getByRole('combobox', { name: /目标被纳西妲施加蕴种印/ });
    await marks.first().selectOption(mark);
    for (const field of await marks.all()) await expect(field).toHaveValue(mark);
    await dialog.getByRole('button', { name: '应用增益' }).click();
    await calc.getByRole('button', { name: '计算伤害', exact: true }).click();
    await expect.poll(async () => Number(await calc.getByTestId('calculator-critical').getAttribute('data-exact-value'))).toBeCloseTo(17.165606 * 2 * .9 * critFactor, 4);
    await expect.poll(async () => Number(await calc.getByTestId('calculator-expected').textContent())).toBe(Number((17.165606 * 2 * .9 * expFactor).toFixed(1)));
    const cascade = calc.locator('.formula-cascade');
    const card = cascade.locator('[data-depth="0"] .formula-card', { hasText: '暴击区' });
    await expect(card.locator('.card-value')).toHaveText(mark === 'true' ? '1.2' : '1');
    if (await card.getAttribute('aria-expanded') !== 'true') await card.click();
    await expect(cascade.locator('[data-depth="1"] .formula-card', { hasText: '暴击率' }).locator('.card-value')).toHaveText(mark === 'true' ? '20%' : '0%');
    await expect(cascade.locator('[data-depth="1"] .formula-card', { hasText: '暴击伤害' }).locator('.card-value')).toHaveText(mark === 'true' ? '100%' : '0%');
  }
  const waiting = page.waitForEvent('download');
  await calc.getByRole('button', { name: '导出计算文件', exact: true }).click();
  const file = info.outputPath('marked-bloom.json');
  await (await waiting).saveAs(file);
  const saved = await readDocument<DamageCalculatorDocument>(page, 'damage-calculator', readFileSync(file, 'utf8'));
  const reaction = saved.project.timeline.find(row => row.id === saved.recordId)?.reactionEvent;
  expect(reaction?.facts?.find(row => row.subject.kind === 'target')?.values['nahida.seedMark']?.value?.value).toBe(true);
  await open.setInputFiles(file);
  await expect.poll(async () => Number(await calc.getByTestId('calculator-critical').getAttribute('data-exact-value'))).toBeCloseTo(17.165606 * 2 * .9 * 2, 4);
  await expect.poll(async () => Number(await calc.getByTestId('calculator-expected').textContent())).toBe(Number((17.165606 * 2 * .9 * 1.2).toFixed(1)));
});

for (const weapon of [
  { id: 'ultimateoverlordsmegamagicsword', character: 'noelle', cardTitle: /究极霸王超级魔剑/, cardFilter: /上限/,
    amount: /已完成的魔剑声援任务检查项/, inputs: [['3', '6%'], ['4', '8%']] },
  { id: 'hereticsmoltenblade', character: 'kaeya', cardTitle: /熔猎异端之刃/, cardFilter: /上一秒移动距离/,
    amount: /初光记录的上一秒移动距离/, inputs: [['3.5', '27%'], ['1.75', '22.5%']] },
]) {
  test(`variable weapon condition for ${weapon.id} replays its entered value in the calculator Worker`, async ({ page }, info) => {
    const build: Build = { ...await catalogSnapshotFields(weapon.character, weapon.id), level: 1, ascension: 0, constellation: 0,
      weaponLevel: 1, weaponAscension: 0, refinement: 1, talents: { normal: 1, skill: 1, burst: 1 }, artifacts: [], sets: [] };
    const { calc, open } = await openSingleBuild(page, build);
    const values = calc.locator('#calculator-buff-summary');
    for (const [input, expected] of weapon.inputs) {
      await calc.getByRole('button', { name: '选择增益', exact: true }).click();
      const picker = page.getByRole('dialog', { name: '选择增益' });
      const variableCard = picker.locator('.buff-entry', { hasText: weapon.cardTitle }).filter({ hasText: weapon.cardFilter }).first();
      await variableCard.getByRole('checkbox').check();
      await variableCard.getByRole('spinbutton', { name: weapon.amount }).fill(input);
      await picker.getByRole('button', { name: '应用增益' }).click();
      await expect(values.locator('b', { hasText: expected })).toHaveText(expected);
    }
    const downloading = page.waitForEvent('download');
    await calc.getByRole('button', { name: '导出计算文件', exact: true }).click();
    const file = info.outputPath(weapon.id + '.json');
    await (await downloading).saveAs(file);
    await open.setInputFiles(file);
    await expect(values.locator('b', { hasText: weapon.inputs[1][1] })).toHaveText(weapon.inputs[1][1]);
  });
}

test('Sword of Descension grants its platform bonus to both Travelers across forms', async ({ page }) => {
  for (const character of ['aether-anemo', 'lumine-hydro', 'kaeya']) {
    const build: Build = { ...await catalogSnapshotFields(character, 'swordofdescension'), level: 1, ascension: 0, constellation: 0,
      weaponLevel: 1, weaponAscension: 0, refinement: 1, talents: { normal: 1, skill: 1, burst: 1 }, artifacts: [], sets: [] };
    const { calc } = await openSingleBuild(page, build);
    await calc.getByRole('button', { name: '选择增益', exact: true }).click();
    const picker = page.getByRole('dialog', { name: '选择增益' });
    const option = picker.getByRole('checkbox', { name: /降临之剑/ });
    if (character === 'kaeya') {
      await expect(option).toHaveCount(0);
      continue;
    }
    await option.check();
    await picker.getByRole('button', { name: '应用增益' }).click();
    const values = calc.locator('#calculator-buff-summary');
    await expect(values.locator('.buff-readout').filter({ has: page.locator('span', { hasText: '固定攻击力' }) }).locator('b')).toHaveText('66');
  }
});

test('Yanfei selects a seal count for one charged hit and needs C6 for the fourth seal', async ({ page }) => {
  const build: Build = { ...await catalogSnapshotFields('yanfei', 'apprenticesnotes'), level: 1, ascension: 0, constellation: 5,
    weaponLevel: 1, weaponAscension: 0, refinement: 1, talents: { normal: 1, skill: 1, burst: 1 }, artifacts: [], sets: [] };
  for (const constellation of [5, 6]) {
    const { calc } = await openSingleBuild(page, { ...build, constellation });
    await calc.getByRole('button', { name: '选择伤害', exact: true }).click();
    const picker = page.getByRole('dialog', { name: '选择伤害' });
    await expect(picker.locator('button[data-hit-id="yanfei.normal.param4"]')).toContainText('消耗0枚丹火印');
    const fourSeals = picker.locator('button[data-hit-id="yanfei.normal.param8"]');
    await revealDamageCard(fourSeals);
    await expect(fourSeals).toContainText('消耗4枚丹火印');
    const cost = calc.locator('.buff-readout').filter({ has: page.locator('span', { hasText: '本次重击体力消耗（点）' }) });
    if (constellation === 5) {
      await expect(fourSeals).toBeDisabled();
      await expect(fourSeals).toContainText('需要命座 6');
      await chooseDamageCard(picker.locator('button[data-hit-id="yanfei.normal.param5"]'));
      await expect.poll(async () => Number(await calc.getByTestId('calculator-critical').getAttribute('data-exact-value'))).toBeGreaterThan(0);
      await expect(cost).toHaveCount(0);
    } else {
      await chooseDamageCard(fourSeals);
      await expect(calc.getByRole('button', { name: '选择伤害', exact: true })).toHaveAttribute('data-hit-id', 'yanfei.normal.param8');
      await expect.poll(async () => Number(await calc.getByTestId('calculator-critical').getAttribute('data-exact-value'))).toBeGreaterThan(0);
      await expect(cost).toHaveCount(0);
      await calc.getByRole('button', { name: '选择伤害', exact: true }).click();
      await chooseDamageCard(picker.locator('button[data-hit-id="yanfei.normal.param1"]'));
      await expect(cost).toHaveCount(0);
    }
  }
});

test('Cool Steel reads either aura on the current enemy and applies the damage bonus once', async ({ page }) => {
  const build: Build = { ...await catalogSnapshotFields('kaeya', 'coolsteel'), level: 1, ascension: 0, constellation: 0,
    weaponLevel: 1, weaponAscension: 0, refinement: 1, talents: { normal: 1, skill: 1, burst: 1 }, artifacts: [], sets: [] };
  const { calc } = await openSingleBuild(page, build);
  const picker = page.getByRole('dialog', { name: '选择增益' });
  const value = calc.getByTestId('calculator-critical');
  async function setCoolSteel(active?: boolean) {
    await calc.getByRole('button', { name: '选择增益', exact: true }).click();
    const checkbox = picker.getByRole('checkbox', { name: /冷刃/ }).first();
    if (active === undefined) {
      await expect(checkbox).not.toBeChecked();
      await expect(picker.getByRole('combobox', { name: /水元素附着|冰元素附着/ })).toHaveCount(0);
    } else if (active) {
      await checkbox.check();
      await expect(picker.getByRole('combobox', { name: /水元素附着|冰元素附着/ })).toHaveCount(0);
    } else {
      await checkbox.uncheck();
    }
    await picker.getByRole('button', { name: '应用增益' }).click();
    await expect(calc.getByRole('button', { name: '计算伤害', exact: true })).toBeEnabled();
    await expect(value).toHaveAttribute('data-exact-value', /^[\d.]+$/);
    return Number(await value.getAttribute('data-exact-value'));
  }
  const baseline = await setCoolSteel();
  expect(baseline).toBeGreaterThan(0);
  expect(await setCoolSteel(true)).toBeCloseTo(baseline * 1.12, 3);
  expect(await setCoolSteel(false)).toBeCloseTo(baseline, 3);
});

test('Xiangling saves the ordinal of a repeated hit and replays its single-hit amount', async ({ page }, info) => {
  const build: Build = { ...await catalogSnapshotFields('xiangling', 'beginnersprotector'), level: 1, ascension: 0, constellation: 0,
    weaponLevel: 1, weaponAscension: 0, refinement: 1, talents: { normal: 1, skill: 1, burst: 1 }, artifacts: [], sets: [] };
  const { calc, open } = await openSingleBuild(page, build);
  const choose = async (id: string) => {
    await calc.getByRole('button', { name: '选择伤害', exact: true }).click();
    await chooseDamageCard(page.getByRole('dialog', { name: '选择伤害' }).locator('button[data-hit-id="' + id + '"]'));
  };
  await choose('xiangling.normal.param4');
  const ordinal = calc.getByRole('combobox', { name: '本次命中序号' });
  await ordinal.selectOption('1');
  const calculate = calc.getByRole('button', { name: '计算伤害', exact: true });
  await calculate.click();
  const value = calc.getByTestId('calculator-critical');
  await expect.poll(async () => Number(await value.getAttribute('data-exact-value'))).toBeGreaterThan(0);
  const first = (await value.getAttribute('data-exact-value'))!;
  await ordinal.selectOption('4');
  await calculate.click();
  await expect(value).toHaveAttribute('data-exact-value', first);
  const download = page.waitForEvent('download');
  await calc.getByRole('button', { name: '导出计算文件', exact: true }).click();
  const path = info.outputPath('xiangling-fourth-strike.json');
  await (await download).saveAs(path);
  await open.setInputFiles(path);
  await expect(ordinal).toHaveValue('4');
  await expect(value).toHaveAttribute('data-exact-value', first);
  await choose('xiangling.normal.param3');
  await expect(ordinal).toHaveValue('1');
  await expect(ordinal.getByRole('option')).toHaveCount(3);
  await choose('xiangling.normal.param1');
  await expect(ordinal).toHaveCount(0);
});

test('Amber includes the crit rate of Fiery Rain while excluding non-damage range modifiers', async ({ page }) => {
  const build: Build = { ...await catalogSnapshotFields('amber', 'huntersbow'), level: 20, ascension: 1, constellation: 0,
    weaponLevel: 1, weaponAscension: 0, refinement: 1, talents: { normal: 1, skill: 1, burst: 1 }, artifacts: [], sets: [] };
  const { calc } = await openSingleBuild(page, build);
  await selectHit(calc, 'amber.burst');
  const values = calc.locator('#calculator-buff-summary');
  const row = (label: string) => values.locator('.buff-readout').filter({ has: page.locator('span', { hasText: label }) }).locator('b');
  await expect(row('影响范围加成')).toHaveCount(0);
  await expect(row('暴击率')).toHaveText('10%');
  await selectHit(calc, 'amber.normal');
  await expect(row('暴击率')).toHaveCount(0);
});

for (const [id, weapon, excluded] of [
  ['varesa', 'apprenticesnotes', /炽心，一往直前|夜域赐礼|食物.*燃素|非战斗冲刺/],
  ['iansan', 'beginnersprotector', /勉力传动|坠落伤害/],
  ['ifa', 'apprenticesnotes', /温敷战术包扎|受魂附的龙/],
] as const) test(id + ' omits exploration buffs and their controls', async ({ page }) => {
  const build: Build = { ...await catalogSnapshotFields(id, weapon), level: 80, ascension: 5, constellation: 0,
    weaponLevel: 1, weaponAscension: 0, refinement: 1, talents: { normal: 1, skill: 1, burst: 1 }, artifacts: [], sets: [] };
  const { calc } = await openSingleBuild(page, build);
  const buffSlot = calc.getByRole('button', { name: '选择增益', exact: true });
  await buffSlot.click();
  const picker = page.getByRole('dialog', { name: '选择增益' });
  await expect(picker).toBeVisible();
  await expect(picker).not.toContainText(excluded);
  if (id === 'varesa') await expect(picker.getByRole('checkbox', { name: /英雄，二度归来/ })).toHaveCount(1);
  await picker.getByRole('button', { name: '应用增益' }).click();
  await expect(buffSlot).not.toContainText(excluded);
});

test('Ifa sends the entered team Nightsoul and beneficiary to a saved Swirl reaction', async ({ page }, info) => {
  const build: Build = { ...await catalogSnapshotFields('ifa', 'apprenticesnotes'), level: 20, ascension: 1, constellation: 0,
    weaponLevel: 1, weaponAscension: 0, refinement: 1, talents: { normal: 1, skill: 1, burst: 1 }, artifacts: [], sets: [] };
  const { calc, open } = await openSingleBuild(page, build);
  await calc.getByRole('button', { name: '选择伤害', exact: true }).click();
  await chooseDamageCard(calc.locator('button[data-reaction="swirl"]'));
  await calc.getByRole('combobox', { name: '扩散元素', exact: true }).selectOption('pyro');
  await calc.getByRole('button', { name: '选择增益', exact: true }).click();
  const picker = page.getByRole('dialog', { name: '选择增益' });
  await picker.getByRole('checkbox', { name: /场中医者视野/ }).check();
  await picker.getByRole('spinbutton', { name: /队伍当前夜魂值总和/ }).fill('80');
  await picker.getByRole('button', { name: '应用增益' }).click();
  const expected = 80.58478 * .6 * .9 * (1 + 80 * .015);
  const read = () => expect.poll(async () => Number(await calc.getByTestId('calculator-critical').getAttribute('data-exact-value'))).toBeCloseTo(expected, 5);
  await read();
  const download = page.waitForEvent('download');
  await calc.getByRole('button', { name: '导出计算文件', exact: true }).click();
  const file = info.outputPath('ifa-swirl.json');
  await (await download).saveAs(file);
  await open.setInputFiles(file);
  await read();
});

test('Vourukasha counts damage taken separately from an HP cost and expires in the reopened Worker', async ({page},info)=>{
  const set=await (await createRuntimeCatalog()).get('sets','vourukashasglow');
  const build:Build={...await catalogSnapshotFields('kaeya','dullblade'),sets:[set],artifacts:[],
    theoreticalSetSlots:set.slots.slice(0,4).map(slot=>({slot,setId:set.id})),
    level:1,ascension:0,constellation:0,weaponLevel:1,weaponAscension:0,refinement:1,talents:{normal:1,skill:1,burst:1}};
  await page.goto('/');
  const content=await page.evaluate(async build=>{
    // @ts-expect-error Vite browser source URL.
    const {createDamageCalculation}=await import('/src/domain/calculator/damage-calculator.ts');
    // @ts-expect-error Vite browser source URL.
    const {addCombatObservation,defaultEnemy}=await import('/src/domain/workbench/real-project.ts');
    // @ts-expect-error Vite browser source URL.
    const {packDocument}=await import('/src/domain/shared/content-document.ts');
    const {id,namespace}=build.character,enemy=defaultEnemy();
    enemy.level=1;enemy.resistances.cryo=.1;
    const doc=createDamageCalculation(build,{hit:{definition:{group:'characters',id,namespace},hitId:'kaeya.skill.param1'},crit:'noncritical',reaction:'none'},enemy);
    doc.project.timeline[0].timeMs=1000;
    addCombatObservation(doc.project,doc.actorId,0,'hpRatioChange',-.1);
    addCombatObservation(doc.project,doc.actorId,1,'damageTaken',20);
    return JSON.stringify(packDocument('damage-calculator',doc));
  },build);
  await page.getByTestId('workspace-nav-calculator').click();
  const calculator=page.getByRole('region',{name:'伤害计算',exact:true});
  await calculator.getByLabel('打开伤害计算文件',{exact:true}).setInputFiles({name:'花海甘露.json',mimeType:'application/json',buffer:Buffer.from(content)});
  const base=(18.6984+build.weapon!.baseAttack)*1.912*.45;
  await expect.poll(async()=>Number(await calculator.getByTestId('calculator-critical').getAttribute('data-exact-value'))).toBeCloseTo(base*1.18*1.5,5);
  const saving=page.waitForEvent('download');
  await calculator.getByRole('button',{name:'导出计算文件',exact:true}).click();
  const file=info.outputPath('glow-calculation.json');await (await saving).saveAs(file);
  const result=await page.evaluate(async text=>{
    // @ts-expect-error Vite browser source URL.
    const {parseDamageCalculator}=await import('/src/domain/calculator/damage-calculator.ts');
    const {project,recordId}=parseDamageCalculator(text);
    project.timeline.find((row:Project['timeline'][number])=>row.id===recordId)!.timeMs=5001;
    const worker=new Worker('/src/workers/axis.worker.ts?worker_file&type=module',{type:'module'});
    try{return await new Promise<AxisResponse>((resolve,reject)=>{
      worker.onmessage=e=>resolve(e.data);worker.onerror=e=>reject(Error(e.message));
      worker.postMessage({taskId:1,session:1,revision:1,project});
    });}finally{worker.terminate();}
  },readFileSync(file,'utf8'));
  expect(result.result.totalValue).toBeCloseTo(base*1.1*1.5,8);
});

test('Ayato C6 keeps both independently timed slashes after reopening and excludes a third',async({page},info)=>{
  const build:Build={...await catalogSnapshotFields('kamisatoayato','dullblade'),sets:[],artifacts:[],level:1,ascension:0,constellation:6,
    weaponLevel:1,weaponAscension:0,refinement:1,talents:{normal:1,skill:1,burst:1}};
  await page.goto('/');
  const fileText=await page.evaluate(async build=>{
    // @ts-expect-error Vite browser source URL.
    const {createDamageCalculation}=await import('/src/domain/calculator/damage-calculator.ts');
    // @ts-expect-error Vite browser source URL.
    const {addSkillAction,addSkillHit,defaultEnemy}=await import('/src/domain/workbench/real-project.ts');
    // @ts-expect-error Vite browser source URL.
    const {packDocument}=await import('/src/domain/shared/content-document.ts');
    const enemy=defaultEnemy();enemy.level=1;enemy.resistances.hydro=.1;
    const c=build.character,skill=c.talents.find(t=>t.category==='skill')!,extra=skill.hits.findIndex(h=>h.id==='kamisatoayato.c6.shunsuiken');
    const query={hit:{definition:{group:'characters',id:c.id,namespace:c.namespace},hitId:skill.hits[extra].id},crit:'noncritical',reaction:'none',
      facts:[{subject:{kind:'target',id:'target'},values:{targetHpRatio:{value:{kind:'quantity',value:1,unit:'scalar'},sourceRefs:[],provenance:'explicit'}}}]};
    const doc=createDamageCalculation(build,query,enemy),p=doc.project;
    p.timeline[0].timeMs=300;
    addSkillAction(p,doc.actorId,skill.id,0);
    const primary=addSkillHit(p,doc.actorId,skill.id,0,100,{crit:query.crit,reaction:query.reaction,facts:query.facts});
    p.timeline[0].sourceEventIds=[primary];
    return JSON.stringify(packDocument('damage-calculator',doc));
  },build);
  await page.getByTestId('workspace-nav-calculator').click();
  const calculator=page.getByRole('region',{name:'伤害计算',exact:true});
  await calculator.getByLabel('打开伤害计算文件',{exact:true}).setInputFiles({name:'瞬水剑.json',mimeType:'application/json',buffer:Buffer.from(fileText)});
  const expected=(build.character.attributes.base.attack+build.weapon!.baseAttack)*4.5*.45;
  await expect.poll(async()=>Number(await calculator.getByTestId('calculator-critical').getAttribute('data-exact-value'))).toBeCloseTo(expected*1.5,5);
  const download=page.waitForEvent('download');
  await calculator.getByRole('button',{name:'导出计算文件',exact:true}).click();
  const file=info.outputPath('ayato-follow-up.json');await(await download).saveAs(file);
  const results=await page.evaluate(async text=>{
    // @ts-expect-error Vite browser source URL.
    const {parseDamageCalculator}=await import('/src/domain/calculator/damage-calculator.ts');
    const doc=parseDamageCalculator(text),p:Project=doc.project;
    const saved=p.timeline.find(r=>r.id===doc.recordId)!;
    const worker=new Worker('/src/workers/axis.worker.ts?worker_file&type=module',{type:'module'});
    const evaluate=(taskId:number)=>new Promise<AxisResponse>((resolve,reject)=>{
      worker.onmessage=e=>resolve(e.data);worker.onerror=e=>reject(Error(e.message));
      worker.postMessage({taskId,session:1,revision:taskId,project:p});
    });
    try{
      const first=(await evaluate(1)).result;
      p.timeline.push({...saved,id:'second-slash',order:10,timeMs:350});
      p.timeline.push({...saved,id:'unearned-slash',order:11,timeMs:351});
      const all=(await evaluate(2)).result;
      return {first:first.totalValue,subtotal:first.knownSubtotal,firstMissing:first.diagnostics.some(d=>d.path.endsWith('.followUp')),
        all:all.totalValue,second:all.points.find(r=>r.id==='second-slash')?.value,third:all.points.find(r=>r.id==='unearned-slash')?.value};
    }finally{worker.terminate();}
  },readFileSync(file,'utf8'));
  expect(results.first).toBeNull();expect(results.firstMissing).toBe(true);expect(results.second).toBeCloseTo(expected*1.5,8);
  expect(results.third).toBe(0);expect(results.all).toBeCloseTo(results.subtotal!+expected*1.5,8);
});

test('monster settings and Shenhe’s quill feed separate parts of the same saved hit', async ({ page }, info) => {
  const build: Build = { ...await catalogSnapshotFields('shenhe', 'beginnersprotector'), level: 1, ascension: 0, constellation: 0,
    weaponLevel: 1, weaponAscension: 0, refinement: 1, talents: { normal: 1, skill: 1, burst: 1 }, artifacts: [], sets: [] };
  const { calc, open } = await openSingleBuild(page, build);
  const monster = calc.getByRole('region', { name: '怪物属性' });
  await expect(monster.getByLabel('物理基础抗性（%）')).toBeVisible();
  await selectHit(calc, 'shenhe.skill');
  await expect(monster.getByLabel('冰基础抗性（%）')).toBeVisible();
  expect(await monster.evaluate(node => node.nextElementSibling?.tagName)).toBe('FOOTER');
  const cascade = calc.locator('.formula-cascade');
  const baseCard = cascade.locator('[data-depth="0"] .formula-card', { hasText: '基础伤害区' });
  await baseCard.click();
  await expect(cascade.locator('[data-depth="1"]').getByText('普通羽毛区')).toHaveCount(0);
  const buffs = calc.getByRole('button', { name: '选择增益', exact: true });
  await buffs.click();
  const picker = page.getByRole('dialog', { name: '选择增益' });
  await picker.getByRole('checkbox', { name: /仰灵威召将役咒/ }).first().check();
  await picker.getByRole('button', { name: '应用增益' }).click();
  const attack = build.character.attributes.base.attack + build.weapon!.baseAttack;
  const formatted = (n: number) => n.toLocaleString('zh-CN', { useGrouping: false, maximumFractionDigits: 6 });
  await expect(cascade.locator('[data-depth="1"] .formula-card', { hasText: '技能主干' }).locator('.card-value')).toHaveAttribute('data-exact-value', formatted(attack * 1.392));
  await cascade.locator('[data-depth="1"] .formula-card', { hasText: '普通羽毛区' }).click();
  await expect(cascade.locator('[data-depth="2"] .formula-card', { hasText: '申鹤' }).locator('.card-value')).toHaveAttribute('data-exact-value', formatted(attack * .45656));
  await expect(baseCard.locator('.card-value')).toHaveAttribute('data-exact-value', formatted(attack * (1.392 + .45656)));
  await monster.getByLabel('怪物等级').fill('100');
  const ice = monster.getByLabel('冰基础抗性（%）');
  await ice.fill('-20');
  await ice.press('Tab');
  await calc.getByRole('button', { name: '计算伤害', exact: true }).click();
  const expected = attack * (1.392 + .45656) * 101 / 301 * 1.1;
  const value = calc.getByTestId('calculator-critical');
  await expect(value).toHaveAttribute('data-exact-value', formatted(expected * 1.5));
  await expect(calc.getByText('本次增益数值', { exact: true })).toHaveCount(0);
  await cascade.locator('[data-depth="0"] .formula-card', { hasText: '防御区' }).click();
  await expect(cascade.locator('[data-depth="1"]').getByText('减防')).toHaveCount(0);
  await expect(cascade.locator('[data-depth="1"] .formula-fraction .formula-card')).toHaveCount(3);
  await cascade.locator('[data-depth="0"] .formula-card', { hasText: '抗性区' }).click();
  await expect(cascade.locator('[data-depth="1"] .formula-card', { hasText: '冰抗性' }).locator('.card-value')).toHaveText('-20%');
  await baseCard.click();
  await cascade.locator('[data-depth="1"] .formula-card', { hasText: '技能主干' }).click();
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const grid = calc.getByRole('region', { name: '伤害乘区' });
    expect(await grid.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    await expect(cascade.locator('[data-depth="2"] button.formula-card', { hasText: '攻击力' }).locator('.card-value')).toHaveAttribute('data-exact-value', formatted(attack));
    await expect(cascade.locator('[data-depth="2"] .formula-card', { hasText: '攻击力倍率' }).locator('.card-value')).toHaveText('139.2%');
    await grid.screenshot({ path: info.outputPath('factors-' + width + '.png') });
  }
  const downloading = page.waitForEvent('download');
  await calc.getByRole('button', { name: '导出计算文件', exact: true }).click();
  const file = info.outputPath('shenhe-negative-resistance.json');
  await (await downloading).saveAs(file);
  await open.setInputFiles(file);
  await expect(ice).toHaveValue('-20');
  await expect(monster.getByLabel('怪物等级')).toHaveValue('100');
  await expect(value).toHaveAttribute('data-exact-value', formatted(expected * 1.5));
});

test('calculator and party member slots use the new artifact combination card finish', async ({ page }, info) => {
  await page.goto('/');
  const finish = (slots: Locator) => slots.evaluateAll(nodes => nodes.map(node => {
    const css = getComputedStyle(node);
    return [css.backgroundImage, css.borderRadius, css.borderTopWidth, css.borderTopStyle, css.paddingTop, css.boxShadow];
  }));
  await page.getByTestId('workspace-nav-combinations').click();
  await page.getByRole('button', { name: '新建组合', exact: true }).first().click();
  const reference = page.getByRole('dialog', { name: '新建组合' });
  const [style] = await finish(reference.locator('.equipment-list article').first());
  await page.keyboard.press('Escape');
  await page.getByTestId('workspace-nav-team').click();
  await page.getByRole('button', { name: '新建队伍', exact: true }).first().click();
  const team = page.getByRole('dialog', { name: '新建队伍' });
  await expect(team.locator('.team-slot > button')).toHaveCount(4);
  expect(await finish(team.locator('.team-slot > button'))).toEqual(Array(4).fill(style));
  await expect(team.locator('.team-add-slot .library-nav-icon')).toHaveCount(4);
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const heights = await team.locator('.team-add-slot').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height));
    expect(heights).toEqual(Array(4).fill(heights[0]));
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.keyboard.press('Escape');
  await page.getByTestId('workspace-nav-calculator').click();
  const slots = page.locator('.calculator-selections');
  await expect(slots.locator(':scope > button')).toHaveCount(4);
  expect(await finish(slots.locator(':scope > button'))).toEqual(Array(4).fill(style));
  await expect(slots.locator('.slot-placeholder :is(svg,img)')).toHaveCount(0);
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await slots.locator(':scope > button').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height)))
      .toEqual(Array(4).fill(width > 600 ? 140 : 114));
  }
  await slots.screenshot({ path: info.outputPath('selection-slots.png') });
});

test('layout optimizations: fuller margins, Celtic scrollbar, basics & 4-section collapse, unified cards, and 4-column Lv.100 monster settings', async ({ page }, info) => {
  test.setTimeout(90000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/');
  await page.getByTestId('workspace-nav-calculator').click();
  const calc = page.getByRole('region', { name: '伤害计算', exact: true });

  // 1. Tighter outer margins on main yellow frame.
  const marginDesktop = await calc.evaluate(node => getComputedStyle(node).marginLeft);
  expect(marginDesktop).toBe('8px');

  // 2. Flat Celtic scrollbar CSS rules present without gradient fills.
  const scrollbarCheck = await page.evaluate(() => {
    let hasThumb = false;
    let hasTrack = false;
    let hasButton = false;
    for (const sheet of document.styleSheets) {
      try {
        for (const rule of sheet.cssRules) {
          if (rule instanceof CSSStyleRule) {
            if (rule.selectorText === '::-webkit-scrollbar-thumb' && rule.cssText.includes('url(') && !rule.cssText.includes('linear-gradient')) hasThumb = true;
            if (rule.selectorText === '::-webkit-scrollbar-track' && rule.cssText.includes('url(')) hasTrack = true;
            if (rule.selectorText.includes('::-webkit-scrollbar-button:single-button:vertical') && rule.cssText.includes('url(')) hasButton = true;
          }
        }
      } catch {}
    }
    return { hasThumb, hasTrack, hasButton };
  });
  expect(scrollbarCheck.hasThumb).toBe(true);
  expect(scrollbarCheck.hasTrack).toBe(true);
  expect(scrollbarCheck.hasButton).toBe(true);

  // 3 & 5. Basics box and Monster settings (default Lv.100, expanded with 11 visible fields, no <details>, 4-column rows).
  const basics = calc.getByRole('region', { name: '基础信息', exact: true });
  await expect(basics).toBeVisible();
  const monster = calc.getByRole('region', { name: '怪物属性', exact: true });
  await expect(monster).toBeVisible();
  await expect(monster.locator('details')).toHaveCount(0);
  await expect(monster.getByLabel('怪物等级')).toHaveValue('100');
  for (const label of ['怪物等级', '减防（%）', '无视防御（%）', '风基础抗性（%）', '岩基础抗性（%）', '雷基础抗性（%）', '草基础抗性（%）', '水基础抗性（%）', '火基础抗性（%）', '冰基础抗性（%）', '物理基础抗性（%）']) {
    await expect(monster.getByLabel(label)).toBeVisible();
  }
  const monsterRows = await monster.locator('.stat-entry').evaluateAll(nodes =>
    nodes.map(node => Math.round(node.getBoundingClientRect().top)));
  expect(new Set(monsterRows.slice(0, 3)).size).toBe(1);
  expect(new Set(monsterRows.slice(3, 7)).size).toBe(1);
  expect(new Set(monsterRows.slice(7, 11)).size).toBe(1);
  expect(monsterRows[3]).toBeGreaterThan(monsterRows[0]);
  expect(monsterRows[7]).toBeGreaterThan(monsterRows[3]);

  // Select Odette from catalog to verify character build section, unified card formatting, and rich text.
  await calc.getByRole('button', { name: '选择角色', exact: true }).click();
  await calc.getByLabel('搜索游戏角色', { exact: true }).pressSequentially('奥黛塔');
  await calc.getByRole('button', { name: '选择奥黛塔', exact: true }).click();
  await calc.getByRole('button', { name: '更换武器', exact: true }).click();
  const weapons = page.getByRole('dialog', { name: '选择武器', exact: true });
  await weapons.getByLabel('搜索装备武器', { exact: true }).pressSequentially('雾切之回光');
  await weapons.getByRole('button', { name: '雾切之回光', exact: true }).click();
  await saveCatalogCharacter(calc, '奥黛塔');

  // Verify Odette damage picker: rich text [bold], equal row heights, 2-line clamp, zero overflow.
  await calc.getByRole('button', { name: '选择伤害', exact: true }).click();
  const dmgPicker = page.getByRole('dialog', { name: '选择伤害', exact: true });
  const common = dmgPicker.getByRole('region', { name: '常用', exact: true });
  await expect(common.locator('.hit-options button').first().locator('.note strong')).toHaveText(['星超导']);
  const dmgRowCheck = await common.locator('.hit-options button').evaluateAll(nodes => {
    const byTop = new Map<number, number[]>();
    for (const node of nodes) {
      const rect = node.getBoundingClientRect();
      const top = Math.round(rect.top);
      const list = byTop.get(top) ?? [];
      list.push(Math.round(rect.height));
      byTop.set(top, list);
    }
    return {
      rowsEqual: Array.from(byTop.values()).every(heights => new Set(heights).size === 1),
      noOverflow: nodes.every(node => node.scrollHeight <= node.clientHeight + 1 && node.scrollWidth <= node.clientWidth + 1),
    };
  });
  expect(dmgRowCheck.rowsEqual).toBe(true);
  expect(dmgRowCheck.noOverflow).toBe(true);
  await dmgPicker.screenshot({ path: info.outputPath('calculator-odette-picker-1280.png') });
  await chooseDamageCard(common.locator('button[data-hit-id="odette.skill.param6"]'));

  // Verify home damage slot renders rich-text bold and matches picker padding (12px).
  const homeDamageCard = calc.locator('.damage-slot .choice-card');
  await expect(homeDamageCard.locator('.note strong')).toHaveText(['召唤物拂羽舞步', '星超导']);
  expect(await homeDamageCard.evaluate(node => getComputedStyle(node).paddingTop)).toBe('12px');

  // Verify Buff picker equal row heights, dimmed irrelevant cards inside owner group (no "其他" group), curated Odette notes, and zero middle dots.
  await calc.getByRole('button', { name: '选择增益', exact: true }).click();
  const buffPicker = page.getByRole('dialog', { name: '选择增益', exact: true });
  await expect(buffPicker.getByText('本击条件')).toHaveCount(0);
  await expect(buffPicker.locator('.buff-entry:visible .note').first()).toContainText(/星烁|华彩|独舞倒影|爆发|攻/);
  await expect(buffPicker.getByRole('region', { name: '其他', exact: true })).toHaveCount(0);
  await expect(buffPicker.locator('.buff-entry.muted').first()).toBeVisible();
  const firstGroupToggle = buffPicker.locator('.buff-group .group-toggle').first();
  await expect(firstGroupToggle).toHaveAttribute('aria-expanded', 'true');
  const buffRowCheck = await buffPicker.locator('.buff-entry:visible').evaluateAll(nodes => {
    const byTop = new Map<number, number[]>();
    for (const node of nodes) {
      const rect = node.getBoundingClientRect();
      if (!rect.width && !rect.height) continue;
      const top = Math.round(rect.top);
      const list = byTop.get(top) ?? [];
      list.push(Math.round(rect.height));
      byTop.set(top, list);
    }
    return Array.from(byTop.values()).every(heights => new Set(heights).size === 1)
      && nodes.every(node => !(node.textContent ?? '').includes(' · '));
  });
  expect(buffRowCheck).toBe(true);
  await buffPicker.screenshot({ path: info.outputPath('calculator-buff-picker-1280.png') });
  await firstGroupToggle.click();
  await expect(firstGroupToggle).toHaveAttribute('aria-expanded', 'false');
  await firstGroupToggle.click();
  await expect(firstGroupToggle).toHaveAttribute('aria-expanded', 'true');
  await expect(buffPicker.locator('.buff-entry:visible').last()).toBeVisible();
  await buffPicker.getByRole('button', { name: '应用增益' }).click();

  // Verify Cryo resistance is highlighted as active when Odette Cryo hit is selected.
  await expect(monster.locator('.stat-entry[data-active="true"]')).toContainText('冰抗性');

  // Verify page overflows cleanly when populated and capture viewport + full-page screenshots.
  expect(await page.evaluate(() => document.documentElement.scrollHeight > window.innerHeight)).toBe(true);
  await page.screenshot({ path: info.outputPath('calculator-viewport-1280.png') });
  await page.screenshot({ path: info.outputPath('calculator-main-1280.png'), fullPage: true });
  await monster.scrollIntoViewIfNeeded();
  await monster.screenshot({ path: info.outputPath('calculator-monster-1280.png') });

  // Verify all 4 sections can collapse and expand.
  for (const [title, bodySelector] of [
    ['基础信息', '#calculator-basics-body'],
    ['伤害结果', '#calculator-result-details'],
    ['角色配置', '#calculator-build-body'],
    ['怪物属性', '#calculator-monster-body'],
  ] as const) {
    await calc.getByRole('button', { name: `收起${title}`, exact: true }).click();
    await expect(calc.locator(bodySelector)).toBeHidden();
    await calc.getByRole('button', { name: `展开${title}`, exact: true }).click();
    await expect(calc.locator(bodySelector)).toBeVisible();
  }

  // Mobile check (390px): tighter margin (6px) and zero horizontal overflow.
  await page.setViewportSize({ width: 390, height: 900 });
  expect(await calc.evaluate(node => getComputedStyle(node).marginLeft)).toBe('6px');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('calculator-main-390.png'), fullPage: true });
});

test('formula ribbon toggles cards, breadcrumb drawer drills into artifacts and Escape pops without overflow', async ({ page }) => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
  page.on('pageerror', err => pageErrors.push(err.message));

  const runtime = await createRuntimeCatalog();
  const gladiator = await runtime.get('sets', 'gladiatorsfinale');
  const build: Build = {
    ...await catalogSnapshotFields('diluc', 'wolfsgravestone'),
    level: 90,
    ascension: 6,
    constellation: 0,
    weaponLevel: 90,
    weaponAscension: 6,
    refinement: 1,
    talents: { normal: 10, skill: 10, burst: 10 },
    sets: [gladiator],
    artifacts: [
      {
        id: 'art-flower',
        setId: gladiator.id,
        slot: 'flower',
        rarity: 5,
        level: 20,
        mainStat: 'hp',
        substats: [
          { stat: 'attackPercent', value: 0.105 },
          { stat: 'critRate', value: 0.066 },
        ],
        inventory: null,
        sourceRefs: [],
      },
      {
        id: 'art-plume',
        setId: gladiator.id,
        slot: 'plume',
        rarity: 5,
        level: 20,
        mainStat: 'attack',
        substats: [
          { stat: 'attackPercent', value: 0.058 },
        ],
        inventory: null,
        sourceRefs: [],
      },
      {
        id: 'art-sands',
        setId: gladiator.id,
        slot: 'sands',
        rarity: 5,
        level: 20,
        mainStat: 'attackPercent',
        substats: [
          { stat: 'attack', value: 33 },
        ],
        inventory: null,
        sourceRefs: [],
      },
      {
        id: 'art-goblet',
        setId: gladiator.id,
        slot: 'goblet',
        rarity: 5,
        level: 20,
        mainStat: 'pyroBonus',
        substats: [{ stat: 'critDamage', value: 0.21 }],
        inventory: null,
        sourceRefs: [],
      },
      {
        id: 'art-circlet',
        setId: gladiator.id,
        slot: 'circlet',
        rarity: 5,
        level: 20,
        mainStat: 'critDamage',
        substats: [{ stat: 'critRate', value: 0.039 }],
        inventory: null,
        sourceRefs: [],
      },
    ],
  };

  await page.setViewportSize({ width: 1280, height: 800 });
  const { calc } = await openSingleBuild(page, build);
  await selectHit(calc, 'diluc.skill');

  const cascade = calc.locator('.factor-grid .formula-cascade');
  await expect(calc.locator('details.factor-card')).toHaveCount(0);
  await expect(calc.getByText('配装属性与来源')).toHaveCount(0);
  await expect(cascade).not.toContainText('暴击 ×');
  await expect(cascade).not.toContainText('常规区间');
  await expect(cascade.locator('[data-depth="0"]')).toBeVisible();

  // Single-path cascading drilldown: 基础伤害区 -> 攻击力 -> 基础白值 -> 角色基础 / 百分比加成 -> 圣遗物
  const baseCard = cascade.locator('[data-depth="0"] .formula-card', { hasText: '基础伤害区' });
  await baseCard.click();
  await expect(baseCard).toHaveAttribute('aria-expanded', 'true');
  const exactBase = await baseCard.locator('.card-value').getAttribute('data-exact-value');
  expect(exactBase).toBeTruthy();
  await expect(baseCard).toHaveAttribute('title', `精确值：${exactBase}`);

  await cascade.locator('[data-depth="1"] button.formula-card', { hasText: '攻击力' }).click();
  const atkLayer = cascade.locator('[data-depth="2"]');
  await expect(atkLayer).toContainText('基础白值');
  await expect(atkLayer).toContainText('百分比加成');
  await expect(atkLayer).toContainText('固定值加成');
  await expect(atkLayer).not.toContainText('基础缩放');
  await expect(atkLayer).not.toContainText('百分比倍率');
  const cardTexts = await atkLayer.locator('.formula-card .card-value').allTextContents();
  expect(cardTexts.every(text => !text.includes(','))).toBe(true);

  await atkLayer.locator('.formula-card', { hasText: '基础白值' }).click();
  const whiteLayer = cascade.locator('[data-depth="3"]');
  await expect(whiteLayer).toContainText('角色基础');
  await expect(whiteLayer).toContainText('武器基础');
  await whiteLayer.locator('.formula-card', { hasText: '角色基础' }).click();
  const charWhiteLayer = cascade.locator('[data-depth="4"]');
  await expect(charWhiteLayer).toContainText('角色等级基础');
  await expect(charWhiteLayer).toContainText('角色突破');

  await atkLayer.locator('.formula-card', { hasText: '百分比加成' }).click();
  const pctLayer = cascade.locator('[data-depth="3"]');
  await expect(pctLayer.locator('.formula-card', { hasText: '圣遗物' }).locator('.card-inline-note')).toHaveText('（3 个来源）');
  await pctLayer.locator('.formula-card', { hasText: '圣遗物' }).click();
  const artifactLayer = cascade.locator('[data-depth="4"]');
  await expect(artifactLayer).toContainText('生之花');
  await expect(artifactLayer).toContainText('死之羽');
  await expect(artifactLayer).toContainText('时之沙');
  for (let d = 0; d <= 4; d++) {
    await expect(cascade.locator(`[data-depth="${d}"]`)).toBeVisible();
  }
  const layerLefts = await cascade.locator('.cascade-layer').evaluateAll(nodes => nodes.map(node => Math.round(node.getBoundingClientRect().left)));
  expect(new Set(layerLefts).size).toBe(1);

  // Escape pops 1 layer at a time while preserving parent layers
  await artifactLayer.locator('.layer-collapse').focus();
  await page.keyboard.press('Escape');
  await expect(cascade.locator('[data-depth="4"]')).toHaveCount(0);
  await expect(cascade.locator('[data-depth="3"]')).toBeVisible();

  // Clicking a sibling card switches branch cleanly
  await cascade.locator('[data-depth="0"] .formula-card', { hasText: '增伤区' }).click();
  await expect(cascade.locator('[data-depth="1"] .layer-title')).toHaveText('增伤区');
  await expect(cascade.locator('[data-depth="2"]')).toHaveCount(0);

  await cascade.locator('[data-depth="0"] .layer-collapse', { hasText: '收起拆解' }).click();
  await expect(cascade.locator('[data-depth="1"]')).toHaveCount(0);

  // CharacterStatPanel aggregated 圣遗物 -> per-slot drilldown (no 基础缩放 wrapper)
  const statPanel = calc.locator('.calculator-build .character-stats');
  await statPanel.locator('button.stat-row', { hasText: '攻击力' }).click();
  const atkBreakdown = statPanel.locator('.stat-breakdown');
  await expect(atkBreakdown).toContainText('基础白值');
  await expect(atkBreakdown).toContainText('百分比加成');
  await expect(atkBreakdown).toContainText('固定值加成');
  await expect(atkBreakdown).not.toContainText('基础缩放');
  await atkBreakdown.locator('[data-depth="0"] .formula-card', { hasText: '百分比加成' }).click();
  await atkBreakdown.locator('[data-depth="1"] .formula-card', { hasText: '圣遗物' }).click();
  const panelArtLayer = atkBreakdown.locator('[data-depth="2"]');
  await expect(panelArtLayer).toContainText('生之花');
  await expect(panelArtLayer).toContainText('死之羽');
  await expect(panelArtLayer).toContainText('时之沙');

  // Viewport overflow check at 1280 and 390
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('standalone stellar-swirl renders bound-aggregate formula ribbon and expandable multiplier cards cleanly', async ({ page }, info) => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
  page.on('pageerror', err => pageErrors.push(err.message));

  const build: Build = {
    ...await catalogSnapshotFields('vesna', 'favoniussword'),
    level: 90,
    ascension: 6,
    constellation: 0,
    weaponLevel: 90,
    weaponAscension: 6,
    refinement: 1,
    talents: { normal: 10, skill: 10, burst: 10 },
    artifacts: [],
    sets: [],
  };
  const { calc } = await openSingleBuild(page, build);
  await calc.getByRole('button', { name: '选择伤害', exact: true }).click();
  await chooseDamageCard(calc.locator('button[data-reaction="stellar-swirl"]'));
  await calc.getByRole('button', { name: '计算伤害', exact: true }).click();

  const cascade = calc.locator('.factor-grid .formula-cascade');
  await expect(calc.locator('details.factor-card')).toHaveCount(0);
  await expect(cascade).not.toContainText('暴击 ×');
  const rootLayer = cascade.locator('[data-depth="0"]');
  await expect(rootLayer).toBeVisible();
  await expect(rootLayer).toContainText('排名权重');
  await expect(rootLayer).toContainText('星烁核心伤害区');
  await expect(rootLayer).toContainText('暴击区');
  await expect(rootLayer).toContainText('抗性区');

  await rootLayer.locator('.formula-card', { hasText: '星烁核心伤害区' }).click();
  await cascade.locator('[data-depth="1"] .formula-card', { hasText: '星烁增伤' }).click();
  await expect(cascade.locator('[data-depth="2"]')).toContainText('精通加成');
  await cascade.locator('[data-depth="2"] .formula-card', { hasText: '精通加成' }).click();
  const fractionLayer = cascade.locator('[data-depth="3"]');
  const fraction = fractionLayer.locator('.formula-fraction');
  await expect(fraction).toContainText('元素精通');
  await expect(fraction.locator('.is-numerator .formula-card', { hasText: '元素精通' }).locator('.card-value')).toHaveText('0');
  const fractionWidth = await fraction.evaluate(node => node.getBoundingClientRect().width);
  const layerWidth = await fractionLayer.evaluate(node => node.clientWidth);
  expect(fractionWidth).toBeLessThan(layerWidth * 0.85);
  await fractionLayer.screenshot({ path: info.outputPath('em-fraction.png') });

  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('odette passive2 renders under 星烁大权区 with parenthesized threshold formula', async ({ page }) => {
  const build: Build = {
    ...await catalogSnapshotFields('odette', 'summitshaper'),
    level: 90,
    ascension: 6,
    constellation: 0,
    weaponLevel: 90,
    weaponAscension: 6,
    refinement: 1,
    talents: { normal: 10, skill: 10, burst: 10 },
    artifacts: [],
    sets: [],
  };
  await page.setViewportSize({ width: 1280, height: 900 });
  const { calc } = await openSingleBuild(page, build);
  await selectHitById(calc, 'odette.skill.param6');
  await expect(calc.locator('.content-update-notice')).toHaveCount(0);
  const cascade = calc.locator('.factor-grid .formula-cascade');
  await cascade.locator('[data-depth="0"] .formula-card', { hasText: '星烁核心伤害区' }).click();
  await cascade.locator('[data-depth="1"] .formula-card', { hasText: '星烁基础增伤' }).click();
  const baseBonusLayer = cascade.locator('[data-depth="2"]');
  await expect(baseBonusLayer).toContainText('奥黛塔星耀祝礼');
  await expect(baseBonusLayer).not.toContainText('（星耀祝礼·银晓之舞）');
  await expect(baseBonusLayer).not.toContainText('奥黛塔攻击转大权');
  await cascade.locator('[data-depth="1"] .formula-card', { hasText: '星烁大权区' }).click();
  const authLayer = cascade.locator('[data-depth="2"]');
  const lamentCard = authLayer.locator('.formula-card', { hasText: '奥黛塔攻击转大权' });
  await expect(lamentCard).toBeVisible();
  await lamentCard.click();
  const lamentLayer = cascade.locator('[data-depth="3"]');
  await expect(lamentLayer.locator('.formula-paren')).toHaveText(['(', ')']);
  await expect(lamentLayer.locator('.formula-card', { hasText: '每点转化比例' }).locator('.card-value')).toHaveText('0.015%');
  await expect(lamentLayer).toContainText('起算阈值');
  await cascade.screenshot({ path: 'artifacts/r1-odette-authority-desktop.png' });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await cascade.screenshot({ path: 'artifacts/r1-odette-authority-mobile.png' });
});

test('stale odette@3 snapshot shows update notice and separates 星烁基础增伤 and 星烁大权区 after adoption', async ({ page }) => {
  const build: Build = {
    ...await catalogSnapshotFields('odette', 'summitshaper'),
    level: 90,
    ascension: 6,
    constellation: 0,
    weaponLevel: 90,
    weaponAscension: 6,
    refinement: 1,
    talents: { normal: 10, skill: 10, burst: 10 },
    artifacts: [],
    sets: [],
  };
  // Simulate a legacy snapshot before 赤忱者的悲歌 moved from baseBonus to baseMultiplier.
  for (const effect of build.character.calculation.bundle.effects) {
    if (effect.buff?.id === 'odette.a1.overstreamed-attack' && effect.target.kind === 'attribute') {
      effect.target.attribute.id = effect.target.attribute.id.replace('.baseMultiplier', '.baseBonus');
    }
  }
  const overstreamedFormula = build.character.calculation.bundle.formulas.find(f => f.identity.id === 'odette.overstreamed-attack');
  if (overstreamedFormula?.template.id === 'linear-bonus') {
    overstreamedFormula.template.offset = 0;
    overstreamedFormula.template.cap = 0.3;
  }
  const metaPassive = build.character.metadata.passives.find(p => p.id === 'odette.passive2');
  const metaBuff = metaPassive?.buffs?.find(b => b.id === 'odette.a1.overstreamed-attack');
  for (const mod of metaBuff?.modifiers ?? []) {
    mod.target = mod.target.replace('.baseMultiplier', '.baseBonus');
  }
  const metaFormula = build.character.metadata.formulas?.find(f => f.id === 'odette.overstreamed-attack');
  if (metaFormula?.template.id === 'linear-bonus') {
    metaFormula.template.offset = 0;
    metaFormula.template.cap = 0.3;
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  const { calc } = await openSingleBuild(page, build);
  await selectHitById(calc, 'odette.skill.param6');
  const notice = calc.locator('.content-update-notice');
  await expect(notice).toBeVisible();
  await expect(notice).toContainText('当前计算副本使用旧版角色定义（奥黛塔）');
  await expect(notice).not.toContainText('3 → 3');
  const cascade = calc.locator('.factor-grid .formula-cascade');
  await cascade.locator('[data-depth="0"] .formula-card', { hasText: '星烁核心伤害区' }).click();
  await cascade.locator('[data-depth="1"] .formula-card', { hasText: '星烁基础增伤' }).click();
  await expect(cascade.locator('[data-depth="2"]')).toContainText('奥黛塔星耀祝礼');
  await expect(cascade.locator('[data-depth="2"]')).toContainText('奥黛塔攻击转大权');
  await notice.getByRole('button', { name: '更新计算副本', exact: true }).click();
  const review = page.getByRole('dialog', { name: '更新计算副本内容', exact: true });
  await expect(review).toContainText('角色定义');
  await expect(review).not.toContainText('3 → 3');
  await review.getByRole('button', { name: '采用当前内容并重算', exact: true }).click();
  await expect(notice).toHaveCount(0);
  await expect(cascade.locator('[data-depth="2"]')).toContainText('奥黛塔星耀祝礼');
  await expect(cascade.locator('[data-depth="2"]')).not.toContainText('奥黛塔攻击转大权');
  await cascade.locator('[data-depth="1"] .formula-card', { hasText: '星烁大权区' }).click();
  await expect(cascade.locator('[data-depth="2"]')).toContainText('奥黛塔攻击转大权');
});

test('vesna snapshot with only display/intro differences hides update notice and stashes draft across page switches', async ({ page }) => {
  const build: Build = {
    ...await catalogSnapshotFields('vesna', 'dullblade'),
    level: 90,
    ascension: 6,
    constellation: 0,
    weaponLevel: 1,
    weaponAscension: 0,
    refinement: 1,
    talents: { normal: 10, skill: 10, burst: 10 },
    artifacts: [],
    sets: [],
  };
  // Simulate a pre-ff2e679c snapshot differing only in display/intro metadata and descriptions.
  build.character.identity.description = '旧版薇斯纳简介';
  build.character.talents[0].description = '旧版普通攻击介绍';
  build.character.metadata.calculator = {
    hits: build.character.metadata.calculator?.hits,
    buffs: {
      'vesna.discipline.ordinary.effect': { alias: '律令直伤' },
      'vesna.discipline.stellar-swirl.effect': { alias: '律令星扩散' },
    },
  };
  await page.setViewportSize({ width: 1280, height: 900 });
  const { calc } = await openSingleBuild(page, build);
  const criticalOutput = calc.getByTestId('calculator-critical');
  await expect.poll(async () => Number(await criticalOutput.getAttribute('data-exact-value'))).toBeGreaterThan(0);
  const initialCritical = await criticalOutput.getAttribute('data-exact-value');
  await expect(calc.locator('.content-update-notice')).toHaveCount(0);

  await page.getByTestId('workspace-nav-characters').click();
  await expect(page.getByRole('dialog', { name: '有未保存的修改', exact: true })).toHaveCount(0);
  await expect(page.getByRole('main', { name: '角色', exact: true })).toBeVisible();

  await page.getByTestId('workspace-nav-calculator').click();
  await expect(calc).toBeVisible();
  await expect(calc.getByRole('button', { name: '查看薇斯纳详情', exact: true })).toBeVisible();
  await expect(criticalOutput).toHaveAttribute('data-exact-value', initialCritical!);
});
