import { storageKeyFor } from '@leyline/schema/version';
import {existsSync} from 'node:fs';
import {test,expect,type Locator} from '@playwright/test';
import {prepareRecordedAmberConfiguration} from '../../helpers/recorded-amber-configuration';
import {chooseConfigurationRole} from '../../helpers/choose-configuration-role';
test.skip(!existsSync('.references/enka/official-example.json'),'Requires recorded public showcase.');
test('configurations paginate by row, open in place, compare inside details, and clear safely',async({page})=>{
  test.setTimeout(60000);page.setDefaultTimeout(10000);const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));await page.setViewportSize({width:1920,height:1080});const role=await prepareRecordedAmberConfiguration(page);
  // Five explicit UI trials vary recorded C6 cultivation; they are not claimed player configurations.
  for(const rank of [5,4,3,2,1]){
    await role.getByRole('button',{name:`${rank}命`,exact:true}).click();
    await role.getByRole('button',{name:'另存',exact:true}).click();
    const save=page.getByRole('dialog',{name:'另存角色配装方案',exact:true});
    await expect(save.getByLabel('配装方案名称',{exact:true})).toHaveValue(/\|2染血\+2苍白\|天空之翼$/);
    await save.getByRole('button',{name:'确认另存',exact:true}).click();
    await expect(save).toHaveCount(0);
    await expect(role.getByRole('button',{name:'保存',exact:true})).toBeDisabled();
  }
  const accountKey=storageKeyFor('account'),loadoutsKey=storageKeyFor('character-loadouts');
  await page.keyboard.press('Escape');const original=await page.evaluate(key=>JSON.parse(localStorage.getItem(key)!).document,accountKey);const inventory=JSON.stringify(original.artifacts),showcase=JSON.stringify(original.characters.find((item:{name:string})=>item.name==='安柏').showcase);
  await page.getByTestId('workspace-nav-loadouts').click();const main=page.locator('#workspace-main');await expect(main).toHaveAttribute('aria-label','角色配置');await expect(page.getByRole('heading',{name:'角色配置',exact:true,level:2})).toHaveCount(0);await expect(page.locator('.configuration-row')).toHaveCount(9);await expect(page.getByRole('button',{name:'全部角色',exact:true})).toHaveAttribute('aria-pressed','true');await expect(page.locator('.configuration-kind').first()).toHaveText('首选');await expect(page.getByRole('button',{name:'前往角色库',exact:true})).toHaveCount(0);await expect(page.locator('.configuration-row .configuration-actions')).toHaveCount(0);await expect(page.getByRole('button',{name:/加入对比/})).toHaveCount(0);
  const first = page.locator('.configuration-row').filter({ has: page.getByRole('button', { name: '查看安柏首选配置', exact: true }) });
  const totals=(await page.locator('.configuration-title').allTextContents()).map(title=>Number(title.match(/([\d.]+)词条\|/)?.[1]));
  expect(totals.every(Number.isFinite)).toBe(true);
  expect(totals).toEqual([...totals].sort((a,b)=>b-a));
  await expect(first.locator('.configuration-title')).toContainText('安柏');await expect(first.locator('.configuration-title')).toContainText('首选');
  await expect(first.locator('.configuration-title')).toContainText('|2染血+2苍白|天空之翼');
  expect((await first.locator('.configuration-title').innerText()).split('|')).toHaveLength(3);
  const summary=first.locator('.effective-roll-summary.stacked');const summaryInfo=await summary.evaluate(node=>{const rows=Array.from(node.children);return {selected:rows.map(row=>row.classList.contains('effective')),tops:rows.map(row=>row.getBoundingClientRect().top),fonts:rows.map(row=>getComputedStyle(row).fontSize),colors:rows.map(row=>getComputedStyle(row).color)};});expect(summaryInfo.selected.slice(0,summaryInfo.selected.filter(Boolean).length).every(Boolean)).toBe(true);expect(new Set(summaryInfo.tops).size).toBeGreaterThan(1);expect(summaryInfo.fonts.every(value=>parseFloat(value)>=14)).toBe(true);expect(new Set(summaryInfo.colors).size).toBe(2);
  const side = await first.evaluate(node => getComputedStyle(node).borderInlineStartColor);
  await first.getByRole('button', { name:'查看安柏首选配置', exact:true }).hover();
  await expect(first).toHaveCSS('border-top-color', 'rgb(76, 169, 139)');
  await expect(first).toHaveCSS('border-inline-start-color', side);
  await page.screenshot({path:'artifacts/configuration-browser-all.png',fullPage:true});
  await page.getByRole('group',{name:'卡片密度'}).getByRole('button',{name:'疏松'}).click();
  await expect(page.locator('.configuration-row')).toHaveCount(5);
  await page.getByRole('navigation',{name:'底部列表分页',exact:true}).getByRole('button',{name:'下一页',exact:true}).click();await expect(page.locator('.configuration-row')).toHaveCount(4);await page.getByRole('button',{name:'查看安柏备选配置',exact:true}).first().click();await expect(role).toBeVisible();await expect(main).toHaveAttribute('aria-label','角色配置');await page.keyboard.press('Escape');await expect(page.locator('.configuration-row')).toHaveCount(4);await expect(page.getByLabel('顶部页码',{exact:true})).toHaveValue('2');
  const search=page.getByLabel('搜索角色配置',{exact:true});await search.pressSequentially('没有这套配置');await expect(page.locator('.configuration-row')).toHaveCount(0);await page.getByRole('button',{name:'清除搜索角色配置',exact:true}).click();await expect(search).toBeFocused();await expect(search).toHaveValue('');await expect(page.locator('.configuration-row')).toHaveCount(5);
  await search.pressSequentially('染血的骑士道');
  await expect(first).toBeVisible();
  await page.getByRole('button',{name:'清除搜索角色配置',exact:true}).click();
  const open=page.getByRole('button',{name:'查看安柏首选配置',exact:true});await open.focus();await open.press('Shift+F10');const menu=page.getByRole('menu',{name:'配置操作',exact:true});await menu.getByRole('menuitem',{name:'查看详情',exact:true}).click();await expect(role).toBeVisible();const presets=await page.evaluate(key=>localStorage.getItem(key),loadoutsKey);const select=role.getByLabel('选择对比配置',{exact:true});const candidates=await select.locator('option').evaluateAll(options=>options.map(option=>(option as HTMLOptionElement).value).filter(Boolean));expect(candidates).toHaveLength(5);await select.selectOption(candidates[0]);await expect(role.locator('.comparison-stats tbody tr')).toHaveCount(7);await expect(page.getByRole('dialog')).toHaveCount(1);expect(await page.evaluate(key=>localStorage.getItem(key),loadoutsKey)).toBe(presets);await page.screenshot({path:'artifacts/configuration-detail-inline-comparison.png',fullPage:true});
  await role.getByRole('button',{name:'5命',exact:true}).click();await page.keyboard.press('Escape');await page.getByRole('dialog',{name:'有未保存的修改',exact:true}).getByRole('button',{name:'继续编辑',exact:true}).click();await expect(role.locator('.comparison-stats')).toBeVisible();await page.keyboard.press('Escape');await page.getByRole('button',{name:'放弃修改',exact:true}).click();await expect(main).toHaveAttribute('aria-label','角色配置');
  await page.getByRole('button',{name:'查看安柏首选配置',exact:true}).click();await role.getByRole('button',{name:'选择安柏配置',exact:true}).click();const chooser=page.getByRole('dialog',{name:'安柏的配置',exact:true});await chooser.getByRole('button',{name:'选择安柏备选配置',exact:true}).first().click({button:'right'});await expect(page.getByRole('menu',{name:'配置操作',exact:true})).toBeVisible();await page.getByRole('menuitem',{name:'查看详情',exact:true}).click();await expect(chooser).toHaveCount(0);await expect(role.getByRole('button',{name:'5命',exact:true})).toHaveAttribute('aria-pressed','true');await page.keyboard.press('Escape');
  await expect(role).toHaveCount(0);
  const deleteFromMenu=async(button:Locator)=>{
    await button.scrollIntoViewIfNeeded();
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    await button.click({button:'right'});
    await page.getByRole('menuitem',{name:'删除',exact:true}).click();
  };
  const alternate=page.getByRole('button',{name:'查看安柏备选配置',exact:true}).first();
  await deleteFromMenu(alternate);const confirmation=page.getByRole('dialog',{name:'清除配置？',exact:true});await confirmation.getByRole('button',{name:'取消',exact:true}).click();expect(JSON.parse((await page.evaluate(key=>localStorage.getItem(key),loadoutsKey))! ).document).toHaveLength(5);
  await deleteFromMenu(alternate);await confirmation.getByRole('button',{name:'确认清除',exact:true}).click();await expect(page.locator('.configuration-row')).toHaveCount(5);await expect(page.getByLabel('顶部页码',{exact:true})).toHaveValue('1');expect(JSON.parse((await page.evaluate(key=>localStorage.getItem(key),loadoutsKey))! ).document).toHaveLength(4);
  await deleteFromMenu(open);await expect(confirmation).toContainText('下一份备选将接替首选。');await confirmation.getByRole('button',{name:'确认清除',exact:true}).click();await expect(page.locator('.configuration-row')).toHaveCount(5);const after=await page.evaluate(key=>JSON.parse(localStorage.getItem(key)!).document,accountKey);expect(JSON.stringify(after.artifacts)).toBe(inventory);expect(JSON.stringify(after.characters.find((item:{name:string})=>item.name==='安柏').showcase)).toBe(showcase);expect(after.characters.find((item:{name:string})=>item.name==='安柏').build.constellation).toBe(4);
  await chooseConfigurationRole(page,'甘雨');
  await expect(page.locator('.configuration-title')).toContainText('|4乐团|阿莫斯之弓');
  await chooseConfigurationRole(page,'安柏');await expect(page.locator('.configuration-kind').first()).toHaveText('首选');await page.setViewportSize({width:390,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth)).toBe(false);await page.screenshot({path:'artifacts/configuration-browser-mobile.png',fullPage:true});await page.getByRole('button',{name:'查看安柏首选配置',exact:true}).click();await expect(role).toBeVisible();await expect(main).toHaveAttribute('aria-label','角色配置');await page.keyboard.press('Escape');await expect(page.locator('.configuration-row')).toHaveCount(4);
  await page.getByRole('button',{name:'全部角色',exact:true}).click();
  // Compare tied scores, then count Amber's recorded crit damage while the other scores stay at zero.
  const selectEffectiveStats=(amber:boolean)=>page.evaluate(async(amber)=>{
    // @ts-expect-error Vite browser source URL.
    const { useAccountStore }=await import('/src/stores/account/account.ts');
    // @ts-expect-error Vite browser source URL.
    const { useCharacterLoadoutsStore }=await import('/src/stores/library/character-loadouts.ts');
    const { account }=useAccountStore();
    const loadouts=useCharacterLoadoutsStore();
    for(const character of account.characters)loadouts.setEffectiveStats(account.id,character.id,amber && character.name==='安柏'?['critDamage']:[]);
  },amber);
  await selectEffectiveStats(false);
  await expect(page.locator('.configuration-kind')).toHaveText(['首选','首选','首选','首选','备选']);
  await selectEffectiveStats(true);
  await expect(page.locator('.configuration-kind')).toHaveText(['首选','备选','备选','备选','首选']);
  expect(errors).toEqual([]);
});

test('combination comparison is embedded, uses draft items and does not save implicitly',async({page})=>{
  const accountKey=storageKeyFor('account'),combinationsKey=storageKeyFor('artifact-combinations');
  test.setTimeout(60000);page.setDefaultTimeout(10000);await page.setViewportSize({width:1440,height:1000});const role=await prepareRecordedAmberConfiguration(page);const account=await page.evaluate(key=>localStorage.getItem(key),accountKey);
  // UI trial removes only one recorded item from the draft; actual wearing stays intact.
  await role.getByRole('button',{name:'替换生之花',exact:true}).click();await page.getByRole('dialog',{name:'选择生之花',exact:true}).getByRole('button',{name:'卸下',exact:true}).click();await role.getByRole('button',{name:'保存组合',exact:true}).click();const editor=page.getByRole('dialog',{name:'保存组合',exact:true});const before=await page.evaluate(key=>localStorage.getItem(key),combinationsKey);const compare=editor.getByLabel('选择对比组合',{exact:true});const target=await compare.locator('option').nth(1).getAttribute('value');await compare.selectOption(target!);await expect(editor.locator('.comparison-stats tbody tr')).toHaveCount(7);await expect(editor.locator('.comparison-slot').first()).toContainText('左侧未装备');expect(await page.evaluate(key=>localStorage.getItem(key),combinationsKey)).toBe(before);expect(await page.evaluate(key=>localStorage.getItem(key),accountKey)).toBe(account);await editor.getByRole('button',{name:'保存',exact:true}).click();await page.keyboard.press('Escape');await page.getByRole('button',{name:'放弃修改',exact:true}).click();
  await page.getByTestId('workspace-nav-combinations').click();await expect(page.getByRole('heading',{name:'圣遗物组合',exact:true,level:2})).toHaveCount(0);await expect(page.getByRole('button',{name:/加入对比|对比 2\/2/})).toHaveCount(0);await page.locator('.combination-row').first().getByRole('button',{name:/^查看组合：/}).click();const editing=page.getByRole('dialog',{name:'编辑组合',exact:true});const selector=editing.getByLabel('选择对比组合',{exact:true});await selector.selectOption((await selector.locator('option').nth(1).getAttribute('value'))!);await expect(editing.locator('.comparison-stats tbody tr')).toHaveCount(7);await expect(page.getByRole('dialog')).toHaveCount(1);await page.setViewportSize({width:390,height:844});expect(await editing.evaluate(node=>node.scrollWidth>node.clientWidth)).toBe(false);await page.screenshot({path:'artifacts/combination-detail-comparison-mobile.png',fullPage:true});await editing.getByRole('button',{name:'结束对比',exact:true}).click();await expect(editing.locator('.comparison-stats')).toHaveCount(0);await page.keyboard.press('Escape');expect(await page.evaluate(key=>localStorage.getItem(key),accountKey)).toBe(account);
});
