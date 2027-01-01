import { describe, expect, it } from 'vitest';
import {
  getArtifactSet,
  getCharacter,
  getCharacterActions,
  getWeapon,
} from '@leyline/game-data';
import {
  buildArtifactSetCompendiumView,
  buildCharacterCompendiumView,
  buildWeaponCompendiumView,
  formatTalentDetailTemplate,
} from '../../src/web/src/features/compendium/compendium-model';

describe('compendium-model', () => {
  it('formats all six talent detail template specifiers and clamps level bounds', () => {
    const parameters = [
      { id: 'param1', unit: 'seconds' as const, values: [1.24, 2.56, 3.89] },
      { id: 'param2', unit: 'ratio' as const, values: [0.1234, 0.2567, 0.3891] },
      { id: 'param3', unit: 'seconds' as const, values: [1.234, 2.567, 3.891] },
      { id: 'param4', unit: 'ratio' as const, values: [0.12345, 0.25678, 0.38912] },
      { id: 'param5', unit: 'energy' as const, values: [60, 70, 80] },
      { id: 'param6', unit: 'ratio' as const, values: [0.494, 0.606, 0.749] },
    ];
    expect(formatTalentDetailTemplate('{param1:F1}s', parameters, 1)).toBe('1.2s');
    expect(formatTalentDetailTemplate('{param2:F1P}', parameters, 2)).toBe('25.7%');
    expect(formatTalentDetailTemplate('{param3:F2}s', parameters, 2)).toBe('2.57s');
    expect(formatTalentDetailTemplate('{param4:F2P}', parameters, 3)).toBe('38.91%');
    expect(formatTalentDetailTemplate('{param5:I}', parameters, 0)).toBe('60');
    expect(formatTalentDetailTemplate('{param6:P}', parameters, 99)).toBe('75%');
  });

  it('reports non-contradictory animation and cancel timings when frames and ms diverge', async () => {
    const [aether, citlali] = await Promise.all([
      getCharacter('aether-anemo'),
      getCharacter('citlali'),
    ]);
    const [aetherActions, citlaliActions] = await Promise.all([
      getCharacterActions(aether),
      getCharacterActions(citlali),
    ]);

    const aetherView = buildCharacterCompendiumView(aether, aetherActions, 90, 6, { normal: 10, skill: 10, burst: 10 });
    const aetherNormal1 = aetherView.talents
      .find(t => t.category === 'normal')!
      .actions.find(a => a.id === 'aether-anemo.normal.1')!;
    expect(aetherNormal1.animFrames).toBe(28);
    expect(aetherNormal1.animMs).toBe(467);
    expect(aetherNormal1.durationMs).toBe(467);
    expect(aetherNormal1.earliestCancelFrames).toBe(13);
    expect(aetherNormal1.earliestCancelMs).toBe(217);
    expect(aetherNormal1.cancelAfterMs).toBe(283);

    const citlaliView = buildCharacterCompendiumView(citlali, citlaliActions, 90, 6, { normal: 10, skill: 10, burst: 10 });
    const citlaliBurst = citlaliView.talents
      .find(t => t.category === 'burst')!
      .actions.find(a => a.id === 'citlali.burst')!;
    expect(citlaliBurst.animFrames).toBe(113);
    expect(citlaliBurst.animMs).toBe(1883);
    expect(citlaliBurst.durationMs).toBe(3867);
    expect(citlaliBurst.earliestCancelFrames).toBe(110);
    expect(citlaliBurst.earliestCancelMs).toBe(1833);
    expect(citlaliBurst.cancelAfterMs).toBe(1833);
  });

  it('projects furina with aligned A/E/Q, independent talent scaling, C6 actions, fanfare C2 tag, exploration passive, and summons', async () => {
    const character = await getCharacter('furina');
    const actions = await getCharacterActions(character);
    const viewLv1 = buildCharacterCompendiumView(character, actions, 90, 6, { normal: 1, skill: 1, burst: 1 });
    const viewLv10 = buildCharacterCompendiumView(character, actions, 90, 6, { normal: 1, skill: 1, burst: 10 });

    expect(viewLv10.header.name).toBe('芙宁娜');
    expect(viewLv10.header.element).toBe('hydro');
    expect(viewLv10.stats.some(row => row.isSpecialized && row.label === '突破 暴击率')).toBe(true);

    const normal = viewLv10.talents.find(t => t.category === 'normal')!;
    const skill = viewLv10.talents.find(t => t.category === 'skill')!;
    const burst = viewLv10.talents.find(t => t.category === 'burst')!;
    const burstLv1 = viewLv1.talents.find(t => t.category === 'burst')!;

    expect(normal.shortLabel).toBe('A');
    expect(skill.shortLabel).toBe('E');
    expect(burst.shortLabel).toBe('Q');
    expect(burst.energyText).toBe('60');
    expect(burst.cooldownText).toBeDefined();
    expect(burst.details).not.toEqual(burstLv1.details);
    expect(skill.details).toEqual(viewLv1.talents.find(t => t.category === 'skill')!.details);

    const c6Normal = normal.actions.find(action => action.id === 'furina.normal.1.center');
    expect(c6Normal).toBeDefined();
    expect(c6Normal?.tags).toContain('6命');

    const skillAction = skill.actions.find(action => action.id === 'furina.skill');
    expect(skillAction?.detail.summonCadences.length).toBeGreaterThanOrEqual(3);

    const fanfare = burst.buffs.find(buff => buff.id === 'furina.fanfare');
    expect(fanfare).toBeDefined();
    expect(fanfare?.metaTag).toBe('持续 18 秒');
    expect(fanfare?.extraTags).toContain('含 2命 效果');
    expect(fanfare?.value).toContain('当前气氛值');
    expect(fanfare?.value).toContain('每点超过上限的气氛值 +0.35%');
    expect(fanfare?.value).not.toContain('furina.fanfarePoints');
    expect(fanfare?.value).not.toBe(burstLv1.buffs.find(buff => buff.id === 'furina.fanfare')?.value);

    const explorationPassive = viewLv10.passives[2];
    expect(explorationPassive.buffs[0]?.extraTags).toContain('探索');

    expect(viewLv10.constellations).toHaveLength(6);
    expect(viewLv10.constellations[2].bonusTags).toContain('元素爆发等级 +3');
    expect(viewLv10.constellations[4].bonusTags).toContain('元素战技等级 +3');
    expect(viewLv10.constellations[5].hits.length).toBeGreaterThan(0);
    expect(viewLv10.constellations[5].buffs.length).toBeGreaterThan(0);
  });

  it('projects skirk, hutao, odette, aether-anemo state machines, and kamisatoayaka unattached dash', async () => {
    const [skirk, hutao, odette, aether, ayaka] = await Promise.all([
      getCharacter('skirk'),
      getCharacter('hutao'),
      getCharacter('odette'),
      getCharacter('aether-anemo'),
      getCharacter('kamisatoayaka'),
    ]);
    const [skirkActions, hutaoActions, odetteActions, aetherActions, ayakaActions] = await Promise.all([
      getCharacterActions(skirk),
      getCharacterActions(hutao),
      getCharacterActions(odette),
      getCharacterActions(aether),
      getCharacterActions(ayaka),
    ]);

    const skirkView = buildCharacterCompendiumView(skirk, skirkActions, 90, 6, { normal: 10, skill: 10, burst: 10 });
    expect(skirkView.passives).toHaveLength(3);

    const hutaoView = buildCharacterCompendiumView(hutao, hutaoActions, 90, 6, { normal: 10, skill: 10, burst: 10 });
    expect(hutaoView.stats.some(row => row.isSpecialized && row.label === '突破 暴击伤害')).toBe(true);

    const odetteView = buildCharacterCompendiumView(odette, odetteActions, 90, 6, { normal: 10, skill: 10, burst: 10 });
    const odetteSkill = odetteView.talents.find(t => t.category === 'skill')!;
    expect(odetteSkill.actions.find(a => a.id === 'odette.skill')?.label).toBe('E');
    expect(odetteSkill.actions.find(a => a.id === 'odette.skill.special')?.label).toBe('特E');
    expect(odetteSkill.actions.find(a => a.id === 'odette.c1.finale-conduct')?.label).toBe('一命额外强化E星超导');
    expect(odetteView.passives[0]?.buffs[0]?.value).toContain('上限 60%');

    const aetherView = buildCharacterCompendiumView(aether, aetherActions, 90, 6, { normal: 10, skill: 10, burst: 10 });
    const aetherSkill = aetherView.talents.find(t => t.category === 'skill')!;
    const vortexAction = aetherSkill.actions.find(a => a.id === 'aether-anemo.skill');
    expect(vortexAction?.detail.states.some(state => state.key === 'aether-anemo.palmVortexActive')).toBe(true);
    expect(aetherView.hasOtherDerivatives).toBe(true);
    expect(aetherView.otherDerivatives.buffs.length).toBeGreaterThan(0);

    const ayakaView = buildCharacterCompendiumView(ayaka, ayakaActions, 90, 6, { normal: 10, skill: 10, burst: 10 });
    expect(ayakaView.hasOtherDerivatives).toBe(true);
    expect(ayakaView.otherDerivatives.actions.some(a => a.id === 'kamisatoayaka.dash')).toBe(true);
  });

  it('projects weapons including refinement scaling, onDamage triggers, and character-restricted items', async () => {
    const [homa, favonius, descension, winters, lithic, chainbreaker] = await Promise.all([
      getWeapon('staffofhoma'),
      getWeapon('favoniussword'),
      getWeapon('swordofdescension'),
      getWeapon('wintersheavyheart'),
      getWeapon('lithicspear'),
      getWeapon('chainbreaker'),
    ]);

    const homaR1 = buildWeaponCompendiumView(homa, 90, 6, 1);
    const homaR5 = buildWeaponCompendiumView(homa, 90, 6, 5);
    expect(homaR1.baseAttack).toBe(608);
    expect(homaR1.substat?.label).toBe('暴击伤害');
    expect(homaR1.buffs.length).toBeGreaterThan(0);
    expect(homaR1.buffs.map(b => b.value)).not.toEqual(homaR5.buffs.map(b => b.value));

    const favR1 = buildWeaponCompendiumView(favonius, 90, 6, 1);
    const favR5 = buildWeaponCompendiumView(favonius, 90, 6, 5);
    expect(favR1.buffs[0]?.note).toContain('60%');
    expect(favR1.buffs[0]?.metaTag).toBe('冷却 12 秒');
    expect(favR5.buffs[0]?.note).toContain('100%');
    expect(favR5.buffs[0]?.metaTag).toBe('冷却 6 秒');

    const descView = buildWeaponCompendiumView(descension, 90, 6, 1);
    expect(descView.maxRefinement).toBe(1);
    expect(descView.buffs.some(b => b.id === 'swordofdescension.traveler-platform')).toBe(true);
    expect(descView.hits.some(h => h.hitId === 'swordofdescension.descent')).toBe(true);

    const wintersView = buildWeaponCompendiumView(winters, 90, 6, 1);
    expect(wintersView.buffs.find(b => b.id === 'wintersheavyheart.cryo-mastery')?.value)
      .toBe('每名冰元素队员 元素精通 +24（上限 96）');
    expect(wintersView.buffs.find(b => b.id === 'wintersheavyheart.gleam-mastery')?.value)
      .toBe('每名冰、雷元素队员 元素精通 +20（上限 80）');
    expect(buildWeaponCompendiumView(lithic, 90, 6, 1).buffs[0]?.value)
      .toBe('每名璃月队员 攻击力 +7%（上限 28%）；每名璃月队员 暴击率 +3%（上限 12%）');
    expect(buildWeaponCompendiumView(chainbreaker, 90, 6, 1).buffs.find(b => b.id === 'chainbreaker.eligible-attack')?.value)
      .toBe('每名符合条件队员 攻击力 +4.8%（上限 19.2%）');
  });

  it('projects artifact sets including 2/4-piece effects, triggered hits, and 1-piece sets', async () => {
    const [golden, clam, prayers] = await Promise.all([
      getArtifactSet('goldentroupe'),
      getArtifactSet('oceanhuedclam'),
      getArtifactSet('prayersforillumination'),
    ]);

    const goldenView = buildArtifactSetCompendiumView(golden);
    expect(goldenView.pieces).toHaveLength(5);
    expect(goldenView.effectGroups.map(g => g.pieces)).toEqual([2, 4]);

    const clamView = buildArtifactSetCompendiumView(clam);
    expect(clamView.effectGroups[0]?.buffs.length).toBeGreaterThan(0);
    expect(clamView.effectGroups[1]?.hits.some(h => h.hitId === 'oceanhuedclam.bubble')).toBe(true);

    const prayersView = buildArtifactSetCompendiumView(prayers);
    expect(prayersView.pieces).toHaveLength(1);
    expect(prayersView.effectGroups.map(g => g.pieces)).toEqual([1]);
    expect(prayersView.effectGroups[0]?.buffs[0]?.extraTags).toContain('非伤害');
  });
});
