import { readFile } from 'node:fs/promises';
import { createDefaultEnemy } from '@leyline/engine';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { assertNoStaleCalculatorCopy } from '../../helpers/e2e-browser';
import { createSampleAccount, loadTestBuild } from '../../helpers/test-fixtures';
import { seedVaultAccount } from '../../helpers/vault-browser';

async function loadCalculatorBuild(page: Page, characterId: string, weaponId: string) {
  const build = await loadTestBuild(characterId, weaponId, {
    level: 90,
    ascension: 6,
    weaponLevel: 90,
    weaponAscension: 6,
    refinement: 1,
    talents: { normal: 9, skill: 9, burst: 9 },
  });
  const enemy = createDefaultEnemy();
  const docText = await page.evaluate(async ({ payload, baseEnemy }) => {
    // @ts-expect-error Vite browser source URL.
    const { createDamageCalculation } = await import('/src/entities/combat/index.ts');
    // @ts-expect-error Vite browser source URL.
    const { packDocument } = await import('/src/shared/lib/content-document.ts');
    const hit = {
      definition: { group: 'characters', id: payload.character.id, namespace: payload.character.namespace },
      hitId: payload.character.talents[0].hits[0].id,
    };
    const file = createDamageCalculation(payload, { hit, crit: 'expected', reaction: 'none' }, baseEnemy);
    return JSON.stringify(packDocument('damage-calculator', file));
  }, { payload: build, baseEnemy: enemy });

  await page.getByTestId('workspace-nav-calculator').click();
  const calc = page.getByRole('region', { name: '伤害计算', exact: true });
  await calc.getByLabel('打开伤害计算文件', { exact: true }).setInputFiles({
    name: `${characterId}.json`,
    mimeType: 'application/json',
    buffer: Buffer.from(docText, 'utf8'),
  });
  await expect(calc.getByTestId('calculator-expected')).toHaveText(/[1-9]/);
  return calc;
}

async function selectPickerOption(scope: Locator, label: string, optionName: string) {
  await scope.locator(`details[data-testid="single-select-picker"] > summary[aria-label="${label}"]`).click();
  await scope.getByRole('group', { name: `${label}选项`, exact: true })
    .getByRole('button', { name: optionName, exact: true })
    .click();
}

test('switches hit, personal infusion, and buffs with finite Worker numbers and no stale copy', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));

  await page.goto('/');
  const calc = await loadCalculatorBuild(page, 'noelle', 'favoniusgreatsword');
  await assertNoStaleCalculatorCopy(page);

  const critical = calc.getByTestId('calculator-critical');
  const expected = calc.getByTestId('calculator-expected');
  const readExact = async (locator: Locator) => Number(await locator.getAttribute('data-exact-value'));

  await expect.poll(() => readExact(critical)).toBeGreaterThan(0);
  await expect.poll(() => readExact(expected)).toBeGreaterThan(0);

  await selectPickerOption(calc, '自身附魔', '岩元素');
  await expect(calc.getByRole('region', { name: '怪物属性' }).locator('[data-testid="enemy-resistance-entry"][data-active="true"]')).toContainText('岩抗性');
  await expect.poll(() => readExact(expected)).toBeGreaterThan(0);

  await calc.getByRole('button', { name: '选择增益', exact: true }).click();
  const buffPicker = page.getByRole('dialog', { name: '选择增益' });
  await expect(buffPicker).toBeVisible();
  const firstCheckbox = buffPicker.getByRole('checkbox').first();
  if (await firstCheckbox.count()) {
    await firstCheckbox.check();
  }
  await buffPicker.getByRole('button', { name: '应用增益' }).click();
  await expect(buffPicker).toHaveCount(0);

  await calc.getByRole('button', { name: '选择伤害', exact: true }).click();
  const damagePicker = page.getByRole('dialog', { name: '选择伤害', exact: true });
  await damagePicker.getByRole('button', { name: '元素爆发', exact: true }).click();
  await damagePicker.locator('section[aria-label="元素爆发"] button[data-hit-id]').first().click();

  await expect.poll(() => readExact(critical)).toBeGreaterThan(0);
  await expect.poll(() => readExact(expected)).toBeGreaterThan(0);
  await assertNoStaleCalculatorCopy(page);
  expect(errors).toEqual([]);
});

test('drills down formula cascade, inspects equipped artifact detail, and closes with Escape', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));

  const sample = await createSampleAccount({ artifactCount: 30 });
  await seedVaultAccount(page, sample);

  await page.getByTestId('workspace-nav-calculator').click();
  const calc = page.getByRole('region', { name: '伤害计算', exact: true });
  await calc.getByRole('button', { name: '选择角色', exact: true }).click();
  const charPicker = page.getByRole('dialog', { name: '选择角色', exact: true });
  await charPicker.getByRole('button', { name: /安柏/ }).first().click();
  await calc.getByRole('button', { name: '选择伤害', exact: true }).click();
  const damagePicker = page.getByRole('dialog', { name: '选择伤害', exact: true });
  await damagePicker.locator('button[data-hit-id]').first().click();
  await expect(calc.getByTestId('calculator-expected')).toHaveText(/[1-9]/);

  const cascade = calc.getByTestId('formula-cascade');
  const rootCard = cascade.locator('[data-depth="0"] button[data-drillable="true"]').first();
  await rootCard.click();
  const layer1 = cascade.locator('[data-depth="1"]');
  await expect(layer1).toBeVisible();

  const nestedCard = layer1.locator('button[data-drillable="true"]').first();
  if (await nestedCard.count()) {
    await nestedCard.click();
    await expect(cascade.locator('[data-depth="2"]')).toBeVisible();
    await cascade.locator('[data-depth="2"]').focus().catch(() => {});
    await nestedCard.press('Escape');
    await expect(cascade.locator('[data-depth="2"]')).toHaveCount(0);
  }
  await cascade.getByRole('button', { name: '收起拆解', exact: true }).click();
  await expect(layer1).toHaveCount(0);

  const buildSection = calc.getByRole('region', { name: '角色配置', exact: true });
  const expandBuild = buildSection.getByRole('button', { name: '展开角色配置', exact: true });
  if (await expandBuild.count()) {
    await expandBuild.click();
  }
  await buildSection.getByRole('button', { name: '查看生之花详情', exact: true }).click();
  const artifactDialog = page.locator('[data-testid="artifact-detail-dialog"][open]');
  await expect(artifactDialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(artifactDialog).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('pins baseline, keeps draft across navigation, and round-trips exported calculator file through Worker', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));

  await page.goto('/');
  const calc = await loadCalculatorBuild(page, 'kaeya', 'favoniussword');
  const expectedOutput = calc.getByTestId('calculator-expected');
  const beforeValue = Number(await expectedOutput.getAttribute('data-exact-value'));
  expect(Number.isFinite(beforeValue) && beforeValue > 0).toBe(true);

  await calc.getByRole('button', { name: '设为比较基准', exact: true }).click();
  await expect(calc.getByRole('button', { name: '结束对照', exact: true })).toBeVisible();
  await expect(calc.getByTestId('calculator-expected-delta')).toBeVisible();

  await page.getByTestId('workspace-nav-characters').click();
  await page.getByTestId('workspace-nav-calculator').click();
  await expect(calc.getByRole('button', { name: '结束对照', exact: true })).toBeVisible();
  expect(Number(await expectedOutput.getAttribute('data-exact-value'))).toBeCloseTo(beforeValue, 6);

  const downloadPromise = page.waitForEvent('download');
  await calc.getByRole('button', { name: '更多', exact: true }).click();
  await page.getByRole('menu', { name: '更多计算操作', exact: true })
    .getByRole('menuitem', { name: '导出计算文件', exact: true })
    .click();
  const downloadPath = info.outputPath('calculator-export.json');
  await (await downloadPromise).saveAs(downloadPath);
  const exported = await readFile(downloadPath);

  await calc.getByRole('button', { name: '新建', exact: true }).click();
  const discardDialog = page.getByRole('dialog', { name: '有未保存的修改', exact: true });
  if (await discardDialog.count()) {
    await discardDialog.getByRole('button', { name: '放弃修改', exact: true }).click();
  }
  await expect(calc.getByTestId('calculator-expected')).toHaveCount(0);

  await calc.getByLabel('打开伤害计算文件', { exact: true }).setInputFiles({
    name: 'reopened-calc.json',
    mimeType: 'application/json',
    buffer: exported,
  });
  await expect.poll(async () => Number(await expectedOutput.getAttribute('data-exact-value'))).toBeCloseTo(beforeValue, 6);
  await expect(calc.getByRole('button', { name: '结束对照', exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});
