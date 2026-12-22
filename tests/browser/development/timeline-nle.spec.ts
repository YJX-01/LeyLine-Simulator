import { expect, test, type Locator } from '@playwright/test';
import { spawnActionChildren } from '@leyline/engine';
import type { Build, Project } from '@leyline/schema';
import { catalogSnapshotFields } from '../../helpers/catalog-snapshot-fields';

async function selectInputMode(
  editor: Locator,
  modeId: 'action' | 'damage' | 'buffs' | 'energy' | 'monster' | 'state',
) {
  const trigger = editor.getByRole('button', { name: '当前快捷输入模式', exact: true });
  await trigger.click();
  const menu = editor.getByRole('group', { name: '快捷输入模式选项', exact: true });
  await menu.locator(`.mode-option-btn[data-mode-id="${modeId}"]`).click();
  await expect(menu).toBeHidden();
  await expect(trigger).toHaveAttribute('data-value', modeId);
}

test('multi-track timeline editor supports keyboard flow, vertical parity, layer lock, clone, drawer, and narrow viewport', async ({ page }) => {
  test.setTimeout(90000);
  const kaeyaBuild: Build = {
    ...await catalogSnapshotFields('kaeya', 'favoniussword'),
    sets: [], artifacts: [], level: 90, ascension: 6, constellation: 0,
    talents: { normal: 9, skill: 9, burst: 9 },
    weaponLevel: 90, weaponAscension: 6, refinement: 1,
  };
  const jeanBuild: Build = {
    ...await catalogSnapshotFields('jean', 'favoniussword'),
    sets: [], artifacts: [], level: 90, ascension: 6, constellation: 0,
    talents: { normal: 9, skill: 9, burst: 9 },
    weaponLevel: 90, weaponAscension: 6, refinement: 1,
  };

  await page.goto('/');
  const doc = await page.evaluate(async ({ kaeyaBuild, jeanBuild }) => {
    // @ts-expect-error Vite browser source URL.
    const { createEmptyProject } = await import('/src/domain/workbench/project-mutations.ts');
    // @ts-expect-error Vite browser source URL.
    const { addActorFromBuild, defaultEnemy } = await import('/src/domain/workbench/project-mutations.ts');
    // @ts-expect-error Vite browser source URL.
    const { packDocument } = await import('/src/domain/shared/content-document.ts');
    const project: Project = createEmptyProject();
    project.enemy = defaultEnemy();
    addActorFromBuild(project, kaeyaBuild, '凯亚');
    addActorFromBuild(project, jeanBuild, '琴');
    return packDocument('axis', project);
  }, { kaeyaBuild, jeanBuild });

  await page.getByTestId('workspace-nav-timeline').click();
  await page.getByLabel('导入轴项目文件', { exact: true }).setInputFiles({
    name: 'multi-track-nle-test.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(doc)),
  });

  const timeline = page.getByRole('region', { name: '时间轴', exact: true });
  const editor = page.getByRole('region', { name: '剪辑式时间轴编辑', exact: true });
  const inspector = page.getByRole('complementary', { name: '所选记录详情', exact: true });
  await expect(editor).toBeVisible({ timeout: 25000 });
  await expect(editor.locator('fieldset')).toHaveCount(0);

  // Row 1 checks: undo/redo hover-only (no inline kbd), 开关浮窗 toggle, purple 新建轴 adjacent to 保存轴, no 伤害构成, 更多 ContextMenu has no 项目原始数据
  const undoBtn = timeline.getByRole('button', { name: '撤销', exact: true });
  const redoBtn = timeline.getByRole('button', { name: '重做', exact: true });
  await expect(undoBtn.locator('kbd')).toHaveCount(0);
  await expect(redoBtn.locator('kbd')).toHaveCount(0);
  await expect(undoBtn).toHaveAttribute('title', /Ctrl\+Z/);
  await expect(redoBtn).toHaveAttribute('title', /Ctrl\+Y/);

  const newAxisBtn = timeline.getByRole('button', { name: '新建轴', exact: true });
  const saveAxisBtn = timeline.getByRole('button', { name: '保存轴', exact: true });
  await expect(newAxisBtn).toBeVisible();
  await expect(saveAxisBtn).toBeVisible();
  await expect(newAxisBtn).toHaveAttribute('data-accent', 'electro');
  const adjacentCheck = await timeline.locator('.library-page-actions > button').evaluateAll(buttons => {
    const labels = buttons.map(btn => btn.textContent?.trim() ?? '');
    return labels.indexOf('保存轴') - labels.indexOf('新建轴');
  });
  expect(adjacentCheck).toBe(1);

  const floatToggleBtn = timeline.getByRole('button', { name: '开关浮窗', exact: true });
  await expect(floatToggleBtn).toBeVisible();
  await expect(timeline.getByRole('button', { name: '轴概览', exact: true })).toHaveCount(0);
  await expect(timeline.getByRole('button', { name: '伤害构成', exact: true })).toHaveCount(0);

  await floatToggleBtn.click();
  await expect(inspector).toBeVisible();
  await floatToggleBtn.click();
  await expect(inspector).toHaveCount(0);

  await timeline.getByRole('button', { name: '更多', exact: true }).click();
  const moreMenu = page.getByRole('menu', { name: '更多轴项目操作', exact: true });
  await expect(moreMenu.getByRole('menuitem', { name: '打开本地轴文件', exact: true })).toBeVisible();
  await expect(moreMenu.getByRole('menuitem', { name: '调整当前队伍', exact: true })).toBeVisible();
  await expect(moreMenu.getByRole('menuitem', { name: '项目原始数据', exact: true })).toHaveCount(0);
  await moreMenu.getByRole('menuitem', { name: '调整当前队伍', exact: true }).click();
  const teamDialog = page.getByRole('dialog', { name: '调整当前队伍', exact: true });
  await expect(teamDialog).toBeVisible();
  await expect(teamDialog.getByRole('button', { name: '保存到本地', exact: true })).toBeVisible();
  await expect(teamDialog.getByRole('button', { name: '另存到本地', exact: true })).toBeVisible();
  await expect(teamDialog.getByRole('button', { name: '还原', exact: true })).toBeDisabled();
  await expect(teamDialog.getByRole('button', { name: '暂存', exact: true })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(teamDialog).toHaveCount(0);

  // Default layer filter: action (F1), damage (F2) & buffs (F3) enabled; others off
  await expect(editor.getByRole('button', { name: '动作层', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(editor.getByRole('button', { name: '伤害层', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(editor.getByRole('button', { name: '增益层', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(editor.getByRole('button', { name: '充能层', exact: true })).toHaveAttribute('aria-pressed', 'false');
  await expect(editor.getByRole('button', { name: '怪物层', exact: true })).toHaveAttribute('aria-pressed', 'false');
  // Magnetic snap is fixed always-on with no toolbar toggle button
  await expect(editor.getByRole('button', { name: /磁吸/ })).toHaveCount(0);

  // Horizontal mode has Level-1 avatar-only headers (no actor name text) and Level-2 sub-track headers (2 actors x 3 default tracks = 6)
  const hActorL1 = editor.locator('.h-actor-l1');
  await expect(hActorL1).toHaveCount(2);
  expect((await hActorL1.first().innerText()).trim()).toBe('');
  await expect(editor.locator('.h-sub-head')).toHaveCount(6);

  // Boxed shortcut keycaps are displayed on buttons
  await expect(editor.locator('kbd.axis-kbd').first()).toBeVisible();
  await expect(editor.getByRole('button', { name: '动作层', exact: true }).locator('kbd.axis-kbd')).toHaveText('F1');

  // Floating inspector is hidden until an element or overview is opened
  await expect(inspector).toHaveCount(0);

  // Keyboard flow: E (Kaeya skill), A (A1), 2 (smart switch to Jean) + E/E (open Jean skill variants + commit 短E), C (explicit switch)
  await editor.locator('.canvas-scroll').focus();
  await page.keyboard.press('e');
  await page.keyboard.press('a');
  await page.keyboard.press('2');
  await page.keyboard.press('e');
  await page.keyboard.press('e');
  await expect(editor.locator('.desk-record.clip-action')).toHaveCount(4);
  await expect(inspector).toBeVisible();
  await expect(inspector).toHaveClass(/dock-floating/);

  // Action clip visual right edge aligns flush (0px gap) with playhead at its exact logical end time
  const prevCursorMs = await page.evaluate(async () => {
    // @ts-expect-error Vite browser source URL.
    const { useAxisWorkspaceStore } = await import('/src/stores/axis/axis-workspace.ts');
    // @ts-expect-error Vite browser source URL.
    const { useAxisEditorStore } = await import('/src/stores/axis/axis-editor.ts');
    // @ts-expect-error Vite browser source URL.
    const { estimateActionTiming } = await import('/src/domain/timeline/index.ts');
    const axis = useAxisWorkspaceStore();
    const ed = useAxisEditorStore();
    const prev = ed.cursorMs as number;
    const firstAct = axis.project.timeline.find((r: { kind: string }) => r.kind === 'action')!;
    const windup = firstAct.durationOverrideMs ?? axis.result.schedule?.actions.find((a: { actionRecordId: string }) => a.actionRecordId === firstAct.id)?.windupMs ?? estimateActionTiming(axis.project, firstAct).windupMs;
    ed.setCursor(firstAct.timeMs + windup);
    return prev;
  });
  const firstWindupBox = await editor.locator('.desk-record.clip-action').nth(0).locator('.clip-windup').boundingBox();
  const endPlayheadBox = await editor.locator('.global-playhead').boundingBox();
  expect(firstWindupBox).not.toBeNull();
  expect(endPlayheadBox).not.toBeNull();
  expect(Math.abs((firstWindupBox!.x + firstWindupBox!.width) - (endPlayheadBox!.x + endPlayheadBox!.width / 2))).toBeLessThanOrEqual(0.5);
  await page.evaluate(async prev => {
    // @ts-expect-error Vite browser source URL.
    const { useAxisEditorStore } = await import('/src/stores/axis/axis-editor.ts');
    useAxisEditorStore().setCursor(prev);
  }, prevCursorMs);

  // Tab preserves keyboard navigation and does not insert a switch record; C inserts explicit switch
  await page.keyboard.press('Tab');
  await expect(editor.locator('.desk-record.clip-action')).toHaveCount(4);
  await editor.locator('.canvas-scroll').focus();
  await page.keyboard.press('c');
  await expect(editor.locator('.desk-record.clip-action')).toHaveCount(5);
  await page.keyboard.press('Delete');
  await expect(editor.locator('.desk-record.clip-action')).toHaveCount(4);

  // Verify per-element color variables resolve properly on child tracks (Kaeya=cryo, Jean=anemo)
  const cryoColor = await editor.locator('.desk-record.clip-action[data-element="cryo"]').first().evaluate(el => getComputedStyle(el).getPropertyValue('--el-primary').trim());
  const anemoColor = await editor.locator('.desk-record.clip-action[data-element="anemo"]').first().evaluate(el => getComputedStyle(el).getPropertyValue('--el-primary').trim());
  expect(cryoColor.toLowerCase()).toBe('#73adbc');
  expect(anemoColor.toLowerCase()).toBe('#4ca98b');

  // Action mode must NOT trigger damage quick slots on 5-9; switch to damage mode with Backquote first
  const modeSelect = editor.getByRole('button', { name: '当前快捷输入模式', exact: true });
  await expect(modeSelect).toHaveAttribute('data-value', 'action');
  await expect(modeSelect).toContainText('动作输入');
  await page.keyboard.press('5');
  const dmgDots = editor.locator('.desk-record.clip-damage-dot');
  await expect(dmgDots).toHaveCount(0);

  await page.keyboard.press('Backquote');
  await expect(modeSelect).toHaveAttribute('data-value', 'damage');
  await expect(modeSelect).toContainText('伤害输入');
  await page.keyboard.press('5');
  await page.keyboard.press('6');
  await expect(dmgDots).toHaveCount(2);
  await expect(dmgDots.first().locator('.dmg-diamond')).toBeVisible();
  await expect(dmgDots.first().locator('.dmg-label')).toHaveCount(0);
  const box0 = await dmgDots.nth(0).boundingBox();
  const box1 = await dmgDots.nth(1).boundingBox();
  expect(box0).not.toBeNull();
  expect(box1).not.toBeNull();
  expect(box1!.y).toBeGreaterThanOrEqual(box0!.y + box0!.height - 1);
  const dmgHeadBox = await editor.locator('.head-damage').nth(1).boundingBox();
  const dmgLaneBox = await editor.locator('.lane-damage').nth(1).boundingBox();
  expect(Math.abs(dmgHeadBox!.height - dmgLaneBox!.height)).toBeLessThanOrEqual(1);
  await expect(editor.locator('.desk-status')).toHaveCount(0);

  // Cycle Row 3 input mode dropdown with Backquote (`) to buffs and record a real buff
  await page.keyboard.press('Backquote');
  await expect(modeSelect).toHaveAttribute('data-value', 'buffs');
  await expect(modeSelect).toContainText('增益输入');
  await editor.getByRole('button', { name: '更多增益', exact: true }).click();
  const buffDialog = page.getByRole('dialog', { name: '选择增益', exact: true });
  await expect(buffDialog).toBeVisible();
  const firstBuffCard = buffDialog.locator('.buff-card').first();
  if (await firstBuffCard.count()) {
    await expect(firstBuffCard).not.toContainText('builtin');
    await firstBuffCard.click();
    await expect(editor.locator('.buff-bar').first()).toBeVisible();
  } else {
    await page.keyboard.press('Escape');
  }
  await page.keyboard.press('Backquote');
  await expect(modeSelect).toHaveAttribute('data-value', 'action');

  // Stylized input-mode dropdown allows checking/unchecking cycle options and persists globally
  await modeSelect.click();
  const modeMenu = editor.getByRole('group', { name: '快捷输入模式选项', exact: true });
  await expect(modeMenu).toBeVisible();
  await expect(modeMenu.getByRole('checkbox', { name: '动作输入参与循环切换', exact: true })).toBeChecked();
  await expect(modeMenu.getByRole('checkbox', { name: '伤害输入参与循环切换', exact: true })).toBeChecked();
  await expect(modeMenu.getByRole('checkbox', { name: '增益输入参与循环切换', exact: true })).toBeChecked();
  await expect(modeMenu.getByRole('checkbox', { name: '角色状态参与循环切换', exact: true })).not.toBeChecked();
  await modeMenu.getByRole('checkbox', { name: '增益输入参与循环切换', exact: true }).click();
  await modeMenu.getByRole('checkbox', { name: '角色状态参与循环切换', exact: true }).click();
  // Menu stays open while checking options; Escape closes it cleanly
  await expect(modeMenu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(modeMenu).toBeHidden();
  await editor.locator('.canvas-scroll').focus();
  await page.keyboard.press('Backquote');
  await expect(modeSelect).toHaveAttribute('data-value', 'damage');
  await page.keyboard.press('Backquote');
  await expect(modeSelect).toHaveAttribute('data-value', 'state');
  await page.keyboard.press('Backquote');
  await expect(modeSelect).toHaveAttribute('data-value', 'action');
  // Restore default 3 cycle options and hide state layer for downstream assertions
  await modeSelect.click();
  await modeMenu.getByRole('checkbox', { name: '增益输入参与循环切换', exact: true }).click();
  await modeMenu.getByRole('checkbox', { name: '角色状态参与循环切换', exact: true }).click();
  await page.keyboard.press('Escape');
  await page.keyboard.press('F7');

  // Verify arrow-less thin black playhead across ruler and tracks is strictly pixel-aligned
  await expect(editor.locator('.playhead-cap')).toHaveCount(0);
  const rulerLineBox = await editor.locator('.h-playhead').boundingBox();
  const needleBox = await editor.locator('.global-playhead').boundingBox();
  expect(rulerLineBox).not.toBeNull();
  expect(needleBox).not.toBeNull();
  expect(Math.abs((rulerLineBox!.x + rulerLineBox!.width / 2) - (needleBox!.x + needleBox!.width / 2))).toBeLessThanOrEqual(0.5);
  const playheadColors = await editor.evaluate(root => {
    const ink = getComputedStyle(root.querySelector('.canvas-shell')!).color;
    return {
      ink,
      rulerBg: getComputedStyle(root.querySelector('.h-playhead')!).backgroundColor,
      trackBg: getComputedStyle(root.querySelector('.global-playhead')!).backgroundColor,
    };
  });
  expect(playheadColors.rulerBg).toBe(playheadColors.ink);
  expect(playheadColors.trackBg).toBe(playheadColors.ink);

  // Verify no bottom TimelineStatusBar exists
  await expect(editor.locator('.timeline-statusbar')).toHaveCount(0);

  // Toggle Monster State layer (F6) and open monster resistance settings
  await page.keyboard.press('F6');
  await expect(editor.getByRole('button', { name: '怪物层', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await editor.getByRole('button', { name: '调整怪物抗性', exact: true }).click();
  const monsterDialog = page.getByRole('dialog', { name: '怪物状态与元素抗性', exact: true });
  await expect(monsterDialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(monsterDialog).toHaveCount(0);
  await page.keyboard.press('F6');
  await expect(editor.getByRole('button', { name: '怪物层', exact: true })).toHaveAttribute('aria-pressed', 'false');

  // Verify unit-aware timecode input & custom FPS (1..1000)
  const cursorInput = editor.getByLabel('标注光标时间', { exact: true });
  await cursorInput.fill('1.50');
  await cursorInput.press('Enter');
  const timecodeBtn = editor.getByRole('button', { name: '时间刻度与帧率设置', exact: true });
  await timecodeBtn.click();
  const fpsInput = editor.getByLabel('自定义帧率', { exact: true });
  await fpsInput.fill('144');
  await fpsInput.press('Tab');
  await expect(fpsInput).toHaveValue('144');
  await editor.getByRole('button', { name: '帧', exact: true }).click();
  await expect(editor.getByRole('button', { name: '帧', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(cursorInput).toHaveValue('216');
  await expect(timecodeBtn).toContainText('144帧');
  await editor.getByRole('button', { name: '毫秒', exact: true }).click();
  await expect(cursorInput).toHaveValue('1500');
  await editor.getByRole('button', { name: '秒', exact: true }).click();
  await expect(cursorInput).toHaveValue('1.50');
  await timecodeBtn.click();

  // Timecode popover closes cleanly on Escape
  await timecodeBtn.click();
  await expect(editor.getByRole('region', { name: '时间刻度与帧率', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(editor.getByRole('region', { name: '时间刻度与帧率', exact: true })).toHaveCount(0);

  // Floating inspector supports collapsing/expanding and closing in both horizontal & vertical modes
  await expect(inspector).toHaveClass(/dock-floating/);
  await inspector.getByRole('button', { name: '收起详情面板', exact: true }).click();
  await expect(inspector).toHaveClass(/collapsed/);
  await inspector.getByRole('button', { name: '展开详情面板', exact: true }).click();
  await expect(inspector).not.toHaveClass(/collapsed/);

  // Zoom across multiple scales and verify ruler major ticks never overlap and align with SVG gridlines
  const zoomSlider = editor.getByLabel('时间轴缩放', { exact: true });
  for (const scaleVal of ['24', '72', '160', '240']) {
    await zoomSlider.fill(scaleVal);
    await zoomSlider.dispatchEvent('input');
    const rulerCheck = await editor.evaluate(root => {
      const labels = Array.from(root.querySelectorAll<HTMLElement>('.h-tick-major .tick-lbl'));
      let overlap = false;
      for (let i = 1; i < labels.length; i++) {
        const prev = labels[i - 1].getBoundingClientRect();
        const curr = labels[i].getBoundingClientRect();
        if (curr.left < prev.right - 0.5) overlap = true;
      }
      const tickCount = root.querySelectorAll('.h-tick-major').length;
      const gridMajorCount = root.querySelectorAll('.h-grid-overlay .grid-line-major').length;
      return { overlap, tickCount, gridMajorCount };
    });
    expect(rulerCheck.overlap).toBe(false);
    expect(rulerCheck.tickCount).toBeGreaterThan(2);
    expect(rulerCheck.gridMajorCount).toBe(rulerCheck.tickCount);
  }
  await zoomSlider.fill('72');
  await zoomSlider.dispatchEvent('input');

  // Buffs layer was turned ON during Backquote cycle; switch to Vertical Waterfall mode via ChoiceGroup
  await editor.locator('.canvas-scroll').focus();
  await expect(editor.getByRole('button', { name: '增益层', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await editor.getByRole('button', { name: '竖排', exact: true }).click();
  await expect(inspector).toHaveClass(/dock-floating/);
  await expect(editor.locator('.v-actor-l1')).toHaveCount(2);
  await expect(editor.locator('.v-sub-head')).toHaveCount(6);
  // Vertical mode renders Monster as a vertical column next to ruler (NOT a top bar), and vertical playhead aligns strictly
  await page.keyboard.press('F6');
  const vMonsterCol = editor.locator('.v-monster-col');
  await expect(vMonsterCol).toBeVisible();
  const vMonsterBox = await vMonsterCol.boundingBox();
  const vActorHeadBox = await editor.locator('.actor-col-head').first().boundingBox();
  expect(vMonsterBox).not.toBeNull();
  expect(vActorHeadBox).not.toBeNull();
  expect(Math.abs(vMonsterBox!.y - vActorHeadBox!.y)).toBeLessThanOrEqual(2);
  expect(vActorHeadBox!.x).toBeGreaterThanOrEqual(vMonsterBox!.x + vMonsterBox!.width - 1);
  const vRulerLineBox = await editor.locator('.v-playhead').boundingBox();
  const vGlobalLineBox = await editor.locator('.v-global-playhead').boundingBox();
  expect(vRulerLineBox).not.toBeNull();
  expect(vGlobalLineBox).not.toBeNull();
  expect(Math.abs((vRulerLineBox!.y + vRulerLineBox!.height / 2) - (vGlobalLineBox!.y + vGlobalLineBox!.height / 2))).toBeLessThanOrEqual(0.5);
  await page.keyboard.press('F6');
  await editor.getByRole('button', { name: '横排', exact: true }).click();
  await expect(inspector).toHaveClass(/dock-floating/);
  await page.keyboard.press('F3');

  // Layer lock blocks action insertion, deletion, and cascaded particle-pickup edits until unlocked
  await editor.getByRole('button', { name: '充能层', exact: true }).click();
  const cascadeSetup = await page.evaluate(async () => {
    // @ts-expect-error Vite browser source URL.
    const { useAxisWorkspaceStore } = await import('/src/stores/axis/axis-workspace.ts');
    // @ts-expect-error Vite browser source URL.
    const { useAxisEditorStore } = await import('/src/stores/axis/axis-editor.ts');
    const axis = useAxisWorkspaceStore();
    const ed = useAxisEditorStore();
    const src = axis.project.timeline.find((entry: { kind: string }) => entry.kind === 'damage')!;
    const depId = 'cascade-particle-test';
    axis.command((draft: Project) => {
      draft.timeline.push({
        id: depId,
        actor: src.actor,
        kind: 'state-change',
        definition: src.definition,
        timeMs: src.timeMs + 400,
        order: Math.max(...draft.timeline.map(r => r.order)) + 1,
        particleSource: src.id,
        sourceEventIds: [src.id],
      });
    });
    ed.setSelection([src.id]);
    axis.selectedId = src.id;
    return { srcId: src.id as string, depId };
  });
  await editor.getByRole('button', { name: '锁定充能层', exact: true }).first().click();
  await editor.locator('.canvas-scroll').focus();
  await page.keyboard.press('Delete');
  const afterLockedDelete = await page.evaluate(async () => {
    // @ts-expect-error Vite browser source URL.
    const { useAxisWorkspaceStore } = await import('/src/stores/axis/axis-workspace.ts');
    // @ts-expect-error Vite browser source URL.
    const { useAxisEditorStore } = await import('/src/stores/axis/axis-editor.ts');
    return {
      ids: useAxisWorkspaceStore().project.timeline.map((r: { id: string }) => r.id),
      hint: useAxisEditorStore().statusHint as string,
    };
  });
  expect(afterLockedDelete.ids).toContain(cascadeSetup.srcId);
  expect(afterLockedDelete.ids).toContain(cascadeSetup.depId);
  expect(afterLockedDelete.hint).toContain('充能层');
  // Unlock energy layer and delete source action -> both source and dependent particle pickup are removed
  await editor.getByRole('button', { name: '解锁充能层', exact: true }).first().click();
  await editor.locator('.canvas-scroll').focus();
  await page.keyboard.press('Delete');
  const afterUnlockedDelete = await page.evaluate(async () => {
    // @ts-expect-error Vite browser source URL.
    const { useAxisWorkspaceStore } = await import('/src/stores/axis/axis-workspace.ts');
    // @ts-expect-error Vite browser source URL.
    const { useAxisEditorStore } = await import('/src/stores/axis/axis-editor.ts');
    return {
      ids: useAxisWorkspaceStore().project.timeline.map((r: { id: string }) => r.id),
      hint: useAxisEditorStore().statusHint as string,
    };
  });
  expect(afterUnlockedDelete.ids).not.toContain(cascadeSetup.srcId);
  expect(afterUnlockedDelete.ids).not.toContain(cascadeSetup.depId);
  expect(afterUnlockedDelete.hint).toContain('已删除 2 条记录');
  // Undo twice (delete + setup) so subsequent assertions keep the original 4 action clips
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await editor.getByRole('button', { name: '充能层', exact: true }).click();

  const lockActionBtn = editor.getByRole('button', { name: '锁定动作层', exact: true }).first();
  await lockActionBtn.click();
  await editor.locator('.canvas-scroll').focus();
  await page.keyboard.press('e');
  await expect(editor.locator('.desk-record.clip-action')).toHaveCount(4);
  await editor.getByRole('button', { name: '解锁动作层', exact: true }).first().click();

  // Right-click ContextMenu on the last clip (clone at open tail) and on an empty lane & ruler
  const clips = editor.locator('.desk-record.clip-action');
  await clips.last().click();
  await clips.last().click({ button: 'right' });
  const clipMenu = page.getByRole('menu', { name: '记录快捷操作', exact: true });
  await expect(clipMenu).toBeVisible();
  await clipMenu.getByRole('menuitem', { name: '紧接末尾克隆', exact: true }).click();
  await expect(editor.locator('.desk-record.clip-action')).toHaveCount(5);

  await editor.locator('.h-lane.lane-action').first().click({ button: 'right', position: { x: 260, y: 18 } });
  const laneMenu = page.getByRole('menu', { name: '轨道快捷操作', exact: true });
  await expect(laneMenu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(laneMenu).toHaveCount(0);

  await editor.locator('.h-ruler-scale').click({ button: 'right', position: { x: 160, y: 16 } });
  const rulerMenu = page.getByRole('menu', { name: '时间标尺操作', exact: true });
  await expect(rulerMenu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(rulerMenu).toHaveCount(0);

  // Marquee multi-select prevents native text selection and keeps multi-selection intact during drag
  const userSelectMode = await editor.locator('.canvas-shell').evaluate(el => getComputedStyle(el).userSelect);
  expect(userSelectMode).toBe('none');
  const firstClipBox = await clips.first().boundingBox();
  const secondClipBox = await clips.nth(1).boundingBox();
  expect(firstClipBox).not.toBeNull();
  expect(secondClipBox).not.toBeNull();
  await page.mouse.move(firstClipBox!.x - 4, firstClipBox!.y - 2);
  await page.mouse.down();
  await page.mouse.move(secondClipBox!.x + secondClipBox!.width + 8, secondClipBox!.y + secondClipBox!.height + 4, { steps: 6 });
  await page.mouse.up();
  const selectedText = await page.evaluate(() => window.getSelection()?.toString() ?? '');
  expect(selectedText).toBe('');
  await expect(inspector).toContainText('已选 2 项');

  // Dragging one selected clip moves the multi-selection without collapsing selection
  const dragStartBox = await clips.first().boundingBox();
  expect(dragStartBox).not.toBeNull();
  await page.mouse.move(dragStartBox!.x + dragStartBox!.width / 2, dragStartBox!.y + dragStartBox!.height / 2);
  await page.mouse.down();
  await page.mouse.move(dragStartBox!.x + dragStartBox!.width / 2 + 40, dragStartBox!.y + dragStartBox!.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect(inspector).toContainText('已选 2 项');

  // Ruler scrub moves playhead smoothly without self-sticking and snaps to nearby clip edge
  const rulerBox = await editor.locator('.h-ruler-scale').boundingBox();
  expect(rulerBox).not.toBeNull();
  await page.mouse.move(rulerBox!.x + 120, rulerBox!.y + rulerBox!.height / 2);
  await page.mouse.down();
  await page.mouse.move(rulerBox!.x + 125, rulerBox!.y + rulerBox!.height / 2, { steps: 2 });
  const cursorAfterNudge = await page.evaluate(async () => {
    // @ts-expect-error Vite browser source URL.
    const { useAxisEditorStore } = await import('/src/stores/axis/axis-editor.ts');
    return useAxisEditorStore().cursorMs as number;
  });
  await page.mouse.move(rulerBox!.x + 150, rulerBox!.y + rulerBox!.height / 2, { steps: 4 });
  const cursorAfterScrub = await page.evaluate(async () => {
    // @ts-expect-error Vite browser source URL.
    const { useAxisEditorStore } = await import('/src/stores/axis/axis-editor.ts');
    return useAxisEditorStore().cursorMs as number;
  });
  await page.mouse.up();
  expect(cursorAfterScrub).toBeGreaterThan(cursorAfterNudge + 150);

  // Dragging the black playhead directly from empty lane space snaps onto a nearby action's start/end edge with no ruler arrow
  const snapTarget = await page.evaluate(async () => {
    // @ts-expect-error Vite browser source URL.
    const { useAxisWorkspaceStore } = await import('/src/stores/axis/axis-workspace.ts');
    // @ts-expect-error Vite browser source URL.
    const { useAxisEditorStore } = await import('/src/stores/axis/axis-editor.ts');
    const axis = useAxisWorkspaceStore();
    const ed = useAxisEditorStore();
    const targetRec = axis.project.timeline.find((r: { kind: string; timeMs: number }) => r.kind === 'action' && r.timeMs > 0)!;
    ed.setCursor(targetRec.timeMs + 1200);
    return { targetMs: targetRec.timeMs as number };
  });
  const laneBox = await editor.locator('.h-lane.lane-damage').first().boundingBox();
  const playheadBox = await editor.locator('.global-playhead').boundingBox();
  expect(laneBox).not.toBeNull();
  expect(playheadBox).not.toBeNull();
  const targetClientX = laneBox!.x + 14 + Math.round((snapTarget.targetMs * 72) / 1000) + 4;
  await page.mouse.move(playheadBox!.x + playheadBox!.width / 2, laneBox!.y + laneBox!.height / 2);
  await page.mouse.down();
  await page.mouse.move(targetClientX, laneBox!.y + laneBox!.height / 2, { steps: 6 });
  const rulerSnapArrow = await editor.locator('.h-ruler-snap.is-semantic').first().evaluate(el => getComputedStyle(el, '::after').content);
  expect(rulerSnapArrow).toBe('none');
  await page.mouse.up();
  const snappedPlayheadMs = await page.evaluate(async () => {
    // @ts-expect-error Vite browser source URL.
    const { useAxisEditorStore } = await import('/src/stores/axis/axis-editor.ts');
    return useAxisEditorStore().cursorMs as number;
  });
  expect(snappedPlayheadMs).toBe(snapTarget.targetMs);

  // Multi-select + clone (Ctrl+D)
  await page.keyboard.press('Control+d');
  await expect(editor.locator('.desk-record.clip-action')).toHaveCount(7);

  // Open timeline settings dialog -> switch to shortcuts tab, verify live debugger & link to Settings
  await editor.getByRole('button', { name: '时间轴设置', exact: true }).click();
  const shortcutsDialog = page.getByRole('dialog', { name: '时间轴设置', exact: true });
  await expect(shortcutsDialog).toBeVisible();
  await shortcutsDialog.getByRole('button', { name: '快捷键', exact: true }).click();
  await expect(shortcutsDialog).not.toContainText('切换磁吸对齐');
  await shortcutsDialog.getByRole('button', { name: '开始按键监听', exact: true }).click();
  await page.keyboard.press('e');
  await expect(shortcutsDialog).toContainText('命中命令：元素战技');
  await shortcutsDialog.getByRole('button', { name: '前往设置页', exact: true }).click();
  await expect(shortcutsDialog).toHaveCount(0);
  await expect(page.locator('#timeline-shortcut-settings')).toBeVisible();
  await page.getByTestId('workspace-nav-timeline').click();
  await expect(editor).toBeVisible();

  // Loading a saved team preserves linkedTeamId so saving locally updates the original team (no duplicate created)
  const seededTeamCount = await page.evaluate(async ({ kaeyaBuild, jeanBuild }) => {
    // @ts-expect-error Vite browser source URL.
    const { useSavedTeamsStore } = await import('/src/stores/library/saved-teams.ts');
    // @ts-expect-error Vite browser source URL.
    const { useAccountStore } = await import('/src/stores/account/account.ts');
    // @ts-expect-error Vite browser source URL.
    const { createEmptyProject } = await import('/src/domain/workbench/project-mutations.ts');
    // @ts-expect-error Vite browser source URL.
    const { addActorFromBuild, defaultEnemy } = await import('/src/domain/workbench/project-mutations.ts');
    const saved = useSavedTeamsStore();
    const account = useAccountStore().account;
    const teamProject = createEmptyProject();
    teamProject.enemy = defaultEnemy();
    const a1 = addActorFromBuild(teamProject, kaeyaBuild, '凯亚');
    const a2 = addActorFromBuild(teamProject, jeanBuild, '琴');
    saved.save('风冰原队', teamProject, undefined, [{ actorId: a1 }, { actorId: a2 }, null, null], account.id);
    return saved.teamsForAccount(account.id).length;
  }, { kaeyaBuild, jeanBuild });

  await timeline.getByRole('button', { name: '从队伍载入', exact: true }).click();
  const teamPickerDialog = page.getByRole('dialog', { name: '从队伍载入', exact: true });
  await expect(teamPickerDialog).toBeVisible();
  await teamPickerDialog.getByRole('button', { name: '选择队伍 风冰原队', exact: true }).click();
  const replaceConfirmDialog = page.getByRole('dialog', { name: '替换当前时间轴队伍', exact: true });
  await expect(replaceConfirmDialog).toBeVisible();
  await replaceConfirmDialog.getByRole('button', { name: '载入并新建独立轴', exact: true }).click();
  await expect(teamPickerDialog).toHaveCount(0);

  await timeline.getByRole('button', { name: '更多', exact: true }).click();
  await page.getByRole('menu', { name: '更多轴项目操作', exact: true }).getByRole('menuitem', { name: '调整当前队伍', exact: true }).click();
  const linkedTeamDialog = page.getByRole('dialog', { name: '调整当前队伍', exact: true });
  await expect(linkedTeamDialog).toBeVisible();
  const teamNameInput = linkedTeamDialog.getByLabel('队伍名称', { exact: true });
  await expect(teamNameInput).toHaveValue('风冰原队');
  await expect(linkedTeamDialog.getByRole('button', { name: '保存到本地', exact: true })).toBeDisabled();
  await teamNameInput.fill('风冰改名队');
  await linkedTeamDialog.getByRole('button', { name: '保存到本地', exact: true }).click();
  await expect(linkedTeamDialog).toHaveCount(0);

  const afterSaveTeams = await page.evaluate(async () => {
    // @ts-expect-error Vite browser source URL.
    const { useSavedTeamsStore } = await import('/src/stores/library/saved-teams.ts');
    // @ts-expect-error Vite browser source URL.
    const { useAccountStore } = await import('/src/stores/account/account.ts');
    return useSavedTeamsStore().teamsForAccount(useAccountStore().account.id).map((team: { name: string }) => team.name);
  });
  expect(afterSaveTeams).toHaveLength(seededTeamCount);
  expect(afterSaveTeams).toContain('风冰改名队');

  // Verify 390x844 zero horizontal overflow & readable text (12px compact timeline / 14px elsewhere) & valid control heights
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  const tooSmall = await page.locator('.workspace-design').evaluate(root => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const failures: string[] = [];
    let text: Node | null;
    while ((text = walker.nextNode())) {
      const parent = text.parentElement;
      if (!parent || !text.textContent?.trim() || parent.closest('[data-ui-badge],script,style,option')) continue;
      const style = getComputedStyle(parent);
      const range = document.createRange();
      range.selectNodeContents(text);
      const box = range.getBoundingClientRect();
      const minFont = parent.closest('[data-compact-surface="timeline"]') ? 12 : 14;
      if (box.width && box.height && style.visibility === 'visible' && parseFloat(style.fontSize) < minFont) {
        failures.push(`${text.textContent.trim().slice(0, 30)}: ${style.fontSize}`);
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
});

test('team/target buff tracks (Noblesse 4pc + VV) project with conditional buff picker and inspector damage/buff diagnosis', async ({ page }) => {
  test.setTimeout(90000);
  const { createRuntimeCatalog } = await import('../../../tools/lib/catalog/runtime-catalog.mjs');
  const runtime = await createRuntimeCatalog();
  const noblesseSet = await runtime.get('sets', 'noblesseoblige');
  const vvSet = await runtime.get('sets', 'viridescentvenerer');

  const fourPieceArtifacts = (prefix: string, setId: string) =>
    (['flower', 'plume', 'sands', 'goblet'] as const).map(slot => ({
      id: `${prefix}-${setId}-${slot}`,
      setId,
      slot,
      rarity: 5 as const,
      level: 20,
      mainStat: slot === 'flower' ? 'hp' as const : slot === 'plume' ? 'attack' as const : 'attackPercent' as const,
      substats: [{ stat: 'critRate' as const, value: 0.066 }, { stat: 'critDamage' as const, value: 0.132 }],
      inventory: null,
      sourceRefs: [],
    }));

  const bennettBuild: Build = {
    ...await catalogSnapshotFields('bennett', 'favoniussword'),
    sets: [noblesseSet],
    artifacts: fourPieceArtifacts('bennett', 'noblesseoblige'),
    level: 90, ascension: 6, constellation: 0,
    talents: { normal: 9, skill: 9, burst: 9 },
    weaponLevel: 90, weaponAscension: 6, refinement: 1,
  };
  const kaeyaBuild: Build = {
    ...await catalogSnapshotFields('kaeya', 'favoniussword'),
    sets: [], artifacts: [], level: 90, ascension: 6, constellation: 0,
    talents: { normal: 9, skill: 9, burst: 9 },
    weaponLevel: 90, weaponAscension: 6, refinement: 1,
  };
  const kazuhaBuild: Build = {
    ...await catalogSnapshotFields('kaedeharakazuha', 'favoniussword'),
    sets: [vvSet],
    artifacts: fourPieceArtifacts('kazuha', 'viridescentvenerer'),
    level: 90, ascension: 6, constellation: 2,
    talents: { normal: 9, skill: 9, burst: 9 },
    weaponLevel: 90, weaponAscension: 6, refinement: 1,
  };

  await page.goto('/');
  const { project, qId, kaeyaHitId } = await page.evaluate(async ({ bennettBuild, kaeyaBuild, kazuhaBuild }) => {
    // @ts-expect-error Vite browser source URL.
    const { createEmptyProject } = await import('/src/domain/workbench/project-mutations.ts');
    // @ts-expect-error Vite browser source URL.
    const { newAxisTiming } = await import('/src/domain/timeline/index.ts');
    // @ts-expect-error Vite browser source URL.
    const { addActorFromBuild, addSkillAction, addSkillHit } = await import('/src/domain/workbench/project-mutations.ts');
    const project: Project = createEmptyProject(undefined, newAxisTiming());
    const bennettId = addActorFromBuild(project, bennettBuild, '班尼特');
    const kaeyaId = addActorFromBuild(project, kaeyaBuild, '凯亚');
    addActorFromBuild(project, kazuhaBuild, '万叶');
    const qId = addSkillAction(project, bennettId, 'bennett.burst', 0);
    const kaeyaHitId = addSkillHit(project, kaeyaId, 'kaeya.skill', 0, 1500);
    return { project, qId, kaeyaHitId };
  }, { bennettBuild, kaeyaBuild, kazuhaBuild });
  spawnActionChildren(project, [qId], { timing: project.timing, spawnBuffs: true });
  const doc = await page.evaluate(async (p: Project) => {
    // @ts-expect-error Vite browser source URL.
    const { packDocument } = await import('/src/domain/shared/content-document.ts');
    return packDocument('axis', p);
  }, project);

  await page.getByTestId('workspace-nav-timeline').click();
  await page.getByLabel('导入轴项目文件', { exact: true }).setInputFiles({
    name: 'p3-b3-test.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(doc)),
  });

  const editor = page.getByRole('region', { name: '剪辑式时间轴编辑', exact: true });
  const inspector = page.getByRole('complementary', { name: '所选记录详情', exact: true });
  await expect(editor).toBeVisible();

  // Buffs layer is enabled by default alongside action & damage; verify accurate scope prefixes on Bennett's track only:
  // Noblesse 4pc -> 全队 (team / anemo), Bennett Q field -> 前台 (on-field / geo), zero duplicates on teammates
  await expect(editor.getByRole('button', { name: '增益层', exact: true })).toHaveAttribute('aria-pressed', 'true');
  const teamBars = editor.locator('.buff-bar[data-buff-scope="team"]');
  const onFieldBars = editor.locator('.buff-bar[data-buff-scope="on-field"]');
  await expect(teamBars.first()).toBeVisible();
  await expect(onFieldBars.first()).toBeVisible();
  expect(await editor.locator('.h-actor-block').nth(0).locator('.buff-bar[data-buff-scope="team"]').count()).toBe(1);
  expect(await editor.locator('.h-actor-block').nth(0).locator('.buff-bar[data-buff-scope="on-field"]').count()).toBe(1);
  await expect(teamBars.first().locator('.scope-tag.scope-tone-anemo')).toHaveText('全队');
  await expect(onFieldBars.first().locator('.scope-tag.scope-tone-geo')).toHaveText('前台');
  expect(await editor.locator('.h-actor-block').nth(1).locator('.buff-bar').count()).toBe(0);
  expect(await editor.locator('.h-actor-block').nth(2).locator('.buff-bar').count()).toBe(0);

  // Verify Monster & Aura horizontal headers unify with Actor L1+L2 structure and 46px height (zero gray strip)
  await editor.getByRole('button', { name: '附着层', exact: true }).click();
  await editor.getByRole('button', { name: '怪物层', exact: true }).click();
  const auraHeights = await editor.locator('.aura-row').evaluate(row => ({
    head: Math.round(row.querySelector('.aura-head')!.getBoundingClientRect().height),
    lane: Math.round(row.querySelector('.aura-lane')!.getBoundingClientRect().height),
    laneBorderTop: getComputedStyle(row.querySelector('.aura-lane')!).borderTopWidth,
    hasL1: Boolean(row.querySelector('.h-row-l1.aura-l1')),
    hasL2: Boolean(row.querySelector('.h-row-l2.aura-l2')),
  }));
  expect(auraHeights.head).toBe(46);
  expect(auraHeights.lane).toBe(46);
  expect(auraHeights.laneBorderTop).toBe('0px');
  expect(auraHeights.hasL1).toBe(true);
  expect(auraHeights.hasL2).toBe(true);
  await expect(editor.locator('.monster-row .h-row-l1.monster-l1')).toBeVisible();
  await expect(editor.locator('.monster-row .h-row-l2.monster-l2')).toBeVisible();
  await expect(editor.locator('.monster-row .monster-res-bar.base')).toBeVisible();
  await expect(editor.locator('.monster-row .monster-res-bar.base')).toContainText('常驻');
  await expect(editor.getByRole('button', { name: '全局增益层', exact: true })).toHaveCount(0);
  await expect(editor.locator('.global-buff-row .h-row-l1.global-buff-l1')).toBeVisible();
  await expect(editor.locator('.global-buff-row .h-row-l2.global-buff-l2')).toBeVisible();
  // Verify time grid overlay is NOT obscured by Monster or Global Buff row z-index
  const gridZCheck = await editor.evaluate(root => {
    const gridZ = Number(getComputedStyle(root.querySelector('.h-grid-overlay')!).zIndex || 0);
    const monsterZ = getComputedStyle(root.querySelector('.monster-row')!).zIndex;
    const globalZ = getComputedStyle(root.querySelector('.global-buff-row')!).zIndex;
    return { gridZ, monsterZ, globalZ };
  });
  expect(gridZCheck.gridZ).toBeGreaterThanOrEqual(1);
  expect(gridZCheck.monsterZ).toBe('auto');
  expect(gridZCheck.globalZ).toBe('auto');
  // Toggling Buffs layer (F3) also toggles Global Buffs track together
  await editor.getByRole('button', { name: '增益层', exact: true }).click();
  await expect(editor.locator('.global-buff-row')).toHaveCount(0);
  await editor.getByRole('button', { name: '增益层', exact: true }).click();
  await expect(editor.locator('.global-buff-row')).toBeVisible();
  const permBtn = editor.getByRole('button', { name: '显示常驻增益', exact: true });
  await expect(permBtn).toHaveAttribute('aria-pressed', 'false');
  await expect(editor.locator('.buff-bar[data-buff-permanent="true"]')).toHaveCount(0);
  await editor.locator('.canvas-scroll').focus();
  await page.keyboard.press('b');
  await expect(permBtn).toHaveAttribute('aria-pressed', 'true');
  expect(await editor.locator('.buff-bar[data-buff-permanent="true"]').count()).toBeGreaterThan(0);
  await page.keyboard.press('b');
  await expect(permBtn).toHaveAttribute('aria-pressed', 'false');
  await expect(editor.locator('.buff-bar[data-buff-permanent="true"]')).toHaveCount(0);
  await editor.getByRole('button', { name: '附着层', exact: true }).click();
  await editor.getByRole('button', { name: '怪物层', exact: true }).click();

  // Verify 3-row action lane (102px) and standard 46px damage/buff lanes, matching lane backgrounds, no dmg-stem, and uniform 1px left borders
  const subHeights = await editor.locator('.h-actor-block').nth(1).locator('.h-actor-lanes .h-lane').evaluateAll(rows =>
    rows.map(row => Math.round(row.getBoundingClientRect().height)),
  );
  expect(subHeights.length).toBeGreaterThanOrEqual(3);
  expect(subHeights[0]).toBe(102);
  expect(subHeights[1]).toBe(46);
  expect(subHeights[2]).toBe(46);
  const hLaneBgs = await editor.evaluate(root => ({
    action: getComputedStyle(root.querySelectorAll('.h-actor-block')[1]!.querySelector('.lane-action')!).backgroundColor,
    damage: getComputedStyle(root.querySelectorAll('.h-actor-block')[1]!.querySelector('.lane-damage')!).backgroundColor,
    buffs: getComputedStyle(root.querySelectorAll('.h-actor-block')[1]!.querySelector('.lane-buffs')!).backgroundColor,
    globalBuffs: getComputedStyle(root.querySelector('.global-buff-lane')!).backgroundColor,
  }));
  expect(hLaneBgs.buffs).toBe(hLaneBgs.action);
  expect(hLaneBgs.damage).toBe(hLaneBgs.action);
  expect(hLaneBgs.globalBuffs).toBe(hLaneBgs.action);
  await expect(editor.locator('.dmg-stem')).toHaveCount(0);
  const leftBorders = await editor.evaluate(root => ({
    action: getComputedStyle(root.querySelector('.clip-windup')!).borderLeftWidth,
    buff: getComputedStyle(root.querySelector('.buff-bar')!).borderLeftWidth,
  }));
  expect(leftBorders.action).toBe('1px');
  expect(leftBorders.buff).toBe('1px');

  // Verify action clip displays 2-char short label (爆发) on row 2 (Q row) with 26px height and fading cooldown band
  const firstAction = editor.locator('.clip-action').first();
  await expect(firstAction.locator('.clip-title')).toHaveText('爆发');
  await expect(firstAction).toHaveAttribute('data-action-row', '2');
  const actionBoxH = Math.round((await firstAction.boundingBox())!.height);
  const buffBoxH = Math.round((await teamBars.first().boundingBox())!.height);
  expect(actionBoxH).toBe(26);
  expect(buffBoxH).toBe(30);
  await expect(editor.locator('.clip-cd-band.has-ready[data-action-row="2"]').first()).toBeVisible();

  // Verify focused highlight moves strictly to the focused actor + track (sharp square edges), and collapsing keeps the focused track
  await expect(editor.locator('.h-lane.focused')).toHaveCount(1);
  await editor.locator('.h-actor-block').nth(1).locator('.head-damage').click();
  await expect(editor.locator('.h-lane.focused')).toHaveCount(1);
  await expect(editor.locator('.h-actor-block').nth(1).locator('.lane-damage.focused')).toHaveCount(1);
  const focusedRadius = await editor.locator('.h-lane.focused').evaluate(el => getComputedStyle(el).borderRadius);
  expect(focusedRadius).toBe('0px');
  await editor.locator('.h-actor-block').nth(1).locator('.h-actor-l1').click();
  await expect(editor.locator('.h-actor-block').nth(1).locator('.h-sub-head')).toHaveCount(1);
  await expect(editor.locator('.h-actor-block').nth(1).locator('.head-damage')).toHaveCount(1);
  await editor.locator('.h-actor-block').nth(1).locator('.h-actor-l1').click();
  await editor.locator('.h-actor-block').nth(0).locator('.head-action').click();

  // Verify action clip right resize handle extends duration cleanly
  const actionWidthBefore = (await firstAction.locator('.clip-windup').boundingBox())!.width;
  const actionRightHandle = firstAction.locator('.resize-handle.right');
  const actionHandleBox = await actionRightHandle.boundingBox();
  expect(actionHandleBox).not.toBeNull();
  await page.mouse.move(actionHandleBox!.x + actionHandleBox!.width / 2, actionHandleBox!.y + actionHandleBox!.height / 2);
  await page.mouse.down();
  await page.mouse.move(actionHandleBox!.x + actionHandleBox!.width / 2 + 48, actionHandleBox!.y + actionHandleBox!.height / 2, { steps: 5 });
  await page.mouse.up();
  const actionWidthAfter = (await firstAction.locator('.clip-windup').boundingBox())!.width;
  expect(actionWidthAfter).toBeGreaterThan(actionWidthBefore + 20);

  // Verify vertical mode: uniform initial 96px column widths, wider buff bars with vertical text, textless vertical damage dots, and always-visible Level-2 labels
  await editor.getByRole('button', { name: '竖排', exact: true }).click();
  await expect(editor.locator('.v-actor-group').nth(0).locator('.buff-strip-v[data-buff-scope="team"]')).toHaveCount(1);
  await expect(editor.locator('.v-actor-group').nth(0).locator('.buff-strip-v[data-buff-scope="on-field"]')).toHaveCount(1);
  await expect(editor.locator('.v-actor-group').nth(1).locator('.buff-strip-v')).toHaveCount(0);
  const kaeyaColWidths = await editor.locator('.v-actor-group').nth(1).locator('.v-sub-head').evaluateAll(cols =>
    cols.map(col => Math.round(col.getBoundingClientRect().width)),
  );
  expect(kaeyaColWidths).toEqual([126, 96, 96]);
  const vLaneBgs = await editor.evaluate(root => ({
    action: getComputedStyle(root.querySelectorAll('.v-actor-group')[1]!.querySelector('.vlane-action')!).backgroundColor,
    buffs: getComputedStyle(root.querySelectorAll('.v-actor-group')[1]!.querySelector('.vlane-buffs')!).backgroundColor,
    globalBuffs: getComputedStyle(root.querySelector('.v-global-buff-col .v-top-body')!).backgroundColor,
  }));
  expect(vLaneBgs.buffs).toBe(vLaneBgs.action);
  expect(vLaneBgs.globalBuffs).toBe(vLaneBgs.action);
  const vBuffStrip = editor.locator('.v-actor-group').nth(0).locator('.buff-strip-v').first();
  expect((await vBuffStrip.boundingBox())!.width).toBeGreaterThanOrEqual(24);
  await expect(vBuffStrip.locator('.v-buff-label')).toBeVisible();
  const vDamageDot = editor.locator('.v-clip-dot').first();
  await expect(vDamageDot.locator('.dmg-diamond')).toBeVisible();
  await expect(vDamageDot.locator('.v-dmg-text')).toHaveCount(0);
  const firstVerticalL2 = editor.locator('.v-actor-group').first().locator('.v-actor-l2-row');
  await expect(firstVerticalL2).toContainText('动作');
  await expect(firstVerticalL2).toContainText('伤害');
  await expect(firstVerticalL2).toContainText('增益');
  await expect(editor.getByRole('button', { name: '锁定增益层', exact: true }).first()).toBeVisible();
  await editor.getByRole('button', { name: '横排', exact: true }).click();

  // Verify Buff layer lock button toggles cleanly in horizontal mode
  const lockBuffBtn = editor.getByRole('button', { name: '锁定增益层', exact: true }).first();
  await expect(lockBuffBtn).toBeVisible();
  await lockBuffBtn.click();
  await expect(editor.getByRole('button', { name: '解锁增益层', exact: true }).first()).toBeVisible();
  await editor.getByRole('button', { name: '解锁增益层', exact: true }).first().click();
  await expect(editor.getByRole('button', { name: '锁定增益层', exact: true }).first()).toBeVisible();

  // Open unified Damage Picker -> verify secondary filter dialog (筛选伤害) works with actor/type/origin/element filters
  await selectInputMode(editor, 'damage');
  await editor.getByRole('button', { name: '更多伤害', exact: true }).click();
  const damageDialog = page.getByRole('dialog', { name: '选择伤害', exact: true });
  await expect(damageDialog).toBeVisible();
  await damageDialog.getByRole('button', { name: '筛选', exact: true }).click();
  const damageFilterDialog = page.getByRole('dialog', { name: '筛选伤害', exact: true });
  await expect(damageFilterDialog).toBeVisible();
  await expect(damageFilterDialog.getByRole('heading', { name: '归属角色', exact: true })).toBeVisible();
  await expect(damageFilterDialog.getByRole('heading', { name: '伤害类型', exact: true })).toBeVisible();
  await damageFilterDialog.getByRole('button', { name: '完成', exact: true }).click();
  await expect(damageFilterDialog).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(damageDialog).toHaveCount(0);

  // Open unified Buff Picker -> filter by 已生效 and 常驻条件 via secondary filter dialog (筛选增益)
  await selectInputMode(editor, 'buffs');
  await editor.getByRole('button', { name: '更多增益', exact: true }).click();
  const buffDialog = page.getByRole('dialog', { name: '选择增益', exact: true });
  await expect(buffDialog).toBeVisible();
  await buffDialog.getByRole('button', { name: '筛选', exact: true }).click();
  const buffFilterDialog = page.getByRole('dialog', { name: '筛选增益', exact: true });
  await expect(buffFilterDialog).toBeVisible();
  await expect(buffFilterDialog.getByRole('button', { name: '怪物', exact: true })).toBeVisible();
  await expect(buffFilterDialog.getByRole('button', { name: '目标', exact: true })).toHaveCount(0);
  await expect(buffFilterDialog.getByRole('button', { name: '指定队员', exact: true })).toHaveCount(0);
  await buffFilterDialog.getByRole('button', { name: '已生效', exact: true }).click();
  await buffFilterDialog.getByRole('button', { name: '完成', exact: true }).click();
  await expect(buffFilterDialog).toHaveCount(0);
  expect(await buffDialog.locator('.buff-card').count()).toBeGreaterThan(0);
  await expect(buffDialog.locator('.buff-card.chosen .buff-active-check').first()).toBeVisible();
  const cardLayout = await buffDialog.locator('.buff-card.chosen').first().evaluate(node => {
    const details = node.querySelector('.details')!.getBoundingClientRect();
    const note = node.querySelector('.note')!.getBoundingClientRect();
    const value = node.querySelector('.value')!.getBoundingClientRect();
    const scopeInTitleRow = Boolean(node.querySelector('.title-row .badges .scope-tag'));
    const originInMetaRow = Boolean(node.querySelector('.meta-row .origin-tag'));
    const badges = node.querySelector('.title-row .badges')!.getBoundingClientRect();
    return {
      noteRightGap: Math.abs(details.right - note.right),
      valueRightGap: Math.abs(details.right - value.right),
      badgesRightGap: Math.abs(details.right - badges.right),
      scopeInTitleRow,
      originInMetaRow,
    };
  });
  expect(cardLayout.noteRightGap).toBeLessThanOrEqual(2);
  expect(cardLayout.valueRightGap).toBeLessThanOrEqual(2);
  expect(cardLayout.badgesRightGap).toBeLessThanOrEqual(2);
  expect(cardLayout.scopeInTitleRow).toBe(true);
  expect(cardLayout.originInMetaRow).toBe(true);
  await buffDialog.getByRole('button', { name: /^筛选/ }).click();
  await expect(buffFilterDialog).toBeVisible();
  await buffFilterDialog.getByRole('button', { name: '重置筛选', exact: true }).click();
  await buffFilterDialog.getByRole('button', { name: '常驻条件', exact: true }).click();
  await buffFilterDialog.getByRole('button', { name: '完成', exact: true }).click();
  const condCards = buffDialog.locator('.buff-card');
  expect(await condCards.count()).toBeGreaterThan(0);
  await expect(condCards.first()).not.toContainText('·');
  await expect(condCards.first()).not.toContainText('builtin');
  await expect(condCards.first()).not.toContainText('常驻条件');
  await condCards.first().click();
  await expect(buffDialog).toHaveCount(0);

  // Click Bennett Q on-field bar -> Inspector shows recipient selector & split button; splitting moves tail onto recipient lane
  await onFieldBars.first().click();
  await expect(inspector.getByLabel('前台受益队员', { exact: true })).toBeVisible();
  await expect(inspector.getByRole('button', { name: '拆段', exact: true })).toBeVisible();
  await inspector.getByRole('button', { name: '拆段', exact: true }).click();
  await expect(editor.locator('.h-actor-block').nth(1).locator('.buff-bar[data-buff-scope="on-field"]')).toHaveCount(1);

  // Click a team buff bar -> Buff Inspector reuses CalculatorChoiceCard + shows source, beneficiary, interval & disable/enable toggle
  await teamBars.first().click();
  await expect(inspector.locator('.buff-card-shell .choice-card')).toBeVisible();
  await expect(inspector.locator('.inspector-head .head-title')).toHaveCount(0);
  await expect(inspector.locator('.inspector-head')).not.toContainText('生效中');
  await expect(inspector.locator('.inspector-head .head-del-btn kbd')).toHaveCount(0);
  await expect(inspector.locator('.inspector-head .ui-close')).toBeVisible();
  await expect(inspector.locator('.inspector-head')).not.toContainText('↗');
  await expect(inspector).toContainText('增益信息');
  await expect(inspector).toContainText('受益者');
  await expect(inspector).toContainText('覆盖区间');
  await expect(inspector.locator('.buff-info-card')).toBeVisible();
  const buffSectionTitles = await inspector.locator('.buff-inspector-stack > section.library-section .disclosure-heading h3').allInnerTexts();
  expect(buffSectionTitles).toEqual(['增益信息', '时间轴记录']);
  const buffTimeBoxes = await inspector.locator('.buff-time-grid input').evaluateAll(nodes =>
    nodes.map(node => Math.round(node.getBoundingClientRect().y)),
  );
  expect(buffTimeBoxes).toHaveLength(3);
  expect(Math.max(...buffTimeBoxes) - Math.min(...buffTimeBoxes)).toBeLessThanOrEqual(1);
  await expect(inspector.getByRole('button', { name: '禁用增益', exact: true })).toBeVisible();
  await inspector.getByRole('button', { name: '禁用增益', exact: true }).click();
  await expect(inspector.getByRole('button', { name: '启用增益', exact: true })).toBeVisible();
  await expect(editor.locator('.buff-bar.disabled').first()).toBeVisible();
  await inspector.getByRole('button', { name: '启用增益', exact: true }).click();
  await expect(inspector.getByRole('button', { name: '禁用增益', exact: true })).toBeVisible();

  // Verify time inputs align with active timeUnit (default: 秒 with step 0.01) and update dynamically on unit switch
  const buffStartInputS = inspector.getByLabel('增益开始时刻（秒）', { exact: true });
  const buffEndInputS = inspector.getByLabel('增益结束时刻（秒）', { exact: true });
  await expect(buffStartInputS).toHaveAttribute('step', '0.01');
  await expect(buffEndInputS).toHaveAttribute('step', '0.01');
  const endInputBefore = Number(await buffEndInputS.inputValue());
  const startInputBefore = Number(await buffStartInputS.inputValue());
  // Switch page time unit to 帧 and 毫秒 to verify inspector labels, step=1, and range text stay aligned
  await editor.getByRole('button', { name: '时间刻度与帧率设置', exact: true }).click();
  const unitGroup = editor.getByRole('group', { name: '时间刻度单位', exact: true });
  await unitGroup.getByRole('button', { name: '帧', exact: true }).click();
  await expect(inspector.getByLabel('增益开始时刻（帧）', { exact: true })).toHaveAttribute('step', '1');
  await expect(inspector.locator('.buff-info-card')).toContainText('f');
  await unitGroup.getByRole('button', { name: '毫秒', exact: true }).click();
  await expect(inspector.getByLabel('增益开始时刻（毫秒）', { exact: true })).toHaveAttribute('step', '1');
  await expect(inspector.locator('.buff-info-card')).toContainText('ms');
  await unitGroup.getByRole('button', { name: '秒', exact: true }).click();
  await editor.getByRole('button', { name: '时间刻度与帧率设置', exact: true }).click();

  // Verify free edge resizing on the buff bar updates its endMs without artificial cap
  // Collapse the floating inspector so the right edge of the 12s buff bar is unobstructed while dragging
  await inspector.getByRole('button', { name: '收起详情面板', exact: true }).click();
  const rightHandle = teamBars.first().locator('.buff-resize-handle.right');
  await rightHandle.scrollIntoViewIfNeeded();
  const handleBox = await rightHandle.boundingBox();
  expect(handleBox).not.toBeNull();
  await page.mouse.move(handleBox!.x + handleBox!.width / 2, handleBox!.y + handleBox!.height / 2);
  await page.mouse.down();
  await page.mouse.move(handleBox!.x + handleBox!.width / 2 + 96, handleBox!.y + handleBox!.height / 2, { steps: 6 });
  await page.mouse.up();

  // Verify free dragging on the buff bar shifts its startMs
  await editor.locator('.canvas-scroll').evaluate(el => { el.scrollLeft = 0; });
  const barBox = await teamBars.first().boundingBox();
  expect(barBox).not.toBeNull();
  const dragStartX = barBox!.x + Math.min(80, barBox!.width / 2);
  const dragStartY = barBox!.y + barBox!.height / 2;
  await page.mouse.move(dragStartX, dragStartY);
  await page.mouse.down();
  await page.mouse.move(dragStartX + 60, dragStartY, { steps: 6 });
  await page.mouse.up();

  // Expand the floating inspector and verify both startMs and endMs increased
  await inspector.getByRole('button', { name: '展开详情面板', exact: true }).click();
  const startInputAfter = Number(await inspector.getByLabel('增益开始时刻（秒）', { exact: true }).inputValue());
  const endInputAfter = Number(await inspector.getByLabel('增益结束时刻（秒）', { exact: true }).inputValue());
  expect(startInputAfter).toBeGreaterThan(startInputBefore);
  expect(endInputAfter).toBeGreaterThan(endInputBefore + (startInputAfter - startInputBefore));

  // Regression: after selecting a Buff bar, switching to action mode and keyboard-entering an action ('e')
  // MUST immediately clear Buff selection and switch Inspector to the newly created action!
  await selectInputMode(editor, 'action');
  await teamBars.first().click();
  await expect(inspector).toContainText('增益信息');
  const actionCountBeforeKey = await editor.locator('.desk-record.clip-action').count();
  await editor.locator('.canvas-scroll').focus();
  // Bennett has multi-variant E (E1/E2/E3): first 'e' opens variant popover, second 'e' commits E1.
  await page.keyboard.press('e');
  await page.keyboard.press('e');
  await expect(editor.locator('.desk-record.clip-action')).toHaveCount(actionCountBeforeKey + 1);
  await expect(inspector).not.toContainText('增益信息');
  await expect(inspector.locator('.inspector-head .subtle-tag').first()).toHaveText('动作');
  await expect(inspector.locator('.inspector-head .head-title')).toHaveCount(0);
  await expect(inspector.locator('.record-body-title')).toBeVisible();
  await expect(inspector.locator('.record-summary-card')).toBeVisible();
  await expect(inspector.locator('.action-group-panel')).toBeVisible();
  const actionSectionTitles = await inspector.locator('.record-inspector-stack > section.library-section .disclosure-heading h3').allInnerTexts();
  expect(actionSectionTitles).toEqual(['基础信息', '时间轴记录', '组合子项']);
  // Append-derived-hit picker stays collapsed by default and opens on demand from 子命中 header
  await expect(inspector.locator('.group-append-row')).toHaveCount(0);
  await inspector.getByRole('button', { name: '追加子命中', exact: true }).click();
  await expect(inspector.locator('.group-append-row')).toBeVisible();
  await inspector.getByRole('button', { name: '追加子命中', exact: true }).click();
  await expect(inspector.locator('.group-append-row')).toHaveCount(0);
  const actionParamBoxes = await inspector.locator('.record-primary-grid input').evaluateAll(nodes =>
    nodes.map(node => Math.round(node.getBoundingClientRect().y)),
  );
  expect(actionParamBoxes).toHaveLength(3);
  expect(Math.max(...actionParamBoxes) - Math.min(...actionParamBoxes)).toBeLessThanOrEqual(1);

  // Click Kaeya's damage dot -> Damage Inspector uses compact framed sections:
  // 基础信息 (no Team/Character cards, read-only damage card + in-inspector buff subpanel) / 时间轴记录 (#2) / 伤害结果 (#3) / 角色配置 / 怪物属性
  await editor.locator(`.desk-record[data-record-id="${kaeyaHitId}"]`).click();
  const damageSectionTitles = await inspector.locator('.timeline-damage-calculator .disclosure-heading h3').allInnerTexts();
  expect(damageSectionTitles).toEqual(['基础信息', '时间轴记录', '伤害结果', '角色配置', '怪物属性']);
  const basicsSection = inspector.locator('.calculator-basics');
  const dmgCard = basicsSection.locator('.damage-slot');
  const buffCard = basicsSection.locator('.buff-slot');
  await expect(basicsSection.locator('.calculator-team')).toHaveCount(0);
  await expect(basicsSection.locator('.slot-configuration')).toHaveCount(0);
  await expect(basicsSection.locator('button.damage-slot')).toHaveCount(0);
  await expect(dmgCard.locator('.choice-card.equipment-slot-card')).toBeVisible();
  await dmgCard.click();
  await expect(page.getByRole('dialog', { name: '选择伤害', exact: true })).toHaveCount(0);
  await expect(buffCard).toBeVisible();
  await expect(buffCard.locator('.buff-icon').first()).toBeVisible();
  const compactFontCheck = await inspector.locator('.timeline-damage-calculator').evaluate(el => ({
    headingPx: parseFloat(getComputedStyle(el.querySelector('.disclosure-heading h3')!).fontSize),
    totalPx: parseFloat(getComputedStyle(el.querySelector('.damage-totals output')!).fontSize),
    formulaCardPx: parseFloat(getComputedStyle(el.querySelector('.formula-cascade .card-value')!).fontSize),
  }));
  expect(compactFontCheck.headingPx).toBeLessThanOrEqual(14);
  expect(compactFontCheck.totalPx).toBeLessThanOrEqual(20);
  expect(compactFontCheck.formulaCardPx).toBeLessThanOrEqual(12);
  const dmgCardColors = await basicsSection.evaluate(el => {
    const dmg = el.querySelector('.damage-slot .choice-card.equipment-slot-card');
    const buff = el.querySelector('.buff-slot');
    return {
      dmgTop: dmg ? getComputedStyle(dmg).borderTopColor : '',
      buffTop: buff ? getComputedStyle(buff).borderTopColor : '',
    };
  });
  expect(dmgCardColors.dmgTop).toBe(dmgCardColors.buffTop);
  const portraitBox = await dmgCard.locator('.portrait').boundingBox();
  const iconBox = await dmgCard.locator('.portrait .game-icon').boundingBox();
  expect(portraitBox).not.toBeNull();
  expect(iconBox).not.toBeNull();
  expect(Math.abs((iconBox!.x + iconBox!.width / 2) - (portraitBox!.x + portraitBox!.width / 2))).toBeLessThanOrEqual(1.5);
  expect(Math.abs((iconBox!.y + iconBox!.height / 2) - (portraitBox!.y + portraitBox!.height / 2))).toBeLessThanOrEqual(1.5);
  await expect(inspector.locator('.inspector-head .head-del-btn kbd')).toHaveCount(0);
  await expect(inspector.locator('.inspector-head .ui-close')).toBeVisible();
  await expect(inspector.locator('.inspector-head')).not.toContainText('↗');
  // Collapse damage inspector: inline damage uses at most 1 decimal place and all header texts share the same font size
  await inspector.getByRole('button', { name: '收起详情面板', exact: true }).click();
  const inlineDmgText = (await inspector.locator('.head-dmg-inline').innerText()).trim();
  expect(inlineDmgText).toMatch(/^\d+(?:\.\d)?$/);
  const headFontSizes = await inspector.locator('.inspector-head').evaluate(el =>
    [...el.querySelectorAll('.status-badge, .head-dmg-inline, button.ui-action')]
      .filter(n => n.textContent?.trim())
      .map(n => getComputedStyle(n).fontSize),
  );
  expect(new Set(headFontSizes).size).toBe(1);
  await inspector.getByRole('button', { name: '展开详情面板', exact: true }).click();
  const dmgBox = await dmgCard.boundingBox();
  const buffBox = await buffCard.boundingBox();
  expect(dmgBox).not.toBeNull();
  expect(buffBox).not.toBeNull();
  expect(Math.abs(dmgBox!.y - buffBox!.y)).toBeLessThanOrEqual(4);
  expect(buffBox!.x).toBeGreaterThan(dmgBox!.x + dmgBox!.width - 2);
  await expect(inspector.locator('.damage-totals')).toBeVisible();
  await expect(inspector.locator('.damage-totals')).toContainText('暴击伤害');
  await expect(inspector.locator('.damage-totals')).toContainText('期望伤害');
  await expect(inspector.locator('.damage-totals')).not.toContainText('命中时刻');
  await expect(inspector.locator('.damage-totals .critical-total output')).toHaveText(/^\d+$/);
  await expect(inspector.locator('.damage-totals .expected-total output')).toHaveText(/^\d+\.\d$/);
  await expect(inspector.locator('.inspector-damage output')).not.toHaveText('待确认');
  await expect(inspector.locator('.timeline-record-section')).toBeVisible();
  await expect(inspector.locator('.timeline-record-section')).toContainText('时间轴记录');
  // Build & Enemy sections exist and default to collapsed
  const buildDisclosure = inspector.locator('.calculator-build .disclosure-heading button');
  const enemyDisclosure = inspector.locator('.monster .disclosure-heading button');
  await expect(buildDisclosure).toHaveAttribute('aria-expanded', 'false');
  await expect(enemyDisclosure).toHaveAttribute('aria-expanded', 'false');
  // Active buff card opens an embedded inset modal inside the floating inspector (not full-cover),
  // strictly showing active buffs, dismissible via Esc or clicking the dimmed backdrop edge
  await expect(buffCard.locator('[role="tooltip"]')).toHaveCount(0);
  await buffCard.click();
  const buffDetailDialog = inspector.getByRole('dialog', { name: '本击生效增益', exact: true });
  await expect(buffDetailDialog).toBeVisible();
  await expect(buffDetailDialog).toHaveAttribute('aria-modal', 'false');
  const inspectorBounds = await inspector.boundingBox();
  const subpanelBounds = await buffDetailDialog.boundingBox();
  expect(inspectorBounds).not.toBeNull();
  expect(subpanelBounds).not.toBeNull();
  expect(subpanelBounds!.x).toBeGreaterThan(inspectorBounds!.x + 8);
  expect(subpanelBounds!.y).toBeGreaterThan(inspectorBounds!.y + 8);
  expect(subpanelBounds!.width).toBeLessThan(inspectorBounds!.width - 16);
  expect(subpanelBounds!.x + subpanelBounds!.width).toBeLessThan(inspectorBounds!.x + inspectorBounds!.width - 8);
  expect(subpanelBounds!.y + subpanelBounds!.height).toBeLessThan(inspectorBounds!.y + inspectorBounds!.height - 8);
  await expect(buffDetailDialog.locator('.buff-entry').first()).toBeVisible();
  await expect(buffDetailDialog.locator('.buff-entry:not(.chosen)')).toHaveCount(0);
  await expect(buffDetailDialog.getByRole('button', { name: /已生效/ })).toHaveCount(0);
  await expect(buffDetailDialog.getByRole('button', { name: '应用增益', exact: true })).toHaveCount(0);
  // Press Escape -> closes embedded popup without closing floating inspector
  await page.keyboard.press('Escape');
  await expect(buffDetailDialog).toHaveCount(0);
  await expect(inspector).toBeVisible();
  // Re-open and click dimmed backdrop edge -> closes embedded popup without closing floating inspector
  await buffCard.click();
  await expect(buffDetailDialog).toBeVisible();
  await inspector.locator('.inspector-embedded-backdrop').click({ position: { x: 4, y: 4 } });
  await expect(buffDetailDialog).toHaveCount(0);
  await expect(inspector).toBeVisible();
  // Shared CalculatorHitConditions sits right below the damage card (inside 基础信息, above 伤害结果) and its reaction picker is selectable
  const hitConditions = inspector.locator('.timeline-hit-conditions');
  await expect(hitConditions.getByRole('group', { name: '本击设定', exact: true })).toBeVisible();
  const condBox = await hitConditions.boundingBox();
  const totalsBox = await inspector.locator('.damage-totals').boundingBox();
  expect(condBox).not.toBeNull();
  expect(totalsBox).not.toBeNull();
  expect(condBox!.y).toBeGreaterThanOrEqual(dmgBox!.y + dmgBox!.height - 2);
  expect(condBox!.y + condBox!.height).toBeLessThanOrEqual(totalsBox!.y + 2);
  const expectedBeforeMelt = Number((await inspector.locator('.damage-totals .expected-total output').innerText()).trim());
  const reactionSummary = hitConditions.locator('summary[aria-label="反应"]');
  await reactionSummary.click();
  const meltOption = hitConditions.getByRole('group', { name: '反应选项', exact: true }).getByRole('button', { name: '融化', exact: true });
  await expect(meltOption).toBeVisible();
  await meltOption.click();
  await expect(reactionSummary).toContainText('融化');
  await expect.poll(async () => Number((await inspector.locator('.damage-totals .expected-total output').innerText()).trim())).toBeGreaterThan(expectedBeforeMelt);
  await reactionSummary.click();
  await hitConditions.getByRole('group', { name: '反应选项', exact: true }).getByRole('button', { name: '无反应', exact: true }).click();
  await expect(reactionSummary).toContainText('无反应');
  // Damage primary row aligns time input, order input, and 暴击记录 ChoiceGroup; 命中敌人数 is absent
  await expect(inspector).not.toContainText('命中敌人数');
  await expect(inspector.getByLabel('命中时刻（秒）', { exact: true })).toHaveAttribute('step', '0.01');
  const dmgParamBoxes = await inspector.locator('.damage-primary-grid input, .damage-primary-grid .crit-record-group').evaluateAll(nodes =>
    nodes.map(node => Math.round(node.getBoundingClientRect().y)),
  );
  expect(dmgParamBoxes).toHaveLength(3);
  expect(Math.max(...dmgParamBoxes) - Math.min(...dmgParamBoxes)).toBeLessThanOrEqual(1);
  await expect(inspector.locator('.formula-cascade')).toBeVisible();
  // Formula equation root header uses uniform font size before and after "="
  const formulaHeaderSizes = await inspector.locator('.formula-cascade .cascade-layer.is-root .layer-title-group').evaluate(el => {
    const title = el.querySelector('.layer-title');
    const eq = el.querySelector('.layer-eq');
    const val = el.querySelector('.layer-value');
    return [title, eq, val].map(node => node ? getComputedStyle(node).fontSize : '');
  });
  expect(new Set(formulaHeaderSizes).size).toBe(1);
  await expect(inspector).toContainText('生效增益');
  await expect(inspector).not.toContainText('·');

  // Switch 暴击记录 (期望 | 暴击 | 未暴击) -> 暴击伤害值 stays invariant without flashing to non-crit damage,
  // and legacy diagnostic panels (推定假设 / 节点来源 / 重复增益列 / 显式效果适用声明 / 更多条件事实) are absent
  const critBeforeSwitch = (await inspector.locator('.damage-totals .critical-total output').innerText()).trim();
  const critGroup = inspector.getByRole('group', { name: '暴击记录', exact: true });
  await expect(critGroup.getByRole('button', { name: '期望', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await critGroup.getByRole('button', { name: '未暴击', exact: true }).click();
  await expect(inspector.locator('.damage-totals .critical-total output')).toHaveText(critBeforeSwitch);
  await expect(inspector.locator('.inspector-damage output')).not.toHaveText('待确认');
  await expect(inspector.locator('.formula-cascade [data-depth="0"] .card-inline-note')).toHaveCount(0);
  await expect(inspector.locator('.missing-panel')).toHaveCount(0);
  await expect(inspector).not.toContainText('推定假设');
  await expect(inspector).not.toContainText('节点来源');
  await expect(inspector).not.toContainText('未生效与缺条件增益');
  await expect(inspector).not.toContainText('显式效果适用声明');
  await expect(inspector).not.toContainText('更多条件事实');
  await critGroup.getByRole('button', { name: '暴击', exact: true }).click();
  await expect(inspector.locator('.damage-totals .critical-total output')).toHaveText(critBeforeSwitch);
  await expect(inspector.locator('.inspector-damage output')).not.toHaveText('待确认');
  await expect(inspector.locator('.formula-cascade [data-depth="0"] .card-inline-note')).toHaveCount(0);
  await inspector.locator('.formula-cascade [data-depth="0"] .formula-card', { hasText: '暴击区' }).click();
  await expect(inspector.locator('.formula-cascade [data-depth="1"] .layer-inline-note')).toHaveCount(0);
  await inspector.locator('.formula-cascade [data-depth="0"] .layer-collapse', { hasText: '收起拆解' }).click();
  await critGroup.getByRole('button', { name: '期望', exact: true }).click();
  await expect(inspector.locator('.damage-totals .critical-total output')).toHaveText(critBeforeSwitch);
  await expect(inspector.locator('.inspector-damage output')).not.toHaveText('待确认');

  // Verify 390x844 narrow viewport with Damage Inspector open: zero horizontal overflow, readable text, valid button heights
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  const tooSmall = await page.locator('.workspace-design').evaluate(root => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const failures: string[] = [];
    let text: Node | null;
    while ((text = walker.nextNode())) {
      const parent = text.parentElement;
      if (!parent || !text.textContent?.trim() || parent.closest('[data-ui-badge],script,style,option')) continue;
      const style = getComputedStyle(parent);
      const range = document.createRange();
      range.selectNodeContents(text);
      const box = range.getBoundingClientRect();
      const minFont = parent.closest('[data-compact-surface="timeline"]') ? 12 : 14;
      if (box.width && box.height && style.visibility === 'visible' && parseFloat(style.fontSize) < minFont) {
        failures.push(`${text.textContent.trim().slice(0, 30)}: ${style.fontSize}`);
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
});

test('Timeline shortcuts resist page scroll, sticky button focus, and repeated arrow key scrolling', async ({ page }) => {
  test.setTimeout(60000);
  const kaeyaBuild: Build = {
    ...await catalogSnapshotFields('kaeya', 'favoniussword'),
    sets: [], artifacts: [], level: 90, ascension: 6, constellation: 0,
    talents: { normal: 9, skill: 9, burst: 9 },
    weaponLevel: 90, weaponAscension: 6, refinement: 1,
  };
  const jeanBuild: Build = {
    ...await catalogSnapshotFields('jean', 'favoniussword'),
    sets: [], artifacts: [], level: 90, ascension: 6, constellation: 0,
    talents: { normal: 9, skill: 9, burst: 9 },
    weaponLevel: 90, weaponAscension: 6, refinement: 1,
  };

  await page.setViewportSize({ width: 1280, height: 680 });
  await page.goto('/');
  const doc = await page.evaluate(async ({ kaeyaBuild, jeanBuild }) => {
    // @ts-expect-error Vite browser source URL.
    const { createEmptyProject } = await import('/src/domain/workbench/project-mutations.ts');
    // @ts-expect-error Vite browser source URL.
    const { addActorFromBuild, defaultEnemy } = await import('/src/domain/workbench/project-mutations.ts');
    // @ts-expect-error Vite browser source URL.
    const { packDocument } = await import('/src/domain/shared/content-document.ts');
    const project: Project = createEmptyProject();
    project.enemy = defaultEnemy();
    addActorFromBuild(project, kaeyaBuild, '凯亚');
    addActorFromBuild(project, jeanBuild, '琴');
    return packDocument('axis', project);
  }, { kaeyaBuild, jeanBuild });

  await page.getByTestId('workspace-nav-timeline').click();
  await page.getByLabel('导入轴项目文件', { exact: true }).setInputFiles({
    name: 'shortcut-focus-test.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(doc)),
  });

  const editor = page.getByRole('region', { name: '剪辑式时间轴编辑', exact: true });
  await expect(editor).toBeVisible();

  // Force the document itself to be vertically scrollable so any leaked Space / Arrow default would visibly scroll the page.
  await page.evaluate(() => {
    document.body.style.paddingBottom = '600px';
    window.scrollTo(0, 0);
  });

  const playBtn = editor.locator('button.play-btn');
  await expect(playBtn.locator('kbd.axis-kbd')).toHaveCount(0);

  // Verify Row 2 right-side order (标记、常驻、全览(L)、快捷键) and Row 3 right-side order (横竖切换、放大缩小、开始暂停、秒数)
  const row2Tools = editor.locator('.deck-row-global .tools-group > *');
  await expect(row2Tools).toHaveCount(4);
  await expect(row2Tools.nth(0)).toContainText('标记');
  await expect(row2Tools.nth(1)).toContainText('常驻');
  await expect(row2Tools.nth(2)).toContainText('全览');
  await expect(row2Tools.nth(2).locator('kbd.axis-kbd')).toHaveText('L');
  await expect(row2Tools.nth(3)).toHaveAttribute('aria-label', '时间轴设置');

  const row3Right = editor.locator('.deck-row-meta .meta-right > *');
  await expect(row3Right).toHaveCount(4);
  await expect(row3Right.nth(0)).toHaveClass(/orient-choice/);
  await expect(row3Right.nth(1)).toHaveClass(/zoom-cluster/);
  await expect(row3Right.nth(2)).toHaveClass(/play-btn/);
  await expect(row3Right.nth(3)).toHaveClass(/timecode-anchor/);

  const readState = () => page.evaluate(async () => {
    // @ts-expect-error Vite browser source URL.
    const { useAxisEditorStore } = await import('/src/stores/axis/axis-editor.ts');
    const scroller = document.querySelector<HTMLElement>('.canvas-scroll');
    return {
      cursorMs: useAxisEditorStore().cursorMs as number,
      scrollY: window.scrollY,
      scrollLeft: scroller?.scrollLeft ?? 0,
      scrollTop: scroller?.scrollTop ?? 0,
      activeTag: document.activeElement?.tagName ?? '',
    };
  });

  // 1. Clicking workspace lane then pressing Space toggles playback instead of paging/scrolling the page.
  await editor.locator('.h-lane.lane-action').first().click({ position: { x: 80, y: 20 } });
  const beforePlay = await readState();
  await page.keyboard.press('Space');
  await expect(playBtn).toHaveAttribute('aria-pressed', 'true');
  // Holding Space (repeat) must neither flicker playback nor scroll the page.
  await page.evaluate(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', repeat: true, bubbles: true, cancelable: true }));
  });
  await page.waitForTimeout(120);
  const whilePlaying = await readState();
  expect(whilePlaying.cursorMs).toBeGreaterThan(beforePlay.cursorMs);
  expect(whilePlaying.scrollY).toBe(beforePlay.scrollY);
  await page.keyboard.press('Space');
  await expect(playBtn).toHaveAttribute('aria-pressed', 'false');

  // 2. Clicking toolbar buttons, clips, select, or slider must not trap focus and cause Space to re-click them.
  const skillBtn = editor.getByRole('button', { name: /战技/ }).first();
  await skillBtn.click();
  await expect(editor.locator('.desk-record.clip-action')).toHaveCount(1);
  expect((await readState()).activeTag).not.toBe('BUTTON');

  await page.keyboard.press('Space');
  await expect(playBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(editor.locator('.desk-record.clip-action')).toHaveCount(1);
  await page.keyboard.press('Space');
  await expect(playBtn).toHaveAttribute('aria-pressed', 'false');

  // Clicking a toggle button (常驻增益) then pressing Space plays instead of toggling it back.
  const permBtn = editor.getByRole('button', { name: '显示常驻增益', exact: true });
  await permBtn.click();
  await expect(permBtn).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Space');
  await expect(playBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(permBtn).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Space');
  await expect(playBtn).toHaveAttribute('aria-pressed', 'false');

  // Clicking an action clip button on the canvas then pressing Space starts playback without scrolling.
  await editor.locator('.desk-record.clip-action').first().click();
  expect((await readState()).activeTag).not.toBe('BUTTON');
  await page.keyboard.press('Space');
  await expect(playBtn).toHaveAttribute('aria-pressed', 'true');
  expect((await readState()).scrollY).toBe(0);
  await page.keyboard.press('Space');
  await expect(playBtn).toHaveAttribute('aria-pressed', 'false');

  // Changing input mode via custom dropdown releases focus so Space still starts playback instead of reopening the menu.
  await selectInputMode(editor, 'damage');
  expect((await readState()).activeTag).not.toBe('BUTTON');
  await page.keyboard.press('Space');
  await expect(playBtn).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Space');
  await expect(playBtn).toHaveAttribute('aria-pressed', 'false');

  // 3. Holding ArrowRight / ArrowLeft moves the playhead continuously instead of scrolling the viewport.
  await page.evaluate(async () => {
    // @ts-expect-error Vite browser source URL.
    const { useAxisEditorStore } = await import('/src/stores/axis/axis-editor.ts');
    const ed = useAxisEditorStore();
    ed.setScale(180);
    ed.setCursor(1000);
    const scroller = document.querySelector<HTMLElement>('.canvas-scroll');
    if (scroller) scroller.scrollLeft = 0;
  });
  await editor.locator('.canvas-scroll').focus();
  const beforeRightHold = await readState();
  const rightHoldPrevented = await page.evaluate(() => {
    const target = document.activeElement ?? window;
    const results: boolean[] = [];
    results.push(!target.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', repeat: false, bubbles: true, cancelable: true })));
    for (let i = 0; i < 5; i++) {
      results.push(!target.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', repeat: true, bubbles: true, cancelable: true })));
    }
    return results;
  });
  expect(rightHoldPrevented.every(Boolean)).toBe(true);
  const afterRightHold = await readState();
  // Default 60 FPS steps 17ms per event: 6 events = +102ms
  expect(afterRightHold.cursorMs).toBe(beforeRightHold.cursorMs + 102);
  expect(afterRightHold.scrollLeft).toBe(beforeRightHold.scrollLeft);
  expect(afterRightHold.scrollY).toBe(beforeRightHold.scrollY);

  const leftHoldPrevented = await page.evaluate(() => {
    const target = document.activeElement ?? window;
    const results: boolean[] = [];
    results.push(!target.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', code: 'ArrowLeft', repeat: false, bubbles: true, cancelable: true })));
    for (let i = 0; i < 4; i++) {
      results.push(!target.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', code: 'ArrowLeft', repeat: true, bubbles: true, cancelable: true })));
    }
    return results;
  });
  expect(leftHoldPrevented.every(Boolean)).toBe(true);
  const afterLeftHold = await readState();
  expect(afterLeftHold.cursorMs).toBe(afterRightHold.cursorMs - 85);
  expect(afterLeftHold.scrollLeft).toBe(beforeRightHold.scrollLeft);
  expect(afterLeftHold.scrollY).toBe(beforeRightHold.scrollY);

  // 4. Ruler hover ghost pill displays only the active unit (never mixes s and f).
  const rulerBox = await editor.locator('.h-ruler-scale').boundingBox();
  expect(rulerBox).not.toBeNull();
  await page.mouse.move(rulerBox!.x + 120, rulerBox!.y + rulerBox!.height / 2);
  const ghostPill = editor.locator('.ruler-ghost-pill');
  await expect(ghostPill).toBeVisible();
  const secGhost = (await ghostPill.innerText()).trim();
  expect(secGhost).toContain('s');
  expect(secGhost).not.toContain('f');
  expect(secGhost).not.toContain('/');

  const timecodeBtn = editor.getByRole('button', { name: '时间刻度与帧率设置', exact: true });
  await timecodeBtn.click();
  await editor.getByRole('button', { name: '帧', exact: true }).click();
  await timecodeBtn.click();
  await page.mouse.move(rulerBox!.x + 160, rulerBox!.y + rulerBox!.height / 2);
  const frameGhost = (await ghostPill.innerText()).trim();
  expect(frameGhost).toContain('f');
  expect(frameGhost).not.toContain('s');
  expect(frameGhost).not.toContain('/');

  // 5. Shortcut 'f' toggles floating inspector collapse, 'l' triggers 全览 (fitScale),
  //    and dragged floating inspector position is remembered across close & reopen.
  const inspector = page.getByRole('complementary', { name: '所选记录详情', exact: true });
  await editor.locator('.desk-record.clip-action').first().click();
  await expect(inspector).toBeVisible();
  await expect(inspector).not.toHaveClass(/collapsed/);
  await page.keyboard.press('f');
  await expect(inspector).toHaveClass(/collapsed/);
  await page.keyboard.press('f');
  await expect(inspector).not.toHaveClass(/collapsed/);

  const scaleBeforeFit = await page.evaluate(async () => {
    // @ts-expect-error Vite browser source URL.
    const { useAxisEditorStore } = await import('/src/stores/axis/axis-editor.ts');
    const ed = useAxisEditorStore();
    ed.setScale(240);
    return ed.scale as number;
  });
  await page.keyboard.press('l');
  const scaleAfterFit = await page.evaluate(async () => {
    // @ts-expect-error Vite browser source URL.
    const { useAxisEditorStore } = await import('/src/stores/axis/axis-editor.ts');
    return useAxisEditorStore().scale as number;
  });
  expect(scaleAfterFit).toBeLessThan(scaleBeforeFit);

  const headBox = await inspector.locator('.inspector-head').boundingBox();
  expect(headBox).not.toBeNull();
  const dragFromX = headBox!.x + headBox!.width / 2;
  const dragFromY = headBox!.y + headBox!.height / 2;
  await page.mouse.move(dragFromX, dragFromY);
  await page.mouse.down();
  await page.mouse.move(dragFromX - 180, dragFromY - 120, { steps: 5 });
  await page.mouse.up();
  const draggedBox = await inspector.boundingBox();
  expect(draggedBox).not.toBeNull();

  await inspector.getByRole('button', { name: '关闭详情悬浮栏', exact: true }).click();
  await expect(inspector).toHaveCount(0);
  await editor.locator('.desk-record.clip-action').first().click();
  await expect(inspector).toBeVisible();
  const reopenedBox = await inspector.boundingBox();
  expect(reopenedBox).not.toBeNull();
  expect(Math.abs(reopenedBox!.x - draggedBox!.x)).toBeLessThanOrEqual(2);
  expect(Math.abs(reopenedBox!.y - draggedBox!.y)).toBeLessThanOrEqual(2);
});

test('timeline toolbar polish and persistent stylized input mode cycle dropdown', async ({ page }) => {
  test.setTimeout(60000);
  const kaeyaBuild: Build = {
    ...await catalogSnapshotFields('kaeya', 'favoniussword'),
    sets: [], artifacts: [], level: 90, ascension: 6, constellation: 0,
    talents: { normal: 9, skill: 9, burst: 9 },
    weaponLevel: 90, weaponAscension: 6, refinement: 1,
  };
  const jeanBuild: Build = {
    ...await catalogSnapshotFields('jean', 'favoniussword'),
    sets: [], artifacts: [], level: 90, ascension: 6, constellation: 0,
    talents: { normal: 9, skill: 9, burst: 9 },
    weaponLevel: 90, weaponAscension: 6, refinement: 1,
  };
  await page.goto('/');
  const doc = await page.evaluate(async ({ kaeyaBuild, jeanBuild }) => {
    // @ts-expect-error Vite browser source URL.
    const { createEmptyProject } = await import('/src/domain/workbench/project-mutations.ts');
    // @ts-expect-error Vite browser source URL.
    const { addActorFromBuild, defaultEnemy } = await import('/src/domain/workbench/project-mutations.ts');
    // @ts-expect-error Vite browser source URL.
    const { packDocument } = await import('/src/domain/shared/content-document.ts');
    const project: Project = createEmptyProject();
    project.enemy = defaultEnemy();
    addActorFromBuild(project, kaeyaBuild, '凯亚');
    addActorFromBuild(project, jeanBuild, '琴');
    return packDocument('axis', project);
  }, { kaeyaBuild, jeanBuild });
  await page.getByTestId('workspace-nav-timeline').click();
  const timeline = page.getByRole('region', { name: '时间轴', exact: true });
  const editor = page.getByRole('region', { name: '剪辑式时间轴编辑', exact: true });
  const inspector = page.getByRole('complementary', { name: '所选记录详情', exact: true });
  await expect(editor).toBeVisible({ timeout: 25000 });
  await page.getByLabel('导入轴项目文件', { exact: true }).setInputFiles({
    name: 'toolbar-and-lane-focus.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(doc)),
  });
  await expect(editor.locator('.h-actor-block')).toHaveCount(2, { timeout: 15000 });

  // 1. Undo / redo have no inline shortcut badge and show hover tooltip with shortcuts
  const undoBtn = timeline.getByRole('button', { name: '撤销', exact: true });
  const redoBtn = timeline.getByRole('button', { name: '重做', exact: true });
  await expect(undoBtn.locator('kbd')).toHaveCount(0);
  await expect(redoBtn.locator('kbd')).toHaveCount(0);
  await expect(undoBtn).toHaveAttribute('title', /Ctrl\+Z/);
  await expect(redoBtn).toHaveAttribute('title', /Ctrl\+Y/);

  // 2. 新建轴 uses electro purple accent and sits immediately adjacent to 保存轴
  const newAxisBtn = timeline.getByRole('button', { name: '新建轴', exact: true });
  const saveAxisBtn = timeline.getByRole('button', { name: '保存轴', exact: true });
  await expect(newAxisBtn).toHaveAttribute('data-accent', 'electro');
  await expect(saveAxisBtn).toBeVisible();
  const adjacentGap = await timeline.locator('.library-page-actions > button').evaluateAll(buttons => {
    const labels = buttons.map(btn => btn.textContent?.trim() ?? '');
    return labels.indexOf('保存轴') - labels.indexOf('新建轴');
  });
  expect(adjacentGap).toBe(1);

  // 3. 开关浮窗 replaces 轴概览 and toggles floating inspector open/closed
  const floatBtn = timeline.getByRole('button', { name: '开关浮窗', exact: true });
  await expect(floatBtn).toBeVisible();
  await expect(timeline.getByRole('button', { name: '轴概览', exact: true })).toHaveCount(0);
  await expect(inspector).toHaveCount(0);
  await floatBtn.click();
  await expect(inspector).toBeVisible();
  await expect(floatBtn).toHaveAttribute('aria-pressed', 'true');
  await floatBtn.click();
  await expect(inspector).toHaveCount(0);
  await expect(floatBtn).toHaveAttribute('aria-pressed', 'false');

  // 4. 更多 menu excludes 项目原始数据
  await timeline.getByRole('button', { name: '更多', exact: true }).click();
  const moreMenu = page.getByRole('menu', { name: '更多轴项目操作', exact: true });
  await expect(moreMenu).toBeVisible();
  await expect(moreMenu.getByRole('menuitem', { name: '项目原始数据', exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(moreMenu).toHaveCount(0);

  // 5. Stylized input mode dropdown with checkboxes, custom Backquote cycle, and global persistence across new axis & reload
  await expect(editor.locator('select[aria-label="当前快捷输入模式"]')).toHaveCount(0);
  const modeTrigger = editor.getByRole('button', { name: '当前快捷输入模式', exact: true });
  await expect(modeTrigger).toHaveAttribute('data-value', 'action');
  await expect(modeTrigger).toContainText('动作输入');

  // Default cycle is first 3 items: action -> damage -> buffs -> action
  await page.keyboard.press('Backquote');
  await expect(modeTrigger).toHaveAttribute('data-value', 'damage');
  await page.keyboard.press('Backquote');
  await expect(modeTrigger).toHaveAttribute('data-value', 'buffs');
  await page.keyboard.press('Backquote');
  await expect(modeTrigger).toHaveAttribute('data-value', 'action');

  // 5b. Clicking a track lane body switches active actor only; track headers & shortcut switch layers (horizontal & vertical)
  const actorBlocks = editor.locator('.h-actor-block');
  expect(await actorBlocks.count()).toBeGreaterThanOrEqual(2);
  await actorBlocks.nth(1).locator('.lane-damage').click({ position: { x: 80, y: 16 } });
  await expect(modeTrigger).toHaveAttribute('data-value', 'action');
  await expect(actorBlocks.nth(1).locator('.lane-action.focused')).toHaveCount(1);
  await expect(actorBlocks.nth(1).locator('.lane-damage.focused')).toHaveCount(0);

  await editor.locator('.global-buff-lane').click({ position: { x: 80, y: 16 } });
  await expect(modeTrigger).toHaveAttribute('data-value', 'action');

  await actorBlocks.nth(1).locator('.head-damage').click();
  await expect(modeTrigger).toHaveAttribute('data-value', 'damage');
  await expect(actorBlocks.nth(1).locator('.lane-damage.focused')).toHaveCount(1);

  await editor.getByRole('button', { name: '竖排', exact: true }).click();
  const vActorGroups = editor.locator('.v-actor-group');
  await vActorGroups.nth(0).locator('.vlane-buffs').click({ position: { x: 24, y: 40 } });
  await expect(modeTrigger).toHaveAttribute('data-value', 'damage');
  await expect(vActorGroups.nth(0).locator('.vlane-damage.focused')).toHaveCount(1);
  await vActorGroups.nth(0).locator('.vhead-action').click();
  await expect(modeTrigger).toHaveAttribute('data-value', 'action');
  await editor.getByRole('button', { name: '横排', exact: true }).click();

  // Verify 附着 layer chip toggles the read-only 目标/附着 observation row
  const aurasChip = editor.getByRole('button', { name: '附着层', exact: true });
  await aurasChip.click();
  await expect(aurasChip).toHaveAttribute('aria-pressed', 'true');
  await expect(editor.locator('.aura-row')).toBeVisible();
  await aurasChip.click();
  await expect(editor.locator('.aura-row')).toHaveCount(0);

  // Open stylized dropdown, verify order matches layer bar & default checkboxes, customize to [damage, state]
  await modeTrigger.click();
  const modeMenu = editor.getByRole('group', { name: '快捷输入模式选项', exact: true });
  await expect(modeMenu).toBeVisible();
  const modeLabels = await modeMenu.locator('.mode-option-btn').evaluateAll(btns =>
    btns.map(btn => btn.textContent?.trim() ?? ''),
  );
  expect(modeLabels).toEqual(['动作输入', '伤害输入', '增益输入', '充能记录', '怪物状态', '角色状态']);
  await expect(modeMenu.getByRole('checkbox', { name: '动作输入参与循环切换', exact: true })).toBeChecked();
  await expect(modeMenu.getByRole('checkbox', { name: '伤害输入参与循环切换', exact: true })).toBeChecked();
  await expect(modeMenu.getByRole('checkbox', { name: '增益输入参与循环切换', exact: true })).toBeChecked();
  await expect(modeMenu.getByRole('checkbox', { name: '怪物状态参与循环切换', exact: true })).not.toBeChecked();
  await expect(modeMenu.getByRole('checkbox', { name: '充能记录参与循环切换', exact: true })).not.toBeChecked();
  await expect(modeMenu.getByRole('checkbox', { name: '角色状态参与循环切换', exact: true })).not.toBeChecked();

  await modeMenu.getByRole('checkbox', { name: '动作输入参与循环切换', exact: true }).click();
  await modeMenu.getByRole('checkbox', { name: '增益输入参与循环切换', exact: true }).click();
  await modeMenu.getByRole('checkbox', { name: '角色状态参与循环切换', exact: true }).click();
  await expect(modeMenu).toBeVisible();

  // Clicking a mode button switches mode and closes menu
  await modeMenu.getByRole('button', { name: '怪物状态', exact: true }).click();
  await expect(modeMenu).toBeHidden();
  await expect(modeTrigger).toHaveAttribute('data-value', 'monster');

  // Pressing Backquote cycles only through checked modes: monster -> damage -> state -> damage
  await page.keyboard.press('Backquote');
  await expect(modeTrigger).toHaveAttribute('data-value', 'damage');
  await page.keyboard.press('Backquote');
  await expect(modeTrigger).toHaveAttribute('data-value', 'state');
  await page.keyboard.press('Backquote');
  await expect(modeTrigger).toHaveAttribute('data-value', 'damage');

  // Persists across 新建轴 and full page reload
  await newAxisBtn.click();
  await page.reload();
  await page.getByTestId('workspace-nav-timeline').click();
  const reloadedEditor = page.getByRole('region', { name: '剪辑式时间轴编辑', exact: true });
  const reloadedTrigger = reloadedEditor.getByRole('button', { name: '当前快捷输入模式', exact: true });
  await expect(reloadedTrigger).toBeVisible({ timeout: 25000 });
  await reloadedTrigger.click();
  const reloadedMenu = reloadedEditor.getByRole('group', { name: '快捷输入模式选项', exact: true });
  await expect(reloadedMenu.getByRole('checkbox', { name: '动作输入参与循环切换', exact: true })).not.toBeChecked();
  await expect(reloadedMenu.getByRole('checkbox', { name: '伤害输入参与循环切换', exact: true })).toBeChecked();
  await expect(reloadedMenu.getByRole('checkbox', { name: '增益输入参与循环切换', exact: true })).not.toBeChecked();
  await expect(reloadedMenu.getByRole('checkbox', { name: '角色状态参与循环切换', exact: true })).toBeChecked();
  await page.keyboard.press('Escape');
  await expect(reloadedMenu).toBeHidden();
  await page.keyboard.press('Backquote');
  await expect(reloadedTrigger).toHaveAttribute('data-value', 'damage');
  await page.keyboard.press('Backquote');
  await expect(reloadedTrigger).toHaveAttribute('data-value', 'state');
});
