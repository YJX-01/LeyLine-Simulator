import { _electron as electron, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { desktopExecutable } from '../../../tools/lib/build/desktop-location.mjs';
import { sourceFingerprint } from '../../../tools/lib/catalog/source-fingerprint.mjs';

const DATA_ROOT = new URL('../../../src/game-data/data/', import.meta.url);
const ALL_SLOTS = ['flower', 'plume', 'sands', 'goblet', 'circlet'];
const SLOT_TO_MONA = {
  flower: 'flower',
  plume: 'feather',
  sands: 'sand',
  goblet: 'cup',
  circlet: 'head',
};
const SLOT_TO_ENKA = {
  flower: { equipType: 'EQUIP_BRACER', iconIndex: 4 },
  plume: { equipType: 'EQUIP_NECKLACE', iconIndex: 2 },
  sands: { equipType: 'EQUIP_SHOES', iconIndex: 5 },
  goblet: { equipType: 'EQUIP_RING', iconIndex: 1 },
  circlet: { equipType: 'EQUIP_DRESS', iconIndex: 3 },
};
const STAT_TO_MONA = {
  hp: 'lifeStatic',
  hpPercent: 'lifePercentage',
  attack: 'attackStatic',
  attackPercent: 'attackPercentage',
  defense: 'defendStatic',
  defensePercent: 'defendPercentage',
  critRate: 'critical',
  critDamage: 'criticalDamage',
  energyRecharge: 'recharge',
  elementalMastery: 'elementalMastery',
  anemoBonus: 'windBonus',
  pyroBonus: 'fireBonus',
  cryoBonus: 'iceBonus',
  healingBonus: 'cureEffect',
};
const STAT_TO_ENKA = {
  hp: 'FIGHT_PROP_HP',
  hpPercent: 'FIGHT_PROP_HP_PERCENT',
  attack: 'FIGHT_PROP_ATTACK',
  attackPercent: 'FIGHT_PROP_ATTACK_PERCENT',
  critRate: 'FIGHT_PROP_CRITICAL',
  critDamage: 'FIGHT_PROP_CRITICAL_HURT',
  energyRecharge: 'FIGHT_PROP_CHARGE_EFFICIENCY',
  elementalMastery: 'FIGHT_PROP_ELEMENT_MASTERY',
  healingBonus: 'FIGHT_PROP_HEAL_ADD',
  pyroBonus: 'FIGHT_PROP_FIRE_ADD_HURT',
  anemoBonus: 'FIGHT_PROP_WIND_ADD_HURT',
  cryoBonus: 'FIGHT_PROP_ICE_ADD_HURT',
};
const RATIO_STATS = new Set([
  'hpPercent',
  'attackPercent',
  'defensePercent',
  'critRate',
  'critDamage',
  'energyRecharge',
  'anemoBonus',
  'pyroBonus',
  'cryoBonus',
  'healingBonus',
]);

function readJson(relativePath) {
  return JSON.parse(readFileSync(fileURLToPath(new URL(relativePath, DATA_ROOT)), 'utf8'));
}

function buildFixtures() {
  const mainTable = readJson('tables/artifact-main.json');
  const rolls = readJson('tables/artifact-rolls.json');
  const monaAliases = readJson('tables/mona-set-aliases.json').aliases;
  const enkaCatalog = readJson('tables/enka-catalog.json');

  const monaSetName = new Map();
  for (const [alias, setId] of Object.entries(monaAliases)) {
    const prev = monaSetName.get(setId);
    if (!prev || (/^[A-Z]/.test(alias) && !/^[A-Z]/.test(prev))) monaSetName.set(setId, alias);
  }
  const enkaSetId = new Map(Object.entries(enkaCatalog.sets).map(([num, id]) => [id, num]));
  const affixesByKey = new Map();
  for (const [id, entry] of Object.entries(rolls.affixes)) {
    const key = `${entry.rarity}/${entry.stat}`;
    const list = affixesByKey.get(key) ?? [];
    list.push({ id: Number(id), ...entry });
    affixesByKey.set(key, list);
  }
  for (const list of affixesByKey.values()) list.sort((a, b) => a.value - b.value);

  const pickMain = slot => (slot === 'flower' ? 'hp' : slot === 'plume' ? 'attack' : slot === 'sands' ? 'attackPercent' : slot === 'goblet' ? 'anemoBonus' : 'critRate');
  const monaSets = ['gladiatorsfinale', 'viridescentvenerer', 'noblesseoblige', 'emblemofseveredfate'];
  const monaDoc = { version: '1', flower: [], feather: [], sand: [], cup: [], head: [] };
  const sampleSubs = ['critRate', 'critDamage', 'attackPercent', 'energyRecharge'];

  for (let i = 0; i < 20; i++) {
    const slot = ALL_SLOTS[i % ALL_SLOTS.length];
    const mainStat = pickMain(slot);
    const setId = monaSets[i % monaSets.length];
    const position = SLOT_TO_MONA[slot];
    const normalTags = sampleSubs
      .filter(stat => stat !== mainStat)
      .slice(0, 4)
      .map((stat, idx) => {
        const tier = affixesByKey.get(`5/${stat}`)[idx % 4];
        const value = i === 0 && idx === 0 ? tier.value * 2 : tier.value;
        const scale = RATIO_STATS.has(stat) ? 1000000 : 1000;
        return { name: STAT_TO_MONA[stat], value: Math.round(value * scale) / scale };
      });
    const mainVal = mainTable['5'][mainStat][20];
    const mainScale = RATIO_STATS.has(mainStat) ? 1000000 : 1000;
    monaDoc[position].push({
      id: 10001 + i,
      setName: i === 19 ? 'UnknownTestSet' : monaSetName.get(setId),
      position,
      mainTag: { name: STAT_TO_MONA[mainStat], value: Math.round(mainVal * mainScale) / mainScale },
      normalTags,
      omit: false,
      level: 20,
      star: 5,
    });
  }

  const uid = '100000001';
  const avatarSpecs = [
    { id: 10000003, weapon: 11401, icon: 'UI_EquipIcon_Sword_Zephyrus', set: 'viridescentvenerer', goblet: 'anemoBonus' },
    { id: 10000021, weapon: 15401, icon: 'UI_EquipIcon_Bow_Zephyrus', set: 'wandererstroupe', goblet: 'pyroBonus' },
    { id: 10000015, weapon: 11403, icon: 'UI_EquipIcon_Sword_Fossil', set: 'noblesseoblige', goblet: 'cryoBonus' },
    { id: 10000032, weapon: 11401, icon: 'UI_EquipIcon_Sword_Zephyrus', set: 'noblesseoblige', goblet: 'hpPercent' },
  ];
  const enkaPayload = {
    uid,
    ttl: 60,
    playerInfo: { nickname: 'LeyLineTester' },
    avatarInfoList: avatarSpecs.map((spec, avatarIdx) => {
      const entry = enkaCatalog.characters[String(spec.id)];
      const numericSet = enkaSetId.get(spec.set);
      const equipList = ALL_SLOTS.map((slot, slotIdx) => {
        const mainStat = slot === 'flower' ? 'hp' : slot === 'plume' ? 'attack' : slot === 'sands' ? 'attackPercent' : slot === 'goblet' ? spec.goblet : 'critRate';
        const chosen = ['critRate', 'critDamage', 'energyRecharge', 'elementalMastery'].filter(s => s !== mainStat);
        const affixList = chosen.map((stat, idx) => affixesByKey.get(`5/${stat}`)[idx % 4]);
        const extra = affixesByKey.get(`5/${chosen[0]}`)[1];
        const mainValue = mainTable['5'][mainStat][20];
        const fmt = (stat, value) => (RATIO_STATS.has(stat) ? Math.round(value * 1000 + 1e-7) / 10 : Math.round(value + 1e-7));
        return {
          itemId: 90000 + avatarIdx * 10 + slotIdx,
          reliquary: { level: 21, appendPropIdList: [...affixList.map(a => a.id), extra.id] },
          flat: {
            rankLevel: 5,
            itemType: 'ITEM_RELIQUARY',
            icon: `UI_RelicIcon_${numericSet}_${SLOT_TO_ENKA[slot].iconIndex}`,
            equipType: SLOT_TO_ENKA[slot].equipType,
            setId: Number(numericSet),
            reliquaryMainstat: { mainPropId: STAT_TO_ENKA[mainStat], statValue: fmt(mainStat, mainValue) },
            reliquarySubstats: affixList.map((a, idx) => ({
              appendPropId: STAT_TO_ENKA[a.stat],
              statValue: fmt(a.stat, idx === 0 ? a.value + extra.value : a.value),
            })),
          },
        };
      });
      equipList.push({
        itemId: spec.weapon,
        weapon: { level: 90, promoteLevel: 6, affixMap: { [String(spec.weapon + 100000)]: 0 } },
        flat: { rankLevel: 4, itemType: 'ITEM_WEAPON', icon: spec.icon },
      });
      return {
        avatarId: spec.id,
        ...(entry.skillDepotId !== undefined ? { skillDepotId: entry.skillDepotId } : {}),
        propMap: { '4001': { val: '90' }, '1002': { val: '6' } },
        skillLevelMap: {
          [String(entry.skills[0])]: 9,
          [String(entry.skills[1])]: 9,
          [String(entry.skills[2])]: 9,
        },
        equipList,
      };
    }),
  };

  return { monaDoc, uid, enkaPayload };
}

async function readActiveAccount(page, dbName) {
  return page.evaluate(
    targetDb =>
      new Promise((resolve, reject) => {
        const resolveRef = (slot, map) =>
          slot && typeof slot === 'object' && '$ref' in slot && 'k' in slot ? map[slot.k] : slot;
        const rehydrateBuild = (raw, defs) => ({
          ...raw,
          character: resolveRef(raw.character, defs.characters ?? {}),
          weapon: raw.weapon === null ? null : resolveRef(raw.weapon, defs.weapons ?? {}),
          sets: (raw.sets ?? []).map(item => resolveRef(item, defs.sets ?? {})),
          artifactMain: resolveRef(raw.artifactMain, defs.mainStats ?? {}),
        });
        const open = indexedDB.open(targetDb, 2);
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction(['meta', 'records'], 'readonly');
          const regReq = tx.objectStore('meta').get('registry');
          regReq.onerror = () => {
            db.close();
            reject(regReq.error);
          };
          regReq.onsuccess = () => {
            const activeId = regReq.result?.activeAccountId;
            if (!activeId) {
              db.close();
              reject(new Error('missing activeAccountId in account-vault'));
              return;
            }
            const recReq = tx.objectStore('records').get(activeId);
            recReq.onerror = () => {
              db.close();
              reject(recReq.error);
            };
            recReq.onsuccess = () => {
              db.close();
              const entry = recReq.result;
              if (!entry) {
                reject(new Error(`missing vault record for ${activeId}`));
                return;
              }
              const src = entry.kind === 'vault-record' ? entry.record : entry;
              const defs = entry.defs ?? {};
              const account = {
                ...src.account,
                characters: (src.account.characters ?? []).map(ch => ({
                  ...ch,
                  ...(ch.build ? { build: rehydrateBuild(ch.build, defs) } : {}),
                  ...(ch.showcase ? { showcase: { ...ch.showcase, build: rehydrateBuild(ch.showcase.build, defs) } } : {}),
                })),
              };
              resolve(account);
            };
          };
        };
      }),
    dbName,
  );
}

const directory = resolve('artifacts/workspace-desktop-validation');
await mkdir(directory, { recursive: true });
const userData = await mkdtemp(resolve(tmpdir(), 'leyline-workspace-'));
const executable = await desktopExecutable(true);
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const { monaDoc, uid, enkaPayload } = buildFixtures();
const monaPath = resolve(userData, 'sample-mona.json');
await writeFile(monaPath, `${JSON.stringify(monaDoc, null, 2)}\n`, 'utf8');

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
  const vaultDbName = `leyline-account-vault-${version}`;

  page.setDefaultTimeout(15000);
  await app.evaluate(({ BrowserWindow }) => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.setBackgroundThrottling(false);
  });
  page.on('pageerror', error => errors.push(error.message));

  await expect(page.getByTestId('workspace-nav-characters')).toHaveAttribute('aria-current', 'page');
  await page.getByTestId('workspace-nav-artifacts').click();
  await page.getByRole('button', { name: '莫娜导入', exact: true }).click();
  await page.getByLabel('导入莫娜圣遗物文件', { exact: true }).setInputFiles(monaPath);
  await expect(page.getByLabel('莫娜导入预览', { exact: true })).toContainText('新增 20 件');
  expect((await readActiveAccount(page, vaultDbName)).artifacts).toHaveLength(0);

  await page.getByRole('button', { name: '确认导入 20 件圣遗物', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  const before = await readActiveAccount(page, vaultDbName);
  if (before.artifacts.length !== 20 || before.characters.length !== 0) {
    throw new Error('Generated Mona import changed expected counts or invented characters.');
  }

  await expect.poll(() =>
    page.locator('[data-testid="inventory-card"] [data-testid="game-icon"] > img').evaluateAll(images =>
      images.some(image =>
        image instanceof HTMLImageElement
        && image.complete
        && image.naturalWidth > 0
        && image.src.startsWith('leyline://app/assets/game/')))).toBe(true);

  const exportPath = resolve(userData, 'sample-account.json');
  await app.evaluate(({ dialog }, targetPath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: targetPath });
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [targetPath] });
  }, exportPath);

  await page.getByRole('button', { name: '导航 账号', exact: true }).click();
  await page.getByRole('button', { name: '导出此账号', exact: true }).click();
  await expect.poll(async () =>
    JSON.parse(await readFile(exportPath, 'utf8').catch(() => '{}')).document?.accounts?.[0]?.account?.id).toBe(before.id);

  const exportedContent = await readFile(exportPath, 'utf8');
  if (!exportedContent.endsWith('\n')) {
    throw new Error('Native account export did not end with a trailing newline.');
  }
  const exportedAccount = JSON.parse(exportedContent).document.accounts[0].account;
  expect(exportedAccount).toEqual(before);

  await page.getByRole('button', { name: '导入账号', exact: true }).click();
  const importDialog = page.getByRole('dialog', { name: '导入账号', exact: true });
  await expect(importDialog).toContainText('20 件圣遗物');
  await importDialog.getByRole('button', { name: /^确认/ }).click();
  await expect(page.getByRole('button', { name: '圣遗物 20', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '导出圣遗物', exact: true })).toBeEnabled();
  expect(await readActiveAccount(page, vaultDbName)).toEqual(before);

  const nameField = page.getByRole('textbox', { name: '账号名称', exact: true });
  const draftName = `${before.name}（编辑中）`;
  await nameField.fill(draftName);
  await nameField.press('Enter');
  await app.evaluate(({ dialog }) => {
    async function cancelSave() {
      cancelSave.calls += 1;
      return { canceled: true };
    }
    cancelSave.calls = 0;
    dialog.showSaveDialog = cancelSave;
  });

  const saveBtn = page.getByRole('button', { name: '导出此账号', exact: true });
  await saveBtn.click();
  await expect.poll(() => app.evaluate(({ dialog }) => dialog.showSaveDialog.calls)).toBe(1);
  await expect(saveBtn).toBeEnabled();
  await expect(nameField).toHaveValue(draftName);
  expect(await readFile(exportPath, 'utf8')).toBe(exportedContent);

  await page.getByRole('button', { name: '新建账号', exact: true }).click();
  await page.getByTestId('workspace-nav-characters').click();
  await page.getByRole('button', { name: '展柜导入', exact: true }).click();
  const enkaDialog = page.getByRole('dialog', { name: '从角色展柜导入', exact: true });

  await app.evaluate((_, { targetUid, body }) => {
    globalThis.fetch = async url => {
      if (String(url) !== `https://enka.network/api/uid/${targetUid}/`) {
        throw new Error(`Unexpected showcase request: ${String(url)}`);
      }
      return new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
  }, { targetUid: uid, body: JSON.stringify(enkaPayload) });

  await enkaDialog.getByLabel('游戏 UID', { exact: true }).fill(uid);
  await enkaDialog.getByRole('button', { name: '查询角色展柜', exact: true }).click();
  await expect.poll(() => enkaDialog.getByTestId('enka-import-row').count(), { timeout: 25000 }).toBe(4);
  await enkaDialog.getByRole('button', { name: '仅保存展柜', exact: true }).click();
  if ((await readActiveAccount(page, vaultDbName)).characters.length !== 0) {
    throw new Error('Showcase preview wrote before confirmation.');
  }
  await enkaDialog.getByRole('button', { name: '确认导入 4 位角色', exact: true }).click();
  await expect(enkaDialog).toHaveCount(0);

  const publicAccount = await readActiveAccount(page, vaultDbName);
  if (publicAccount.id === before.id || publicAccount.artifacts.length !== 0 || publicAccount.characters.length !== 4) {
    throw new Error('Showcase snapshots crossed account or physical-inventory boundaries.');
  }
  if (errors.length) throw new Error(errors.join('\n'));

  await writeFile(
    resolve(directory, 'report.json'),
    `${JSON.stringify({
      status: 'passed',
      sourceFingerprint: sourceFingerprint(),
      executable,
      userData,
      generatedInventory: 20,
      enkaProfiles: 4,
      checks: [
        'generated-mona-preview-confirm',
        'packaged-offline-image',
        'indexeddb-vault-verification',
        'native-account-save-open',
        'native-save-cancel',
        'mocked-enka-ipc',
        'preview-does-not-write',
        'explicit-snapshot-only',
        'account-isolation',
      ],
    }, null, 2)}\n`,
    'utf8',
  );
  console.log('Packaged desktop account files, assets, IndexedDB vault, and mocked showcase checks passed.');
} finally {
  await app.evaluate(({ BrowserWindow }) => {
    for (const win of BrowserWindow.getAllWindows()) win.destroy();
  }).catch(() => {});
  await app.close();
}
