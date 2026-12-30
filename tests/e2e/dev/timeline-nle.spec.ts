import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { projectSchema } from '@leyline/schema';
import { createSampleAccount } from '../../helpers/test-fixtures';
import { seedVaultAccount } from '../../helpers/vault-browser';

function appendBarbaraStateTeam(sample: Awaited<ReturnType<typeof createSampleAccount>>): void {
  const barbara = sample.account.characters.find(entry => entry.id === 'char-barbara');
  if (!barbara?.build) {
    throw new Error('Sample account is missing Barbara build fixture.');
  }
  const project = projectSchema.parse({
    id: 'team-barbara-state',
    name: '芭芭拉状态示例队',
    candidate: {
      id: 'team-barbara-state-candidate',
      actors: [{
        id: 'actor-barbara',
        name: barbara.name,
        character: 'barbara-character',
        weapon: 'barbara-weapon',
        element: barbara.build.character.identity.element,
        inputs: {},
        build: structuredClone(barbara.build),
      }],
    },
    conditions: {},
    enemy: {
      level: 90,
      resistances: {
        pyro: 0.1,
        hydro: 0.1,
        electro: 0.1,
        cryo: 0.1,
        dendro: 0.1,
        anemo: 0.1,
        geo: 0.1,
        physical: 0.1,
      },
      defenseReduction: 0,
      defenseIgnore: 0,
    },
    timeline: [],
    objective: {},
  });
  sample.extras.teams.push({
    id: 'team-barbara-state',
    accountId: sample.account.id,
    name: '芭芭拉状态示例队',
    project,
    slots: [
      {
        actorId: 'actor-barbara',
        configuration: { accountId: sample.account.id, characterId: barbara.id, presetId: '' },
      },
      null,
      null,
      null,
    ],
  });
}

async function cssColor(page: Page, token: string) {
  return page.evaluate(name => {
    const probe = document.createElement('span');
    probe.style.color = `var(${name})`;
    document.body.append(probe);
    const resolved = getComputedStyle(probe).color;
    probe.remove();
    return resolved;
  }, token);
}

test.beforeEach(async ({ page }) => {
  const sample = await createSampleAccount({ artifactCount: 30 });
  appendBarbaraStateTeam(sample);
  await seedVaultAccount(page, sample);
});

test('loads a seeded team, records actions with derived hits, and updates record time via inspector', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));

  await page.getByTestId('workspace-nav-timeline').click();
  const timeline = page.getByRole('region', { name: '时间轴', exact: true });
  const editor = page.getByRole('region', { name: '剪辑式时间轴编辑', exact: true });
  await expect(editor).toBeVisible({ timeout: 25000 });

  await timeline.getByRole('button', { name: '从队伍载入', exact: true }).first().click();
  const teamPicker = page.getByRole('dialog', { name: '从队伍载入', exact: true });
  await teamPicker.getByRole('button', { name: '选择队伍 风火冰示例队', exact: true }).click();
  await expect(teamPicker).toHaveCount(0);
  await expect(editor.getByTestId('timeline-actor-header')).toHaveCount(4);

  const anemoEdge = await cssColor(page, '--element-anemo-primary');
  const hydroEdge = await cssColor(page, '--element-hydro-primary');
  const toolButton = editor.locator('[data-testid="timeline-tool-btn"]:not([data-active="true"])').first();
  await toolButton.hover();
  await expect(toolButton).toHaveCSS('border-top-color', anemoEdge);
  const inactiveLayer = editor.locator('[data-testid="timeline-layer-toggle"][data-active="false"]').first();
  if (await inactiveLayer.count()) {
    await inactiveLayer.hover();
    await expect(inactiveLayer).toHaveCSS('border-top-color', hydroEdge);
  }
  const inactiveAvatar = editor.locator('[data-testid="timeline-avatar-tile"][aria-pressed="false"]').first();
  const avatarElementColor = await inactiveAvatar.evaluate(el => {
    const probe = document.createElement('span');
    probe.style.color = 'var(--el-primary)';
    el.append(probe);
    const resolved = getComputedStyle(probe).color;
    probe.remove();
    return resolved;
  });
  await inactiveAvatar.hover();
  await expect(inactiveAvatar).toHaveCSS('border-top-color', avatarElementColor);

  await editor.getByTestId('timeline-canvas-scroll').focus();
  await page.keyboard.press('4');
  await page.keyboard.press('e');
  await page.keyboard.press('a');
  // Switching from initial slot-1 actor to slot-4 inserts an automatic field-switch action before E and A.
  await expect(editor.locator('[data-testid="timeline-record"][data-record-kind="action"]')).toHaveCount(3);
  await expect(editor.locator('[data-testid="timeline-record"][data-record-kind="damage"]').first()).toBeVisible();

  const inspector = page.getByRole('complementary', { name: '所选记录详情', exact: true });
  await expect(inspector).toBeVisible();

  const cursorInput = editor.getByLabel('标注光标时间', { exact: true });
  await cursorInput.fill('2.5');
  await cursorInput.press('Enter');
  await expect(cursorInput).toHaveValue('2.50');
  expect(errors).toEqual([]);
});

test('evaluates finite total damage in Worker and preserves it across export and re-import', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));

  await page.getByTestId('workspace-nav-timeline').click();
  const timeline = page.getByRole('region', { name: '时间轴', exact: true });
  const editor = page.getByRole('region', { name: '剪辑式时间轴编辑', exact: true });
  await expect(editor).toBeVisible({ timeout: 25000 });

  await timeline.getByRole('button', { name: '从队伍载入', exact: true }).first().click();
  const teamPicker = page.getByRole('dialog', { name: '从队伍载入', exact: true });
  await teamPicker.getByRole('button', { name: '选择队伍 风火冰示例队', exact: true }).click();

  await editor.getByTestId('timeline-canvas-scroll').focus();
  await page.keyboard.press('4');
  await page.keyboard.press('e');
  await expect(editor.locator('[data-testid="timeline-record"][data-record-kind="damage"]').first()).toBeVisible();

  await editor.locator('[data-testid="timeline-record"][data-record-kind="damage"]').first().click();
  const inspector = page.getByRole('complementary', { name: '所选记录详情', exact: true });
  await expect(inspector.getByTestId('timeline-expected-damage')).toHaveText(/[1-9]/);

  const readTotal = async () => page.evaluate(async () => {
    // @ts-expect-error Vite browser source URL.
    const { useTimelineProjectStore } = await import('/src/entities/project/stores/timeline-project.ts');
    return useTimelineProjectStore().result.totalValue as number | null;
  });
  await expect.poll(readTotal).toBeGreaterThan(0);
  const originalTotal = (await readTotal())!;
  expect(Number.isFinite(originalTotal)).toBe(true);

  const downloadPromise = page.waitForEvent('download');
  await timeline.getByRole('button', { name: '更多', exact: true }).click();
  await page.getByRole('menu', { name: '更多轴项目操作', exact: true })
    .getByRole('menuitem', { name: '导出轴文件', exact: true })
    .click();
  const filePath = info.outputPath('timeline-export.json');
  await (await downloadPromise).saveAs(filePath);
  const exported = await readFile(filePath);

  await timeline.getByRole('button', { name: '新建轴', exact: true }).click();
  const confirmNew = page.getByRole('dialog', { name: '有未保存的修改', exact: true });
  if (await confirmNew.count()) {
    await confirmNew.getByRole('button', { name: '放弃修改', exact: true }).click();
  }
  await expect(editor.locator('[data-testid="timeline-record"][data-record-kind="action"]')).toHaveCount(0);

  await page.getByLabel('导入轴项目文件', { exact: true }).setInputFiles({
    name: 'reopened-timeline.json',
    mimeType: 'application/json',
    buffer: exported,
  });
  await expect(editor.locator('[data-testid="timeline-record"][data-record-kind="action"]')).toHaveCount(2);
  await expect.poll(readTotal).toBeCloseTo(originalTotal, 6);
  expect(errors).toEqual([]);
});

test('projects boolean state bar for Barbara skill, supports grouping, toggle disable, lockstep move, ungroup survival, and marquee selection', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));

  await page.getByTestId('workspace-nav-timeline').click();
  const timeline = page.getByRole('region', { name: '时间轴', exact: true });
  const editor = page.getByRole('region', { name: '剪辑式时间轴编辑', exact: true });
  await expect(editor).toBeVisible({ timeout: 25000 });

  await timeline.getByRole('button', { name: '从队伍载入', exact: true }).first().click();
  const teamPicker = page.getByRole('dialog', { name: '从队伍载入', exact: true });
  await teamPicker.getByRole('button', { name: '选择队伍 芭芭拉状态示例队', exact: true }).click();
  await expect(teamPicker).toHaveCount(0);
  await expect(editor.getByTestId('timeline-actor-header')).toHaveCount(1);

  // Record Barbara Skill (single-option E) while action layer is focused, then reveal the state layer.
  await editor.getByTestId('timeline-canvas-scroll').focus();
  await page.keyboard.press('e');
  await expect(editor.locator('[data-testid="timeline-record"][data-record-kind="action"]')).toHaveCount(1);

  const stateLayerToggle = editor.getByRole('button', { name: '状态层', exact: true });
  if ((await stateLayerToggle.getAttribute('aria-pressed')) !== 'true') {
    await stateLayerToggle.click();
  }
  await expect(stateLayerToggle).toHaveAttribute('aria-pressed', 'true');

  const firstStateBar = editor.locator('.state-bar[data-record-id]').first();
  await expect(firstStateBar).toBeVisible();
  const stateRecordId = await firstStateBar.getAttribute('data-record-id');
  expect(stateRecordId).toBeTruthy();
  const stateBar = editor.locator(`.state-bar[data-record-id="${stateRecordId}"]`);

  const inspector = page.getByRole('complementary', { name: '所选记录详情', exact: true });
  await expect(inspector).toBeVisible();
  await expect(inspector.getByText('子状态', { exact: true })).toBeVisible();
  const jumpToChildState = inspector.getByRole('button', { name: '定位子状态 歌声之环', exact: true });
  await expect(jumpToChildState).toBeVisible();

  // Jump to the child state bar and verify grouped inspector controls.
  await jumpToChildState.click();
  await expect(stateBar).toHaveClass(/\bselected\b/);
  await expect(inspector.getByText('所属组合', { exact: true })).toBeVisible();
  await expect(inspector.getByRole('button', { name: '移出组', exact: true })).toBeVisible();
  await expect(inspector.getByRole('button', { name: '禁用状态', exact: true })).toBeVisible();

  // Toggle boolean state disable -> disabled styling and badge -> restore.
  await inspector.getByRole('button', { name: '禁用状态', exact: true }).click();
  await expect(stateBar).toHaveClass(/\bdisabled\b/);
  await expect(stateBar.locator('.state-badge.off-tag')).toHaveText('禁用');
  await inspector.getByRole('button', { name: '启用状态', exact: true }).click();
  await expect(stateBar).not.toHaveClass(/\bdisabled\b/);
  await expect(stateBar.locator('.state-badge.off-tag')).toHaveCount(0);

  const readStateOverride = async (id: string) => page.evaluate(async stateId => {
    // @ts-expect-error Vite browser source URL.
    const { useTimelineProjectStore } = await import('/src/entities/project/stores/timeline-project.ts');
    const store = useTimelineProjectStore();
    const entry = store.project.stateOverrides?.find((item: { id: string }) => item.id === stateId);
    return {
      startMs: (entry?.startMs ?? null) as number | null,
      parentId: (entry?.parentId ?? null) as string | null,
      error: store.error as string,
      totalValue: store.result.totalValue as number | null,
    };
  }, id);

  const initialState = await readStateOverride(stateRecordId!);
  expect(initialState.startMs).toBe(0);
  expect(initialState.parentId).toBeTruthy();
  const initialLeftPx = await stateBar.evaluate(el => Number.parseFloat(getComputedStyle(el).left));

  // Move parent action to 2.00s via inspector and confirm child state shifts in lockstep.
  await inspector.getByRole('button', { name: '定位上级', exact: true }).click();
  const parentTimeInput = inspector.getByLabel('开始时刻（秒）', { exact: true });
  await parentTimeInput.fill('2');
  await parentTimeInput.press('Tab');
  await expect.poll(async () => (await readStateOverride(stateRecordId!)).startMs).toBe(2000);
  await expect.poll(() => stateBar.evaluate(el => Number.parseFloat(getComputedStyle(el).left))).toBeGreaterThan(initialLeftPx);

  // Jump to child state, ungroup it, then delete the parent action and verify survival.
  await inspector.getByRole('button', { name: '定位子状态 歌声之环', exact: true }).click();
  await inspector.getByRole('button', { name: '移出组', exact: true }).click();
  await expect(inspector.getByRole('button', { name: '移出组', exact: true })).toHaveCount(0);
  await expect(inspector.getByText('所属组合', { exact: true })).toHaveCount(0);
  await expect(inspector.getByRole('button', { name: '定位上级', exact: true })).toHaveCount(0);

  await editor.locator('[data-testid="timeline-record"][data-record-kind="action"]').first().click();
  await inspector.getByRole('button', { name: '删除所选记录', exact: true }).click();
  await expect(editor.locator('[data-testid="timeline-record"][data-record-kind="action"]')).toHaveCount(0);
  await expect(stateBar).toBeVisible();

  const stateAfterDelete = await readStateOverride(stateRecordId!);
  expect(stateAfterDelete.startMs).toBe(2000);
  expect(stateAfterDelete.parentId).toBeNull();
  expect(stateAfterDelete.error).toBe('');
  expect(stateAfterDelete.totalValue === null || Number.isFinite(stateAfterDelete.totalValue)).toBe(true);

  // Clear selection on empty state-lane space left of the bar, then marquee-drag across it.
  const scrollerBox = await editor.getByTestId('timeline-canvas-scroll').boundingBox();
  const stickyBox = await editor.locator('.h-actor-sticky').first().boundingBox();
  const stateLane = editor.locator('.lane-state').first();
  const laneBox = await stateLane.boundingBox();
  const barBox = await stateBar.boundingBox();
  expect(scrollerBox).not.toBeNull();
  expect(stickyBox).not.toBeNull();
  expect(laneBox).not.toBeNull();
  expect(barBox).not.toBeNull();

  const minVisibleX = Math.max(laneBox!.x, stickyBox!.x + stickyBox!.width) + 12;
  expect(barBox!.x - minVisibleX).toBeGreaterThanOrEqual(60);

  await page.mouse.click(minVisibleX, laneBox!.y + laneBox!.height / 2);
  await expect(stateBar).not.toHaveClass(/\bselected\b/);

  const dragStartX = Math.max(minVisibleX + 24, barBox!.x - 48);
  const dragStartY = laneBox!.y + 4;
  const dragEndX = Math.min(barBox!.x + 36, scrollerBox!.x + scrollerBox!.width - 16);
  const dragEndY = Math.min(laneBox!.y + laneBox!.height - 4, barBox!.y + barBox!.height - 4);
  expect(dragStartX).toBeLessThan(barBox!.x);
  expect(dragEndX).toBeGreaterThan(barBox!.x);
  expect(dragEndY).toBeGreaterThan(barBox!.y);

  await page.mouse.move(dragStartX, dragStartY);
  await page.mouse.down();
  await page.mouse.move(dragEndX, dragEndY, { steps: 6 });
  await expect(stateBar).toHaveClass(/\bselected\b/);
  await page.mouse.up();
  await expect(stateBar).toHaveClass(/\bselected\b/);

  expect(errors).toEqual([]);
});

test('splits a state bar on the same row, repeats the round, and round-trips a snippet with zero toasts', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));

  await page.getByTestId('workspace-nav-timeline').click();
  const timeline = page.getByRole('region', { name: '时间轴', exact: true });
  const editor = page.getByRole('region', { name: '剪辑式时间轴编辑', exact: true });
  await expect(editor).toBeVisible({ timeout: 25000 });

  const loadBarbaraTeam = async () => {
    await timeline.getByRole('button', { name: '从队伍载入', exact: true }).first().click();
    const picker = page.getByRole('dialog', { name: '从队伍载入', exact: true });
    await picker.getByRole('button', { name: '选择队伍 芭芭拉状态示例队', exact: true }).click();
    await expect(picker).toHaveCount(0);
    await expect(editor.getByTestId('timeline-actor-header')).toHaveCount(1);
  };
  await loadBarbaraTeam();

  const canvas = editor.getByTestId('timeline-canvas-scroll');
  const actions = editor.locator('[data-testid="timeline-record"][data-record-kind="action"]');
  const stateBars = editor.locator('.state-bar[data-record-id]');
  await canvas.focus();
  await page.keyboard.press('e');
  await expect(actions).toHaveCount(1);

  const ensureStateLayer = async () => {
    const toggle = editor.getByRole('button', { name: '状态层', exact: true });
    if ((await toggle.getAttribute('aria-pressed')) !== 'true') {
      await toggle.click();
    }
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  };
  await ensureStateLayer();

  const inspector = page.getByRole('complementary', { name: '所选记录详情', exact: true });
  await inspector.getByRole('button', { name: '定位子状态 歌声之环', exact: true }).click();
  const cursorInput = editor.getByLabel('标注光标时间', { exact: true });
  await cursorInput.fill('5');
  await cursorInput.press('Enter');
  await expect(cursorInput).toHaveValue('5.00');
  await canvas.focus();
  await page.keyboard.press('s');

  await expect(stateBars).toHaveCount(2);
  await expect(inspector.getByRole('button', { name: '移出组', exact: true })).toHaveCount(0);
  const bars = await stateBars.evaluateAll(els =>
    els.map(el => ({ left: parseFloat(getComputedStyle(el).left), top: parseFloat(getComputedStyle(el).top), selected: el.classList.contains('selected') }))
      .sort((a, b) => a.left - b.left),
  );
  expect(Math.abs(bars[0].top - bars[1].top)).toBeLessThan(0.5);
  expect(bars.map(bar => bar.selected)).toEqual([false, true]);

  // Clear selection so Repeat Rounds duplicates the full axis (1 -> 2 actions, 2 -> 4 state bars).
  await canvas.focus();
  await page.keyboard.press('Escape');
  await expect(editor.locator('.state-bar.selected')).toHaveCount(0);
  await editor.getByRole('button', { name: '重复轮次', exact: true }).click();
  const repeatDialog = page.getByRole('dialog', { name: '重复轮次', exact: true });
  await expect(repeatDialog.getByText(/整轴内容/)).toBeVisible();
  await repeatDialog.getByRole('button', { name: '重复 1 轮', exact: true }).click();
  await expect(repeatDialog).toHaveCount(0);
  await expect(actions).toHaveCount(2);
  await expect(stateBars).toHaveCount(4);

  // Save the second round via context menu, reset the axis, reload the team, and insert at playhead.
  await editor.getByRole('button', { name: '全览', exact: true }).click();
  const secondActionId = await actions.evaluateAll(els =>
    els.map(el => ({ id: el.getAttribute('data-record-id') ?? '', left: el.getBoundingClientRect().left })).sort((a, b) => a.left - b.left)[1]?.id ?? '');
  expect(secondActionId).toBeTruthy();
  await editor.locator(`[data-testid="timeline-record"][data-record-id="${secondActionId}"]`).click({ button: 'right' });
  await page.getByRole('menu', { name: '记录快捷操作', exact: true }).getByRole('menuitem', { name: '存为轴片段', exact: true }).click();
  const saveDialog = page.getByRole('dialog', { name: '保存轴片段', exact: true });
  await expect(saveDialog.getByText('2 条状态', { exact: true })).toBeVisible();
  await saveDialog.getByLabel('片段名称', { exact: true }).fill('芭芭拉拆分测试片段');
  await saveDialog.getByRole('button', { name: '保存片段', exact: true }).click();
  await expect(saveDialog).toHaveCount(0);

  await timeline.getByRole('button', { name: '新建轴', exact: true }).click();
  const confirmNew = page.getByRole('dialog', { name: '有未保存的修改', exact: true });
  if (await confirmNew.count()) {
    await confirmNew.getByRole('button', { name: '放弃修改', exact: true }).click();
  }
  await expect(actions).toHaveCount(0);
  await loadBarbaraTeam();
  await expect(actions).toHaveCount(0);

  await editor.getByRole('button', { name: '轴片段', exact: true }).click();
  const libraryDialog = page.getByRole('dialog', { name: '轴片段库', exact: true });
  await libraryDialog.locator('li', { hasText: '芭芭拉拆分测试片段' }).getByRole('button', { name: '插入到播放头', exact: true }).click();
  await expect(libraryDialog).toHaveCount(0);
  await ensureStateLayer();
  await expect(actions).toHaveCount(1);
  await expect(stateBars).toHaveCount(2);
  await expect(page.locator('[data-testid="toast-item"]')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('supports trim/split cluster, playhead batch cut shortcuts, vertical icon rotation, and compact context menu', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));

  await page.getByTestId('workspace-nav-timeline').click();
  const timeline = page.getByRole('region', { name: '时间轴', exact: true });
  const editor = page.getByRole('region', { name: '剪辑式时间轴编辑', exact: true });
  await expect(editor).toBeVisible({ timeout: 25000 });

  await timeline.getByRole('button', { name: '从队伍载入', exact: true }).first().click();
  const teamPicker = page.getByRole('dialog', { name: '从队伍载入', exact: true });
  await teamPicker.getByRole('button', { name: '选择队伍 芭芭拉状态示例队', exact: true }).click();
  await expect(teamPicker).toHaveCount(0);
  await expect(editor.getByTestId('timeline-actor-header')).toHaveCount(1);

  const canvas = editor.getByTestId('timeline-canvas-scroll');
  const cursorInput = editor.getByLabel('标注光标时间', { exact: true });
  const setCursorSec = async (sec: number) => {
    await cursorInput.fill(String(sec));
    await cursorInput.press('Enter');
    await expect(cursorInput).toHaveValue(sec.toFixed(2));
  };

  // Record Barbara E so Singing Loop state bar is projected on the state lane.
  await canvas.focus();
  await page.keyboard.press('e');
  await expect(editor.locator('[data-testid="timeline-record"][data-record-kind="action"]')).toHaveCount(1);

  const ensureLayerOn = async (name: '增益层' | '状态层') => {
    const toggle = editor.getByRole('button', { name, exact: true });
    if ((await toggle.getAttribute('aria-pressed')) !== 'true') {
      await toggle.click();
    }
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  };
  await ensureLayerOn('增益层');
  await ensureLayerOn('状态层');

  // Switch input mode to Buffs and insert a finite 0s-12s buff card via the picker.
  await editor.getByRole('button', { name: '当前快捷输入模式', exact: true }).click();
  await page.locator('[data-mode-id="buffs"]').click();
  await editor.getByRole('button', { name: '更多增益', exact: true }).click();
  const buffPicker = page.getByRole('dialog', { name: '选择增益', exact: true });
  await buffPicker.getByLabel('增益起始时间（秒）', { exact: true }).fill('0');
  await buffPicker.getByLabel('增益持续时长（秒）', { exact: true }).fill('12');
  await buffPicker.locator('[data-card-action="select"]', { hasText: '讨龙切人接力加攻' }).click();
  await expect(buffPicker).toHaveCount(0);

  const readCutItems = async (): Promise<{
    buffs: { id: string; startMs: number; endMs: number }[];
    states: { id: string; startMs: number; endMs: number | null }[];
  }> => page.evaluate(async () => {
    // @ts-expect-error Vite browser source URL.
    const { useTimelineProjectStore } = await import('/src/entities/project/stores/timeline-project.ts');
    const store = useTimelineProjectStore();
    const bySpan = (a: { id: string; startMs: number; endMs: number | null }, b: { id: string; startMs: number; endMs: number | null }) =>
      a.startMs - b.startMs || (a.endMs ?? Infinity) - (b.endMs ?? Infinity) || a.id.localeCompare(b.id);
    const buffs = (store.project.buffs ?? [])
      .map((entry: { id: string; startMs: number; endMs: number }) => ({
        id: entry.id,
        startMs: entry.startMs,
        endMs: entry.endMs,
      }))
      .sort(bySpan);
    const states = (store.project.stateOverrides ?? [])
      .map((entry: { id: string; startMs: number; endMs?: number }) => ({
        id: entry.id,
        startMs: entry.startMs,
        endMs: (entry.endMs ?? null) as number | null,
      }))
      .sort(bySpan);
    return { buffs, states };
  });

  const initial = await readCutItems();
  expect(initial.buffs).toHaveLength(1);
  expect(initial.states).toHaveLength(1);
  expect(initial.buffs[0]).toMatchObject({ startMs: 0, endMs: 12000 });
  expect(initial.states[0].startMs).toBe(0);
  const initialStateEndMs = initial.states[0].endMs;
  expect(initialStateEndMs).not.toBeNull();
  expect(initialStateEndMs!).toBeGreaterThan(8000);

  // Verify trim/split cluster visibility and placement to the left of the orientation toggle.
  const cluster = editor.locator('.trim-cut-cluster');
  const trimLeftBtn = editor.getByTestId('timeline-trim-left');
  const splitBtn = editor.getByTestId('timeline-split-cursor');
  const trimRightBtn = editor.getByTestId('timeline-trim-right');
  const orientChoice = editor.locator('.orient-choice');
  await expect(trimLeftBtn).toBeVisible();
  await expect(splitBtn).toBeVisible();
  await expect(trimRightBtn).toBeVisible();
  const trimRightBox = await trimRightBtn.boundingBox();
  const orientBox = await orientChoice.boundingBox();
  expect(trimRightBox).not.toBeNull();
  expect(orientBox).not.toBeNull();
  expect(trimRightBox!.x + trimRightBox!.width).toBeLessThanOrEqual(orientBox!.x + 2);

  // Playhead at card edge (0.00s): all three buttons are disabled.
  await setCursorSec(0);
  await expect(trimLeftBtn).toBeDisabled();
  await expect(splitBtn).toBeDisabled();
  await expect(trimRightBtn).toBeDisabled();

  // Playhead inside both cards (4.00s) with NO buff/state selected: all three buttons stay disabled and shortcuts are no-op.
  await setCursorSec(4);
  await canvas.focus();
  await page.keyboard.press('Escape');
  await expect(editor.locator('.buff-bar.selected')).toHaveCount(0);
  await expect(editor.locator('.state-bar.selected')).toHaveCount(0);
  await expect(trimLeftBtn).toBeDisabled();
  await expect(splitBtn).toBeDisabled();
  await expect(trimRightBtn).toBeDisabled();
  await page.keyboard.press('[');
  await page.keyboard.press('\\');
  await page.keyboard.press(']');
  await page.keyboard.press('s');
  expect(await readCutItems()).toEqual(initial);

  // Select both the buff bar and the state bar via Ctrl+click: buttons enable, trim-left updates both, Ctrl+Z restores both.
  const initialBuffBar = editor.locator(`.buff-bar[data-record-id="${initial.buffs[0].id}"]`);
  const initialStateBar = editor.locator(`.state-bar[data-record-id="${initial.states[0].id}"]`);
  const selectBothInitialBars = async () => {
    await initialBuffBar.click();
    await initialStateBar.click({ modifiers: ['Control'] });
    await expect(initialBuffBar).toHaveClass(/\bselected\b/);
    await expect(initialStateBar).toHaveClass(/\bselected\b/);
  };
  await selectBothInitialBars();
  await expect(trimLeftBtn).toBeEnabled();
  await expect(splitBtn).toBeEnabled();
  await expect(trimRightBtn).toBeEnabled();

  await trimLeftBtn.click();
  await expect.poll(readCutItems).toEqual({
    buffs: [{ id: initial.buffs[0].id, startMs: 4000, endMs: 12000 }],
    states: [{ id: initial.states[0].id, startMs: 4000, endMs: initialStateEndMs }],
  });

  await canvas.focus();
  await page.keyboard.press('Control+z');
  await expect.poll(readCutItems).toEqual(initial);

  // Multi-selected split/trim shortcuts: '\' at 6.00s splits both & selects right tails, ']' trims tails at 8.00s, '[' trims heads at 2.00s.
  await selectBothInitialBars();
  await setCursorSec(6);
  await canvas.focus();
  await page.keyboard.press('\\');
  await expect.poll(async () => {
    const snap = await readCutItems();
    return { buffCount: snap.buffs.length, stateCount: snap.states.length };
  }).toEqual({ buffCount: 2, stateCount: 2 });
  await expect(editor.locator('.buff-bar.selected')).toHaveCount(1);
  await expect(editor.locator('.state-bar.selected')).toHaveCount(1);
  const afterSplit = await readCutItems();
  expect(afterSplit.buffs.map(item => [item.startMs, item.endMs])).toEqual([[0, 6000], [6000, 12000]]);
  expect(afterSplit.states.map(item => [item.startMs, item.endMs])).toEqual([[0, 6000], [6000, initialStateEndMs]]);

  // Both right tails are already selected after split: ']' at 8.00s trims both right tails.
  await setCursorSec(8);
  await canvas.focus();
  await page.keyboard.press(']');
  await expect.poll(async () => {
    const snap = await readCutItems();
    return {
      buffs: snap.buffs.map(item => [item.startMs, item.endMs]),
      states: snap.states.map(item => [item.startMs, item.endMs]),
    };
  }).toEqual({
    buffs: [[0, 6000], [6000, 8000]],
    states: [[0, 6000], [6000, 8000]],
  });

  // Select both left segments and press '[' at 2.00s to trim their start edges.
  await editor.locator(`.buff-bar[data-record-id="${afterSplit.buffs[0].id}"]`).click();
  await editor.locator(`.state-bar[data-record-id="${afterSplit.states[0].id}"]`).click({ modifiers: ['Control'] });
  await setCursorSec(2);
  await canvas.focus();
  await page.keyboard.press('[');
  await expect.poll(async () => {
    const snap = await readCutItems();
    return {
      buffs: snap.buffs.map(item => [item.startMs, item.endMs]),
      states: snap.states.map(item => [item.startMs, item.endMs]),
    };
  }).toEqual({
    buffs: [[2000, 6000], [6000, 8000]],
    states: [[2000, 6000], [6000, 8000]],
  });
  const afterBatchTrim = await readCutItems();

  // Vertical orientation rotates all three cut cluster SVG icons by 90deg.
  await orientChoice.getByRole('button', { name: '竖排', exact: true }).click();
  await expect(cluster).toHaveClass(/\bis-vertical\b/);
  const transforms = await cluster.locator('button svg').evaluateAll(els =>
    els.map(el => getComputedStyle(el).transform),
  );
  expect(transforms).toEqual([
    'matrix(0, 1, -1, 0, 0, 0)',
    'matrix(0, 1, -1, 0, 0, 0)',
    'matrix(0, 1, -1, 0, 0, 0)',
  ]);
  await orientChoice.getByRole('button', { name: '横排', exact: true }).click();
  await expect(cluster).not.toHaveClass(/\bis-vertical\b/);

  // Compact context menu with symmetric trim/split items on both buff and state cards.
  const firstBuffId = afterBatchTrim.buffs[0].id;
  const firstStateId = afterBatchTrim.states[0].id;
  const firstBuffBar = editor.locator(`.buff-bar[data-record-id="${firstBuffId}"]`);
  const firstStateBar = editor.locator(`.state-bar[data-record-id="${firstStateId}"]`);
  const assertCompactCutMenu = async (expectedEnabled: boolean) => {
    const menu = page.locator('[role="menu"]');
    await expect(menu).toBeVisible();
    await expect(menu).toHaveAttribute('data-density', 'compact');
    const menuItemMetrics = await menu.locator('[role="menuitem"]').evaluateAll(els =>
      els.map(el => {
        const style = getComputedStyle(el);
        return { fontSize: style.fontSize, height: style.height };
      }),
    );
    expect(menuItemMetrics.length).toBeGreaterThanOrEqual(3);
    expect(menuItemMetrics.every(metric => metric.fontSize === '12px')).toBe(true);
    expect(menuItemMetrics.every(metric => metric.height === '28px')).toBe(true);
    for (const action of ['trim-start', 'split-at-cursor', 'trim-end']) {
      const item = menu.locator(`[data-action="${action}"]`);
      await expect(item).toBeVisible();
      if (expectedEnabled) await expect(item).toBeEnabled();
      else await expect(item).toBeDisabled();
    }
    return menu;
  };

  await setCursorSec(4);
  await firstBuffBar.click({ button: 'right' });
  const buffMenuInside = await assertCompactCutMenu(true);
  await buffMenuInside.locator('[data-action="trim-end"]').click();
  await expect.poll(async () => (await readCutItems()).buffs.find(item => item.id === firstBuffId)).toEqual({
    id: firstBuffId,
    startMs: 2000,
    endMs: 4000,
  });

  await firstStateBar.click({ button: 'right' });
  const stateMenuInside = await assertCompactCutMenu(true);
  await stateMenuInside.locator('[data-action="trim-start"]').click();
  await expect.poll(async () => (await readCutItems()).states.find(item => item.id === firstStateId)).toEqual({
    id: firstStateId,
    startMs: 4000,
    endMs: 6000,
  });

  // Move playhead outside both cards and verify all three menu actions become disabled.
  await setCursorSec(1);
  await firstBuffBar.click({ button: 'right' });
  await assertCompactCutMenu(false);
  await page.keyboard.press('Escape');
  await expect(page.locator('[role="menu"]')).toHaveCount(0);

  await firstStateBar.click({ button: 'right' });
  await assertCompactCutMenu(false);
  await page.keyboard.press('Escape');
  await expect(page.locator('[role="menu"]')).toHaveCount(0);

  // Header "更多" dropdown also uses compact menu density and 12px / 28px items.
  await timeline.getByRole('button', { name: '更多', exact: true }).click();
  const moreMenu = page.locator('[role="menu"]');
  await expect(moreMenu).toBeVisible();
  await expect(moreMenu).toHaveAttribute('data-density', 'compact');
  const moreMenuItemMetrics = await moreMenu.locator('[role="menuitem"]').evaluateAll(els =>
    els.map(el => {
      const style = getComputedStyle(el);
      return { fontSize: style.fontSize, height: style.height };
    }),
  );
  expect(moreMenuItemMetrics.length).toBeGreaterThan(0);
  expect(moreMenuItemMetrics.every(metric => metric.fontSize === '12px')).toBe(true);
  expect(moreMenuItemMetrics.every(metric => metric.height === '28px')).toBe(true);
  await page.keyboard.press('Escape');
  await expect(page.locator('[role="menu"]')).toHaveCount(0);

  // Markers are removed, Permanent Buffs sits at the end of layer chips (F8), Floating Inspector moved to row 2,
  // 'i' opens the snippet library dialog, and representative button titles carry two-line CelticTooltip text.
  await expect(page.getByRole('button', { name: '标记' })).toHaveCount(0);
  const lastLayerToggle = editor.locator('.layer-chips [data-testid="timeline-layer-toggle"]').last();
  await expect(lastLayerToggle).toHaveAttribute('aria-label', '显示常驻增益');
  await expect(lastLayerToggle).toContainText('F8');
  const snippetsToolBtn = editor.getByRole('button', { name: '轴片段', exact: true });
  await expect(snippetsToolBtn).toContainText('I');
  const floatingToggleBtn = editor.locator('[data-testid="timeline-tool-btn"]', { hasText: '开关浮窗' });
  await expect(floatingToggleBtn).toBeVisible();
  await expect(timeline.locator('.axis-unified-bar').getByRole('button', { name: '开关浮窗' })).toHaveCount(0);

  // Undo and Redo moved from row 1 (.axis-unified-bar) into row 3 (.deck-row-meta .history-cluster).
  const undoBtn = editor.locator('.deck-row-meta [data-testid="timeline-undo"]');
  const redoBtn = editor.locator('.deck-row-meta [data-testid="timeline-redo"]');
  await expect(undoBtn).toBeVisible();
  await expect(redoBtn).toBeVisible();
  await expect(timeline.locator('.axis-unified-bar').getByRole('button', { name: '撤销' })).toHaveCount(0);
  await expect(timeline.locator('.axis-unified-bar').getByRole('button', { name: '重做' })).toHaveCount(0);
  await expect(undoBtn).toBeEnabled();
  await undoBtn.click();
  await expect(redoBtn).toBeEnabled();
  await redoBtn.click();

  const floatingWasPressed = await floatingToggleBtn.getAttribute('aria-pressed');
  await floatingToggleBtn.click();
  await expect(floatingToggleBtn).toHaveAttribute('aria-pressed', floatingWasPressed === 'true' ? 'false' : 'true');
  await floatingToggleBtn.click();
  await expect(floatingToggleBtn).toHaveAttribute('aria-pressed', floatingWasPressed ?? 'false');

  await canvas.focus();
  const permBefore = await lastLayerToggle.getAttribute('aria-pressed');
  await page.keyboard.press('F8');
  await expect(lastLayerToggle).toHaveAttribute('aria-pressed', permBefore === 'true' ? 'false' : 'true');
  await page.keyboard.press('F8');
  await expect(lastLayerToggle).toHaveAttribute('aria-pressed', permBefore ?? 'false');

  await page.keyboard.press('i');
  const snippetLibrary = page.getByRole('dialog', { name: '轴片段库', exact: true });
  await expect(snippetLibrary).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(snippetLibrary).toHaveCount(0);

  const tooltipButtons = [
    timeline.getByRole('button', { name: '轴列表', exact: true }),
    lastLayerToggle,
    editor.getByRole('button', { name: '重复轮次', exact: true }),
    snippetsToolBtn,
    editor.getByRole('button', { name: '全览', exact: true }),
    floatingToggleBtn,
    undoBtn,
    redoBtn,
    editor.getByRole('button', { name: '放大时间轴', exact: true }),
  ];
  for (const button of tooltipButtons) {
    const title = await button.getAttribute('title');
    expect(title).toContain('\n');
  }

  // Gear button opens the shared shortcuts dialog directly without legacy timing/delay settings,
  // and '?' toggles it closed from inside the open native <dialog>.
  await editor.locator('.deck-row-global').getByRole('button', { name: '快捷键设置', exact: true }).click();
  const shortcutsDialog = page.getByRole('dialog', { name: '时间轴快捷键', exact: true });
  await expect(shortcutsDialog).toBeVisible();
  await expect(shortcutsDialog.getByText('操作延迟')).toHaveCount(0);
  await page.keyboard.press('?');
  await expect(shortcutsDialog).toHaveCount(0);

  expect(errors).toEqual([]);
});
