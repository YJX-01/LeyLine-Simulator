import { storageKeyFor } from '@leyline/schema/version';
import {existsSync,readFileSync} from 'node:fs';
import {test,expect,type Page} from '@playwright/test';
import {chooseConfigurationRole} from '../../helpers/choose-configuration-role';
const releases=JSON.parse(readFileSync('src/game-data/data/tables/catalog-release-metadata.json','utf8'));

const source='.references/enka/uid-107590923.json';
test.skip(!existsSync(source),'Requires the recorded 12-character showcase.');
async function importRecorded(page:Page){
  await page.route('**/api/enka/107590923',route=>route.fulfill({json:JSON.parse(readFileSync(source,'utf8'))}));
  await page.goto('/');await page.getByRole('button',{name:'展柜导入',exact:true}).click();await page.getByLabel('游戏 UID',{exact:true}).fill('107590923');await page.getByRole('button',{name:'查询角色展柜',exact:true}).click();await page.getByRole('button',{name:'同时导入本地库',exact:true}).click();await page.getByRole('button',{name:'确认导入 12 位角色',exact:true}).click();await expect(page.getByRole('dialog')).toHaveCount(0);
}

test('six recorded sets paginate five, cards open directly or by keyboard menu, editing stays fixed and auto names update',async({page})=>{
  test.setTimeout(60000);page.setDefaultTimeout(10000);await page.setViewportSize({width:1440,height:1000});await importRecorded(page);
  const accountKey=storageKeyFor('account'),combinationsKey=storageKeyFor('artifact-combinations');
  const original=await page.evaluate(key=>localStorage.getItem(key),accountKey);
  // Explicitly save six actual showcased sets; no automatic combinations or fabricated player records.
  for(let index=0;index<6;index++){
    await page.locator('.character-cards > button').nth(index).click();const role=page.getByRole('dialog').last();await role.getByRole('button',{name:'展柜',exact:true}).click();await role.getByRole('button',{name:'保存组合',exact:true}).click();const save=page.getByRole('dialog',{name:'保存组合',exact:true});await save.getByRole('button',{name:'保存',exact:true}).click();await expect(save).toHaveCount(0);await page.keyboard.press('Escape');await expect(page.getByRole('dialog')).toHaveCount(0);
  }
  await page.getByTestId('workspace-nav-combinations').click();await expect(page.locator('.combination-row')).toHaveCount(5);await expect(page.locator('.library-result-count')).toHaveText('6 组组合');const countStyle=await page.locator('.library-result-count').evaluate(node=>({font:getComputedStyle(node).fontSize,weight:getComputedStyle(node).fontWeight}));expect(countStyle).toEqual({font:'16px',weight:'700'});
  const top=page.getByRole('navigation',{name:'顶部列表分页',exact:true}),bottom=page.getByRole('navigation',{name:'底部列表分页',exact:true});await expect(top).toBeVisible();await expect(bottom).toBeVisible();await top.getByRole('button',{name:'下一页',exact:true}).click();await expect(page.locator('.combination-row')).toHaveCount(1);await expect(page.getByLabel('底部页码',{exact:true})).toHaveValue('2');await bottom.getByRole('button',{name:'上一页',exact:true}).click();await expect(page.locator('.combination-row')).toHaveCount(5);await expect(page.getByLabel('顶部页码',{exact:true})).toHaveValue('1');await expect(page.getByText('默认折算基准',{exact:true})).toHaveCount(0);await expect(page.locator('.combination-actions')).toHaveCount(0);
  const first=page.locator('.combination-open').first();
  await first.hover();
  await expect(page.locator('.combination-row').first()).toHaveCSS('border-top-color', 'rgb(76, 169, 139)');
  await first.click();const editor=page.getByRole('dialog',{name:'编辑组合',exact:true});const name=editor.getByLabel('组合名称',{exact:true}),initialName=await name.inputValue();const order=()=>editor.locator('.effective-roll-summary > div').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('data-roll-stat')));const before=await order();expect(before).toEqual(['critDamage','critRate','elementalMastery','attack','defense','hp','energyRecharge']);
  const choice=editor.getByRole('button',{name:'有效词条暴击伤害',exact:true});await choice.focus();await choice.press('Space');await expect(choice).toBeFocused();expect(await order()).toEqual(before);await expect(name).not.toHaveValue(initialName);await editor.getByRole('button',{name:'保存',exact:true}).click();await expect(editor).toHaveCount(0);
  await first.focus();await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));await first.press('Shift+F10');await page.getByRole('menuitem',{name:'查看详情',exact:true}).click();await expect(editor).toBeVisible();await name.fill('手动命名的试配');await editor.getByRole('button',{name:'有效词条攻击力',exact:true}).click();await expect(name).toHaveValue('手动命名的试配');await editor.getByRole('button',{name:'自动命名',exact:true}).click();await expect(name).not.toHaveValue('手动命名的试配');await editor.getByRole('button',{name:'还原',exact:true}).click();await page.keyboard.press('Escape');await expect(editor).toHaveCount(0);
  await first.focus();await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));await first.press('Shift+F10');await page.getByRole('menuitem',{name:'删除',exact:true}).click();const deletion=page.getByRole('dialog',{name:'删除组合？',exact:true});await deletion.getByRole('button',{name:'取消',exact:true}).click();await expect(first).toBeFocused();expect(await page.evaluate(key=>JSON.parse(localStorage.getItem(key)!).length,combinationsKey)).toBe(6);expect(await page.evaluate(key=>localStorage.getItem(key),accountKey)).toBe(original);
  await page.screenshot({path:'artifacts/list-combinations-five.png',fullPage:true});await page.getByTestId('workspace-nav-loadouts').click();await expect(page.locator('.configuration-row')).toHaveCount(10);expect(await page.locator('.library-result-count').evaluate(node=>({font:getComputedStyle(node).fontSize,weight:getComputedStyle(node).fontWeight}))).toEqual(countStyle);await top.getByRole('button',{name:'下一页',exact:true}).click();await expect(page.getByLabel('底部页码',{exact:true})).toHaveValue('2');await bottom.getByRole('button',{name:'上一页',exact:true}).click();
  await page.setViewportSize({width:390,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth)).toBe(false);await expect(top).toBeVisible();await expect(bottom).toBeVisible();await page.screenshot({path:'artifacts/list-pagers-mobile.png',fullPage:true});
});

test('weapon choice uses a nested dialog, release order, shared controls and leaves cultivation untouched on cancel',async({page})=>{
  const accountKey=storageKeyFor('account');
  test.setTimeout(60000);page.setDefaultTimeout(10000);await page.setViewportSize({width:1440,height:1000});await importRecorded(page);await page.getByRole('button',{name:'查看菲林斯详情',exact:true}).click();const role=page.getByRole('dialog',{name:'菲林斯',exact:true}),account=await page.evaluate(key=>localStorage.getItem(key),accountKey);const weapon = role.getByRole('button',{name:'更换武器',exact:true});
  await role.getByRole('heading', { name: '菲林斯', exact: true }).hover();
  await expect(weapon.locator('.card-replace-mark')).toBeHidden();
  await weapon.hover();
  await expect(weapon.locator('.card-replace-mark')).toBeVisible();
  await expect(weapon.locator('.card-replace-layer')).toHaveCSS('box-shadow', /rgb\(79, 145, 197\)/);
  await weapon.click();const weapons=page.getByRole('dialog',{name:'选择武器',exact:true});await expect(weapons).toBeVisible();await expect(page.getByRole('dialog')).toHaveCount(2);
  // Fixed catalog observation: Song of the Vigil is the newest polearm in the recorded catalog (7.0).
  await expect(weapons.locator('.catalog-browser-item').first()).toHaveText(releases.weapons.songofthevigil.name);await weapons.getByRole('button',{name:'排序',exact:true}).click();const sorting=page.getByRole('dialog',{name:'目录排序',exact:true});await expect(sorting.getByRole('button',{name:'实装版本',exact:true})).toHaveAttribute('aria-pressed','true');expect(await sorting.getByRole('button',{name:'完成',exact:true}).evaluate(node=>({font:getComputedStyle(node).fontSize,height:node.getBoundingClientRect().height}))).toEqual({font:'16px',height:40});await sorting.getByRole('button',{name:'完成',exact:true}).click();
  await weapons.getByRole('button',{name:'筛选',exact:true}).click();const filtering=page.getByRole('dialog',{name:'筛选目录',exact:true});await filtering.getByRole('button',{name:'五星',exact:true}).click();await filtering.getByRole('button',{name:'完成',exact:true}).click();await weapons.getByLabel('搜索装备武器',{exact:true}).pressSequentially('和璞鸢');await expect(weapons.locator('.catalog-browser-item')).toHaveCount(1);await page.screenshot({path:'artifacts/weapon-picker-shared-dialog.png',fullPage:true});await page.keyboard.press('Escape');await expect(weapons).toHaveCount(0);await expect(role.getByRole('button',{name:'更换武器',exact:true})).toBeFocused();expect(await page.evaluate(key=>localStorage.getItem(key),accountKey)).toBe(account);await page.keyboard.press('Escape');
  await page.getByTestId('workspace-nav-loadouts').click();await page.setViewportSize({width:390,height:844});await chooseConfigurationRole(page,'菲林斯');await page.getByRole('button',{name:'查看菲林斯首选配置',exact:true}).click();await role.getByRole('button',{name:'更换武器',exact:true}).click();expect(await weapons.evaluate(node=>node.scrollWidth>node.clientWidth)).toBe(false);expect(await weapons.evaluate(node=>node.contains(document.activeElement))).toBe(true);await page.screenshot({path:'artifacts/weapon-picker-mobile.png',fullPage:true});
});
