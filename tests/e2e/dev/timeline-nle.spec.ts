import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { createSampleAccount } from '../../helpers/test-fixtures';
import { seedVaultAccount } from '../../helpers/vault-browser';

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
