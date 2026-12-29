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
