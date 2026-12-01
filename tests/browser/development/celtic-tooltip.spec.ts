import { expect, test } from '@playwright/test';

test('suppresses redundant hover tooltips, shows collapsed/icon/truncated tooltips with refined Celtic corners, and floats above dialogs', async ({ page }, info) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/');

  const tooltip = page.locator('.celtic-tooltip[role="tooltip"]');
  const navArtifacts = page.getByTestId('workspace-nav-artifacts');
  const sidebarToggle = page.locator('.sidebar-toggle');

  await expect(navArtifacts).toBeVisible();
  await expect(navArtifacts).toHaveAttribute('title', '圣遗物');
  await expect(sidebarToggle).toHaveAttribute('title', '收起侧栏');

  // 1. Expanded sidebar items show identical visible labels, so no tooltip should pop up.
  await navArtifacts.hover();
  await page.waitForTimeout(350);
  await expect(tooltip).toHaveCount(0);
  // Native OS tooltip must still be suppressed while hovered, and restored on pointer leave.
  await expect(navArtifacts).not.toHaveAttribute('title', /.+/);
  await page.mouse.move(700, 360);
  await expect(navArtifacts).toHaveAttribute('title', '圣遗物');

  await sidebarToggle.hover();
  await page.waitForTimeout(350);
  await expect(tooltip).toHaveCount(0);

  // Clicking a titled control restores its title attribute immediately.
  const navTeam = page.getByTestId('workspace-nav-team');
  await navTeam.click();
  await expect(navTeam).toHaveAttribute('title', '队伍');
  await expect(tooltip).toHaveCount(0);

  // 2. Collapsing the sidebar hides the labels; icon-only items must show the Celtic tooltip.
  await page.getByTestId('workspace-nav-characters').click();
  await sidebarToggle.click();
  await expect(page.locator('.workspace-design')).toHaveClass(/compact/);

  await navArtifacts.hover();
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toHaveClass(/is-ready/);
  await expect(tooltip).toHaveAttribute('data-placement', 'top');
  await expect(tooltip).toContainText('圣遗物');
  await expect(tooltip).toHaveCSS('opacity', '1');

  const tooltipStyles = await tooltip.evaluate(node => {
    const frame = node.querySelector('.celtic-tooltip-frame');
    const corners = Array.from(node.querySelectorAll('.celtic-tooltip-corners i'));
    const line = node.querySelector('.celtic-tooltip-line');
    return {
      cornerCount: corners.length,
      cornerWidth: corners[0] ? parseFloat(getComputedStyle(corners[0]).width) : 0,
      cornerAriaHidden: node.querySelector('.celtic-tooltip-corners')?.getAttribute('aria-hidden'),
      fontSize: line ? parseFloat(getComputedStyle(line).fontSize) : 0,
      frameBorder: frame ? getComputedStyle(frame).borderTopStyle : '',
      box: node.getBoundingClientRect().toJSON(),
    };
  });
  expect(tooltipStyles.cornerCount).toBe(4);
  expect(tooltipStyles.cornerWidth).toBe(18);
  expect(tooltipStyles.cornerAriaHidden).toBe('true');
  expect(tooltipStyles.fontSize).toBeGreaterThanOrEqual(14);
  expect(tooltipStyles.frameBorder).toBe('solid');
  expect(tooltipStyles.box.left).toBeGreaterThanOrEqual(8);
  expect(tooltipStyles.box.top).toBeGreaterThanOrEqual(8);

  await page.screenshot({ path: info.outputPath('celtic-tooltip-sidebar-collapsed.png') });

  // Top-edge collapsed sidebar toggle flips below the anchor cleanly.
  await expect(sidebarToggle).toHaveAttribute('title', '展开侧栏');
  await sidebarToggle.hover();
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toHaveClass(/is-ready/);
  await expect(tooltip).toContainText('展开侧栏');
  await expect(tooltip).toHaveAttribute('data-placement', 'bottom');

  await sidebarToggle.click();
  await expect(page.locator('.workspace-design')).not.toHaveClass(/compact/);

  // 3. Truncated visible text must pop up the full title.
  await page.evaluate(() => {
    const el = document.createElement('div');
    el.id = 'celtic-tooltip-truncated-probe';
    el.title = '这是一条非常长的凯尔特提示文本用于验证截断';
    el.textContent = '这是一条非常长的凯尔特提示文本用于验证截断';
    el.style.cssText = 'position:fixed;left:300px;top:240px;width:96px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:14px;';
    document.body.appendChild(el);
  });
  await page.locator('#celtic-tooltip-truncated-probe').hover();
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toHaveClass(/is-ready/);
  await expect(tooltip).toContainText('这是一条非常长的凯尔特提示文本用于验证截断');
  await page.mouse.move(700, 360);
  await expect(tooltip).toHaveCount(0);
  await page.evaluate(() => document.getElementById('celtic-tooltip-truncated-probe')?.remove());

  // 4. Open a modal dialog: untruncated card names stay quiet, while icon-only close button shows top-layer tooltip.
  await page.getByRole('button', { name: '手动添加', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '手动添加角色', exact: true });
  await expect(dialog).toBeVisible();
  const firstCatalogName = dialog.locator('.catalog-browser-item strong').first();
  await expect(firstCatalogName).toBeVisible();

  await firstCatalogName.hover();
  await page.waitForTimeout(350);
  await expect(tooltip).toHaveCount(0);

  const closeButton = dialog.getByRole('button', { name: '关闭手动添加角色', exact: true });
  await expect(closeButton).toHaveAttribute('title', '关闭手动添加角色');
  await closeButton.hover();

  await expect(tooltip).toBeVisible();
  await expect(tooltip).toHaveClass(/is-ready/);
  await expect(tooltip).toContainText('关闭手动添加角色');
  await expect(tooltip).toHaveAttribute('data-placement', 'bottom');
  await expect(tooltip).toHaveCSS('opacity', '1');

  const dialogTipMetrics = await tooltip.evaluate(node => {
    const rect = node.getBoundingClientRect();
    return {
      left: rect.left,
      right: rect.right,
      top: rect.top,
      bottom: rect.bottom,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
    };
  });
  expect(dialogTipMetrics.left).toBeGreaterThanOrEqual(8);
  expect(dialogTipMetrics.right).toBeLessThanOrEqual(dialogTipMetrics.viewportWidth - 8);
  expect(dialogTipMetrics.top).toBeGreaterThanOrEqual(8);
  expect(dialogTipMetrics.bottom).toBeLessThanOrEqual(dialogTipMetrics.viewportHeight - 8);

  await page.screenshot({ path: info.outputPath('celtic-tooltip-dialog.png') });

  await page.keyboard.press('Escape');
  await expect(tooltip).toHaveCount(0);
});
