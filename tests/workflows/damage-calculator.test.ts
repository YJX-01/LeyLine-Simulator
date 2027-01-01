import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope } from 'vue';
import {
  calculatorAbsorbedElementSpec,
  calculatorApplicableHitInputs,
  calculatorBuffChecked,
  calculatorCritProject,
  calculatorFactPreset,
  calculatorIntervals,
  calculatorMainPageEventFields,
  calculatorSelectableRadiance,
  compareTimelineLoadouts,
  createDefaultEnemy,
  enableCalculatorBuff,
  evaluateCalculatorBuffChoices,
  evaluateCalculatorSingleHit,
  evaluateDamage,
  evaluateSingleHit,
  evaluateTimeline,
  grantedBuildEffects,
  nextTimelineRecordId,
  prepareCalculatorEvaluationProject,
  presetCalculatorHitInputs,
  reconcileCalculatorHitState,
  resolveBuffSelection,
  setCalculatorCondition,
  spawnBuffsForRecords,
} from '@leyline/engine';
import {
  DATA_VERSION,
  getArtifactMain,
  getArtifactSet,
  getBuildSources,
  getCharacter,
  getCharacterActions,
  getReactionCalculationBundle,
  getWeapon,
  stellarSwirlCoefficients,
} from '@leyline/game-data';
import {
  characterHitRef,
  createTalentRankReader,
  findBuildHit,
  projectSchema,
  putHitFact,
  subjectFacts,
  type ArtifactMainTable,
  type ArtifactSetDefinition,
  type AxisResponse,
  type Build,
  type CalculationBundle,
  type DamageCalculatorDocument,
  type DamageRequest,
  type Project,
  type RequiredInput,
} from '@leyline/schema';
import { hitOrdinaryReactions } from '@leyline/schema/hit-bindings';
import { useCalculatorEvaluation } from '../../src/web/src/entities/combat/ui/use-calculator-evaluation';
import { createAccount } from '../../src/web/src/entities/account/model/account';
import {
  calculatorSnapshotDraft,
  displaySnapshotArtifact,
  relinkSnapshotInventory,
} from '../../src/web/src/entities/account/model/loadouts';
import {
  applyBuffCardTier,
  applyCalculatorBuffs,
  buffValueTone,
  buildCalculatorBuffCards,
  buildDamageFormulaTree,
  calculatorBuffChoices,
  calculatorHitChoices,
  calculatorRequest,
  collectBuffEffectReadouts,
  createDamageCalculation,
  describeBuffEffectPart,
  formatMergedEffectParts,
  parseDamageCalculator,
  summarizeBuffGrantsForTimeline,
} from '../../src/web/src/entities/combat';
import { packDocument } from '../../src/web/src/shared/lib/content-document';
import {
  hydrateProjectActorActions,
  openDamageCalculatorFile,
  syncCalculatorDocumentBuiltins,
  syncProjectBuiltinDefinitions,
} from '../../src/web/src/entities/combat/project/hydration';
import { useCalculatorSources } from '../../src/web/src/entities/project/ui/use-calculator-sources';
import type { AxisRequest } from '../../src/web/src/entities/project/timeline/timeline-task';
import {
  addActorFromBuild,
  addSelectedHit,
  addSingleContributorReaction,
  addSkillHit,
  createEmptyProject,
  removeProjectActor,
} from '../../src/web/src/entities/combat/project/mutations';
import {
  deleteSavedDamage,
  deleteSavedDamageByAccount,
  listSavedDamage,
  loadSavedDamage,
  resetMemorySavedDamageForTests,
  saveDamageSnapshot,
} from '../../src/web/src/entities/account/storage/saved-damage';
import { createLegalArtifact } from '../helpers/test-fixtures';
import { hpFacts } from '../helpers/timeline-fixtures';

let artifactMain: ArtifactMainTable;
let sources: Pick<Build, 'sources' | 'artifactMainSourceRefs'>;
let reactionRules: CalculationBundle;
let noblesseSet: ArtifactSetDefinition;
let gladSet: ArtifactSetDefinition;

const buildCache = new Map<string, Build>();

async function cachedBuild(
  characterId: string,
  weaponId: string,
  options: { constellation?: number; refinement?: number; setId?: string; setPieces?: number; level?: number; ascension?: number; weaponLevel?: number; weaponAscension?: number } = {},
): Promise<Build> {
  const key = JSON.stringify([characterId, weaponId, options]);
  const existing = buildCache.get(key);
  if (existing) return structuredClone(existing);
  const [character, weapon, set] = await Promise.all([
    getCharacter(characterId),
    getWeapon(weaponId),
    options.setId ? getArtifactSet(options.setId) : Promise.resolve(undefined),
  ]);
  const pieces = options.setPieces ?? (set ? 4 : 0);
  const built: Build = {
    kind: 'calculation-build',
    ...structuredClone(sources),
    dataVersion: character.dataVersion,
    character,
    weapon,
    sets: set ? [set] : [],
    artifacts: [],
    artifactMain,
    level: options.level ?? 90,
    ascension: options.ascension ?? 6,
    constellation: options.constellation ?? 0,
    talents: { normal: 10, skill: 10, burst: 10 },
    weaponLevel: options.weaponLevel ?? (weapon.rarity >= 3 ? 90 : 70),
    weaponAscension: options.weaponAscension ?? (weapon.rarity >= 3 ? 6 : 4),
    refinement: options.refinement ?? 1,
    ...(set && pieces > 0 ? { theoreticalSetSlots: set.slots.slice(0, pieces).map(slot => ({ slot, setId: set.id })) } : {}),
  };
  buildCache.set(key, built);
  return structuredClone(built);
}

function enableEffects(project: Project, actorId: string, recordId: string, effectIds: readonly string[]): Project {
  const record = project.timeline.find(entry => entry.id === recordId)!;
  const damage = structuredClone(record.damage!);
  const choices = calculatorBuffChoices(project, actorId, damage, record.timeMs, recordId);
  const changes = new Map<string, boolean>();
  for (const id of effectIds) {
    const choice = choices.find(entry => entry.effect.id === id);
    expect(choice, `missing buff ${id}`).toBeDefined();
    enableCalculatorBuff(choice!, damage, {}, actorId);
    expect(calculatorBuffChecked(choice!, damage, true)).toBe(true);
    changes.set(choice!.id, true);
  }
  const selected = resolveBuffSelection(choices, damage, {}, actorId, changes);
  const applied = applyCalculatorBuffs(project, damage, choices, selected, record.timeMs, recordId);
  applied.project.timeline.find(entry => entry.id === recordId)!.damage = { ...damage, effectApplications: applied.applications };
  return applied.project;
}

function evalModes(project: Project, actorId: string, recordId: string) {
  const prepared = prepareCalculatorEvaluationProject(project, actorId, recordId);
  const critRes = evaluateTimeline(calculatorCritProject(prepared, recordId, 'critical'));
  const expRes = evaluateTimeline(calculatorCritProject(prepared, recordId, 'expected'));
  const critical = critRes.points.find(p => p.id === recordId)?.value ?? NaN;
  const expected = expRes.points.find(p => p.id === recordId)?.value ?? NaN;
  expect(Number.isFinite(critical) && critical > 0).toBe(true);
  expect(Number.isFinite(expected) && expected > 0).toBe(true);
  return { prepared, critical, expected, critRes, expRes };
}

beforeAll(async () => {
  [artifactMain, sources, reactionRules, noblesseSet, gladSet] = await Promise.all([
    getArtifactMain(),
    getBuildSources(),
    getReactionCalculationBundle(),
    getArtifactSet('noblesseoblige'),
    getArtifactSet('gladiatorsfinale'),
  ]);
});

beforeEach(() => {
  resetMemorySavedDamageForTests();
});

describe('calculator workflow, conditions, and pinned baseline', () => {
  it.each(['e9', 'e10'])('keeps Vesna %s active with default actorActions from team editing', async code => {
    const build = await cachedBuild('vesna', 'beyondthechrysalis', { constellation: 2, setId: 'scarletproof' });
    const choice = calculatorHitChoices(build.character, build).find(entry => entry.code === code)!;
    const doc = createDamageCalculation(build, { hit: choice.ref, crit: 'expected', reaction: 'none' }, createDefaultEnemy());
    const { project, actorId, recordId } = doc;
    const expected = evaluateCalculatorSingleHit(project, actorId, recordId!, 'critical').value;
    expect(expected).toBeGreaterThan(0);
    await hydrateProjectActorActions(project);
    const actorAction = project.actorActions![0];
    expect(actorAction.actorId).toBe(actorId);
    const result = evaluateCalculatorSingleHit(project, actorId, recordId!, 'critical', true);
    expect(result.value).toBe(expected);
    expect(project.actorActions?.[0]).toBe(actorAction);

    putHitFact(project.timeline[0].damage!.facts ??= [], { kind: 'actor', id: actorId }, 'vesna.stance', { kind: 'boolean', value: false });
    expect(evaluateCalculatorSingleHit(project, actorId, recordId!, 'critical').value).toBe(0);
    expect(prepareCalculatorEvaluationProject(project, actorId, recordId!).actorActions).toEqual([actorAction]);
  });

  it('evaluates Harbinger HP threshold, Bennett Q + Noblesse unified buffs, and clean toggle-off', async () => {
    const [xingqiu, bennett] = await Promise.all([
      cachedBuild('xingqiu', 'harbingerofdawn', { refinement: 1 }),
      cachedBuild('bennett', 'dullblade', { constellation: 1, setId: 'noblesseoblige', setPieces: 4 }),
    ]);
    const doc = createDamageCalculation(
      xingqiu,
      { hit: characterHitRef(xingqiu.character, 'xingqiu.skill.param1'), crit: 'expected', reaction: 'none' },
      createDefaultEnemy(),
    );
    const hitId = doc.recordId!;
    const damage = doc.project.timeline[0].damage!;
    const critOption = () => calculatorBuffChoices(doc.project, doc.actorId, damage, 0, hitId)
      .find(choice => choice.effect.id === 'harbingerofdawn.static-critRate')!;
    expect(critOption().checked).toBe(false);
    damage.facts = hpFacts(doc.actorId, 0.9);
    expect(critOption().checked).toBe(false);
    const beforeRate = evaluateTimeline(doc.project).points[0].real!.panel.stats.critRate!;
    setCalculatorCondition(damage, doc.actorId, 'hpRatio', critOption().controls.hp!.preset);
    expect(critOption().checked).toBe(true);
    const afterRate = evaluateTimeline(doc.project).points[0].real!.panel.stats.critRate!;
    expect(afterRate - beforeRate).toBeCloseTo(0.14, 10);

    // Unified project.buffs[] with zero synthetic action/capture records.
    const bennettDoc = createDamageCalculation(
      await cachedBuild('xiangling', 'beginnersprotector', { constellation: 4 }),
      { hit: characterHitRef((await cachedBuild('xiangling', 'beginnersprotector')).character, 'xiangling.burst.param4'), crit: 'expected', reaction: 'none' },
      createDefaultEnemy(),
    );
    addActorFromBuild(bennettDoc.project, bennett);
    const baseEval = evalModes(bennettDoc.project, bennettDoc.actorId, bennettDoc.recordId!);

    const buffed = enableEffects(bennettDoc.project, bennettDoc.actorId, bennettDoc.recordId!, [
      'bennett.inspiration',
      'noblesseoblige.burst-team-attack.team-attack',
    ]);
    expect(buffed.buffs).toHaveLength(2);
    expect(buffed.timeline).toHaveLength(1);
    expect(buffed.timeline.some(r => r.kind === 'action' || r.kind === 'capture')).toBe(false);
    const buffedEval = evalModes(buffed, bennettDoc.actorId, bennettDoc.recordId!);
    expect(buffedEval.expected).toBeGreaterThan(baseEval.expected * 1.4);

    // Toggle both OFF restores exact baseline.
    const afterChoices = calculatorBuffChoices(buffed, bennettDoc.actorId, buffed.timeline[0].damage!, 0, bennettDoc.recordId);
    const activeBennett = afterChoices.find(c => c.effect.id === 'bennett.inspiration' && c.checked)!;
    const activeNoblesse = afterChoices.find(c => c.effect.id === 'noblesseoblige.burst-team-attack.team-attack' && c.checked)!;
    const off = applyCalculatorBuffs(
      buffed,
      buffed.timeline[0].damage!,
      afterChoices,
      new Map([[activeBennett.id, false], [activeNoblesse.id, false]]),
      0,
      bennettDoc.recordId,
    );
    expect(off.project.buffs).toEqual([]);
    off.project.timeline[0].damage = { ...buffed.timeline[0].damage!, effectApplications: off.applications };
    expect(evalModes(off.project, bennettDoc.actorId, bennettDoc.recordId!).expected).toBeCloseTo(baseEval.expected, 6);
  });

  it('evaluates representative builds, pinned baselines, standalone reactions, and party buffs', async () => {
    // 1. Hu Tao Beginner -> Staff of Homa C6 baseline comparison & roundtrip.
    const huTaoBase = await cachedBuild('hutao', 'beginnersprotector', { constellation: 0, weaponLevel: 70, weaponAscension: 4 });
    const huTaoCand = await cachedBuild('hutao', 'staffofhoma', { constellation: 6, weaponLevel: 90, weaponAscension: 6 });
    const doc = createDamageCalculation(
      huTaoBase,
      { hit: characterHitRef(huTaoBase.character, 'hutao.normal.param1'), crit: 'critical', reaction: 'none' },
      createDefaultEnemy(),
    );
    doc.baseline = projectSchema.parse(doc.project);
    doc.project.candidate.actors[0].build = huTaoCand;
    const reopened = parseDamageCalculator(JSON.stringify(packDocument('damage-calculator', doc)));
    const baseEval = evalModes(reopened.baseline!, reopened.actorId, reopened.recordId!);
    const candEval = evalModes(reopened.project, reopened.actorId, reopened.recordId!);
    expect(candEval.critical).toBeGreaterThan(baseEval.critical);
    expect(candEval.expected).toBeGreaterThan(baseEval.expected);

    // 2. Odette C6 + Vesna + Lisa TTDS + Fischl 4-member party (direct hit, standalone stellar-swirl, TTDS + C2).
    const [odette, vesna, lisa, fischl] = await Promise.all([
      cachedBuild('odette', 'dullblade', { constellation: 6 }),
      cachedBuild('vesna', 'favoniussword', { constellation: 6 }),
      cachedBuild('lisa', 'thrillingtalesofdragonslayers', { refinement: 5, setId: 'noblesseoblige', setPieces: 4 }),
      cachedBuild('fischl', 'thestringless', { constellation: 6, setId: 'tenacityofthemillelith', setPieces: 4 }),
    ]);
    const partyDoc = createDamageCalculation(
      odette,
      { hit: characterHitRef(odette.character, 'odette.skill.param6'), crit: 'critical', reaction: 'none' },
      createDefaultEnemy(),
    );
    addActorFromBuild(partyDoc.project, vesna);
    addActorFromBuild(partyDoc.project, lisa);
    addActorFromBuild(partyDoc.project, fischl);
    const partyBase = evalModes(partyDoc.project, partyDoc.actorId, partyDoc.recordId!);
    const partyBuffed = enableEffects(partyBase.prepared, partyDoc.actorId, partyDoc.recordId!, [
      'thrillingtalesofdragonslayers.handoff-attack',
      'odette.c2.splendor-attack',
    ]);
    expect(evalModes(partyBuffed, partyDoc.actorId, partyDoc.recordId!).critical).toBeGreaterThan(partyBase.critical);

    const swirlId = addSingleContributorReaction(
      partyDoc.project,
      partyDoc.actorId,
      'stellar-swirl',
      'anemo',
      0,
      reactionRules,
      partyDoc.recordId,
      stellarSwirlCoefficients.initialAnemo,
    );
    evalModes(partyDoc.project, partyDoc.actorId, swirlId);

    // 3. Polar field global buff 0 -> 12 stacks doubles direct stellar-conduct damage.
    const polarDoc = createDamageCalculation(
      odette,
      { hit: characterHitRef(odette.character, 'odette.skill.param6'), crit: 'expected', reaction: 'none' },
      createDefaultEnemy(),
    );
    const polarOff = evalModes(polarDoc.project, polarDoc.actorId, polarDoc.recordId!).expected;
    const polarChoice = calculatorBuffChoices(polarDoc.project, polarDoc.actorId, polarDoc.project.timeline[0].damage!, 0, polarDoc.recordId)
      .find(c => c.effect.id === 'reaction.stellar-conduct.polar-field')!;
    expect(calculatorMainPageEventFields(findBuildHit(odette, polarDoc.project.timeline[0].damage!.hit), polarDoc.actorId, 6)
      .map(f => f.key)).not.toContain('stellarAttachments');
    const polarDraft = structuredClone(polarDoc.project.timeline[0].damage!);
    polarDraft.facts = [{ subject: { kind: 'event' }, values: { stellarAttachments: { value: { kind: 'quantity', unit: 'count', value: 12 }, provenance: 'explicit', sourceRefs: [] } } }];
    const polarApplied = applyCalculatorBuffs(polarDoc.project, polarDraft, [polarChoice], new Map([[polarChoice.id, true]]), 0, polarDoc.recordId);
    polarApplied.project.timeline[0].damage = { ...polarDraft, effectApplications: polarApplied.applications };
    expect(evalModes(polarApplied.project, polarDoc.actorId, polarDoc.recordId!).expected / polarOff).toBeCloseTo(2, 4);

    // 4. Lisa holding TTDS respects excludeOwner; Nahida A1 team max-EM scales param3.
    const lisaDoc = createDamageCalculation(
      lisa,
      { hit: characterHitRef(lisa.character, 'lisa.skill.param1'), crit: 'critical', reaction: 'none' },
      createDefaultEnemy(),
    );
    addActorFromBuild(lisaDoc.project, vesna);
    expect(calculatorBuffChoices(lisaDoc.project, lisaDoc.actorId, lisaDoc.project.timeline[0].damage!, 0, lisaDoc.recordId)
      .some(c => c.effect.id === 'thrillingtalesofdragonslayers.handoff-attack')).toBe(false);

    const [nahida, kuki] = await Promise.all([
      cachedBuild('nahida', 'thewidsith', { constellation: 2 }),
      cachedBuild('kukishinobu', 'ironsting', { constellation: 6, setId: 'gildeddreams', setPieces: 4 }),
    ]);
    const nahidaDoc = createDamageCalculation(
      nahida,
      { hit: characterHitRef(nahida.character, 'nahida.skill.param3'), crit: 'expected', reaction: 'none' },
      createDefaultEnemy(),
    );
    addActorFromBuild(nahidaDoc.project, kuki);
    const nahidaBase = evalModes(nahidaDoc.project, nahidaDoc.actorId, nahidaDoc.recordId!).expected;
    const nahidaShrine = enableEffects(nahidaDoc.project, nahidaDoc.actorId, nahidaDoc.recordId!, ['nahida.compassion']);
    expect(evalModes(nahidaShrine, nahidaDoc.actorId, nahidaDoc.recordId!).expected).toBeGreaterThan(nahidaBase);

    // 5. Vesna actorActions preservation without runtime state machine + compareTimelineLoadouts.
    const vesnaActions = (await getCharacterActions(vesna.character))!;
    const vesnaDoc = createDamageCalculation(
      vesna,
      { hit: characterHitRef(vesna.character, 'vesna.skill.param5'), crit: 'expected', reaction: 'none' },
      createDefaultEnemy(),
    );
    vesnaDoc.project.timeline[0].timeMs = 1000;
    const beforeStance = evaluateTimeline(vesnaDoc.project).points[0].value!;
    vesnaDoc.project.actorActions = [{ actorId: vesnaDoc.actorId, actions: vesnaActions }];
    const enter = vesnaActions.actions.find(a => a.id === 'vesna.skill-enter')!;
    vesnaDoc.project.timeline.push({
      id: nextTimelineRecordId(vesnaDoc.project),
      kind: 'action',
      actor: vesnaDoc.actorId,
      definition: vesnaDoc.project.candidate.actors[0].character,
      skillId: enter.skillId!,
      actionId: enter.id,
      timeMs: 0,
      order: 0,
    });
    const withStance = evaluateTimeline(vesnaDoc.project);
    expect(prepareCalculatorEvaluationProject(vesnaDoc.project, vesnaDoc.actorId, vesnaDoc.recordId!).actorActions).toEqual(vesnaDoc.project.actorActions);
    expect(withStance.points[0].value!).toBeGreaterThanOrEqual(beforeStance);
    vesnaDoc.baseline = structuredClone(vesnaDoc.project);
    vesnaDoc.project.candidate.actors[0].build!.refinement = 2;
    const evalReq = calculatorRequest(vesnaDoc, 2);
    expect(compareTimelineLoadouts(evalReq.project, evalReq.candidates!).candidates[0].points).toHaveLength(1);

    // 6. Direct Lunar-Charged multi-contributor aggregation preserves jointCrit on expected mode.
    const [flins, columbina] = await Promise.all([
      cachedBuild('flins', 'beginnersprotector'),
      cachedBuild('columbina', 'apprenticesnotes'),
    ]);
    const lunarProj = createEmptyProject();
    lunarProj.enemy = createDefaultEnemy();
    lunarProj.reactionRules = reactionRules;
    const flinsId = addActorFromBuild(lunarProj, flins);
    const columbinaId = addActorFromBuild(lunarProj, columbina);
    lunarProj.timeline.push({
      id: 'lc-hit',
      actor: flinsId,
      kind: 'damage',
      timeMs: 0,
      order: 0,
      reactionEvent: {
        family: 'lunar-charged',
        element: 'electro',
        contributors: [
          { actorId: flinsId, qualified: true, crit: 'expected' },
          { actorId: columbinaId, qualified: true, crit: 'expected' },
        ],
      },
    });
    const lcEval = evaluateTimeline(lunarProj);
    expect(lcEval.points[0].value).toBeGreaterThan(0);
    expect(lcEval.points[0].real?.structured?.outputs[0].aggregation?.states).toHaveLength(4);

    // Joint-crit preservation when switching crit mode.
    const jcProj = createEmptyProject();
    jcProj.timeline.push({
      id: 'jc',
      actor: 'first',
      kind: 'damage',
      timeMs: 0,
      order: 0,
      reactionEvent: {
        family: 'lunar-charged',
        element: 'electro',
        contributors: [
          { actorId: 'first', qualified: true, crit: 'expected' },
          { actorId: 'second', qualified: true, crit: 'noncritical' },
        ],
        jointCrit: [
          { id: 'on', probability: 0.25, critical: { first: true } },
          { id: 'off', probability: 0.75, critical: { first: false } },
        ],
      },
    });
    expect(calculatorCritProject(jcProj, 'jc', 'expected')).toBe(jcProj);
    expect(calculatorCritProject(jcProj, 'jc', 'critical').timeline[0].reactionEvent!.jointCrit).toBeUndefined();
  });

  it('enforces presets, constellation input gating, absorbed elements, radiance rules, and pure buff choice parity', async () => {
    expect(calculatorFactPreset({ key: 'mavuika.initialKiongoziSpirit', type: { kind: 'quantity', unit: 'scalar' } }, 'owner').value).toBe(100);
    const mualaniInput = { id: 'mualani.biteTargets', type: { kind: 'quantity' as const, unit: 'count' as const }, min: 1, max: 3, integer: true };
    const req: DamageRequest = {
      hit: { definition: { group: 'characters', namespace: 'builtin', id: 'mualani' }, hitId: 'mualani.skill.param1' },
      facts: [{ subject: { kind: 'event' }, values: { 'mualani.biteTargets': { value: { kind: 'quantity', unit: 'count', value: 0 }, provenance: 'preset', sourceRefs: [] } } }],
      crit: 'critical',
      reaction: 'none',
    };
    presetCalculatorHitInputs(req, [mualaniInput]);
    expect(req.facts![0].values['mualani.biteTargets'].value?.value).toBe(1);

    const [eula, monaC0, monaC6, chasca, venti, mitya, bennett] = await Promise.all([
      cachedBuild('eula', 'wastergreatsword'),
      cachedBuild('mona', 'apprenticesnotes', { constellation: 0 }),
      cachedBuild('mona', 'apprenticesnotes', { constellation: 6 }),
      cachedBuild('chasca', 'huntersbow'),
      cachedBuild('venti', 'huntersbow'),
      cachedBuild('mitya', 'apprenticesnotes', { constellation: 6 }),
      cachedBuild('bennett', 'dullblade', { constellation: 1 }),
    ]);
    expect(calculatorApplicableHitInputs(findBuildHit(eula, characterHitRef(eula.character, 'eula.burst.param2')), eula).map(i => i.id)).toEqual(['lightfallEnergy']);
    expect(calculatorApplicableHitInputs(findBuildHit(monaC0, characterHitRef(monaC0.character, 'mona.normal.param5')), monaC0)).toEqual([]);
    expect(calculatorApplicableHitInputs(findBuildHit(monaC6, characterHitRef(monaC6.character, 'mona.normal.param5')), monaC6)).toEqual([]);
    const monaC0Doc = createDamageCalculation(monaC0, { hit: characterHitRef(monaC0.character, 'mona.normal.param5'), crit: 'expected', reaction: 'none' }, createDefaultEnemy());
    const monaC6Doc = createDamageCalculation(monaC6, { hit: characterHitRef(monaC6.character, 'mona.normal.param5'), crit: 'expected', reaction: 'none' }, createDefaultEnemy());
    expect(calculatorBuffChoices(monaC0Doc.project, monaC0Doc.actorId, monaC0Doc.project.timeline[0].damage!, 0, monaC0Doc.recordId).some(c => c.effect.id === 'mona.c6-rhetoric')).toBe(false);
    const monaRhetoric = calculatorBuffChoices(monaC6Doc.project, monaC6Doc.actorId, monaC6Doc.project.timeline[0].damage!, 0, monaC6Doc.recordId).find(c => c.effect.id === 'mona.c6-rhetoric');
    expect(monaRhetoric?.inherent).toBe(false);
    expect(monaRhetoric?.controls.stacks).toMatchObject({ key: 'mona.c6SlideSeconds', max: 3 });

    const chascaSel = findBuildHit(chasca, characterHitRef(chasca.character, 'chasca.skill.param4'));
    expect(calculatorAbsorbedElementSpec(chascaSel, [{ id: 'chasca', element: 'anemo', build: chasca, inputs: {} }, { id: 'p', element: 'pyro', inputs: {} }], 'chasca')).toBeUndefined();
    expect(calculatorAbsorbedElementSpec(chascaSel, [{ id: 'chasca', element: 'anemo', build: chasca, inputs: {} }, { id: 'p', element: 'pyro', inputs: {} }, { id: 'e', element: 'electro', inputs: {} }], 'chasca'))
      .toEqual({ options: ['pyro', 'electro'], allowNone: false });
    expect(calculatorAbsorbedElementSpec(findBuildHit(venti, characterHitRef(venti.character, 'venti.burst.param2')), [{ id: 'venti', element: 'anemo', build: venti, inputs: {} }], 'venti'))
      .toEqual({ options: ['pyro', 'hydro', 'electro', 'cryo'], allowNone: true });

    const e4 = findBuildHit(mitya, characterHitRef(mitya.character, 'mitya.skill.param4'))!;
    expect(hitOrdinaryReactions(e4.hit, e4.hit.element)).toEqual([]);
    expect(calculatorSelectableRadiance(e4, mitya)).toBeUndefined();
    const staleDoc = createDamageCalculation(
      mitya,
      { hit: characterHitRef(mitya.character, 'mitya.skill.param4'), crit: 'critical', reaction: { type: 'aggravate', trigger: 'record-owner' } },
      createDefaultEnemy(),
    );
    expect(reconcileCalculatorHitState(staleDoc.project, staleDoc.actorId, staleDoc.project.timeline[0].damage!, 0, staleDoc.recordId).damage.reaction).toBe('none');

    // Pure evaluation choices match full choices on IDs & mechanics.
    const benDoc = createDamageCalculation(
      bennett,
      { hit: characterHitRef(bennett.character, 'bennett.skill.param1'), crit: 'expected', reaction: 'none' },
      createDefaultEnemy(),
    );
    const pure = evaluateCalculatorBuffChoices(benDoc.project, benDoc.actorId, benDoc.project.timeline[0].damage!, 0, benDoc.recordId);
    const full = calculatorBuffChoices(benDoc.project, benDoc.actorId, benDoc.project.timeline[0].damage!, 0, benDoc.recordId);
    expect(pure.map(c => c.id)).toEqual(full.map(c => c.id));

    // Calculator ↔ Timeline permanent/inherent alignment.
    const choicesFor = (build: Build, hitId: string) => {
      const doc = createDamageCalculation(build, { hit: characterHitRef(build.character, hitId), crit: 'expected', reaction: 'none' }, createDefaultEnemy());
      return calculatorBuffChoices(doc.project, doc.actorId, doc.project.timeline[0].damage!, 0, doc.recordId);
    };
    const [barbaraDreams, yelan, flinsC6, dehyaC6, sigewinne, clorindeC4] = await Promise.all([
      cachedBuild('barbara', 'athousandfloatingdreams'),
      cachedBuild('yelan', 'huntersbow'),
      cachedBuild('flins', 'beginnersprotector', { constellation: 6 }),
      cachedBuild('dehya', 'wastergreatsword', { constellation: 6 }),
      cachedBuild('sigewinne', 'huntersbow'),
      cachedBuild('clorinde', 'dullblade', { constellation: 4 }),
    ]);

    const barbChoices = choicesFor(barbaraDreams, 'barbara.skill.param5');
    expect(barbChoices.find(c => c.effect.id === 'athousandfloatingdreams.different')).toMatchObject({ inherent: true, checked: true });
    for (const id of ['athousandfloatingdreams.matching-1', 'athousandfloatingdreams.matching-2', 'athousandfloatingdreams.matching-3']) {
      expect(barbChoices.find(c => c.effect.id === id)).toMatchObject({ inherent: false, checked: false });
    }

    const yelanChoices = choicesFor(yelan, 'yelan.skill.param1');
    expect(yelanChoices.find(c => c.effect.id === 'yelan.a0.turn-control')).toMatchObject({ inherent: true, checked: true });

    const flinsChoices = choicesFor(flinsC6, 'flins.skill.param1');
    expect(flinsChoices.find(c => c.effect.id === 'flins.c4.attack-mastery-enhanced')).toMatchObject({ inherent: true, checked: true });
    expect(flinsChoices.find(c => c.effect.id === 'flins.a1.attack-mastery')).toMatchObject({ inherent: false, checked: false });

    const dehyaChoices = choicesFor(dehyaC6, 'dehya.burst.param1');
    expect(dehyaChoices.find(c => c.effect.id === 'dehya.c6.lioness-crit-rate')).toMatchObject({ inherent: true, checked: true });
    expect(dehyaChoices.find(c => c.effect.id === 'dehya.c6.lioness-crit')).toMatchObject({ inherent: false, checked: false });

    const sigeChoices = choicesFor(sigewinne, 'sigewinne.skill.param1');
    expect(sigeChoices.find(c => c.effect.id === 'sigewinne.skill.bubble-charge')?.inherent).toBe(false);
    const cloChoices = choicesFor(clorindeC4, 'clorinde.burst.param1');
    expect(cloChoices.find(c => c.effect.id === 'clorinde.c4.last-light-pact')?.inherent).toBe(false);

    const barbaraLantern = await cachedBuild('barbara', 'blackmarrowlantern');
    const lanternDoc = createDamageCalculation(barbaraLantern, { hit: characterHitRef(barbaraLantern.character, 'barbara.skill.param5'), crit: 'expected', reaction: 'none' }, createDefaultEnemy());
    const lanternDmg = { ...lanternDoc.project.timeline[0].damage!, hit: { ...lanternDoc.project.timeline[0].damage!.hit, hitId: '' } };
    const lanternChoices = calculatorBuffChoices(lanternDoc.project, lanternDoc.actorId, lanternDmg, 0, lanternDoc.recordId);
    expect(lanternChoices.find(c => c.effect.id === 'blackmarrowlantern.lunar-bloom')).toMatchObject({ inherent: true, checked: true });
  });

  it('syncs stale built-ins, relinks showcase inventory, and validates stateOverrides atomically', async () => {
    const [sandrone, latestWgs] = await Promise.all([getCharacter('sandrone'), getWeapon('wolfsgravestone')]);
    const staleSandrone = structuredClone(sandrone);
    staleSandrone.metadata.facts = {
      ...(staleSandrone.metadata.facts ?? {}),
      'sandrone.clusterLaserReady': { scope: 'query', type: { kind: 'boolean' }, label: '旧门锁' },
    };
    const staleWeapon = structuredClone(latestWgs);
    staleWeapon.metadata.calculator!.buffs!['wolfsgravestone.attackPercent'].alias = '旧加攻';
    const staleSet = structuredClone(gladSet);
    staleSet.metadata.calculator!.buffs!['gladiatorsfinale.static-attackPercent'].alias = '旧套装';
    const staleBuild: Build = {
      kind: 'calculation-build',
      ...structuredClone(sources),
      dataVersion: DATA_VERSION,
      character: staleSandrone,
      weapon: staleWeapon,
      sets: [staleSet],
      artifacts: [],
      artifactMain,
      level: 90,
      ascension: 6,
      constellation: 6,
      talents: { normal: 9, skill: 9, burst: 9 },
      weaponLevel: 70,
      weaponAscension: 4,
      refinement: 1,
    };
    const staleDoc = createDamageCalculation(staleBuild, {
      hit: characterHitRef(staleSandrone, staleSandrone.talents[1].hits[0].id),
      crit: 'critical',
      reaction: 'none',
      facts: [{ subject: { kind: 'event' }, values: { 'sandrone.clusterLaserReady': { value: { kind: 'boolean', value: true }, provenance: 'explicit', sourceRefs: [] } } }],
    }, createDefaultEnemy());
    const synced = await syncCalculatorDocumentBuiltins(staleDoc);
    expect(synced.updated).toBe(true);
    expect(synced.prunedFacts).toContain('sandrone.clusterLaserReady');
    expect(synced.document.project.candidate.actors[0].build?.weapon?.metadata.calculator?.buffs?.['wolfsgravestone.attackPercent']?.alias).toBe('狼末加攻');
    expect(synced.document.project.candidate.actors[0].build?.sets[0]?.metadata.calculator?.buffs?.['gladiatorsfinale.static-attackPercent']?.alias).toBe('2角斗加攻');
    const reopened = await openDamageCalculatorFile(JSON.stringify(packDocument('damage-calculator', staleDoc)));
    expect(reopened.project.timeline[0].damage?.facts).toBeUndefined();

    // Showcase snapshot relinking.
    const account = createAccount('大号');
    const flowerReal = createLegalArtifact({ id: 'inv-fl', setId: noblesseSet.id, slot: 'flower', seed: 11 });
    const plumeReal = createLegalArtifact({ id: 'showcase:pl', setId: noblesseSet.id, slot: 'plume', seed: 12 });
    account.artifacts.push({ id: flowerReal.id, name: '宗室花', slot: 'flower', attack: 0, real: flowerReal });
    const kaeya = await cachedBuild('kaeya', 'dullblade', { setId: 'noblesseoblige', setPieces: 0 });
    kaeya.sets = [noblesseSet];
    kaeya.artifacts = [
      { ...flowerReal, id: 'showcase:fl', inventory: null, sourceRefs: [] },
      { ...plumeReal, inventory: null, sourceRefs: [] },
    ];
    const draft = calculatorSnapshotDraft(account, kaeya);
    const flItem = draft.account.artifacts.find(a => a.id === draft.character.equipment.flower)!;
    const plItem = draft.account.artifacts.find(a => a.id === draft.character.equipment.plume)!;
    expect(displaySnapshotArtifact(flItem, account, kaeya.artifactMain).inventoryId).toBeUndefined();
    expect(displaySnapshotArtifact(plItem, account, kaeya.artifactMain).inventoryId).toBeNull();
    relinkSnapshotInventory(draft.account, draft.character.id, kaeya.artifactMain);
    expect(draft.character.equipment.flower).toBe(flowerReal.id);

    // State overrides atomic validation and actor cleanup.
    const stateProj = createEmptyProject();
    const actorA = addActorFromBuild(stateProj, kaeya);
    const actorB = addActorFromBuild(stateProj, await cachedBuild('bennett', 'dullblade'));
    stateProj.timeline.push({
      id: 'st-hit',
      actor: actorA,
      timeMs: 1000,
      order: 0,
      kind: 'damage',
      damage: { hit: characterHitRef(kaeya.character, 'kaeya.skill.param1'), crit: null, reaction: null },
    });
    const baseOverride = {
      id: 'ovr-1',
      actor: actorA,
      stateKey: 'shielded',
      startMs: 1000,
      endMs: 2000,
      value: { kind: 'boolean' as const, value: true },
    };
    stateProj.stateOverrides = [baseOverride];
    expect(projectSchema.safeParse({ ...stateProj, stateOverrides: [...stateProj.stateOverrides, { ...baseOverride, id: 'overlap', startMs: 1500, endMs: 2500 }] }).success).toBe(false);
    expect(projectSchema.safeParse({ ...stateProj, stateOverrides: [...stateProj.stateOverrides, { ...baseOverride, id: 'missing', actor: 'no-actor' }] }).success).toBe(false);
    putHitFact(stateProj.timeline[0].damage!.facts ??= [], { kind: 'actor', id: actorB }, 'onField', { kind: 'boolean', value: true });
    expect(evaluateDamage(kaeya, stateProj.timeline[0].damage, undefined).status).toBe('invalid');
    expect(subjectFacts(stateProj.timeline[0].damage!.facts, { kind: 'actor', id: actorB })?.onField?.value).toEqual({ kind: 'boolean', value: true });
    removeProjectActor(stateProj, actorA);
    expect(stateProj.stateOverrides).toEqual([]);
  });

  it('renders tiered Anastasya Accolades cards, hides contradictory stance buffs, and marks stellar-swirl coefficient relevant on reactions', async () => {
    const [anaC6, anaC0, kaeya, danica, vesna] = await Promise.all([
      cachedBuild('anastasya', 'favoniuswarbow', { constellation: 6 }),
      cachedBuild('anastasya', 'favoniuswarbow', { constellation: 0 }),
      cachedBuild('kaeya', 'favoniussword'),
      cachedBuild('danica', 'favoniusgreatsword'),
      cachedBuild('vesna', 'favoniussword'),
    ]);
    const makeTeam = (ana: Build) => {
      const project = createEmptyProject();
      const anaId = addActorFromBuild(project, ana);
      const kaeyaId = addActorFromBuild(project, kaeya);
      const danicaId = addActorFromBuild(project, danica);
      const vesnaId = addActorFromBuild(project, vesna);
      return { project, anaId, kaeyaId, danicaId, vesnaId };
    };
    const buildCardsFor = (project: Project, ownerId: string, targetId: string, damage: DamageRequest, recordId?: string, changes = new Map<string, boolean>()) => {
      const choices = calculatorBuffChoices(project, targetId, damage, 0, recordId);
      const groups = buildCalculatorBuffCards({
        choices,
        current: damage,
        changes,
        fields: choices.flatMap(c => c.controls.fields.map(f => ({ ...f, label: f.label ?? f.key }))),
        hitOwnerId: targetId,
        actorNames: new Map(project.candidate.actors.map(a => [a.id, a.build?.character.identity.name ?? a.id])),
      });
      return {
        choices,
        cards: groups.flatMap(g => g.cards).filter(c => c.primary.ownerId === ownerId && c.primary.category === 'character'),
      };
    };

    // 1. C6 Anastasya self Honor hit (Doom III conduct): 5 cards, zero Love cards, 2-tier C4 Accolades with live team totals.
    const t6 = makeTeam(anaC6);
    const honorDamage: DamageRequest = { hit: characterHitRef(anaC6.character, 'anastasya.burst.param14'), crit: 'expected', reaction: 'none' };
    const { choices: honorChoices, cards: honorCards } = buildCardsFor(t6.project, t6.anaId, t6.anaId, honorDamage);
    expect(honorCards.map(c => c.primary.effect.id).sort()).toEqual([
      'anastasya.c2.honor-multiplier',
      'anastasya.c2.stellar-elevation',
      'anastasya.c4.accolades-self',
      'anastasya.c6.honor-elevation',
      'anastasya.reaction-blessing',
    ]);
    const c4Self = honorCards.find(c => c.primary.effect.id === 'anastasya.c4.accolades-self')!;
    expect(c4Self.tiers?.map(t => [t.label, t.summary])).toEqual([
      ['常规', '暴击伤害 +15.6%；攻击力 +19.5%'],
      ['荣耀封存', '暴击伤害 +62.4%；攻击力 +39%；元素精通 +156（2名非冰元素队友）'],
    ]);
    // Switching tiers updates facts cleanly with zero extra dropdown fields.
    const draft = structuredClone(honorDamage);
    const changes = new Map<string, boolean>();
    const ctx = {
      draft,
      current: draft,
      intervals: calculatorIntervals(t6.project, t6.anaId, 0),
      actorId: t6.anaId,
      choices: honorChoices,
      changes,
      initialCheckedIds: new Set<string>(),
      hitFacts: [],
    };
    applyBuffCardTier(c4Self, c4Self.tiers![1], ctx);
    const afterFull = buildCardsFor(t6.project, t6.anaId, t6.anaId, draft, undefined, changes).cards
      .find(c => c.primary.effect.id === 'anastasya.c4.accolades-self')!;
    expect(afterFull.checked).toBe(true);
    expect(afterFull.activeTierId).toBe(c4Self.tiers![1].id);
    expect(afterFull.valueText).toBe('暴击伤害 +62.4%；攻击力 +39%；元素精通 +156（2名非冰元素队友）');
    expect(afterFull.fields).toEqual([]);
    applyBuffCardTier(c4Self, c4Self.tiers![0], ctx);
    const afterBase = buildCardsFor(t6.project, t6.anaId, t6.anaId, draft, undefined, changes).cards
      .find(c => c.primary.effect.id === 'anastasya.c4.accolades-self')!;
    expect(afterBase.checked).toBe(true);
    expect(afterBase.activeTierId).toBe(c4Self.tiers![0].id);
    expect(afterBase.valueText).toBe('暴击伤害 +15.6%；攻击力 +19.5%');
    expect(afterBase.fields).toEqual([]);

    // Applying event-triggered Accolades creates a timed buff interval, and base tier stays unsealed (regular) without forcing sealed = true.
    const appliedBase = applyCalculatorBuffs(t6.project, draft, honorChoices, changes, 0);
    expect(appliedBase.project.buffs?.some(b => b.buff.id === 'anastasya.c4.accolades-self' && b.startMs === 0 && b.endMs - b.startMs === 20000)).toBe(true);
    const persistedBaseDraft: DamageRequest = { ...honorDamage, effectApplications: appliedBase.applications };
    const persistedBaseCards = buildCardsFor(appliedBase.project, t6.anaId, t6.anaId, persistedBaseDraft).cards;
    const persistedC4 = persistedBaseCards.find(c => c.primary.effect.id === 'anastasya.c4.accolades-self')!;
    expect(persistedC4.checked).toBe(true);
    expect(persistedC4.activeTierId).toBe(persistedC4.tiers![0].id);
    const sealedRecId = addSelectedHit(appliedBase.project, t6.anaId, characterHitRef(anaC6.character, 'anastasya.burst.param14'), 0);
    const baseEval = evaluateCalculatorSingleHit(appliedBase.project, t6.anaId, sealedRecId);
    const sealedProj = structuredClone(appliedBase.project);
    putHitFact(sealedProj.timeline[0].damage!.facts ??= [], { kind: 'actor', id: t6.anaId }, 'anastasya.sealed', { kind: 'boolean', value: true });
    const sealedEval = evaluateCalculatorSingleHit(sealedProj, t6.anaId, sealedRecId);
    expect(baseEval.value).toBeGreaterThan(0);
    expect(sealedEval.value).toBeGreaterThan(baseEval.value!);

    // 2. C6 direct stellar-swirl talent hit (param15): A4 coefficient buff IS present, checked, and base-zone toned ('anemo'), multiplying coeff by 1.1x.
    const findFormulaNode = (
      node: ReturnType<typeof buildDamageFormulaTree>,
      idSuffix: string,
    ): NonNullable<ReturnType<typeof buildDamageFormulaTree>> | undefined => {
      if (!node) return undefined;
      if (node.id.endsWith(idSuffix)) return node;
      for (const child of node.children ?? []) {
        const found = findFormulaNode(child, idSuffix);
        if (found) return found;
      }
      return undefined;
    };
    const directSwirlDamage: DamageRequest = {
      hit: characterHitRef(anaC6.character, 'anastasya.burst.param15'),
      crit: 'expected',
      reaction: 'none',
    };
    const directSwirlCards = buildCardsFor(t6.project, t6.anaId, t6.anaId, directSwirlDamage).cards;
    const directCoeffCard = directSwirlCards.find(c => c.primary.effect.id === 'anastasya.a4.stellar-swirl-coeff');
    expect(directCoeffCard).toBeDefined();
    expect(directCoeffCard?.relevant).toBe(true);
    expect(directCoeffCard?.checked).toBe(true);
    expect(buffValueTone(directCoeffCard!.primary, directCoeffCard!.relevant)).toBe('anemo');

    const directProj = structuredClone(t6.project);
    const directRecId = addSelectedHit(directProj, t6.anaId, directSwirlDamage.hit, 0);
    const directEvalOn = evaluateCalculatorSingleHit(directProj, t6.anaId, directRecId);
    const directProjNoA4 = structuredClone(directProj);
    directProjNoA4.effectRevisions = [{ instanceId: directCoeffCard!.primary.id, disabled: true }];
    const directEvalOff = evaluateCalculatorSingleHit(directProjNoA4, t6.anaId, directRecId);
    expect(directEvalOn.status).toBe('complete');
    expect(directEvalOff.status).toBe('complete');
    expect(directEvalOn.value! / directEvalOff.value!).toBeCloseTo(1.1, 6);
    const directHitReq = directProj.timeline.find(r => r.id === directRecId)!.damage!;
    const directTree = buildDamageFormulaTree({
      real: directEvalOn.real,
      damage: directHitReq,
      buffs: calculatorBuffChoices(directProj, t6.anaId, directHitReq, 0, directRecId),
      build: anaC6,
      actors: directProj.candidate.actors,
    });
    const directCoeffNode = findFormulaNode(directTree, ':coeff');
    expect(directCoeffNode?.value).toBeCloseTo(1.1, 6);
    expect(directCoeffNode?.children?.map(c => c.label)).toEqual(['基础系数', '系数加成']);
    expect(findFormulaNode(directTree, ':coeff:base')?.value).toBe(1);
    const directFactorNode = findFormulaNode(directTree, ':coeff:factor');
    expect(directFactorNode?.value).toBeCloseTo(1.1, 6);
    expect(directFactorNode?.children?.some(c => Math.abs((c.value ?? 0) - 0.1) < 1e-6)).toBe(true);

    const anaA1 = await cachedBuild('anastasya', 'favoniuswarbow', { constellation: 6, level: 40, ascension: 1 });
    const tA1 = makeTeam(anaA1);
    const directSwirlA1Cards = buildCardsFor(tA1.project, tA1.anaId, tA1.anaId, directSwirlDamage).cards;
    expect(directSwirlA1Cards.map(c => c.primary.effect.id)).not.toContain('anastasya.a4.stellar-swirl-coeff');

    // 3. C6 self Love hit (Triumph conduct): 6 cards, zero Honor cards, single-tier Accolades.
    const loveCards = buildCardsFor(
      t6.project,
      t6.anaId,
      t6.anaId,
      { hit: characterHitRef(anaC6.character, 'anastasya.burst.param5'), crit: 'expected', reaction: 'none' },
    ).cards;
    expect(loveCards.map(c => c.primary.effect.id).sort()).toEqual([
      'anastasya.burst.new-world-stellar',
      'anastasya.c2.love-crit',
      'anastasya.c2.stellar-elevation',
      'anastasya.c4.accolades-self',
      'anastasya.c6.love-elevation',
      'anastasya.reaction-blessing',
    ]);
    const c4SelfLove = loveCards.find(c => c.primary.effect.id === 'anastasya.c4.accolades-self')!;
    expect(c4SelfLove.tiers).toBeUndefined();
    expect(c4SelfLove.valueText).toBe('暴击伤害 +15.6%；攻击力 +19.5%');

    // 4. Teammates (Danica non-Cryo & Kaeya Cryo) at C6 and C0: 1 merged two-tier Accolades card.
    const danicaCards = buildCardsFor(
      t6.project,
      t6.anaId,
      t6.danicaId,
      { hit: characterHitRef(danica.character, 'danica.skill.param3'), crit: 'expected', reaction: 'none' },
    ).cards;
    expect(danicaCards.map(c => c.primary.effect.id).sort()).toEqual([
      'anastasya.burst.new-world-stellar',
      'anastasya.c2.love-crit',
      'anastasya.c2.stellar-elevation',
      'anastasya.c4.accolades-team',
      'anastasya.c6.love-elevation',
      'anastasya.reaction-blessing',
    ]);
    const danicaC4Team = danicaCards.find(c => c.primary.effect.id === 'anastasya.c4.accolades-team')!;
    expect(danicaC4Team.tiers?.map(t => [t.label, t.summary])).toEqual([
      ['常规', '暴击伤害 +15.6%；元素精通 +78'],
      ['慈爱封存', '暴击伤害 +31.2%；元素精通 +78；攻击力 +19.5%'],
    ]);
    // Switching teammate Accolades back to the regular tier clears only anastasya.sealed without turning off anastasya.loveBlessing.
    const teamBaseTier = danicaC4Team.tiers![0];
    expect(teamBaseTier.facts).toEqual([
      { key: 'anastasya.sealed', subject: { kind: 'actor', id: t6.anaId }, value: { kind: 'boolean', value: false } },
    ]);
    const teamDamage: DamageRequest = { hit: characterHitRef(danica.character, 'danica.skill.param3'), crit: 'expected', reaction: 'none' };
    const teamChoices = calculatorBuffChoices(t6.project, t6.danicaId, teamDamage, 0);
    const teamDraft = structuredClone(teamDamage);
    const teamChanges = new Map<string, boolean>();
    const teamCtx = {
      draft: teamDraft,
      current: teamDraft,
      intervals: calculatorIntervals(t6.project, t6.danicaId, 0),
      actorId: t6.danicaId,
      choices: teamChoices,
      changes: teamChanges,
      initialCheckedIds: new Set<string>(),
      hitFacts: [],
    };
    applyBuffCardTier(danicaC4Team, danicaC4Team.tiers![1], teamCtx);
    const nwChoice = teamChoices.find(c => c.effect.id === 'anastasya.burst.new-world-stellar')!;
    const c2LoveChoice = teamChoices.find(c => c.effect.id === 'anastasya.c2.love-crit')!;
    enableCalculatorBuff(nwChoice, teamDraft, teamCtx.intervals, t6.danicaId);
    enableCalculatorBuff(c2LoveChoice, teamDraft, teamCtx.intervals, t6.danicaId);
    teamChanges.set(nwChoice.id, true);
    teamChanges.set(c2LoveChoice.id, true);
    applyBuffCardTier(danicaC4Team, teamBaseTier, teamCtx);
    expect(subjectFacts(teamDraft.facts, { kind: 'actor', id: t6.anaId })?.['anastasya.sealed']?.value).toEqual({ kind: 'boolean', value: false });
    expect(subjectFacts(teamDraft.facts, { kind: 'actor', id: t6.anaId })?.['anastasya.loveBlessing']?.value).not.toEqual({ kind: 'boolean', value: false });
    const teamCardsAfterBase = buildCardsFor(t6.project, t6.anaId, t6.danicaId, teamDraft, undefined, teamChanges).cards;
    expect(teamCardsAfterBase.find(c => c.primary.effect.id === 'anastasya.burst.new-world-stellar')?.checked).toBe(true);
    expect(teamCardsAfterBase.find(c => c.primary.effect.id === 'anastasya.c2.love-crit')?.checked).toBe(true);

    const kaeyaCards = buildCardsFor(
      t6.project,
      t6.anaId,
      t6.kaeyaId,
      { hit: characterHitRef(kaeya.character, 'kaeya.skill.param1'), crit: 'expected', reaction: 'none' },
    ).cards;
    expect(kaeyaCards.find(c => c.primary.effect.id === 'anastasya.c4.accolades-team')!.tiers?.map(t => [t.label, t.summary])).toEqual([
      ['常规', '暴击伤害 +15.6%；攻击力 +19.5%'],
      ['慈爱封存', '暴击伤害 +31.2%；攻击力 +39%'],
    ]);

    const t0 = makeTeam(anaC0);
    const danicaC0Cards = buildCardsFor(
      t0.project,
      t0.anaId,
      t0.danicaId,
      { hit: characterHitRef(danica.character, 'danica.skill.param3'), crit: 'expected', reaction: 'none' },
    ).cards;
    expect(danicaC0Cards.find(c => c.primary.effect.id === 'anastasya.a1.accolades-team')!.tiers?.map(t => [t.label, t.summary])).toEqual([
      ['常规 +12%', '暴击伤害 +12%'],
      ['慈爱封存 +16%', '暴击伤害 +16%'],
    ]);
    const c0HonorSelfCard = buildCardsFor(t0.project, t0.anaId, t0.anaId, honorDamage).cards
      .find(c => c.primary.effect.id === 'anastasya.a1.accolades-self')!;
    expect(c0HonorSelfCard.tiers?.map(t => [t.label, t.summary])).toEqual([
      ['常规 +12%', '暴击伤害 +12%'],
      ['荣耀封存 +48%', '暴击伤害 +48%'],
    ]);

    // 5. Standalone stellar-swirl reaction: A4 stellar-swirl coefficient buff is present, relevant, and expands in formula tree.
    const rxId = addSingleContributorReaction(t6.project, t6.anaId, 'stellar-swirl', 'cryo', 0, reactionRules, undefined, stellarSwirlCoefficients.initialAnemo);
    const rxDamage: DamageRequest = { hit: { definition: { group: 'characters', namespace: 'builtin', id: 'anastasya' }, hitId: '' }, crit: 'expected', reaction: 'none' };
    const { choices: rxChoices, cards: rxCards } = buildCardsFor(t6.project, t6.anaId, t6.anaId, rxDamage, rxId);
    const coeffCard = rxCards.find(c => c.primary.effect.id === 'anastasya.a4.stellar-swirl-coeff');
    expect(coeffCard?.relevant).toBe(true);
    const rxEval = evaluateCalculatorSingleHit(t6.project, t6.anaId, rxId);
    expect(rxEval.status).toBe('complete');
    expect(rxEval.value).toBeGreaterThan(0);
    const rxTree = buildDamageFormulaTree({
      real: rxEval.real,
      damage: rxDamage,
      buffs: rxChoices,
      build: anaC6,
      actors: t6.project.candidate.actors,
    });
    const rxCoeffNode = findFormulaNode(rxTree, ':coeff');
    expect(rxCoeffNode?.value).toBeCloseTo(stellarSwirlCoefficients.initialAnemo * 1.1, 6);
    expect(rxCoeffNode?.children?.map(c => c.label)).toEqual(['基础系数', '系数加成']);
    expect(findFormulaNode(rxTree, ':coeff:base')?.value).toBe(stellarSwirlCoefficients.initialAnemo);
    const rxFactorNode = findFormulaNode(rxTree, ':coeff:factor');
    expect(rxFactorNode?.value).toBeCloseTo(1.1, 6);
    expect(rxFactorNode?.children?.some(c => Math.abs((c.value ?? 0) - 0.1) < 1e-6)).toBe(true);

    // 6. General boolean-tier & hit-premise behavior on other characters (zero character-specific glue).
    const [aetherCryo, aetherPyro, ventiC2] = await Promise.all([
      cachedBuild('aether-cryo', 'favoniussword', { constellation: 2 }),
      cachedBuild('aether-pyro', 'favoniussword', { constellation: 1 }),
      cachedBuild('venti', 'favoniuswarbow', { constellation: 2 }),
    ]);
    const checkTiers = (build: Build, hitId: string, effectId: string) => {
      const p = createEmptyProject();
      const id = addActorFromBuild(p, build);
      return buildCardsFor(p, id, id, { hit: characterHitRef(build.character, hitId), crit: 'expected', reaction: 'none' }).cards
        .find(c => c.primary.effect.id === effectId);
    };
    expect(checkTiers(aetherCryo, 'aether-cryo.skill.param1', 'aether-cryo.c2.ice-mote-mastery')?.tiers?.map(t => [t.label, t.summary])).toEqual([
      ['常规 +60', '元素精通 +60'],
      ['强化 +120', '元素精通 +120'],
    ]);
    expect(checkTiers(aetherPyro, 'aether-pyro.skill.param1', 'aether-pyro.c1.raging-fire')?.tiers?.map(t => [t.label, t.summary])).toEqual([
      ['常规 +6%', '伤害加成 +6%'],
      ['强化 +15%', '伤害加成 +15%'],
    ]);
    expect(checkTiers(ventiC2, 'venti.skill.param1', 'venti.c2.skyward-sonnet-shred')?.tiers?.map(t => [t.label, t.summary])).toEqual([
      ['常规', '风、物理抗性 -12%'],
      ['强化', '风、物理抗性 -24%'],
    ]);
    // Vesna normal hit has no forced when premise, so party-composition remains visible.
    expect(checkTiers(vesna, 'vesna.normal.param1', 'vesna.party-composition.effect')).toBeDefined();
    // Gilded Dreams 4pc uses concise teammate wording without nested parentheses.
    const kaeyaGilded = await cachedBuild('kaeya', 'favoniussword', { setId: 'gildeddreams', setPieces: 4 });
    const gProj = createEmptyProject();
    const gKaeyaId = addActorFromBuild(gProj, kaeyaGilded);
    addActorFromBuild(gProj, danica);
    const gChoices = calculatorBuffChoices(gProj, gKaeyaId, { hit: characterHitRef(kaeyaGilded.character, 'kaeya.skill.param1'), crit: 'expected', reaction: 'none' }, 0);
    const gildedText = gChoices.find(c => c.effect.id === 'gildeddreams.gilded')?.description ?? '';
    expect(gildedText).not.toContain('（除装备者外）');
    expect(gildedText).toContain('异元素队友');
  });

  it('keeps Anastasya, Danica, and Diona action state machines minimal with mutually exclusive booleans and spawns priority-deduplicated timed buffs', async () => {
    const [anaActions, danicaActions, dionaActions, ifaActions, anaC0, anaC1, anaC6, danicaC0, danicaC6, ifaC2] = await Promise.all([
      getCharacterActions({ namespace: 'builtin', id: 'anastasya' }),
      getCharacterActions({ namespace: 'builtin', id: 'danica' }),
      getCharacterActions({ namespace: 'builtin', id: 'diona' }),
      getCharacterActions({ namespace: 'builtin', id: 'ifa' }),
      cachedBuild('anastasya', 'favoniuswarbow', { constellation: 0 }),
      cachedBuild('anastasya', 'favoniuswarbow', { constellation: 1 }),
      cachedBuild('anastasya', 'favoniuswarbow', { constellation: 6 }),
      cachedBuild('danica', 'favoniusgreatsword', { constellation: 0 }),
      cachedBuild('danica', 'favoniusgreatsword', { constellation: 6 }),
      cachedBuild('ifa', 'favoniuscodex', { constellation: 2 }),
    ]);

    const anaSm = anaActions?.calculation?.bundle.stateMachines[0];
    const danicaSm = danicaActions?.calculation?.bundle.stateMachines[0];
    const dionaSm = dionaActions?.calculation?.bundle.stateMachines[0];
    expect(anaSm?.states.map(s => s.key)).toEqual(['anastasya.loveBlessing', 'anastasya.honorBlessing']);
    expect(anaSm?.transitions.map(t => t.id)).toEqual(['enter-love', 'enter-honor']);
    expect(anaSm?.transitions.find(t => t.id === 'enter-love')?.updates.map(u => [u.state, u.operation])).toEqual([
      ['anastasya.loveBlessing', 'set'],
      ['anastasya.honorBlessing', 'clear'],
    ]);
    expect(anaSm?.transitions.find(t => t.id === 'enter-honor')?.updates.map(u => [u.state, u.operation])).toEqual([
      ['anastasya.honorBlessing', 'set'],
      ['anastasya.loveBlessing', 'clear'],
    ]);
    expect(danicaSm?.states.map(s => s.key)).toEqual(['danica.shieldActive', 'danica.guardForm', 'danica.cleanerForm', 'danica.purgeStacks']);
    expect(danicaSm?.transitions.map(t => t.id)).toEqual(['enter-guard', 'enter-cleaner', 'enter-cleaner-shield-c4']);
    expect(danicaSm?.transitions.find(t => t.id === 'enter-guard')?.updates.map(u => [u.state, u.operation])).toEqual([
      ['danica.guardForm', 'set'],
      ['danica.cleanerForm', 'clear'],
      ['danica.shieldActive', 'set'],
      ['danica.purgeStacks', 'clear'],
    ]);
    expect(danicaSm?.transitions.find(t => t.id === 'enter-cleaner')?.updates.map(u => [u.state, u.operation])).toEqual([
      ['danica.cleanerForm', 'set'],
      ['danica.guardForm', 'clear'],
      ['danica.purgeStacks', 'add'],
    ]);
    expect(dionaSm?.states.map(s => s.key)).toEqual(expect.arrayContaining([
      'diona.icyPawsShield',
      'diona.icyPawsTapShield',
      'diona.icyPawsHoldShield',
    ]));
    expect(dionaSm?.transitions.find(t => t.id === 'enter-icyPaws-tap')?.updates.map(u => [u.state, u.operation])).toEqual([
      ['diona.icyPawsShield', 'set'],
      ['diona.icyPawsTapShield', 'set'],
      ['diona.icyPawsHoldShield', 'clear'],
    ]);
    expect(dionaSm?.transitions.find(t => t.id === 'enter-icyPaws-hold')?.updates.map(u => [u.state, u.operation])).toEqual([
      ['diona.icyPawsShield', 'set'],
      ['diona.icyPawsHoldShield', 'set'],
      ['diona.icyPawsTapShield', 'clear'],
    ]);

    const spawnIds = (build: Build, actions: NonNullable<typeof anaActions>, actionId: string) => {
      const p = createEmptyProject();
      const actorId = addActorFromBuild(p, build);
      p.actorActions = [{ actorId, actions }];
      const actionDef = actions.actions.find(a => a.id === actionId)!;
      const record: Project['timeline'][number] = {
        id: 'act-1',
        actor: actorId,
        timeMs: 1000,
        order: 0,
        kind: 'action',
        actionId,
        ...(actionDef.skillId ? { skillId: actionDef.skillId } : {}),
      };
      p.timeline.push(record);
      return spawnBuffsForRecords(p, [record.id]).map(b => [b.buff.id, b.endMs - b.startMs]);
    };

    expect(spawnIds(anaC0, anaActions!, 'anastasya.skill.hold')).toEqual([
      ['anastasya.a1.accolades-self', 20000],
      ['anastasya.a1.accolades-team', 20000],
    ]);
    expect(spawnIds(anaC1, anaActions!, 'anastasya.skill.hold')).toEqual([
      ['anastasya.c1.accolades-self', 20000],
      ['anastasya.c1.accolades-team', 20000],
    ]);
    expect(spawnIds(anaC6, anaActions!, 'anastasya.skill.hold')).toEqual([
      ['anastasya.c4.accolades-self', 20000],
      ['anastasya.c4.accolades-team', 20000],
      ['anastasya.c2.honor-multiplier', 15000],
      ['anastasya.c6.honor-elevation', 30000],
    ]);
    expect(spawnIds(anaC6, anaActions!, 'anastasya.skill.tap')).toEqual([
      ['anastasya.c4.accolades-self', 20000],
      ['anastasya.c4.accolades-team', 20000],
      ['anastasya.c2.love-crit', 30000],
      ['anastasya.c6.love-elevation', 30000],
    ]);
    expect(spawnIds(anaC6, anaActions!, 'anastasya.burst.love')).toEqual([
      ['anastasya.burst.new-world-stellar', 20000],
    ]);

    expect(spawnIds(danicaC0, danicaActions!, 'danica.skill')).toEqual([
      ['danica.a1.electro-shred', 25000],
      ['danica.a1.radiance-shred', 25000],
    ]);
    expect(spawnIds(danicaC6, danicaActions!, 'danica.skill')).toEqual([
      ['danica.a1.electro-shred', 25000],
      ['danica.a1.radiance-shred', 25000],
      ['danica.c6.anchor-elevation', 25000],
    ]);
    expect(spawnIds(danicaC0, danicaActions!, 'danica.burst')).toEqual([
      ['danica.burst.guard-attack', 20000],
      ['danica.burst.cleaner-purge', 20000],
    ]);
    expect(spawnIds(danicaC6, danicaActions!, 'danica.burst')).toEqual([
      ['danica.c1.guard-attack', 20000],
      ['danica.c1.cleaner-purge', 20000],
    ]);

    // Ifa C2 regression: spawning ifa.skill must retain BOTH base A1 and C2 Rescue Essentials buffs.
    expect(spawnIds(ifaC2, ifaActions!, 'ifa.skill')).toEqual([
      ['ifa.rescue-essentials', 10000],
      ['ifa.c2.rescue-essentials', 10000],
    ]);
  });

  it('merges self resistances and avoids leaking raw scalar units in buff descriptions', async () => {
    const [itto, lohen, furina, zibai] = await Promise.all([
      cachedBuild('aratakiitto', 'wastergreatsword'),
      cachedBuild('lohen', 'dullblade', { constellation: 4 }),
      cachedBuild('furina', 'dullblade', { constellation: 2 }),
      cachedBuild('zibai', 'dullblade', { constellation: 6 }),
    ]);
    const rankReader = createTalentRankReader([]);
    const describeBuff = (build: Build, buffId: string) => {
      const effects = build.character.calculation.bundle.effects.filter(e => (e.buff?.id ?? e.identity.id) === buffId);
      expect(effects.length).toBeGreaterThan(0);
      return formatMergedEffectParts(effects.map(e => describeBuffEffectPart(e, build, build.character, rankReader)));
    };

    const ittoText = describeBuff(itto, 'aratakiitto.t2.oni-king');
    expect(ittoText).toContain('自身全元素与物理抗性 -20%');
    expect(ittoText).not.toContain('resistance.');

    const lohenSkillText = describeBuff(lohen, 'lohen.skill.will-factor');
    expect(lohenSkillText).toContain('每点消耗的争胜点数 大权区倍率 +');
    expect(lohenSkillText).toContain('上限按争胜上限计算');
    expect(lohenSkillText).not.toContain('scalar');

    const lohenC4Text = describeBuff(lohen, 'lohen.c4.burst-will-cap');
    expect(lohenC4Text).toContain('每点争胜上限 大权区倍率 +');
    expect(lohenC4Text).not.toContain('scalar');

    const fanfareText = describeBuff(furina, 'furina.fanfare');
    expect(fanfareText).toContain('伤害加成 +当前气氛值 ×');
    expect(fanfareText).toContain('每点超过上限的气氛值 +0.35%，上限 140%');
    expect(fanfareText).not.toContain('furina.fanfarePoints');

    const zibaiText = describeBuff(zibai, 'zibai.c6-stride-elevation');
    expect(zibaiText).toContain('每点超过 70 的消耗时隙浮光 +1.6%');
  });

  it('aggregates same-target modifiers, adds cross-category prefixes, and avoids summing mutually exclusive boolean tiers', async () => {
    const readouts = collectBuffEffectReadouts(
      [
        { instanceId: 'i1', modifierId: 'cd1', value: 0.156, unit: 'scalar' },
        { instanceId: 'i1', modifierId: 'cd2', value: 0.468, unit: 'scalar' },
        { instanceId: 'i2', modifierId: 'res1', value: -0.2, unit: 'scalar' },
        { instanceId: 'i2', modifierId: 'res2', value: -0.15, unit: 'scalar' },
        { instanceId: 'i3', modifierId: 'mul1', value: 1.5, unit: 'scalar' },
        { instanceId: 'i3', modifierId: 'mul2', value: 2, unit: 'scalar' },
      ],
      new Map([
        ['cd1', 'critDamage'],
        ['cd2', 'critDamage'],
        ['res1', 'target.resistance.pyro'],
        ['res2', 'target.resistance.pyro'],
        ['mul1', 'baseMultiplier'],
        ['mul2', 'baseMultiplier'],
      ]),
      { labelMode: 'compact', signed: true },
    );
    expect(readouts.map(r => r.text)).toEqual(['暴击伤害 +62.4%', '火抗性 -35%', '大权区倍率 × 3']);

    const [hamayumiBow, vodyanitsaC2] = await Promise.all([
      cachedBuild('amber', 'hamayumi'),
      cachedBuild('vodyanitsa', 'favoniuscodex', { constellation: 2 }),
    ]);
    const rank = createTalentRankReader([]);
    const grantsFor = (build: Build, buffId: string) =>
      grantedBuildEffects(build)
        .filter(g => (g.effect.buff?.id ?? g.effect.identity.id) === buffId)
        .map(g => ({ ...g, build }));

    const hamayumiSummary = summarizeBuffGrantsForTimeline({ grants: grantsFor(hamayumiBow, 'hamayumi.full-energy'), rank });
    expect(hamayumiSummary.ruleSummary).toBe('普攻伤害加成 +16%；重击伤害加成 +12%');

    const vodGrants = grantsFor(vodyanitsaC2, 'vodyanitsa.c2-duet');
    const vodStatic = summarizeBuffGrantsForTimeline({ grants: vodGrants, rank });
    expect(vodStatic.ruleSummary).toBe('暴击伤害 +50%（流荡风旋 +60%）');
    expect(vodStatic.ruleSummary).not.toContain('+110%');
    expect(
      summarizeBuffGrantsForTimeline({
        grants: vodGrants,
        rank,
        activeFacts: { 'vodyanitsa.c2VortexDuet': { kind: 'boolean', value: true } },
      }).valueText,
    ).toBe('暴击伤害 +60%');
  });

  it('resets transient hit state on team actor switches and never zeroes damage from actorActions', async () => {
    const [anaC6, danicaC0] = await Promise.all([
      cachedBuild('anastasya', 'favoniuswarbow', { constellation: 6 }),
      cachedBuild('danica', 'favoniusgreatsword', { constellation: 0 }),
    ]);

    // 1. Engine safeguard: actorActions remain preserved intact with zero runtime state machine interference.
    const teamProj = createEmptyProject('team-switch-engine');
    const anaId = addActorFromBuild(teamProj, anaC6);
    const danicaId = addActorFromBuild(teamProj, danicaC0);
    await hydrateProjectActorActions(teamProj);
    const defaultActorActionCount = teamProj.actorActions?.length ?? 0;
    expect(defaultActorActionCount).toBeGreaterThan(0);

    const anaHitRef = characterHitRef(anaC6.character, 'anastasya.burst.param14');
    const danicaHitRef = characterHitRef(danicaC0.character, 'danica.skill.param3');
    const anaRecId = addSelectedHit(teamProj, anaId, anaHitRef, 0);
    addSelectedHit(teamProj, danicaId, danicaHitRef, 0);
    const reconciled = reconcileCalculatorHitState(teamProj, anaId, teamProj.timeline[0].damage!, 0, anaRecId);
    expect(reconciled.project.actorActions?.length).toBe(defaultActorActionCount);
    const anaFacts = subjectFacts(reconciled.project.timeline[0].damage?.facts, { kind: 'actor', id: anaId });
    expect(anaFacts?.['anastasya.honorBlessing']).toMatchObject({
      value: { kind: 'boolean', value: true },
      provenance: 'preset',
    });
    expect(anaFacts?.['anastasya.loveBlessing']).toMatchObject({
      value: { kind: 'boolean', value: false },
      provenance: 'preset',
    });
    const directEval = evaluateSingleHit({ project: reconciled.project, actorId: anaId, recordId: anaRecId });
    expect(directEval.status).toBe('complete');
    expect(directEval.value).toBeGreaterThan(0);
    expect(directEval.real.structured?.outputs.length).toBeGreaterThan(0);
    const evalMulti = evaluateCalculatorSingleHit(teamProj, anaId, anaRecId);
    expect(evalMulti.status).toBe('complete');
    expect(evalMulti.value).toBeGreaterThan(0);
    expect(evalMulti.real.structured?.outputs.length).toBeGreaterThan(0);

    // 2. Source coordinator A -> B -> A switching in team mode clears transient hit/buff state while keeping actorActions, builds & enemy.
    const savedTeamProject = createEmptyProject('saved-team-switch');
    const teamAnaId = addActorFromBuild(savedTeamProject, anaC6);
    const teamDanicaId = addActorFromBuild(savedTeamProject, danicaC0);
    await hydrateProjectActorActions(savedTeamProject);
    const savedActorActionCount = savedTeamProject.actorActions?.length ?? 0;
    expect(savedActorActionCount).toBeGreaterThan(0);
    savedTeamProject.enemy = createDefaultEnemy(100);

    const scope = effectScope();
    try {
      const { computed, ref, shallowRef } = await import('vue');
      const docRef = shallowRef<DamageCalculatorDocument>();
      const damageRef = ref<DamageRequest>({
        hit: { definition: { group: 'characters', namespace: 'builtin', id: '' }, hitId: '' },
        crit: 'critical',
        reaction: 'none',
      });
      const hitTimeRef = ref(0);
      const errorRef = ref('');
      const pickerRef = ref<'team' | 'character' | 'candidate' | 'damage' | 'buff' | 'list' | undefined>();
      const actor = computed(() => docRef.value?.project.candidate.actors.find(a => a.id === docRef.value?.actorId));
      const queryCharacter = computed(() => actor.value?.build?.character);
      const account = { account: createAccount('Test'), loadouts: [] };
      const loadouts = { loadouts: [], effectiveStats: () => [] };
      let readSeq = 0;

      const sources = scope.run(() => useCalculatorSources({
        stores: {
          account: account as unknown as Parameters<typeof useCalculatorSources>[0]['stores']['account'],
          loadouts: loadouts as unknown as Parameters<typeof useCalculatorSources>[0]['stores']['loadouts'],
        },
        draft: { document: docRef, damage: damageRef, hitTime: hitTimeRef },
        feedback: { error: errorRef, picker: pickerRef },
        target: {
          actor,
          hitOwner: actor,
          queryCharacter,
          selectedLabel: computed(() => damageRef.value.hit.hitId),
        },
        persistence: {
          requestLeave: fn => { void fn(); },
          bumpSourceRead: () => ++readSeq,
          getSourceRead: () => readSeq,
        },
        actions: {
          prepareDocument: () => docRef.value,
          install: next => {
            docRef.value = next;
            damageRef.value = {
              hit: { definition: { group: 'characters', namespace: 'builtin', id: '' }, hitId: '' },
              crit: 'critical',
              reaction: 'none',
            };
          },
          clearCalculation: () => { docRef.value = undefined; },
          calculate: async () => {},
          showError: cause => { errorRef.value = String(cause); },
        },
      }))!;

      sources.chooseTeam({ id: 'team-1', name: '雪国队', project: savedTeamProject } as Parameters<typeof sources.chooseTeam>[0]);
      await vi.waitFor(() => expect(sources.teamProject.value).toBeDefined());
      expect(sources.teamProject.value?.actorActions?.length).toBe(savedActorActionCount);

      // Pick A (Anastasya), select Honor hit, apply a buff, and customize enemy level.
      sources.chooseCharacter(teamAnaId);
      expect(docRef.value?.actorId).toBe(teamAnaId);
      expect(docRef.value?.project.actorActions?.length).toBe(savedActorActionCount);
      const anaDoc1Base = structuredClone(docRef.value!);
      anaDoc1Base.project.enemy = createDefaultEnemy(95);
      const anaHit1BaseId = addSelectedHit(anaDoc1Base.project, teamAnaId, anaHitRef, 0);
      const firstAnaUnbuffedEval = evaluateCalculatorSingleHit(anaDoc1Base.project, teamAnaId, anaHit1BaseId);
      expect(firstAnaUnbuffedEval.value).toBeGreaterThan(0);

      const anaDoc1 = structuredClone(anaDoc1Base);
      anaDoc1.project.buffs = [{
        id: 'buff-ana-1',
        actorId: teamAnaId,
        buff: { namespace: 'builtin', id: 'anastasya.c2.honor-multiplier' },
        startMs: 0,
        endMs: 15000,
      }];
      anaDoc1.project.effectRevisions = [{ instanceId: 'stale-rev', disabled: true }];
      anaDoc1.recordId = anaHit1BaseId;
      docRef.value = anaDoc1;
      const firstAnaEval = evaluateCalculatorSingleHit(anaDoc1.project, teamAnaId, anaHit1BaseId);
      expect(firstAnaEval.value).toBeGreaterThan(firstAnaUnbuffedEval.value!);

      // Switch to B (Danica): A's record, buffs & revisions must be cleared while actorActions, enemy & team builds are preserved.
      sources.chooseCharacter(teamDanicaId);
      expect(docRef.value?.actorId).toBe(teamDanicaId);
      expect(docRef.value?.recordId).toBeUndefined();
      expect(docRef.value?.project.timeline).toEqual([]);
      expect(docRef.value?.project.buffs).toEqual([]);
      expect(docRef.value?.project.effectRevisions).toBeUndefined();
      expect(docRef.value?.project.actorActions?.length).toBe(savedActorActionCount);
      expect(docRef.value?.project.enemy?.level).toBe(95);
      expect(docRef.value?.project.candidate.actors).toHaveLength(2);

      // Pick a hit & buff on B.
      const danicaDoc = structuredClone(docRef.value!);
      const danicaHitId = addSelectedHit(danicaDoc.project, teamDanicaId, danicaHitRef, 0);
      danicaDoc.project.buffs = [{
        id: 'buff-danica-1',
        actorId: teamDanicaId,
        buff: { namespace: 'builtin', id: 'danica.a1.electro-shred' },
        startMs: 0,
        endMs: 25000,
      }];
      danicaDoc.recordId = danicaHitId;
      docRef.value = danicaDoc;
      expect(evaluateCalculatorSingleHit(danicaDoc.project, teamDanicaId, danicaHitId).value).toBeGreaterThan(0);

      // Switch back to A (Anastasya): B's state is cleared, actorActions preserved, and re-selecting A's Honor hit evaluates identically & with full breakdown.
      sources.chooseCharacter(teamAnaId);
      expect(docRef.value?.actorId).toBe(teamAnaId);
      expect(docRef.value?.recordId).toBeUndefined();
      expect(docRef.value?.project.timeline).toEqual([]);
      expect(docRef.value?.project.buffs).toEqual([]);
      expect(docRef.value?.project.effectRevisions).toBeUndefined();
      expect(docRef.value?.project.actorActions?.length).toBe(savedActorActionCount);

      const anaDoc2 = structuredClone(docRef.value!);
      const anaHit2Id = addSelectedHit(anaDoc2.project, teamAnaId, anaHitRef, 0);
      const secondAnaEval = evaluateCalculatorSingleHit(anaDoc2.project, teamAnaId, anaHit2Id);
      expect(secondAnaEval.status).toBe('complete');
      expect(secondAnaEval.value).toBeCloseTo(firstAnaUnbuffedEval.value!, 6);
      expect(secondAnaEval.value).toBeLessThan(firstAnaEval.value!);
      expect(secondAnaEval.real.structured?.outputs.length).toBeGreaterThan(0);
      const tree = buildDamageFormulaTree({
        real: secondAnaEval.real,
        damage: anaDoc2.project.timeline[0].damage!,
        buffs: calculatorBuffChoices(anaDoc2.project, teamAnaId, anaDoc2.project.timeline[0].damage!, 0, anaHit2Id),
        build: anaC6,
        actors: anaDoc2.project.candidate.actors,
      });
      expect(tree?.children?.length).toBeGreaterThan(0);
    } finally {
      scope.stop();
    }
  });

  it('refreshes stale built-in reactionRules without overwriting custom reactionRules', async () => {
    const coeffAttrId = 'attribute.reaction.stellar-swirl.coefficientBonus';
    expect(reactionRules.attributes.some(attr => attr.identity.id === coeffAttrId)).toBe(true);

    const staleProj = createEmptyProject('stale-reactions');
    staleProj.reactionRules = {
      ...structuredClone(reactionRules),
      attributes: structuredClone(reactionRules.attributes).filter(attr => attr.identity.id !== coeffAttrId),
    };
    const refreshed = await syncProjectBuiltinDefinitions(staleProj);
    expect(refreshed.updated).toBe(true);
    expect(Object.isFrozen(refreshed.project.reactionRules)).toBe(false);
    expect(refreshed.project.reactionRules?.attributes.some(attr => attr.identity.id === coeffAttrId)).toBe(true);

    const customAttr = {
      ...structuredClone(reactionRules.attributes[0]),
      identity: { namespace: 'custom:test', id: 'attribute.custom.test' },
    };
    const customProj = createEmptyProject('custom-reactions');
    customProj.reactionRules = {
      ...structuredClone(reactionRules),
      attributes: [
        ...structuredClone(reactionRules.attributes).filter(attr => attr.identity.id !== coeffAttrId),
        customAttr,
      ],
    };
    const untouched = await syncProjectBuiltinDefinitions(customProj);
    expect(untouched.updated).toBe(false);
    expect(untouched.project.reactionRules?.attributes.some(attr => attr.identity.namespace === 'custom:test' && attr.identity.id === customAttr.identity.id)).toBe(true);
    expect(untouched.project.reactionRules?.attributes.some(attr => attr.identity.id === coeffAttrId)).toBe(false);

    const customTable = {
      ...structuredClone(reactionRules.tables[0]),
      identity: { namespace: 'custom:test', id: 'custom-table' },
    };
    const customTableProj = createEmptyProject('custom-table-reactions');
    customTableProj.reactionRules = {
      ...structuredClone(reactionRules),
      tables: [...structuredClone(reactionRules.tables), customTable],
    };
    const untouchedTable = await syncProjectBuiltinDefinitions(customTableProj);
    expect(untouchedTable.updated).toBe(false);
    expect(untouchedTable.project.reactionRules?.tables.some(table => table.identity.namespace === 'custom:test' && table.identity.id === 'custom-table')).toBe(true);

    const customFamilyProj = createEmptyProject('custom-family-reactions');
    customFamilyProj.reactionRules = {
      ...structuredClone(reactionRules),
      damageFamilies: ['custom-family'],
    };
    const untouchedFamily = await syncProjectBuiltinDefinitions(customFamilyProj);
    expect(untouchedFamily.updated).toBe(false);
    expect(untouchedFamily.project.reactionRules?.damageFamilies).toEqual(['custom-family']);

    // Relevance check in buff-evaluate must align with compiled runtime attributes even when reactionRules omits coefficientBonus.
    const anaA6 = await cachedBuild('anastasya', 'favoniuswarbow', { constellation: 0, level: 90, ascension: 6 });
    const unsyncedProj = createEmptyProject('unsynced-reaction-rules');
    unsyncedProj.reactionRules = {
      ...structuredClone(reactionRules),
      attributes: structuredClone(reactionRules.attributes).filter(attr => attr.identity.id !== coeffAttrId),
    };
    const anaUnsyncedId = addActorFromBuild(unsyncedProj, anaA6);
    const rxUnsyncedId = addSingleContributorReaction(
      unsyncedProj,
      anaUnsyncedId,
      'stellar-swirl',
      'cryo',
      0,
      unsyncedProj.reactionRules,
      undefined,
      stellarSwirlCoefficients.initialAnemo,
    );
    const rxUnsyncedDamage: DamageRequest = {
      hit: { definition: { group: 'characters', namespace: 'builtin', id: 'anastasya' }, hitId: '' },
      crit: 'expected',
      reaction: 'none',
    };
    const rxUnsyncedChoices = calculatorBuffChoices(unsyncedProj, anaUnsyncedId, rxUnsyncedDamage, 0, rxUnsyncedId);
    expect(rxUnsyncedChoices.find(c => c.effect.id === 'anastasya.a4.stellar-swirl-coeff')?.relevant).toBe(true);
    const rxUnsyncedEval = evaluateCalculatorSingleHit(unsyncedProj, anaUnsyncedId, rxUnsyncedId);
    expect(rxUnsyncedEval.status).toBe('complete');
    const effNode = rxUnsyncedEval.real.structured?.trace.find(node => node.nodeId === 'effectiveCoefficient');
    expect(effNode?.state === 'known' && effNode.value?.kind === 'quantity' ? effNode.value.value : NaN)
      .toBeCloseTo(stellarSwirlCoefficients.initialAnemo * 1.1, 7);

    const directUnsyncedProj = createEmptyProject('unsynced-reaction-rules-direct');
    directUnsyncedProj.reactionRules = structuredClone(unsyncedProj.reactionRules);
    const directAnaId = addActorFromBuild(directUnsyncedProj, anaA6);
    const directUnsyncedDamage: DamageRequest = {
      hit: characterHitRef(anaA6.character, 'anastasya.burst.param15'),
      crit: 'expected',
      reaction: 'none',
    };
    const directUnsyncedChoices = calculatorBuffChoices(directUnsyncedProj, directAnaId, directUnsyncedDamage, 0);
    expect(directUnsyncedChoices.find(c => c.effect.id === 'anastasya.a4.stellar-swirl-coeff')?.relevant).toBe(true);
  });
});

class FakeCalcWorker {
  onmessage: ((event: MessageEvent<AxisResponse>) => void) | null = null;
  onmessageerror: (() => void) | null = null;
  onerror: (() => void) | null = null;
  requests: AxisRequest[] = [];
  terminated = false;
  private delivered = 0;

  postMessage(request: AxisRequest) {
    this.requests.push(request);
  }

  terminate() {
    this.terminated = true;
  }

  flush(values: [number | null, number | null], requiredInputs: RequiredInput[] = []) {
    const batch = this.requests.slice(this.delivered);
    this.delivered = this.requests.length;
    batch.forEach((request, idx) => {
      const value = values[idx] ?? values[0];
      this.onmessage?.({
        data: {
          taskId: request.taskId,
          session: request.session,
          revision: request.revision,
          result: {
            status: value == null ? 'partial' : 'complete',
            totalValue: value,
            diagnostics: [],
            points: [{
              id: 'hit-1',
              timeMs: 0,
              value,
              issues: [],
              diagnostics: [],
              real: {
                status: 'complete',
                value,
                issues: [],
                scaling: [],
                panel: { element: 'pyro', stats: {}, modifiers: [] },
                diagnostics: [],
                structured: { outputs: [], trace: [], requiredInputs },
              },
            }],
          } as unknown as AxisResponse['result'],
        },
      } as MessageEvent<AxisResponse>);
    });
  }

  fail(error: string) {
    const request = this.requests.at(-1)!;
    this.onmessage?.({
      data: { taskId: request.taskId, session: request.session, revision: request.revision, error, result: { status: 'invalid', totalValue: null, diagnostics: [], points: [] } as unknown as AxisResponse['result'] },
    } as MessageEvent<AxisResponse>);
  }
}

describe('calculator worker evaluation and saved-damage persistence', () => {
  it('reuses idle workers, preempts/cancels cleanly, retries missing presets, and preserves results on soft invalidation', async () => {
    const workers: FakeCalcWorker[] = [];
    const scope = effectScope();
    const state = scope.run(() => useCalculatorEvaluation({
      createWorker: () => {
        const w = new FakeCalcWorker();
        workers.push(w);
        return w as unknown as Worker;
      },
    }))!;
    const project = createEmptyProject('calc-worker');
    project.candidate.actors.push({ id: 'actor-1', name: 'Tester', character: 'c', weapon: 'w', element: 'pyro', inputs: {} });
    project.timeline.push({
      id: 'hit-1',
      actor: 'actor-1',
      timeMs: 0,
      order: 0,
      kind: 'damage',
      damage: {
        hit: { definition: { group: 'characters', namespace: 'builtin', id: 'c' }, hitId: 'h' },
        crit: 'critical',
        reaction: 'none',
      },
    });
    const doc: DamageCalculatorDocument = { kind: 'damage-calculator', project, actorId: 'actor-1', recordId: 'hit-1' };
    const onError = vi.fn();
    const hooks = { onMissingPresets: () => undefined, onError, onException: vi.fn() };

    const r1 = state.evaluate(doc, hooks);
    workers[0].flush([1200, 900]);
    await r1;
    expect(state.criticalResult.value?.totalValue).toBe(1200);
    expect(workers[0].terminated).toBe(false);

    const r2 = state.evaluate(doc, hooks);
    expect(workers).toHaveLength(1);
    workers[0].fail('boom');
    await r2;
    expect(onError).toHaveBeenCalledWith('boom');
    expect(workers[0].terminated).toBe(true);

    let retried = false;
    const retryHooks = {
      onMissingPresets: (): Promise<void> | undefined => {
        if (retried) return undefined;
        retried = true;
        state.invalidate();
        const next = state.evaluate(doc, retryHooks);
        workers[1].flush([3200, 2400]);
        return next;
      },
      onError,
      onException: vi.fn(),
    };
    const r3 = state.evaluate(doc, retryHooks);
    workers[1].flush([null, null], [{ key: 'hpRatio', type: { kind: 'quantity', unit: 'scalar' }, scope: 'owner', requiredBy: ['hit'], sourceRefs: [] }]);
    await r3;
    expect(retried).toBe(true);
    state.invalidate({ preserveResults: true });
    expect(state.criticalResult.value?.totalValue).toBe(3200);
    scope.stop();
    expect(workers[1].terminated).toBe(true);
  });

  it('isolates saved damage snapshots by account, backfills legacy entries, and deletes per account', async () => {
    const alyosha = await cachedBuild('alyosha', 'favoniuslance', { setId: 'noblesseoblige', setPieces: 0 });
    const makeDoc = (snapshotAccountId?: string, artifactAccountId?: string): DamageCalculatorDocument => {
      const b = structuredClone(alyosha);
      if (artifactAccountId) {
        b.sets = [noblesseSet];
        b.artifacts = [{ ...createLegalArtifact({ id: 'fl-1', setId: noblesseSet.id, slot: 'flower', seed: 9 }), inventory: { accountId: artifactAccountId, itemId: 'inv-1' }, sourceRefs: [] }];
      }
      const doc = createDamageCalculation(b, { hit: characterHitRef(b.character, 'alyosha.burst.param1'), crit: 'critical', reaction: 'none' }, createDefaultEnemy());
      if (snapshotAccountId) {
        doc.project.candidate.actors[0].accountSnapshot = { accountId: snapshotAccountId, characterId: b.character.id, weapon: b.weapon!.name, artifacts: [] };
      }
      return doc;
    };

    const aId = await saveDamageSnapshot({ accountId: 'acc-a', name: 'A显式', value: 100 }, makeDoc());
    const aLegacy = await saveDamageSnapshot({ name: 'A旧快照', value: 200 }, makeDoc('acc-a'));
    const bInv = await saveDamageSnapshot({ name: 'B旧配装', value: 300 }, makeDoc(undefined, 'acc-b'));
    const catalogOnly = await saveDamageSnapshot({ name: '图鉴', value: 400 }, makeDoc());

    expect((await listSavedDamage('acc-a')).map(item => item.id)).toEqual(expect.arrayContaining([aId, aLegacy, catalogOnly]));
    expect((await listSavedDamage('acc-a')).some(item => item.id === bInv)).toBe(false);
    expect((await listSavedDamage('acc-b')).map(item => item.id)).toEqual(expect.arrayContaining([bInv, catalogOnly]));
    expect((await loadSavedDamage(aId)).actorId).toBeTruthy();

    await deleteSavedDamageByAccount('acc-a');
    expect((await listSavedDamage('acc-a')).map(item => item.id)).toEqual([catalogOnly]);
    await expect(loadSavedDamage(aId)).rejects.toThrow('已被删除');
    await expect(loadSavedDamage(aLegacy)).rejects.toThrow('已被删除');

    await deleteSavedDamage(bInv);
    await expect(loadSavedDamage(bInv)).rejects.toThrow('已被删除');
  });
});
