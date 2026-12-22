import { storageKeyFor } from '@leyline/schema/version';
import { chooseConfigurationRole } from './choose-configuration-role';
import { restoreRecordedNoteSetup } from './recorded-note-setup';
import { expect, type Page, type TestInfo } from '@playwright/test';
import { readFile } from 'node:fs/promises';

export async function inventoryTask(page: Page, info: TestInfo, url = '/') {
  const vaultDbName = storageKeyFor('account-vault');
  const densityKey = storageKeyFor('inventory-density');
  const readActiveVaultRecord = () => page.evaluate(dbName => new Promise<{ account: any; extras: any }>((resolve, reject) => {
    const req = indexedDB.open(dbName, 2);
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction(['meta', 'records'], 'readonly');
      const regReq = tx.objectStore('meta').get('registry');
      regReq.onerror = () => { db.close(); reject(regReq.error); };
      regReq.onsuccess = () => {
        const reg = regReq.result;
        if (!reg?.activeAccountId) { db.close(); reject(new Error('missing vault registry')); return; }
        const recReq = tx.objectStore('records').get(reg.activeAccountId);
        recReq.onerror = () => { db.close(); reject(recReq.error); };
        recReq.onsuccess = () => {
          db.close();
          const entry = recReq.result;
          resolve(entry?.kind === 'vault-record' ? entry.record : entry);
        };
      };
    };
  }), vaultDbName);
  const readActiveAccount = async () => (await readActiveVaultRecord()).account;
  const readActiveAccountJson = async () => JSON.stringify(await readActiveAccount());
  info.setTimeout(Math.max(info.timeout,90000));
  async function unloadFlower() {
    await page.getByRole('dialog',{name:'琴',exact:true}).getByRole('button',{name:'替换生之花',exact:true}).click();
    await page.getByRole('dialog',{name:'选择生之花',exact:true}).getByRole('button',{name:'卸下',exact:true}).click();
  }
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(url);
  await expect(page.getByTestId('workspace-nav-characters')).toHaveAttribute('aria-current', 'page');
  await expect(page.getByText('普通伤害示例轴', { exact: true })).toHaveCount(0);
  await page.getByTestId('workspace-nav-artifacts').click();
  await page.getByRole('button', { name: '莫娜导入', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '导入莫娜圣遗物', exact: true });
  // Transfer the original bytes: WebKit on Windows can lose its native temporary file handle.
  await dialog.getByLabel('导入莫娜圣遗物文件', { exact: true }).setInputFiles({
    name: 'artifacts_mona.json', mimeType: 'application/json', buffer: await readFile('.references/artifacts_mona.json'),
  });
  await expect(dialog.getByLabel('莫娜导入预览', { exact: true })).toContainText('新增 458 件');
  await expect(page.locator('.inventory-card')).toHaveCount(0);
  await dialog.getByRole('button', { name: '确认导入 458 件圣遗物', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(()=>page.locator('.inventory-card').count()).toBeGreaterThan(0);
  await expect(page.locator('.artifact-browser .library-result-count')).toContainText('458 件圣遗物');
  await page.getByRole('button',{name:'排序',exact:true}).click();
  const sortDialog=page.getByRole('dialog',{name:'圣遗物排序',exact:true});
  await expect(sortDialog.getByRole('button',{name:'实装版本',exact:true})).toHaveAttribute('aria-pressed','true');
  await sortDialog.getByRole('button',{name:'等级',exact:true}).click();
  await sortDialog.getByRole('button',{name:'从低到高',exact:true}).click();
  await sortDialog.getByRole('button',{name:'完成',exact:true}).click();
  const visibleCount=await page.locator('.inventory-card').count();
  const expectedLevels=(await readActiveAccount()).artifacts.map((item:{real:{level:number}})=>item.real.level).sort((a:number,b:number)=>a-b).slice(0,visibleCount).map(String);
  await expect(page.locator('.inventory-card .artifact-level')).toHaveText(expectedLevels);
  await page.getByRole('button',{name:'排序',exact:true}).click();await sortDialog.getByRole('button',{name:'重置排序',exact:true}).click();await expect(sortDialog.getByRole('button',{name:'实装版本',exact:true})).toHaveAttribute('aria-pressed','true');await sortDialog.getByRole('button',{name:'导入顺序',exact:true}).click();await sortDialog.getByRole('button',{name:'完成',exact:true}).click();

  const initialCards=await page.locator('.inventory-card').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('aria-label')));
  await page.getByRole('group',{name:'卡片密度'}).getByRole('button',{name:'紧凑',exact:true}).click();
  expect((await page.locator('.inventory-card').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('aria-label')))).slice(0,initialCards.length)).toEqual(initialCards);
  await page.getByRole('group',{name:'卡片密度'}).getByRole('button',{name:'疏松',exact:true}).click();
  await expect(page.locator('.inventory-card footer')).toHaveCount(0);

  // Derive the former unresolved representation from one actual item; never fabricate a player export.
  await page.evaluate(async dbName => {
    const hash = async (value: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))), byte => byte.toString(16).padStart(2,'0')).join('');
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(dbName, 2);
      req.onerror = () => reject(req.error);
      req.onsuccess = () => resolve(req.result);
    });
    try {
      const readTx = db.transaction(['meta', 'records'], 'readonly');
      const reg = await new Promise<any>((resolve, reject) => {
        const r = readTx.objectStore('meta').get('registry'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error);
      });
      const entry = await new Promise<any>((resolve, reject) => {
        const r = readTx.objectStore('records').get(reg.activeAccountId); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error);
      });
      const account = entry.record.account;
      const item = account.artifacts.find((item: { mona?: {sourceSetName?: string} }) => item.mona?.sourceSetName === 'HeavensGift');
      item.real.setId = `mona-unresolved-${await hash('HeavensGift')}`;
      item.mona.setIdentityPending = true;
      item.real.source.fingerprint = await hash(JSON.stringify({ setId: item.real.setId, slot: item.slot, rarity: item.real.rarity, level: item.real.level, main: {stat: item.real.mainStat, value: item.mona.mainValue}, substats: item.real.substats.map(({stat,value}:{stat:string;value:number})=>({stat,value})) }));
      await new Promise<void>((resolve, reject) => {
        const writeTx = db.transaction(['records'], 'readwrite');
        writeTx.oncomplete = () => resolve();
        writeTx.onerror = () => reject(writeTx.error);
        writeTx.objectStore('records').put(entry, reg.activeAccountId);
      });
    } finally {
      db.close();
    }
  }, vaultDbName);
  await page.reload();
  await page.getByTestId('workspace-nav-artifacts').click();
  await page.getByRole('button',{name:'排序',exact:true}).click();await page.getByRole('dialog',{name:'圣遗物排序',exact:true}).getByRole('button',{name:'导入顺序',exact:true}).click();await page.getByRole('dialog',{name:'圣遗物排序',exact:true}).getByRole('button',{name:'完成',exact:true}).click();
  await page.getByRole('button', { name: '核对已导入套装', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('天之美赐');
  await page.getByRole('button', { name: '确认补全 1 件套装身份', exact: true }).click();
  await expect(page.getByRole('button', { name: '核对已导入套装', exact: true })).toHaveCount(0);

  await page.getByRole('button', { name: '生之花', exact: true }).click();
  await expect(page.locator('.artifact-browser .library-result-count')).toContainText('86 件圣遗物');
  await page.getByRole('button',{name:/^筛选/}).click();
  await page.getByRole('group',{name:'筛选主词条',exact:true}).getByRole('button',{name:'暴击率',exact:true}).click();
  await expect(page.locator('.inventory-card')).toHaveCount(0);
  await page.getByRole('group',{name:'筛选主词条',exact:true}).getByRole('button',{name:'全部',exact:true}).click();
  await page.getByRole('dialog',{name:'筛选圣遗物',exact:true}).getByRole('button',{name:'完成',exact:true}).click();
  const secondRow=await page.locator('.inventory-options').evaluate(node=>{const slots=node.querySelector('.slot-tabs')!.getBoundingClientRect(),density=node.querySelector('.density-options')!.getBoundingClientRect();return Math.abs((slots.top+slots.bottom)-(density.top+density.bottom))/2;});expect(secondRow).toBeLessThan(.5);
  await page.screenshot({path:'artifacts/artifact-browser-two-rows.png',fullPage:true});
  const firstFlower = page.locator('.inventory-card').first();
  // Original recorded item 8770563143816081: fixed HP main and percentage HP substat.
  await expect(firstFlower.locator('.summary-main b')).toHaveText('4780');
  await expect(firstFlower.locator('dd')).toHaveText(['5.8%', '11.0%', '10.9%', '17.9%']);
  expect(await page.locator('.inventory-card .stat-label').evaluateAll(nodes => nodes.some(node => node.textContent?.includes('%')))).toBe(false);
  await page.getByRole('group', { name:'卡片密度' }).getByRole('button', { name:'紧凑', exact:true }).click();
  await expect(firstFlower.locator('.compact-main[data-stat=hp] img')).toHaveAttribute('src', /stats\/hp\.svg/);
  await expect(firstFlower.locator('.compact-entry')).toHaveText(['生命值+5.8%', '充能效率+11.0%', '暴击率+10.9%', '暴击伤害+17.9%']);
  await expect(firstFlower.locator('.compact-entry img, .average-count, .roll-count')).toHaveCount(0);
  await expect(firstFlower.locator('dd, .summary-main, .artifact-wearers')).toHaveCount(0);
  await page.locator('.inventory-cards').screenshot({ path:'artifacts/artifact-compact-text-density.png' });
  await page.reload();
  await page.getByTestId('workspace-nav-artifacts').click();
  await page.getByRole('button',{name:'排序',exact:true}).click();await page.getByRole('dialog',{name:'圣遗物排序',exact:true}).getByRole('button',{name:'导入顺序',exact:true}).click();await page.getByRole('dialog',{name:'圣遗物排序',exact:true}).getByRole('button',{name:'完成',exact:true}).click();
  await expect(page.getByRole('group', { name:'卡片密度' }).getByRole('button', { name:'紧凑', exact:true })).toHaveAttribute('aria-pressed','true');
  await page.getByRole('button', { name:'生之花', exact:true }).click();
  await page.getByRole('group', { name:'卡片密度' }).getByRole('button', { name:'疏松', exact:true }).click();
  const cardGeometry=await firstFlower.evaluate(card=>{
    const art=card.querySelector('.artifact-art')!,values=card.querySelector('.artifact-values')!;
    const image=art.getBoundingClientRect(),text=values.getBoundingClientRect();
    const level=card.querySelector('.artifact-level')!,main=card.querySelector('.compact-main')!;
    const dt=card.querySelector('dt')!.getBoundingClientRect(),dd=card.querySelector('dd')!.getBoundingClientRect();
    return {top:Math.abs(image.top-text.top),bottom:Math.abs(image.bottom-text.bottom),gap:dd.left-dt.right,sameBackground:[level,main].every(node=>getComputedStyle(node).backgroundColor===getComputedStyle(art).backgroundColor)};
  });
  expect(cardGeometry.top).toBeLessThan(.5);expect(cardGeometry.bottom).toBeLessThan(.5);
  expect(cardGeometry.gap).toBeGreaterThanOrEqual(12);expect(cardGeometry.sameBackground).toBe(true);
  await page.locator('.inventory-cards').screenshot({ path:'artifacts/artifact-text-density.png' });
  await page.locator('.inventory-card').first().click();
  await expect(page.getByRole('dialog')).toContainText('炉火融炼之心');
  await page.screenshot({ path:'artifacts/artifact-detail-editor.png', fullPage:true });
  await expect(page.getByRole('dialog')).toContainText('4780');
  await expect(page.getByRole('dialog').locator('.roll-count')).toHaveText(['0','1','2','2']);
  await expect(page.getByRole('dialog').locator('.sub-row')).toHaveCount(4);
  await expect(page.getByRole('dialog').getByLabel('主词条数值',{exact:true})).toHaveText('4780');
  await page.getByLabel('强化等级', { exact: true }).fill('16');
  await page.getByText('强化等级',{exact:true}).click();
  await expect(page.getByLabel('强化等级',{exact:true})).toBeFocused();
  await expect(page.getByLabel('强化等级',{exact:true})).toHaveValue('16');
  await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'放弃修改',exact:true}).click();
  await expect(page.locator('.inventory-card').first().locator('.artifact-level')).toHaveText('20');
  await page.locator('.inventory-card').first().click();
  await page.getByLabel('强化等级', { exact: true }).fill('16');
  await page.getByRole('dialog').getByRole('button',{name:'保存',exact:true}).click();
  await expect(page.getByRole('dialog').locator('.artifact-portrait > .artifact-level')).toHaveText('16');
  await expect(page.getByRole('dialog')).toContainText('3967');
  await expect(page.getByRole('dialog').getByText('来源与实物身份', { exact: true })).toHaveCount(0);
  expect((await readActiveAccount()).artifacts.some((item:{real?:{source?:{key?:string}}})=>item.real?.source?.key==='id:8770563143816081')).toBe(true);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.inventory-card').first()).toBeFocused();
  // Choose only real goblets from the current multi-select slot filter.
  await page.getByRole('button',{name:'全部部位',exact:true}).click();
  await page.getByRole('button', { name: '空之杯', exact: true }).click();
  await expect(page.locator('.inventory-card').first()).toBeVisible();
  const previousViewport=page.viewportSize();
  await page.setViewportSize({width:390,height:844});
  await expect.poll(()=>page.locator('.inventory-card').evaluateAll(cards=>cards.filter(card=>{
    const outer=card.getBoundingClientRect();
    return [...card.querySelectorAll('.artifact-values,.artifact-art')].some(part=>{
      const bounds=part.getBoundingClientRect();return bounds.left<outer.left+3 || bounds.right>outer.right-3;
    });
  }).map(card=>card.getAttribute('aria-label')))).toEqual([]);
  await page.screenshot({path:'artifacts/artifact-goblets-readable-mobile.png',fullPage:true});
  if(previousViewport)await page.setViewportSize(previousViewport);
  await page.getByRole('button', { name: '全部部位', exact: true }).click();
  await page.getByLabel('搜索圣遗物', { exact: true }).fill('琴');
  await expect(page.locator('.artifact-browser .library-result-count')).toContainText('0 件圣遗物'); // Original wearer remarks are separate from current equipment.
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: info.outputPath('actual-inventory.png'), fullPage: true });
  await page.getByLabel('搜索圣遗物', { exact: true }).fill('');
  await page.getByRole('button', { name: '导航 账号', exact: true }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出此账号', exact: true }).click();
  const saved = info.outputPath('actual-account.json');
  await (await download).saveAs(saved);
  const savedBytes = await readFile(saved);
  const account = JSON.parse(savedBytes.toString('utf8')).document.accounts[0].account;
  expect(account.artifacts).toHaveLength(458);
  expect(account.artifacts.every((item: { mona?: {setIdentityPending?: boolean} }) => !item.mona?.setIdentityPending)).toBe(true);
  expect(account.characters).toHaveLength(0); // The inventory file cannot invent character builds.
  await page.reload();
  await page.getByTestId('workspace-nav-artifacts').click();
  await page.getByRole('button',{name:'排序',exact:true}).click();await page.getByRole('dialog',{name:'圣遗物排序',exact:true}).getByRole('button',{name:'导入顺序',exact:true}).click();await page.getByRole('dialog',{name:'圣遗物排序',exact:true}).getByRole('button',{name:'完成',exact:true}).click();
  await expect(page.locator('.artifact-browser .library-result-count')).toContainText('458 件圣遗物');
  await page.getByRole('button', { name: '导航 账号', exact: true }).click();
  await page.getByRole('button', { name: '新建账号', exact: true }).click();
  await expect(page.getByRole('button', { name: '圣遗物 0', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '导出圣遗物', exact: true })).toBeDisabled();
  await page.getByLabel('导入账号资料文件', { exact: true }).setInputFiles({
    name: 'actual-account.json', mimeType: 'application/json', buffer: savedBytes,
  });
  const importDialog = page.getByRole('dialog', { name: '导入账号', exact: true });
  await expect(importDialog).toContainText('458 件圣遗物');
  await importDialog.getByRole('button', { name: /^确认覆盖/ }).click();
  await expect(page.getByRole('button', { name: '圣遗物 458', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '导出圣遗物', exact: true })).toBeEnabled();
  expect(await readActiveAccount()).toEqual(account);
  await page.getByRole('button', { name: '新建账号', exact: true }).click();
  await expect(page.getByRole('button', { name: '圣遗物 0', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '导出圣遗物', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: /^切换账号（/ }).click();
  await page.getByRole('dialog', { name: '账号列表', exact: true }).getByRole('button', { name: `切换账号 ${account.name}`, exact: true }).click();
  await expect(page.getByRole('button', { name: '圣遗物 458', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '导出圣遗物', exact: true })).toBeEnabled();
  await page.getByTestId('workspace-nav-artifacts').click();
  await page.getByRole('group', { name:'卡片密度' }).getByRole('button', { name:'紧凑', exact:true }).click();
  await page.getByTestId('workspace-nav-characters').click();
  await restoreRecordedNoteSetup(page);
  await expect(page.locator('.library-result-count')).toHaveText('55 名角色');
  const characterColumns = await page.locator('.character-cards').evaluate(node => getComputedStyle(node).gridTemplateColumns.trim().split(/\s+/).length);
  let checkedCharacters = 0;
  let characterPage = 1;
  while (checkedCharacters < 55) {
    await expect(page.locator('.character-cards > button')).toHaveCount(Math.min(characterColumns * 5, 55 - checkedCharacters));
    const visible = await page.locator('.character-cards > button').count();
    expect(visible).toBeGreaterThan(0);
    await expect(page.locator('.character-card [data-tone=electro]')).toHaveCount(0);
    await expect(page.locator('.character-card [data-state=missing]')).toHaveCount(visible);
    checkedCharacters += visible;
    if (checkedCharacters < 55) {
      await page.getByRole('navigation', { name: '底部列表分页' }).getByRole('button', { name: '下一页', exact: true }).click();
      await expect(page.getByLabel('顶部页码', { exact: true })).toHaveValue(String(++characterPage));
    }
  }
  expect(checkedCharacters).toBe(55);
  await page.getByTestId('workspace-nav-artifacts').click();
  await expect(page.locator('.inventory-card .effective-substat')).toHaveCount(0);
  await page.getByTestId('workspace-nav-characters').click();
  const beforeCollections = await readActiveAccountJson();
  await page.getByTestId('workspace-nav-loadouts').click();
  await expect(page.getByRole('heading',{name:'角色配置',exact:true,level:2})).toHaveCount(0);
  await chooseConfigurationRole(page, '琴');
  await expect(page.locator('.configuration-row')).toHaveCount(1);
  await page.screenshot({path:'artifacts/account-character-loadouts.png',fullPage:true});
  await page.getByRole('button',{name:'查看琴首选配置',exact:true}).click();
  await expect(page.getByRole('dialog',{name:'琴',exact:true})).toBeVisible();
  await page.getByRole('dialog',{name:'琴',exact:true}).getByRole('button',{name:'保存组合',exact:true}).click();
  await expect(page.getByRole('dialog',{name:'保存组合',exact:true})).toBeVisible({ timeout: 25000 });
  await page.getByRole('dialog',{name:'保存组合',exact:true}).getByRole('button',{name:'保存',exact:true}).click();await page.keyboard.press('Escape');
  await page.getByTestId('workspace-nav-combinations').click();
  await expect(page.getByRole('heading',{name:'圣遗物组合',exact:true,level:2})).toHaveCount(0);
  await page.getByLabel('搜索圣遗物组合',{exact:true}).fill('琴');
  await expect(page.locator('.combination-row')).toHaveCount(1);
  await expect(page.locator('.combination-row .equipment-strip-items > .artifact-item-card')).toHaveCount(5);
  await page.getByRole('button',{name:/^查看组合：/}).click();
  await expect(page.getByRole('dialog',{name:'编辑组合',exact:true}).locator('.equipment-list > article')).toHaveCount(5);
  await page.keyboard.press('Escape');
  expect(await readActiveAccountJson()).toBe(beforeCollections);
  await page.screenshot({path:'artifacts/account-artifact-combinations.png',fullPage:true});
  const collectionViewport=page.viewportSize();
  await page.setViewportSize({width:390,height:844});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth)).toBe(false);
  await page.screenshot({path:'artifacts/account-artifact-combinations-mobile.png',fullPage:true});
  if(collectionViewport)await page.setViewportSize(collectionViewport);
  await page.getByTestId('workspace-nav-characters').click();
  await page.getByLabel('搜索账号角色', { exact: true }).fill('琴');
  await expect(page.locator('.character-cards .card-weapon')).toBeVisible();
  await page.locator('.character-cards > button').click();
  await expect(page.locator('.equipment-list .artifact-summary[title*="翠绿之影"]').first()).toBeVisible();
  await expect(page.locator('.equipment-list .artifact-summary.compact')).toHaveCount(5);
  expect(await page.evaluate(key=>localStorage.getItem(key),densityKey)).toBe('compact');
  await expect.poll(() => page.locator('.character-cultivation .characters > img').first().evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true);
  await expect.poll(() => page.locator('.equipment-list .game-icon > img').first().evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true);
  await expect(page.getByLabel('角色等级', { exact: true })).toContainText('90');
  await expect(page.getByRole('button', { name: '选择游戏角色', exact: true })).toHaveCount(0);
  await expect(page.getByLabel('账号基础攻击力', { exact: true })).toHaveCount(0);
  await expect(page.locator('.account-editor')).toBeInViewport();
  const editingRole=page.getByRole('dialog',{name:'琴',exact:true});
  await expect(editingRole.locator('header h2')).toHaveText('琴');
  await expect(editingRole.locator('.effective-stat-picker [data-roll-stat]')).toHaveCount(7);
  await expect(editingRole.locator('.effective-stat-picker .choice-group')).toHaveCount(0);
  await expect(editingRole.getByRole('button',{name:'有效词条攻击力',exact:true})).toHaveCSS('font-weight','700');
  // The note supplies the artifacts; the open level-90, unarmed Jean draft supplies the white ATK.
  const jeanWhiteAttack = 18.62 * 8.739 + 76.4582;
  const jeanAttackEntries=((.082+.053+60/jeanWhiteAttack)/.04955).toFixed(1);
  await expect(editingRole.locator('.effective-stat-picker [data-roll-stat=attack] dd')).toHaveText(`${jeanAttackEntries} 条`);
  await expect(editingRole.locator('.effective-stat-picker [data-roll-stat=critRate] dd')).toHaveText('13.1 条');
  await expect(editingRole.locator('.equipment-actions')).toHaveCount(0);
  const highlighted=await editingRole.locator('.compact-entry.effective-substat .stat-label').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('data-stat')));
  const highlightStyle=await editingRole.locator('.compact-entry.effective-substat').first().evaluate(node=>({background:getComputedStyle(node).backgroundColor,color:getComputedStyle(node).color,expected:getComputedStyle(document.documentElement).getPropertyValue('--element-pyro-deep').trim()}));
  expect(highlightStyle.background).toBe('rgba(0, 0, 0, 0)');expect(highlightStyle.color).toBe('rgb(151, 71, 53)');
  expect(highlighted.length).toBeGreaterThan(0);expect(highlighted.every(stat=>['attack','attackPercent','energyRecharge'].includes(stat!))).toBe(true);
  await expect(editingRole.getByRole('button',{name:'替换生之花',exact:true})).toBeVisible();
  await editingRole.locator('.effective-stat-picker').scrollIntoViewIfNeeded();
  await page.screenshot({path:'artifacts/role-equipment-and-roll-counts.png',fullPage:true});
  await page.screenshot({ path: info.outputPath('role-detail.png'), fullPage: true });
  await page.getByRole('button', { name: '替换生之花', exact: true }).click();
  await expect(page.getByRole('dialog').getByLabel('圣遗物库存浏览')).toContainText('86 件圣遗物');
  await expect(page.getByRole('dialog').getByRole('group',{name:'卡片密度'})).toHaveCount(0);
  await expect(page.getByRole('dialog').locator('.inventory-card .artifact-summary.compact').first()).toBeVisible();
  const sourceOwner = (await readActiveAccount()).characters.find((entry: {name: string; equipment: {flower?: string}}) => entry.name !== '琴' && entry.equipment.flower).id;
  const equipmentPickerWidth=await page.getByRole('dialog',{name:'选择生之花',exact:true}).evaluate(node=>node.getBoundingClientRect().width);
  await page.getByRole('dialog',{name:'选择生之花',exact:true}).getByRole('button',{name:/^筛选/}).click();
  await page.getByLabel('指定角色或装备占用',{exact:true}).click();
  const ownerName=(await readActiveAccount()).characters.find((entry:{id:string})=>entry.id===sourceOwner).name;
  await page.getByRole('group',{name:'指定角色或装备占用选项',exact:true}).getByRole('button',{name:ownerName,exact:true}).click();
  await page.getByRole('button',{name:'完成选择',exact:true}).click();
  await page.getByRole('dialog',{name:'筛选圣遗物',exact:true}).getByRole('button',{name:'完成',exact:true}).click();
  await page.locator('.inventory-card').first().click();
  await expect(page.getByRole('button', { name: '确认转移装备', exact: true })).toHaveCount(0);
  await editingRole.getByRole('button', { name: '还原', exact: true }).click();
  const originalRoleAccount = await readActiveAccountJson();
  const roleDetail = page.getByRole('dialog');
  await unloadFlower();
  expect(await readActiveAccountJson()).toBe(originalRoleAccount);
  await expect(roleDetail.getByRole('button', { name:'保存', exact:true })).toBeEnabled();
  await roleDetail.getByRole('button', { name:'还原', exact:true }).click();
  await expect(roleDetail.getByRole('button', { name:'替换生之花', exact:true })).toBeVisible();
  await unloadFlower();
  await expect(roleDetail.getByRole('button',{name:'有效词条攻击力',exact:true})).toHaveAttribute('aria-pressed','true');
  await roleDetail.getByRole('button',{name:'有效词条暴击率',exact:true}).click();
  await roleDetail.getByRole('button',{name:'有效词条暴击伤害',exact:true}).click();
  await roleDetail.getByRole('button', { name:'另存', exact:true }).click();
  await expect(page.getByLabel('配装方案名称', { exact:true })).toHaveValue(/^琴 \| [\d.]+词条\|[^|]+\|未配武器$/);
  await page.getByRole('button', { name:'确认另存', exact:true }).click();
  expect(await readActiveAccountJson()).toBe(originalRoleAccount);
  await expect.poll(async () => (await readActiveVaultRecord()).extras.loadouts.length).toBeGreaterThan(0);
  const presetId=(await readActiveVaultRecord()).extras.loadouts[0].id;
  await page.getByRole('button',{name:'选择琴配置',exact:true}).click();
  expect(await page.getByRole('dialog',{name:'琴的配置',exact:true}).evaluate(node=>node.getBoundingClientRect().width)).toBe(equipmentPickerWidth);
  await page.screenshot({path:'artifacts/role-configuration-picker.png',fullPage:true});
  await page.getByRole('dialog',{name:'琴的配置',exact:true}).locator('.configuration-row[data-preset-id=""]').getByRole('button',{name:'选择琴首选配置',exact:true}).click();
  await page.getByRole('button',{name:'选择琴配置',exact:true}).click();
  await page.getByRole('dialog',{name:'琴的配置',exact:true}).locator(`[data-preset-id="${presetId}"]`).getByRole('button',{name:'选择琴备选配置',exact:true}).click();
  expect(await readActiveAccountJson()).toBe(originalRoleAccount);
  await expect(roleDetail.locator('.empty-artifact .artifactSlots')).toHaveCount(1);
  await expect(roleDetail.getByRole('button',{name:'设为首选',exact:true})).toHaveCount(0);
  await page.getByRole('button',{name:'选择琴配置',exact:true}).click();
  await page.getByRole('dialog',{name:'琴的配置',exact:true}).getByRole('button',{name:'设琴此配置为首选',exact:true}).click();
  await expect.poll(async () => (await readActiveAccount()).characters.find((entry:{name:string}) => entry.name==='琴')?.equipment.flower).toBeUndefined();
  const adoptedRoleAccount = await readActiveAccount();
  expect(adoptedRoleAccount.characters.find((entry:{name:string}) => entry.name==='琴').equipment.flower).toBeUndefined();
  expect(adoptedRoleAccount.artifacts).toHaveLength(458);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.character-cards > button')).toBeFocused();
  await expect(page.getByLabel('是否显示角色不同配装',{exact:true})).toHaveCount(0);
  await expect(page.locator('.character-cards > button')).toHaveCount(1);
  expect(adoptedRoleAccount.characters).toHaveLength(55);
  await page.getByTestId('workspace-nav-loadouts').click();
  await chooseConfigurationRole(page, '琴');
  await expect(page.locator('.configuration-row')).toHaveCount(2);
  await page.getByRole('button',{name:'查看琴备选配置',exact:true}).click();
  await unloadFlower();
  await roleDetail.getByRole('button',{name:'设琴此配置为首选',exact:true}).click();
  await page.getByRole('dialog',{name:'有未保存的修改',exact:true}).getByRole('button',{name:'继续编辑',exact:true}).click();
  await roleDetail.getByRole('button',{name:'还原',exact:true}).click();
  expect(await readActiveAccount()).toEqual(adoptedRoleAccount);
  await expect(page.getByRole('dialog',{name:'琴',exact:true}).getByRole('button',{name:'选择琴配置',exact:true})).toBeVisible();
  await expect(page.getByRole('dialog',{name:'琴',exact:true}).locator('.equipment-list .artifact-summary')).toHaveCount(5);
  expect(await readActiveAccount()).toEqual(adoptedRoleAccount);
  await unloadFlower();
  await page.getByRole('button',{name:'选择琴配置',exact:true}).click();
  await page.getByRole('dialog',{name:'琴的配置',exact:true}).getByRole('button',{name:'选择琴首选配置',exact:true}).click();
  await expect(page.getByRole('dialog',{name:'有未保存的修改',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'继续编辑',exact:true}).click();
  await expect(page.getByRole('dialog',{name:'琴',exact:true}).getByRole('button',{name:'选择琴配置',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'选择琴配置',exact:true}).click();
  await page.getByRole('dialog',{name:'琴的配置',exact:true}).getByRole('button',{name:'选择琴首选配置',exact:true}).click();
  await page.getByRole('button',{name:'放弃修改',exact:true}).click();
  await page.getByRole('button',{name:'选择琴配置',exact:true}).click();
  await expect(page.getByRole('dialog',{name:'琴的配置',exact:true}).getByRole('button',{name:'选择琴首选配置',exact:true})).toBeDisabled();
  await page.keyboard.press('Escape');
  expect(await readActiveAccount()).toEqual(adoptedRoleAccount);
  await page.keyboard.press('Escape');
  await page.getByTestId('workspace-nav-characters').click();
  await page.getByLabel('搜索账号角色', { exact: true }).fill('琴不存在');
  await expect(page.getByRole('heading',{name:'没有符合条件的角色',exact:true})).toBeVisible();
  await page.getByRole('button', { name: '手动添加', exact: true }).click();

  await expect(page.getByLabel('角色等级', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: '手动添加角色' }).getByRole('button', { name: '保存', exact: true })).toHaveCount(0);
  await page.getByLabel('搜索游戏角色', { exact: true }).fill('琴');
  await expect.poll(() => page.locator('.catalog-browser-options .game-icon > img').first().evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true);
  await page.screenshot({ path: info.outputPath('character-picker.png') });
  for (const name of ['芙宁娜', '丝柯克', '米提亚', '瓦列里']) {
    await page.getByLabel('搜索游戏角色', { exact: true }).fill(name);
    await expect.poll(() => page.locator('.catalog-browser-options .game-icon > img').first().evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true);
    await expect.poll(() => page.locator('.catalog-browser-options .game-icon > img').first().evaluate((image: HTMLImageElement) => {
      const canvas = document.createElement('canvas'); canvas.width = 128; canvas.height = 128;
      const context = canvas.getContext('2d')!; context.drawImage(image,0,0,128,128);
      const pixels = context.getImageData(0,0,128,128).data;
      let opaque = false; for (let index = 3; index < pixels.length; index += 4) if (pixels[index] >= 128) { opaque = true; break; }
      return { width: image.naturalWidth, height: image.naturalHeight, opaque, versioned: image.src.includes('?v=') };
    })).toEqual({ width:128, height:128, opaque:true, versioned:true });
  }
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.getByTestId('workspace-nav-artifacts').click();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: info.outputPath('narrow-inventory.png'), fullPage: true });
  // Manually transcribe one actual item into an empty temporary account; never duplicate it in the imported inventory.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('button', { name: '导航 账号', exact: true }).click();
  await page.getByRole('button', { name: '新建账号', exact: true }).click();
  await page.getByTestId('workspace-nav-artifacts').click();
  await page.getByRole('button', { name: '手动添加圣遗物', exact: true }).click();
  const form = page.getByRole('dialog', { name: '手动添加圣遗物', exact: true });
  const actual = account.artifacts[0];
  await expect(form.getByLabel('圣遗物名称',{exact:true})).toHaveCount(0);
  await form.getByRole('button', { name: '选择套装', exact: true }).click();
  const setName = actual.name.split(' · ')[0];
  await page.getByLabel('搜索套装', { exact: true }).fill(setName);
  await page.getByRole('dialog', { name: '选择套装', exact: true }).getByRole('button', { name: setName, exact: true }).click();
  await form.getByLabel('强化等级', { exact: true }).fill(String(actual.real.level));
  for (let index = 0; index < actual.real.substats.length; index++) {
    const sub = actual.real.substats[index];

    await form.getByLabel(`副词条 ${index+1}`,{exact:true}).click();
    const statName=({hp:'生命值（固定）',hpPercent:'生命值（比例）',attack:'攻击力（固定）',attackPercent:'攻击力（比例）',defense:'防御力（固定）',defensePercent:'防御力（比例）',elementalMastery:'元素精通',energyRecharge:'充能效率',critRate:'暴击率',critDamage:'暴击伤害'} as Record<string,string>)[sub.stat];
    await form.getByRole('group',{name:`副词条 ${index+1}选项`,exact:true}).getByRole('button',{name:statName,exact:true}).click();
    const percentage = !['hp','attack','defense','elementalMastery'].includes(sub.stat);
    await form.getByLabel(`副词条 ${index+1} 数值`,{exact:true}).fill(String(sub.value * (percentage ? 100 : 1)));
  }
  await form.getByRole('button', { name: '预览词条', exact: true }).click();
  await expect(page.locator('.inventory-card')).toHaveCount(0);
  await expect(form.locator('.artifact-preview .artifact-level')).toHaveText(String(actual.real.level));
  await expect(form.locator('.artifact-preview .compact-entry b')).toHaveText(['5.8%', '11.0%', '10.9%', '17.9%']);
  await form.getByRole('button', { name: '确认入库', exact: true }).click();
  await expect(page.locator('.inventory-card')).toHaveCount(1);
  await expect(page.locator('.inventory-card')).not.toContainText('3967');
  await page.getByRole('group', { name:'卡片密度' }).getByRole('button', { name:'疏松', exact:true }).click();
  await expect(page.locator('.inventory-card')).toContainText('3967');
  expect(errors).toEqual([]);
}
