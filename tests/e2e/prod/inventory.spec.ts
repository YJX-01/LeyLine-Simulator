import { expect, test } from '@playwright/test';
import { assertLoadedImages } from '../../helpers/e2e-browser';
import { createSampleMonaExport, serializeMonaExport } from '../../helpers/test-fixtures';
import { clearBrowserState, readActiveAccount } from '../../helpers/vault-browser';

for (const url of ['http://127.0.0.1:5175/', 'http://127.0.0.1:5176/leyline/']) {
  test(`${url}: imports generated Mona inventory and persists across reload`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));

    await clearBrowserState(page, { url });
    await page.reload();

    const monaDoc = createSampleMonaExport(20);
    const featherCount = monaDoc.feather.length;

    await page.getByTestId('workspace-nav-artifacts').click();
    await page.getByRole('button', { name: '莫娜导入', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '导入莫娜圣遗物', exact: true });
    await dialog.getByLabel('导入莫娜圣遗物文件', { exact: true }).setInputFiles({
      name: 'prod-sample-mona.json',
      mimeType: 'application/json',
      buffer: serializeMonaExport(monaDoc),
    });

    await expect(dialog.getByLabel('莫娜导入预览', { exact: true })).toContainText('新增 20 件');
    await dialog.getByRole('button', { name: '确认导入 20 件圣遗物', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    const inventoryRegion = page.getByRole('region', { name: '圣遗物库存浏览', exact: true });
    await expect(inventoryRegion.getByTestId('library-result-count')).toContainText('20 件圣遗物');
    await assertLoadedImages(page, '[data-testid="inventory-card"] img');

    await page.getByRole('group', { name: '筛选圣遗物部位', exact: true })
      .getByRole('button', { name: '死之羽', exact: true })
      .click();
    await expect(inventoryRegion.getByTestId('library-result-count')).toContainText(`${featherCount} 件圣遗物`);

    await page.reload();
    await page.getByTestId('workspace-nav-artifacts').click();
    await expect(inventoryRegion.getByTestId('library-result-count')).toContainText('20 件圣遗物');

    const saved = await readActiveAccount(page);
    expect(saved.artifacts).toHaveLength(20);
    expect(errors).toEqual([]);
  });
}
