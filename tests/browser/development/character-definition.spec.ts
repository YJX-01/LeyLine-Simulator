import { storageKeyFor } from '@leyline/schema/version';
import { readDocument } from '../../helpers/browser-document';
import type { LocalAccount, Project } from '@leyline/schema';
import { existsSync, readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';

test('recorded Xingqiu candidate retains custom metadata through cultivation editing', async ({ page }) => {
  const source = '.references/enka/official-example.json';
  test.skip(!existsSync(source), 'Requires the recorded public showcase; no synthetic substitute.');
  await page.route('**/api/enka/618285856', route => route.fulfill({ json: JSON.parse(readFileSync(source, 'utf8')) }));
  await page.goto('/');
  await page.getByRole('button', { name: '展柜导入', exact: true }).click();
  await page.getByLabel('游戏 UID', { exact: true }).fill('618285856');
  await page.getByRole('button', { name: '查询角色展柜', exact: true }).click();
  await page.getByRole('button', { name: '清空选择', exact: true }).click();
  await page.getByRole('button', { name: '导入行秋', exact: true }).click();
  await page.getByRole('button', { name: '确认导入 1 位角色', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const accountStorageKey = storageKeyFor('account');
  const recoveryStorageKey = storageKeyFor('axis-recovery');
  // Confirmed import-and-merge already equips the selected character; no independent combination is created.
  const account = await page.evaluate(key => localStorage.getItem(key), accountStorageKey);
  const imported = await readDocument<LocalAccount>(page, 'account', account!);
  const recorded = JSON.parse(readFileSync(source, 'utf8')).avatarInfoList.find((avatar: { avatarId: number }) => avatar.avatarId === 10000025);
  const importedCharacter = imported.characters.find(character => character.build?.character.id === 'xingqiu')!;
  expect(Object.keys(importedCharacter.equipment)).toHaveLength(recorded.equipList.filter((item: { reliquary?: unknown }) => item.reliquary).length);
  for (const id of Object.values(importedCharacter.equipment)) expect(imported.artifacts.some((artifact: { id: string }) => artifact.id === id)).toBe(true);
  await page.getByTestId('workspace-nav-timeline').click();
  await page.getByRole('button', { name: '更多', exact: true }).click();
  await page.getByRole('menu', { name: '更多轴项目操作', exact: true }).getByRole('menuitem', { name: '调整当前队伍', exact: true }).click();
  const teamDialog = page.getByRole('dialog', { name: '调整当前队伍', exact: true });
  await teamDialog.getByRole('button', { name: '选择队员1', exact: true }).click();
  const memberPicker = page.getByRole('dialog', { name: '选择队员', exact: true });
  await memberPicker.getByRole('button', { name: '选择行秋首选配置', exact: true }).click();
  await expect(memberPicker).toHaveCount(0);
  await teamDialog.getByRole('button', { name: '暂存', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  // Apply a custom copy of the actual showcase build as a current-format axis file.
  const content = await page.evaluate(async () => {
    const [{ useAxisWorkspaceStore }, { applyCharacterDefinition, copyCharacterDefinition }, { packDocument }] = await Promise.all([
      // @ts-expect-error Vite browser source URL.
      import('/src/stores/axis/axis-workspace.ts'),
      // @ts-expect-error Vite browser source URL.
      import('/src/domain/imports/character-definition.ts'),
      // @ts-expect-error Vite browser source URL.
      import('/src/domain/shared/content-document.ts'),
    ]);
    const axis = useAxisWorkspaceStore();
    const { character, dataVersion } = axis.actor!.build!;
    const next = applyCharacterDefinition(axis.project, axis.actorId, copyCharacterDefinition(character, dataVersion));
    return JSON.stringify(packDocument('axis', next));
  });
  await page.getByTestId('workspace-nav-timeline').click();
  const timeline = page.getByRole('region', { name: '时间轴', exact: true });
  const file = timeline.getByLabel('导入轴项目文件', { exact: true });
  await file.setInputFiles({ name: 'recorded-showcase-custom-axis.json', mimeType: 'application/json', buffer: Buffer.from(content) });
  await expect(timeline.getByRole('group', { name: '时间轴队员' })).toContainText('行秋 · 自定义');

  const axisName = timeline.getByLabel('轴名称', { exact: true });
  await axisName.pressSequentially('行秋试配');
  const download = page.waitForEvent('download');
  await timeline.getByRole('button', { name: '保存轴', exact: true }).click();
  const saved = readFileSync((await (await download).path())!, 'utf8');
  expect((await readDocument<Project>(page, 'axis', saved)).name).toBe('行秋试配');
  await timeline.getByRole('button', { name: '新建轴', exact: true }).click();
  await expect(timeline).toContainText('载入队伍后即可排轴');
  await file.setInputFiles({ name: 'recorded-showcase-custom-axis.json', mimeType: 'application/json', buffer: Buffer.from(saved) });
  await expect(axisName).toHaveValue('行秋试配');
  const recovered = async () => {
    const text = await page.evaluate(async key => {
      // @ts-expect-error Vite browser source URL.
      const { useAxisWorkspaceStore } = await import('/src/stores/axis/axis-workspace.ts');
      useAxisWorkspaceStore().runAutosave();
      return localStorage.getItem(key);
    }, recoveryStorageKey);
    return text ? (await readDocument<{ project: Project }>(page, 'axis-recovery', text)).project : undefined;
  };
  const before = await readDocument<Project>(page, 'axis', saved);
  expect(before.candidate.actors[0].build!.character.id).toMatch(/^custom-/);
  await timeline.getByRole('button', { name: '更多', exact: true }).click();
  await page.getByRole('menu', { name: '更多轴项目操作', exact: true }).getByRole('menuitem', { name: '调整当前队伍', exact: true }).click();
  const teamDialog2 = page.getByRole('dialog', { name: '调整当前队伍', exact: true });
  await teamDialog2.getByRole('button', { name: '查看并调整行秋 · 自定义的临时配装', exact: true }).click();
  const editor = page.getByRole('dialog', { name: '行秋 · 自定义', exact: true });
  // A declared candidate trial, not a claim about the player's original refinement.
  const refinement = before.candidate.actors[0].build!.refinement === 1 ? 2 : 1;
  await editor.getByRole('button', { name: `精炼${refinement}阶`, exact: true }).click();
  await editor.getByRole('button', { name: '暂存', exact: true }).click();
  await expect(editor).toHaveCount(0);
  await teamDialog2.getByRole('button', { name: '暂存', exact: true }).click();
  await expect(teamDialog2).toHaveCount(0);
  const after = (await recovered())!;
  expect(after.candidate.actors[0].build!.character).toEqual(before.candidate.actors[0].build!.character);
  expect(after.candidate.actors[0].build!.refinement).toBe(refinement);
  expect(after.candidate.actors[0].build!.artifacts).toEqual(before.candidate.actors[0].build!.artifacts);
  expect(await page.evaluate(key => localStorage.getItem(key), accountStorageKey)).toBe(account);

  // Record a hit for the UI round-trip via calculator-aligned Damage Picker.
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await timeline.getByRole('button', { name: '当前快捷输入模式', exact: true }).click();
  const modeMenu = timeline.getByRole('group', { name: '快捷输入模式选项', exact: true });
  await modeMenu.locator('.mode-option-btn[data-mode-id="damage"]').click();
  await expect(modeMenu).toBeHidden();
  await timeline.getByRole('button', { name: '更多伤害', exact: true }).click();
  const damagePicker = page.getByRole('dialog', { name: '选择伤害', exact: true });
  await damagePicker.getByRole('button', { name: '元素战技', exact: true }).click();
  await damagePicker.locator('[data-hit-id="xingqiu.skill.param1"]').first().click();
  const record = timeline.locator('.desk-record.damage').last();
  await expect(record).toBeVisible();
  const inspector = timeline.getByRole('complementary', { name: '所选记录详情' });
  await expect(inspector).toBeVisible();
  await expect(inspector).toContainText('第一剑');
  await expect(inspector).toContainText('元素战技');
  const target = inspector.getByLabel('计入当前目标', { exact: true });
  await expect(target).toBeChecked();
  await target.uncheck();
  await expect(target).not.toBeChecked();
});
