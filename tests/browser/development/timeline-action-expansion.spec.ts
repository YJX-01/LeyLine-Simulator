import { expect, test } from '@playwright/test';
import type { Build, Project } from '@leyline/schema';
import { catalogSnapshotFields } from '../../helpers/catalog-snapshot-fields';

test('Timeline action expansion, timing dialog, timeOverrideMs reset, variant-safe hold, and derived delete/undo work end-to-end', async ({ page }) => {
  test.setTimeout(90000);
  const pageErrors: string[] = [];
  page.on('pageerror', error => pageErrors.push(error.message));

  const kaeyaBuild: Build = {
    ...await catalogSnapshotFields('kaeya', 'favoniussword'),
    sets: [], artifacts: [], level: 90, ascension: 6, constellation: 0,
    talents: { normal: 9, skill: 9, burst: 9 },
    weaponLevel: 90, weaponAscension: 6, refinement: 1,
  };
  const bennettBuild: Build = {
    ...await catalogSnapshotFields('bennett', 'favoniussword'),
    sets: [], artifacts: [], level: 90, ascension: 6, constellation: 0,
    talents: { normal: 9, skill: 9, burst: 9 },
    weaponLevel: 90, weaponAscension: 6, refinement: 1,
  };

  await page.goto('/');
  const doc = await page.evaluate(async ({ kaeyaBuild, bennettBuild }) => {
    // @ts-expect-error Vite browser source URL.
    const { createEmptyProject } = await import('/src/domain/workbench/workbench-project.ts');
    // @ts-expect-error Vite browser source URL.
    const { addActorFromBuild, defaultEnemy } = await import('/src/domain/workbench/real-project.ts');
    // @ts-expect-error Vite browser source URL.
    const { packDocument } = await import('/src/domain/shared/content-document.ts');
    const project: Project = createEmptyProject();
    project.enemy = defaultEnemy();
    addActorFromBuild(project, kaeyaBuild, '凯亚');
    addActorFromBuild(project, bennettBuild, '班尼特');
    return packDocument('axis', project);
  }, { kaeyaBuild, bennettBuild });

  await page.getByTestId('workspace-nav-timeline').click();
  await page.getByLabel('导入轴项目文件', { exact: true }).setInputFiles({
    name: 'action-expansion-e2e.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(doc)),
  });

  const editor = page.getByRole('region', { name: '剪辑式时间轴编辑', exact: true });
  const inspector = page.getByRole('complementary', { name: '所选记录详情', exact: true });
  await expect(editor).toBeVisible();

  // 1. Insert Kaeya E via quick bar and click 「展开动作」 (verifies no DataCloneError on Pinia Proxy)
  await editor.getByRole('button', { name: /战技\s*E/ }).click();
  await expect(editor.locator('.desk-record.clip-action')).toHaveCount(1);
  await editor.getByRole('button', { name: '展开动作', exact: true }).click();
  await expect(editor.locator('.desk-alert')).toHaveCount(0);

  // 2. Derived damage dot appears; manually edit hit time -> shows 「恢复自动时刻」 and preserves across re-expand
  const dmgDots = editor.locator('.desk-record.clip-damage-dot');
  await expect(dmgDots).toHaveCount(1);
  await dmgDots.first().click();
  await expect(inspector.locator('.inspector-damage strong')).not.toHaveText('待确认');
  const timeInput = inspector.getByLabel('命中时间（毫秒）', { exact: true });
  await expect(timeInput).toHaveValue('280');
  await timeInput.fill('360');
  await timeInput.press('Tab');
  const resetBtn = inspector.getByRole('button', { name: '恢复自动时刻', exact: true });
  await expect(resetBtn).toBeVisible();

  // Re-clicking 「展开动作」 is strictly idempotent and preserves timeOverrideMs=360
  await editor.getByRole('button', { name: '展开动作', exact: true }).click();
  await expect(dmgDots).toHaveCount(1);
  await expect(timeInput).toHaveValue('360');

  // Resetting time override restores automatic 280ms
  await resetBtn.click();
  await editor.getByRole('button', { name: '展开动作', exact: true }).click();
  await expect(timeInput).toHaveValue('280');

  // 3. Open 「节奏」 timing dialog, set skill delay = 800ms, enable autoExpand, save to project
  await editor.getByRole('button', { name: /节奏/ }).click();
  const timingDialog = page.getByRole('dialog', { name: '节奏与延迟设置', exact: true });
  await expect(timingDialog).toBeVisible();
  const skillDelayInput = timingDialog.getByLabel('战技延迟 (ms)', { exact: true });
  await skillDelayInput.fill('800');
  await skillDelayInput.press('Tab');
  await timingDialog.getByLabel('求值时自动展开动作派生伤害（默认期望暴击）', { exact: false }).check();
  await timingDialog.getByRole('button', { name: '保存到当前轴', exact: true }).click();
  await expect(timingDialog).toHaveCount(0);

  // 4. Sequentially insert 2nd Kaeya E -> lands at 460 + 800 = 1260ms and auto-expands 2nd damage dot
  await editor.getByRole('button', { name: /战技\s*E/ }).click();
  await expect(editor.locator('.desk-record.clip-action')).toHaveCount(2);
  await expect(dmgDots).toHaveCount(2);
  const kaeyaActionTimes = await page.evaluate(async () => {
    // @ts-expect-error Vite browser source URL.
    const { useAxisWorkspaceStore } = await import('/src/stores/axis-workspace.ts');
    return useAxisWorkspaceStore().project.timeline
      .filter((r: { kind: string }) => r.kind === 'action')
      .map((r: { timeMs: number }) => r.timeMs);
  });
  expect(kaeyaActionTimes).toEqual([0, 1260]);

  // 5. Switch to Bennett and insert Hold Skill (特殊E) -> keeps action, does NOT fabricate tap param1 hit
  await editor.getByRole('button', { name: '2 班尼特', exact: true }).click();
  await editor.getByRole('button', { name: /特殊战技/ }).click();
  const bennettHits = await page.evaluate(async () => {
    // @ts-expect-error Vite browser source URL.
    const { useAxisWorkspaceStore } = await import('/src/stores/axis-workspace.ts');
    const store = useAxisWorkspaceStore();
    const bennett = store.project.candidate.actors.find((a: { name?: string }) => a.name === '班尼特')!;
    return store.project.timeline
      .filter((r: { actor: string; kind: string }) => r.actor === bennett.id && r.kind === 'damage')
      .map((r: { damage?: { hit: { hitId: string } } }) => r.damage?.hit.hitId);
  });
  expect(bennettHits).toEqual([]);

  // 6. Edit 2nd derived hit crit -> delete single derived hit -> stays deleted across re-expand -> undo restores it
  await dmgDots.nth(1).click();
  await expect(inspector.locator('.inspector-damage strong')).toHaveText(/^\d/);
  await inspector.getByLabel('所选真实命中暴击', { exact: true }).selectOption('critical');
  await inspector.getByRole('button', { name: '删除所选记录', exact: true }).click();
  await expect(dmgDots).toHaveCount(1);
  await editor.getByRole('button', { name: '展开动作', exact: true }).click();
  await expect(dmgDots).toHaveCount(1);
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await expect(dmgDots).toHaveCount(2);
  await dmgDots.nth(1).click();
  await expect(inspector.getByLabel('所选真实命中暴击', { exact: true })).toHaveValue('critical');

  // 7. Cut/paste preserves objective membership on derived hit
  await inspector.getByLabel('计入当前目标', { exact: true }).uncheck();
  const readResult = () => page.evaluate(async () => {
    // @ts-expect-error Vite browser source URL.
    const { useAxisWorkspaceStore } = await import('/src/stores/axis-workspace.ts');
    const { points, objectiveValue } = useAxisWorkspaceStore().result;
    return { points: points.length, objectiveValue };
  });
  await dmgDots.nth(1).click();
  await page.keyboard.press('Control+x');
  await expect(dmgDots).toHaveCount(1);
  await expect.poll(readResult).toMatchObject({ points: 1, objectiveValue: expect.any(Number) });
  const { objectiveValue } = await readResult();
  expect(objectiveValue).toBeGreaterThan(0);
  await page.keyboard.press('Control+v');
  await expect(dmgDots).toHaveCount(2);
  await expect(inspector.getByLabel('计入当前目标', { exact: true })).not.toBeChecked();
  await expect.poll(readResult).toEqual({ points: 2, objectiveValue });

  // 8. Delete first Kaeya E via inspector -> cascades derived hit cleanly and keeps project schema-valid
  await editor.locator('.desk-record.clip-action').first().click();
  await inspector.getByRole('button', { name: '删除所选记录', exact: true }).click();
  const stillValid = await page.evaluate(async () => {
    // @ts-expect-error Vite browser source URL.
    const { useAxisWorkspaceStore } = await import('/src/stores/axis-workspace.ts');
    // @ts-expect-error Vite browser source URL.
    const { validateProject } = await import('/src/domain/workbench/workbench-project.ts');
    const store = useAxisWorkspaceStore();
    validateProject(JSON.parse(JSON.stringify(store.project)));
    return true;
  });
  expect(stillValid).toBe(true);
  expect(pageErrors).toEqual([]);
});
