import { expect, test } from '@playwright/test';
import type { Build, Project } from '@leyline/schema';
import { catalogSnapshotFields } from '../../helpers/catalog-snapshot-fields';

test('Timeline one-shot action spawn, cleaned timing dialog, derived hit context actions, ungroup, and cascade delete work end-to-end', async ({ page }) => {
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
    const { createEmptyProject } = await import('/src/domain/workbench/project-mutations.ts');
    // @ts-expect-error Vite browser source URL.
    const { newAxisTiming } = await import('/src/domain/timeline/index.ts');
    // @ts-expect-error Vite browser source URL.
    const { addActorFromBuild, defaultEnemy } = await import('/src/domain/workbench/project-mutations.ts');
    // @ts-expect-error Vite browser source URL.
    const { packDocument } = await import('/src/domain/shared/content-document.ts');
    const project: Project = createEmptyProject(undefined, newAxisTiming());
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

  // 1. Insert Kaeya E via quick bar -> one-shot spawns derived damage dot without shell definitions
  await editor.getByRole('button', { name: /战技\s*E/ }).click();
  await expect(editor.locator('.desk-record.clip-action')).toHaveCount(1);
  const dmgDots = editor.locator('.desk-record.clip-damage-dot');
  await expect(dmgDots).toHaveCount(1);
  await expect(editor.locator('.desk-alert')).toHaveCount(0);

  const initialState = await page.evaluate(async () => {
    // @ts-expect-error Vite browser source URL.
    const { useAxisWorkspaceStore } = await import('/src/stores/axis/axis-workspace.ts');
    const store = useAxisWorkspaceStore();
    return {
      hasBuffsArray: Array.isArray(store.project.buffs),
    };
  });
  expect(initialState).toEqual({ hasBuffsArray: true });

  // 2. Derived damage dot computes numeric value; manually editing hit time adjusts spacing independently
  await editor.getByRole('button', { name: '时间刻度与帧率设置', exact: true }).click();
  await editor.getByRole('group', { name: '时间刻度单位', exact: true }).getByRole('button', { name: '毫秒', exact: true }).click();
  await editor.getByRole('button', { name: '时间刻度与帧率设置', exact: true }).click();
  await dmgDots.first().click();
  await expect(inspector.locator('.inspector-damage strong')).not.toHaveText('待确认');
  const timeInput = inspector.getByLabel('命中时刻（毫秒）', { exact: true });
  await expect(timeInput).toHaveValue('467');
  await timeInput.fill('360');
  await timeInput.press('Tab');
  await expect(timeInput).toHaveValue('360');
  await expect(inspector.getByRole('button', { name: '恢复自动时刻', exact: true })).toBeVisible();

  // Manual 「展开动作」 button is removed; derived hit remains preserved without manual re-expansion
  await expect(editor.getByRole('button', { name: '展开动作', exact: true })).toHaveCount(0);
  await expect(dmgDots).toHaveCount(1);
  await expect(timeInput).toHaveValue('360');

  // 3. Open settings gear dialog -> verify 「操作延迟」 & 「快捷键」 sections and delay controls
  await editor.getByRole('button', { name: '时间轴设置', exact: true }).click();
  const timingDialog = page.getByRole('dialog', { name: '时间轴设置', exact: true });
  await expect(timingDialog).toBeVisible();
  await expect(timingDialog.getByRole('button', { name: '操作延迟', exact: true })).toBeVisible();
  await expect(timingDialog.getByRole('button', { name: '快捷键', exact: true })).toBeVisible();
  await expect(timingDialog.getByRole('button', { name: '理论帧', exact: true })).toBeVisible();
  await expect(timingDialog.getByRole('button', { name: '实战延迟', exact: true })).toBeVisible();
  await expect(timingDialog.getByLabel('启用普攻连段缓冲豁免', { exact: true })).toBeChecked();
  await expect(timingDialog.getByLabel('启用近战卡肉延展', { exact: false })).toHaveCount(0);
  await expect(timingDialog.getByLabel('求值时自动展开动作派生伤害', { exact: false })).toHaveCount(0);

  const skillDelayInput = timingDialog.getByLabel('战技延迟 (ms)', { exact: true });
  await skillDelayInput.fill('800');
  await skillDelayInput.press('Tab');
  await timingDialog.getByRole('button', { name: '保存到当前轴', exact: true }).click();
  await expect(timingDialog).toHaveCount(0);

  // 4. Sequentially insert 2nd Kaeya E -> lands at 883 + 800 = 1683ms and one-shot spawns 2nd damage dot
  await editor.getByRole('button', { name: /战技\s*E/ }).click();
  await expect(editor.locator('.desk-record.clip-action')).toHaveCount(2);
  await expect(dmgDots).toHaveCount(2);
  const kaeyaActions = await page.evaluate(async () => {
    // @ts-expect-error Vite browser source URL.
    const { useAxisWorkspaceStore } = await import('/src/stores/axis/axis-workspace.ts');
    return useAxisWorkspaceStore().project.timeline
      .filter((r: { kind: string }) => r.kind === 'action')
      .map((r: { id: string; timeMs: number }) => ({ id: r.id, timeMs: r.timeMs }));
  });
  expect(kaeyaActions.map((a: { timeMs: number }) => a.timeMs)).toEqual([0, 1683]);

  // 5. Right-click 2nd derived damage dot -> 「定位父动作」 selects 2nd Kaeya E and syncs playhead
  await dmgDots.nth(1).click({ button: 'right' });
  const recordMenu = page.getByRole('menu', { name: '记录快捷操作', exact: true });
  await expect(recordMenu).toBeVisible();
  await expect(recordMenu.getByRole('menuitem', { name: '定位父动作', exact: true })).toBeVisible();
  await expect(recordMenu.getByRole('menuitem', { name: '解除组合', exact: true })).toBeVisible();
  await recordMenu.getByRole('menuitem', { name: '定位父动作', exact: true }).click();

  const located = await page.evaluate(async () => {
    // @ts-expect-error Vite browser source URL.
    const { useAxisWorkspaceStore } = await import('/src/stores/axis/axis-workspace.ts');
    // @ts-expect-error Vite browser source URL.
    const { useAxisEditorStore } = await import('/src/stores/axis/axis-editor.ts');
    return {
      selectedId: useAxisWorkspaceStore().selectedId,
      cursorMs: useAxisEditorStore().cursorMs,
    };
  });
  expect(located).toEqual({ selectedId: kaeyaActions[1].id, cursorMs: 1683 });

  // 6. Edit 2nd derived hit crit -> delete single derived hit -> stays deleted (no resurrection) -> undo restores it
  await dmgDots.nth(1).click();
  await expect(inspector.locator('.inspector-damage strong')).toHaveText(/^\d/);
  await inspector.getByRole('group', { name: '暴击记录', exact: true }).getByRole('button', { name: '暴击', exact: true }).click();
  await inspector.getByRole('button', { name: '删除所选记录', exact: true }).click();
  await expect(dmgDots).toHaveCount(1);
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await expect(dmgDots).toHaveCount(2);
  await dmgDots.nth(1).click();
  await expect(inspector.getByRole('group', { name: '暴击记录', exact: true }).getByRole('button', { name: '暴击', exact: true })).toHaveAttribute('aria-pressed', 'true');

  // 7. Right-click 2nd derived damage dot -> 「解除组合」 detaches it so deleting 2nd Kaeya E does NOT cascade-delete it
  await dmgDots.nth(1).click({ button: 'right' });
  await expect(recordMenu).toBeVisible();
  await recordMenu.getByRole('menuitem', { name: '解除组合', exact: true }).click();
  const afterUngroup = await page.evaluate(async () => {
    // @ts-expect-error Vite browser source URL.
    const { useAxisWorkspaceStore } = await import('/src/stores/axis/axis-workspace.ts');
    const hits = useAxisWorkspaceStore().project.timeline.filter((r: { kind: string }) => r.kind === 'damage');
    return hits.map((h: { derivedFrom?: unknown; provenance?: string }) => ({
      hasDerivedFrom: Boolean(h.derivedFrom),
      provenance: h.provenance ?? null,
    }));
  });
  expect(afterUngroup).toEqual([
    { hasDerivedFrom: true, provenance: 'derived' },
    { hasDerivedFrom: false, provenance: null },
  ]);

  await editor.locator('.desk-record.clip-action').nth(1).click();
  await inspector.getByRole('button', { name: '删除所选记录', exact: true }).click();
  await expect(editor.locator('.desk-record.clip-action')).toHaveCount(1);
  await expect(dmgDots).toHaveCount(2);

  // 8. Cut/paste preserves objective membership on independent hit
  await dmgDots.nth(1).click();
  await inspector.getByLabel('计入当前目标', { exact: true }).uncheck();
  const readResult = () => page.evaluate(async () => {
    // @ts-expect-error Vite browser source URL.
    const { useAxisWorkspaceStore } = await import('/src/stores/axis/axis-workspace.ts');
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

  // 9. Delete 1st Kaeya E via inspector -> cascades its still-grouped derived hit cleanly
  await editor.locator('.desk-record.clip-action').first().click();
  await inspector.getByRole('button', { name: '删除所选记录', exact: true }).click();
  await expect(editor.locator('.desk-record.clip-action')).toHaveCount(0);
  await expect(dmgDots).toHaveCount(1);

  // 10. Switch to Bennett and insert Hold Skill (E2 via 战技 popover) -> spawns variant-safe hold hits (not tap) and stays schema-valid
  await editor.getByRole('button', { name: '2 班尼特', exact: true }).click();
  await editor.getByRole('button', { name: /战技\s*E/ }).click();
  await editor.getByRole('menuitem', { name: /^E2\b/ }).click();
  const bennettCheck = await page.evaluate(async () => {
    // @ts-expect-error Vite browser source URL.
    const { useAxisWorkspaceStore } = await import('/src/stores/axis/axis-workspace.ts');
    // @ts-expect-error Vite browser source URL.
    const { validateProject } = await import('/src/domain/workbench/project-mutations.ts');
    const store = useAxisWorkspaceStore();
    validateProject(JSON.parse(JSON.stringify(store.project)));
    const bennett = store.project.candidate.actors.find((a: { name?: string }) => a.name === '班尼特')!;
    const skill = bennett.build?.character.talents.find((t: { category: string }) => t.category === 'skill');
    const hitNames = store.project.timeline
      .filter((r: { actor: string; kind: string }) => r.actor === bennett.id && r.kind === 'damage')
      .map((r: { damage?: { hit: { hitId: string } } }) =>
        skill?.hits.find((h: { id: string }) => h.id === r.damage?.hit.hitId)?.name ?? '',
      );
    return { valid: true, hitNames };
  });
  expect(bennettCheck.valid).toBe(true);
  expect(bennettCheck.hitNames.length).toBeGreaterThan(0);
  for (const name of bennettCheck.hitNames) {
    expect(name).not.toContain('点按');
  }
  expect(pageErrors).toEqual([]);
});
