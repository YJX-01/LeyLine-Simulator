import { _electron as electron, expect } from '@playwright/test';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { desktopExecutable } from '../../tools/lib/build/desktop-location.mjs';
import { sourceFingerprint } from '../../tools/lib/catalog/source-fingerprint.mjs';

const recorded = process.argv.includes('--recorded');
if (recorded && ['.references/enka/official-example.json', '.references/artifacts_mona.json'].some(path => !existsSync(path))) {
  console.log('Skipped recorded desktop check: original inventory or showcase is unavailable.');
  process.exit(0);
}

const directory = resolve(recorded ? 'artifacts/workspace-desktop-recorded-validation' : 'artifacts/workspace-desktop-validation');
await mkdir(directory, { recursive: true });
const userData = await mkdtemp(resolve(tmpdir(), 'leyline-workspace-'));
const executable = await desktopExecutable(true);
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const app = await electron.launch({
  executablePath: executable,
  args: ['--smoke', `--user-data-dir=${userData}`],
  env,
  timeout: 30000,
});

try {
  const page = await app.firstWindow({ timeout: 30000 });
  const errors = [];
  const { version } = JSON.parse(await readFile(resolve('package.json'), 'utf8'));
  const accountStorageKey = `leyline-account-${version}`;
  const readAccount = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)).document, accountStorageKey);
  page.setDefaultTimeout(15000);
  await app.evaluate(({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows()) {
      window.webContents.setBackgroundThrottling(false);
    }
  });
  page.on('pageerror', error => errors.push(error.message));

  await expect(page.getByTestId('workspace-nav-characters')).toHaveAttribute('aria-current', 'page');
  await page.getByTestId('workspace-nav-artifacts').click();
  await page.getByRole('button', { name: '莫娜导入', exact: true }).click();
  await page.getByLabel('导入莫娜圣遗物文件', { exact: true }).setInputFiles(resolve('.references/artifacts_mona.json'));
  await expect(page.getByLabel('莫娜导入预览', { exact: true })).toContainText('新增 458 件');
  await page.getByRole('button', { name: '确认导入 458 件圣遗物', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  const before = await readAccount();
  if (before.artifacts.length !== 458 || before.characters.length) {
    throw new Error('Actual inventory import changed source counts or invented characters.');
  }
  await expect.poll(
    () => page.locator('.inventory-card .game-icon > img').first().evaluate(
      image => image.complete && image.naturalWidth > 0 && image.src.startsWith('leyline://app/assets/game/'),
    ),
  ).toBe(true);
  await page.screenshot({ path: resolve(directory, 'actual-inventory.png'), fullPage: true });

  const file = resolve(userData, 'actual-account.json');
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath });
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] });
  }, file);

  await page.getByRole('button', { name: '导航 账号', exact: true }).click();
  await page.getByRole('button', { name: '导出此账号', exact: true }).click();
  await expect.poll(
    async () => JSON.parse(await readFile(file, 'utf8').catch(() => '{}')).document?.accounts?.[0]?.account?.id,
  ).toBe(before.id);

  const content = await readFile(file, 'utf8');
  if (
    !content.endsWith('\n')
    || JSON.stringify(JSON.parse(content).document.accounts[0].account) !== JSON.stringify(before)
  ) {
    throw new Error('Native account export changed the actual snapshot or JSON formatting.');
  }

  await page.getByRole('button', { name: '导入账号', exact: true }).click();
  const importDialog = page.getByRole('dialog', { name: '导入账号', exact: true });
  await expect(importDialog).toContainText('458 件圣遗物');
  await importDialog.getByRole('button', { name: /^确认/ }).click();
  await expect(page.getByRole('button', { name: '圣遗物 458', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '导出圣遗物', exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: '复制圣遗物', exact: true })).toBeEnabled();
  if (JSON.stringify(await readAccount()) !== JSON.stringify(before)) {
    throw new Error('Native account round-trip changed inventory IDs or values.');
  }

  const nameField = page.getByRole('textbox', { name: '账号名称', exact: true });
  const draftName = `${before.name}（编辑中）`;
  await nameField.fill(draftName);
  await nameField.press('Enter');
  await app.evaluate(({ dialog }) => {
    async function cancelSave() {
      cancelSave.calls++;
      return { canceled: true };
    }
    cancelSave.calls = 0;
    dialog.showSaveDialog = cancelSave;
  });

  const save = page.getByRole('button', { name: '导出此账号', exact: true });
  await save.click();
  await expect.poll(() => app.evaluate(({ dialog }) => dialog.showSaveDialog.calls)).toBe(1);
  await expect(save).toBeEnabled();
  await expect(nameField).toHaveValue(draftName);
  expect(await readFile(file, 'utf8')).toBe(content);

  // The public showcase is a separate account, never combined with the private Mona inventory.
  await page.getByRole('button', { name: '新建账号', exact: true }).click();
  await page.getByTestId('workspace-nav-characters').click();
  await page.getByRole('button', { name: '展柜导入', exact: true }).click();
  const enka = page.getByRole('dialog', { name: '从角色展柜导入', exact: true });
  let uid = '618285856';
  if (recorded) {
    const rawContent = await readFile(resolve('.references/enka/official-example.json'), 'utf8');
    uid = String(JSON.parse(rawContent).uid);
    await app.evaluate((_, payload) => {
      globalThis.fetch = async url => {
        if (String(url) !== `https://enka.network/api/uid/${payload.uid}/`) {
          throw new Error('Unexpected showcase request.');
        }
        return new Response(payload.content, { status: 200, headers: { 'Content-Type': 'application/json' } });
      };
    }, { uid, content: rawContent });
  }

  await enka.getByLabel('游戏 UID', { exact: true }).fill(uid);
  await enka.getByRole('button', { name: '查询角色展柜', exact: true }).click();
  await expect.poll(() => enka.locator('.import-row').count(), { timeout: 25000 }).toBeGreaterThan(0);
  const imported = await enka.locator('.import-row[aria-pressed=true]').count();
  await enka.getByRole('button', { name: '仅保存展柜', exact: true }).click();
  if ((await readAccount()).characters.length !== 0) {
    throw new Error('Showcase preview wrote before confirmation.');
  }
  await enka.getByRole('button', { name: `确认导入 ${imported} 位角色`, exact: true }).click();
  await expect(enka).toHaveCount(0);

  const publicAccount = await readAccount();
  if (publicAccount.id === before.id || publicAccount.artifacts.length || publicAccount.characters.length !== imported) {
    throw new Error('Showcase snapshots crossed account or physical-inventory boundaries.');
  }
  await page.screenshot({ path: resolve(directory, 'enka-showcase.png'), fullPage: true });
  if (errors.length) {
    throw new Error(errors.join('\n'));
  }

  const report = {
    status: 'passed',
    sourceFingerprint: sourceFingerprint(),
    executable,
    userData,
    actualInventory: 458,
    enkaProfiles: imported,
    rawHashes: [...new Set(publicAccount.characters.map(character => character.showcase.rawHash))],
    checks: [
      'actual-inventory-preview-confirm',
      'packaged-offline-image',
      'native-account-save-open',
      'native-save-cancel',
      recorded ? 'recorded-enka-ipc' : 'live-enka-ipc',
      'preview-does-not-write',
      'explicit-snapshot-only',
      'account-isolation',
    ],
    gap: 'No recorded combat timeline or game damage observation.',
  };
  await writeFile(resolve(directory, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log(`Packaged desktop account files, assets and separate ${recorded ? 'recorded' : 'live'} showcase checks passed.`);
} finally {
  await app.evaluate(({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows()) {
      window.destroy();
    }
  }).catch(() => {});
  await app.close();
}
