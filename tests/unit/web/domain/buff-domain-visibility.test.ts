import { describe, expect, it } from 'vitest';
import {
  collectTeamConsumedConditionalTargets,
  compileCalculation,
  evaluateTimeline,
  spawnBuffsForRecords,
} from '@leyline/engine';
import {
  getArtifactSet,
  getReactionCalculationBundle,
} from '@leyline/game-data';
import {
  builtinAttributeDomains,
  isBuffModifierVisibleInView,
  isCalculatorDamageModifier,
  resolveAttributeDomain,
  type Build,
  type CalculationBundle,
  type Project,
} from '@leyline/schema';
import commonData from '../../../../src/game-data/data/calculation/common.json' with { type: 'json' };
import reactionsData from '../../../../src/game-data/data/calculation/reactions.json' with { type: 'json' };
import {
  addActorFromBuild,
  addSkillAction,
} from '../../../../src/web/src/domain/workbench/project-mutations';
import {
  addTimelineBuff,
  buildTimelineBuffChoices,
  newAxisTiming,
  projectTimelineView,
} from '../../../../src/web/src/domain/timeline';
import { createEmptyProject } from '../../../../src/web/src/domain/workbench/project-mutations';
import { loadTestBuild } from '../../../helpers/timeline-action-fixture';

async function attachArtifactPieces(build: Build, setId: string, pieces: 2 | 4): Promise<Build> {
  const setDef = await getArtifactSet(setId);
  if (!setDef) throw new Error(`Missing artifact set ${setId}`);
  const slots = pieces === 2 ? (['flower', 'plume'] as const) : (['flower', 'plume', 'sands', 'goblet'] as const);
  return {
    ...build,
    sets: [setDef],
    artifacts: slots.map(slot => ({
      id: `${build.character.id}-${setId}-${slot}`,
      setId: setDef.id,
      slot,
      rarity: 5 as const,
      level: 20,
      mainStat: slot === 'flower' ? 'hp' as const : slot === 'plume' ? 'attack' as const : 'attackPercent' as const,
      substats: [{ stat: 'critRate' as const, value: 0.066 }, { stat: 'critDamage' as const, value: 0.132 }],
      inventory: null,
      sourceRefs: [],
    })),
  };
}

describe('attribute domain contract and unified buff view visibility', () => {
  it('declares explicit domain on every canonical attribute and matches builtinAttributeDomains', () => {
    for (const attribute of commonData.attributes) {
      expect(attribute.domain, `common.json missing domain for ${attribute.identity.id}`).toBeDefined();
      expect(builtinAttributeDomains[attribute.identity.id], `builtinAttributeDomains missing ${attribute.identity.id}`).toBe(attribute.domain);
      expect(resolveAttributeDomain(attribute.identity.id)).toBe(attribute.domain);
    }
    for (const attribute of reactionsData.calculation.attributes) {
      expect(attribute.domain, `reactions.json missing domain for ${attribute.identity.id}`).toBe('damage');
      expect(resolveAttributeDomain(attribute.identity.id)).toBe('damage');
    }
    // Positive invariant: core damage & skill-rank attributes stay visible in damage and timeline-combat views.
    for (const target of ['attribute.attackPercent', 'attribute.baseMultiplier', 'attribute.skillTalentLevelBonus', 'target.resistance.electro']) {
      expect(resolveAttributeDomain(target), target).toBe('damage');
      expect(isCalculatorDamageModifier(target), target).toBe(true);
      expect(isBuffModifierVisibleInView(target, 'timeline-combat'), target).toBe(true);
    }
    // Negative invariant: range/exploration/resource attributes (including internal resource caps like lohenWillLimit)
    // are hidden from damage and timeline-combat UI views while staying evaluated by the engine.
    for (const target of [
      'attribute.attackRangeBonus',
      'attribute.impactRangeBonus',
      'attribute.flameReachBonus',
      'attribute.reaction.electro-charged.rangeBonus',
      'attribute.staminaCostReduction.glide',
      'attribute.directEnergyRestored',
      'attribute.elementalSkillCooldownReductionMs',
      'attribute.lohenWillLimit',
    ]) {
      expect(isCalculatorDamageModifier(target), target).toBe(false);
      expect(isBuffModifierVisibleInView(target, 'timeline-combat'), target).toBe(false);
    }
  });

  it('hides non-damage permanent buffs (Yae C2 range, exploration, Anemo resonance) from timeline permanent bars', async () => {
    const [rawYae, rawAmber, rawKazuha, rawJean] = await Promise.all([
      loadTestBuild('yaemiko', 'favoniuscodex'),
      loadTestBuild('amber', 'favoniuswarbow'),
      loadTestBuild('kaedeharakazuha', 'favoniussword'),
      loadTestBuild('jean', 'favoniussword'),
    ]);
    const yaeC2: Build = { ...rawYae, constellation: 2 };
    const project: Project = createEmptyProject(undefined, newAxisTiming());
    const yaeId = addActorFromBuild(project, yaeC2, '八重神子');
    const amberId = addActorFromBuild(project, rawAmber, '安柏');
    const kazuhaId = addActorFromBuild(project, rawKazuha, '枫原万叶');
    addActorFromBuild(project, rawJean, '琴');

    const evaluated = evaluateTimeline(project);
    expect(evaluated.status).not.toBe('invalid');

    const view = projectTimelineView(project, evaluated, undefined, undefined, { showPermanentBuffs: true });
    const yaePermanentIds = view.byActor.get(yaeId)!.buffs.map(bar => bar.meta.effectRef?.id ?? bar.label);
    const amberPermanentIds = view.byActor.get(amberId)!.buffs.map(bar => bar.meta.effectRef?.id ?? bar.label);
    const kazuhaPermanentIds = view.byActor.get(kazuhaId)!.buffs.map(bar => bar.meta.effectRef?.id ?? bar.label);
    const globalPermanentIds = view.globalBuffs.map(bar => bar.meta.effectRef?.id ?? bar.label);

    expect(yaePermanentIds).not.toContain('yaemiko.c2.sesshou-sakura-range');
    expect(amberPermanentIds).not.toContain('amber.stamina-glide');
    expect(kazuhaPermanentIds).not.toContain('kaedeharakazuha.stamina-sprint');
    expect(globalPermanentIds).not.toContain('resonance.anemo');
  }, 20000);

  it('hides exploration and non-damage event buffs from default timeline quick picker while preserving all-combat extensibility', async () => {
    const [kinichBuild, rawJean] = await Promise.all([
      loadTestBuild('kinich', 'favoniusgreatsword'),
      loadTestBuild('jean', 'favoniussword'),
    ]);
    const jeanC2: Build = { ...rawJean, constellation: 2 };
    const project: Project = createEmptyProject(undefined, newAxisTiming());
    const kinichId = addActorFromBuild(project, kinichBuild, '基尼奇');
    const jeanId = addActorFromBuild(project, jeanC2, '琴');

    const combatChoices = buildTimelineBuffChoices(project, kinichId).all;
    expect(combatChoices.some(choice => choice.ref.id === 'kinich.special-gathering-speed')).toBe(false);
    expect(combatChoices.some(choice => choice.ref.id === 'jean.c2.peoples-aegis-speed')).toBe(false);

    // Future opt-in all-combat profile still exposes combat-tempo buffs while keeping exploration excluded.
    const allCombatChoices = buildTimelineBuffChoices(project, kinichId, { profile: 'all-combat' }).all;
    expect(allCombatChoices.some(choice => choice.actorId === jeanId && choice.ref.id === 'jean.c2.peoples-aegis-speed')).toBe(true);
    expect(allCombatChoices.some(choice => choice.ref.id === 'kinich.special-gathering-speed')).toBe(false);
  }, 20000);

  it('dynamically gates damage-conditional ER buffs in timeline by party conversion dependency', async () => {
    const [kaeyaXiphos, rawBennett, raidenBuild] = await Promise.all([
      loadTestBuild('kaeya', 'xiphosmoonlight'),
      loadTestBuild('bennett', 'favoniussword'),
      loadTestBuild('raidenshogun', 'favoniuslance'),
    ]);
    const bennettEmblem2 = { ...(await attachArtifactPieces(rawBennett, 'emblemofseveredfate', 2)), constellation: 2 };

    const plainProject: Project = createEmptyProject(undefined, newAxisTiming());
    const kaeyaPlainId = addActorFromBuild(plainProject, kaeyaXiphos, '凯亚');
    const bennettPlainId = addActorFromBuild(plainProject, bennettEmblem2, '班尼特');
    expect(collectTeamConsumedConditionalTargets(plainProject.candidate.actors).has('attribute.energyRecharge')).toBe(false);
    const plainChoices = buildTimelineBuffChoices(plainProject, kaeyaPlainId).all;
    expect(plainChoices.some(choice => choice.ref.id === 'xiphosmoonlight.team-recharge')).toBe(false);
    expect(plainChoices.some(choice => choice.ref.id === 'bennett.c2-recharge')).toBe(false);
    const plainEval = evaluateTimeline(plainProject);
    expect(plainEval.status).not.toBe('invalid');
    const plainView = projectTimelineView(plainProject, plainEval, undefined, undefined, { showPermanentBuffs: true });
    expect(plainView.byActor.get(bennettPlainId)!.buffs.some(bar => bar.meta.effectRef?.id === 'emblemofseveredfate.static-energyRecharge')).toBe(false);

    const raidenProject: Project = createEmptyProject(undefined, newAxisTiming());
    const kaeyaRaidenId = addActorFromBuild(raidenProject, kaeyaXiphos, '凯亚');
    const bennettRaidenId = addActorFromBuild(raidenProject, bennettEmblem2, '班尼特');
    addActorFromBuild(raidenProject, raidenBuild, '雷电将军');
    expect(collectTeamConsumedConditionalTargets(raidenProject.candidate.actors).has('attribute.energyRecharge')).toBe(true);
    const raidenChoices = buildTimelineBuffChoices(raidenProject, kaeyaRaidenId).all;
    expect(raidenChoices.some(choice => choice.ref.id === 'xiphosmoonlight.team-recharge')).toBe(true);
    const raidenEval = evaluateTimeline(raidenProject);
    expect(raidenEval.status).not.toBe('invalid');
    const raidenView = projectTimelineView(raidenProject, raidenEval, undefined, undefined, { showPermanentBuffs: true });
    expect(raidenView.byActor.get(bennettRaidenId)!.buffs.some(bar => bar.meta.effectRef?.id === 'emblemofseveredfate.static-energyRecharge')).toBe(true);
  }, 20000);

  it('does not auto-spawn pure non-damage buffs on action cast while still spawning mixed damage buffs and keeping legacy saved buffs', async () => {
    const [kaeyaSkyward, rawBarbara, rawZhongli] = await Promise.all([
      loadTestBuild('kaeya', 'skywardblade'),
      loadTestBuild('barbara', 'favoniuscodex'),
      loadTestBuild('zhongli', 'favoniuslance'),
    ]);
    const [barbaraMaiden, zhongliTenacity] = await Promise.all([
      attachArtifactPieces(rawBarbara, 'maidenbeloved', 4),
      attachArtifactPieces(rawZhongli, 'tenacityofthemillelith', 4),
    ]);

    const project: Project = createEmptyProject(undefined, newAxisTiming());
    const kaeyaId = addActorFromBuild(project, kaeyaSkyward, '凯亚');
    const barbaraId = addActorFromBuild(project, barbaraMaiden, '芭芭拉');
    const zhongliId = addActorFromBuild(project, zhongliTenacity, '钟离');

    const kaeyaQ = addSkillAction(project, kaeyaId, 'kaeya.burst', 0);
    const barbaraQ = addSkillAction(project, barbaraId, 'barbara.burst', 2000);
    const zhongliE = addSkillAction(project, zhongliId, 'zhongli.skill', 4000);
    const spawned = spawnBuffsForRecords(project, [kaeyaQ, barbaraQ, zhongliE]);

    expect(spawned.some(buff => buff.buff.id === 'skywardblade.piercing-might')).toBe(false);
    expect(spawned.some(buff => buff.buff.id === 'maidenbeloved.after-cast')).toBe(false);
    // Tenacity 4pc has both attackPercent (damage) and shieldStrength (combat-defense), so it still spawns.
    expect(spawned.some(buff => buff.buff.id === 'tenacityofthemillelith.skill')).toBe(true);

    // Legacy manually-saved non-damage buff still evaluates and renders without breaking saved projects.
    const legacyId = addTimelineBuff(project, {
      actorId: kaeyaId,
      ref: { namespace: 'builtin', id: 'skywardblade.piercing-might' },
      startMs: 500,
      endMs: 12500,
    });
    const evaluated = evaluateTimeline(project);
    expect(evaluated.status).not.toBe('invalid');
    const view = projectTimelineView(project, evaluated);
    expect(view.byActor.get(kaeyaId)!.buffs.some(bar => bar.recordId === legacyId)).toBe(true);
  }, 20000);

  it('excludes conditional global resonances and unmet static-predicate buffs from permanent timeline bars', async () => {
    const [kaeya, ganyuGreatMagic, zhongliFjords, albedo, bennett, xiangling] = await Promise.all([
      loadTestBuild('kaeya', 'favoniussword'),
      loadTestBuild('ganyu', 'thefirstgreatmagic'),
      loadTestBuild('zhongli', 'balladofthefjords'),
      loadTestBuild('albedo', 'favoniussword'),
      loadTestBuild('bennett', 'favoniussword'),
      loadTestBuild('xiangling', 'favoniuslance'),
    ]);

    // 2 Cryo + 2 Geo team: triggers Cryo resonance (conditional aura) and Geo resonance (conditional shielded),
    // has only 2 distinct elements (fails Fjords threeTeamElements), and 2 Cryo members (matches Great Magic gimmick-2 only).
    const cryoGeoProject: Project = createEmptyProject(undefined, newAxisTiming());
    addActorFromBuild(cryoGeoProject, kaeya, '凯亚');
    const ganyuId = addActorFromBuild(cryoGeoProject, ganyuGreatMagic, '甘雨');
    const zhongliId = addActorFromBuild(cryoGeoProject, zhongliFjords, '钟离');
    addActorFromBuild(cryoGeoProject, albedo, '阿贝多');

    const cryoGeoEval = evaluateTimeline(cryoGeoProject);
    expect(cryoGeoEval.status).not.toBe('invalid');
    const cryoGeoView = projectTimelineView(cryoGeoProject, cryoGeoEval, undefined, undefined, { showPermanentBuffs: true });

    // Conditional resonances MUST NOT show up as permanent bars.
    expect(cryoGeoView.globalBuffs.some(bar => bar.meta.permanent && bar.meta.effectRef?.id === 'resonance.cryo')).toBe(false);
    expect(cryoGeoView.globalBuffs.some(bar => bar.meta.permanent && bar.meta.effectRef?.id === 'resonance.geo.damage')).toBe(false);

    // Unmet static team predicate (Fjords requires 3 distinct elements, team only has Cryo + Geo) MUST NOT show as permanent.
    const zhongliPermIds = cryoGeoView.byActor.get(zhongliId)!.buffs.filter(bar => bar.meta.permanent).map(bar => bar.meta.effectRef?.id);
    expect(zhongliPermIds).not.toContain('balladofthefjords.team-elements');

    // Exclusive static team-count tiers (The First Great Magic) MUST only show the matching tier (2 Cryo -> gimmick-2).
    const ganyuPermIds = cryoGeoView.byActor.get(ganyuId)!.buffs.filter(bar => bar.meta.permanent).map(bar => bar.meta.effectRef?.id);
    expect(ganyuPermIds).toContain('thefirstgreatmagic.gimmick-2');
    expect(ganyuPermIds).not.toContain('thefirstgreatmagic.gimmick-1');
    expect(ganyuPermIds).not.toContain('thefirstgreatmagic.gimmick-3');

    // Unconditional Pyro resonance + 3-element Fjords MUST show as permanent when satisfied.
    const pyro3Project: Project = createEmptyProject(undefined, newAxisTiming());
    addActorFromBuild(pyro3Project, bennett, '班尼特');
    addActorFromBuild(pyro3Project, xiangling, '香菱');
    addActorFromBuild(pyro3Project, kaeya, '凯亚');
    const zhongli3Id = addActorFromBuild(pyro3Project, zhongliFjords, '钟离');

    const pyro3Eval = evaluateTimeline(pyro3Project);
    expect(pyro3Eval.status).not.toBe('invalid');
    const pyro3View = projectTimelineView(pyro3Project, pyro3Eval, undefined, undefined, { showPermanentBuffs: true });
    expect(pyro3View.globalBuffs.some(bar => bar.meta.permanent && bar.meta.effectRef?.id === 'resonance.pyro')).toBe(true);
    expect(pyro3View.byActor.get(zhongli3Id)!.buffs.some(bar => bar.meta.permanent && bar.meta.effectRef?.id === 'balladofthefjords.team-elements')).toBe(true);
  }, 20000);

  it('requires explicit domain on attribute definitions in strict calculation bundles', async () => {
    const reactionsBundle = await getReactionCalculationBundle();
    const targetAttr = reactionsBundle.attributes.find(attr => attr.identity.id === 'attribute.attack')!;
    expect(targetAttr.domain).toBe('damage');
    const { domain: _omitted, ...missingDomainAttr } = targetAttr;

    const merged = {
      ...reactionsBundle,
      attributes: [...reactionsBundle.attributes, missingDomainAttr],
    };
    const compiled = compileCalculation(merged);
    expect(compiled.ok).toBe(false);
  });
});
