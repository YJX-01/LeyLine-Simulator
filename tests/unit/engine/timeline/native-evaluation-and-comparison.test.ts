import { describe, expect, it } from 'vitest';
import { compareTimelineLoadouts, evaluateTimeline, spawnActionChildren, spawnBuffsForRecords } from '@leyline/engine';
import { evaluateNativeTimeline, hasCustomRuleDefinitions } from '../../../../src/engine/src/timeline/evaluate';
import {
  getArtifactSet,
  getCharacterActions,
  getReactionCalculationBundle,
  getWeapon,
} from '@leyline/game-data';
import {
  APP_VERSION,
  DEFAULT_COMBAT_BASELINE,
  DEFAULT_PROJECT_TIMING,
  OPTIMAL_ACTION_DELAYS_MS,
  projectSchema,
  type Build,
  type Project,
} from '@leyline/schema';
import {
  addActorFromBuild,
  addAttributeCapture,
  addConfirmedBuff,
  addFieldChange,
  addSingleContributorReaction,
  addSkillAction,
  addSkillHit,
  addTalentHeal,
} from '../../../../src/web/src/domain/workbench/real-project';
import { addQuickAction } from '../../../../src/web/src/domain/workbench/timeline-actions';
import { createEmptyProject } from '../../../../src/web/src/domain/workbench/workbench-project';
import { loadTestBuild } from '../../../helpers/timeline-action-fixture';

function makeFourPieceArtifacts(setId: string, prefix: string): Build['artifacts'] {
  const slots: Build['artifacts'][number]['slot'][] = ['flower', 'plume', 'sands', 'goblet'];
  const mains: Record<Build['artifacts'][number]['slot'], Build['artifacts'][number]['mainStat']> = {
    flower: 'hp',
    plume: 'attack',
    sands: 'hpPercent',
    goblet: 'hpPercent',
    circlet: 'healingBonus',
  };
  return slots.map((slot, index) => ({
    id: `${prefix}-${slot}-${index}`,
    setId,
    slot,
    rarity: 5,
    level: 20,
    mainStat: mains[slot],
    substats: [],
    inventory: null,
    sourceRefs: [],
  }));
}

function makeNativeProject(id: string): Project {
  return projectSchema.parse({
    schemaVersion: APP_VERSION,
    rulesVersion: 'timeline-v1',
    id,
    revision: '1',
    definitions: [],
    combatBaseline: { ...DEFAULT_COMBAT_BASELINE },
    buffs: [],
    timing: { ...DEFAULT_PROJECT_TIMING, mode: 'optimal', delaysMs: { ...OPTIMAL_ACTION_DELAYS_MS } },
    enemy: {
      level: 90,
      resistances: { pyro: 0.1, hydro: 0.1, electro: 0.1, cryo: 0.1, dendro: 0.1, anemo: 0.1, geo: 0.1, physical: 0.1 },
      defenseReduction: 0,
      defenseIgnore: 0,
    },
    candidate: { id: `${id}-candidate`, actors: [] },
    conditions: {},
    timeline: [],
    objective: {},
  });
}

describe('Native structured timeline evaluation, de-shelling, and loadout comparison', () => {
  it('evaluates shell-less (definitions: []) native timeline across direct hit, amplifying/transformative reactions, and buffs[] intervals', async () => {
    const [kaeya, bennett, reactionRules] = await Promise.all([
      loadTestBuild('kaeya', 'favoniussword'),
      loadTestBuild('bennett', 'favoniussword', { constellation: 1 }),
      getReactionCalculationBundle(),
    ]);

    const project = makeNativeProject('native-core');
    const kaeyaId = addActorFromBuild(project, kaeya, '凯亚');
    const bennettId = addActorFromBuild(project, bennett, '班尼特');
    expect(project.definitions).toEqual([]);
    expect(hasCustomRuleDefinitions(project)).toBe(false);

    // Direct hit before Bennett Q window
    const hitBeforeId = addSkillHit(project, kaeyaId, 'kaeya.skill', 0, 500, { crit: 'expected', reaction: 'none' });
    // Direct hit inside Bennett Q window
    const hitInsideId = addSkillHit(project, kaeyaId, 'kaeya.skill', 0, 2000, { crit: 'expected', reaction: 'none' });
    // Amplifying Melt hit inside Bennett Q window
    const hitMeltId = addSkillHit(project, kaeyaId, 'kaeya.skill', 0, 2500, {
      crit: 'expected',
      reaction: { type: 'melt', trigger: 'record-owner' },
    });
    // Independent transformative reaction (Superconduct)
    const reactionId = addSingleContributorReaction(project, kaeyaId, 'superconduct', 'cryo', 3000, reactionRules);
    // Direct hit after Bennett Q window ends
    const hitAfterId = addSkillHit(project, kaeyaId, 'kaeya.skill', 0, 5500, { crit: 'expected', reaction: 'none' });

    project.buffs = [{
      id: 'buff-bennett-q',
      actorId: bennettId,
      buff: { namespace: 'builtin', id: 'bennett.inspiration' },
      startMs: 1000,
      endMs: 5000,
    }];

    expect(project.definitions).toEqual([]);
    expect(project.timeline.every(record => record.definition === undefined)).toBe(true);
    expect(projectSchema.safeParse(project).success).toBe(true);
    expect(hasCustomRuleDefinitions(project)).toBe(false);

    const direct = evaluateNativeTimeline(project);
    const full = evaluateTimeline(project);
    expect(direct.status).toBe('complete');
    expect(full.status).toBe('complete');
    expect(full.objectiveValue).toBeCloseTo(direct.objectiveValue!, 6);

    const pointOf = (id: string) => full.points.find(point => point.id === id)!;
    const beforeVal = pointOf(hitBeforeId).value!;
    const insideVal = pointOf(hitInsideId).value!;
    const meltVal = pointOf(hitMeltId).value!;
    const reactionVal = pointOf(reactionId).value!;
    const afterVal = pointOf(hitAfterId).value!;

    expect(beforeVal).toBeGreaterThan(0);
    expect(insideVal).toBeGreaterThan(beforeVal);
    expect(meltVal).toBeGreaterThan(insideVal);
    expect(reactionVal).toBeGreaterThan(0);
    expect(afterVal).toBeCloseTo(beforeVal, 6);

    // Check compatibility formula.definition & stateReads population
    expect(pointOf(hitInsideId).formula.definition).toBe(`${kaeyaId}-real-damage`);
    expect(full.stateReads?.length).toBeGreaterThan(0);
    expect(full.effectInstances?.some(inst => inst.action === 'buff-bennett-q')).toBe(true);
  }, 20000);

  it('evaluates shell-less talentHeal + Ocean-Hued Clam accumulation and coordinated follow-up hits natively', async () => {
    const [barbaraBase, clamSet, nicole, kaeya] = await Promise.all([
      loadTestBuild('barbara', 'favoniuscodex'),
      getArtifactSet('oceanhuedclam'),
      loadTestBuild('nicole', 'favoniuscodex'),
      loadTestBuild('kaeya', 'favoniussword'),
    ]);

    const barbara: Build = {
      ...barbaraBase,
      sets: [clamSet],
      artifacts: makeFourPieceArtifacts(clamSet.id, 'barbara-clam'),
    };

    // 1. Healing + Ocean-Hued Clam bubble accumulation without shell definitions
    const healProject = makeNativeProject('native-clam');
    const barbaraId = addActorFromBuild(healProject, barbara, '芭芭拉');
    addTalentHeal(healProject, barbaraId, barbaraId, 'barbara.skill.heal.param1', 1000);
    expect(healProject.definitions).toEqual([]);
    expect(hasCustomRuleDefinitions(healProject)).toBe(false);

    const healEval = evaluateTimeline(healProject);
    expect(healEval.status).toBe('complete');
    expect(healEval.combatChanges?.some(change => change.kind === 'talent-healing' && change.status === 'applied' && (change.healing ?? 0) > 0)).toBe(true);
    const bubblePoint = healEval.points.find(point => point.id.startsWith('derived-healing-'));
    expect(bubblePoint).toBeDefined();
    expect(bubblePoint!.value).toBeGreaterThan(0);

    // 2. Coordinated follow-up hit (Nicole Q -> Kaeya on-field hit triggers nicole.burst.projection) without shell definitions
    const coordProject = makeNativeProject('native-coordinated');
    const nicoleId = addActorFromBuild(coordProject, nicole, '尼可');
    const kaeyaId = addActorFromBuild(coordProject, kaeya, '凯亚');
    const qId = addSkillAction(coordProject, nicoleId, 'nicole.burst', 0);
    const qRec = coordProject.timeline.find(record => record.id === qId)!;
    qRec.facts = {
      currentEnergy: { value: { kind: 'quantity', unit: 'energy', value: 100 }, provenance: 'explicit', sourceRefs: [] },
    };
    addFieldChange(coordProject, kaeyaId, 500, { mode: { crit: 'expected', reaction: 'none' } });
    const kaeyaHitId = addSkillHit(coordProject, kaeyaId, 'kaeya.skill', 0, 1000, { crit: 'expected', reaction: 'none' });
    const kaeyaHitRec = coordProject.timeline.find(record => record.id === kaeyaHitId)!;
    kaeyaHitRec.coordinatedMode = { crit: 'expected', reaction: 'none' };

    expect(coordProject.definitions).toEqual([]);
    expect(hasCustomRuleDefinitions(coordProject)).toBe(false);

    const coordEval = evaluateTimeline(coordProject);
    expect(coordEval.status).toBe('complete');
    const coordPoint = coordEval.points.find(point => point.id.startsWith('derived-coordinated-'));
    expect(coordPoint).toBeDefined();
    expect(coordPoint!.value).toBeGreaterThan(0);
    expect(coordEval.points.find(point => point.id === kaeyaHitId)?.value).toBeGreaterThan(0);
  });

  it('reports energy and cooldown shortages as independent feasibility/schedule warnings without degrading status', async () => {
    const kaeya = await loadTestBuild('kaeya', 'favoniussword');
    const actions = await getCharacterActions(kaeya.character);

    const project = makeNativeProject('native-feasibility');
    const kaeyaId = addActorFromBuild(project, kaeya, '凯亚');
    if (actions) {
      const sm = actions.calculation.bundle.stateMachines[0];
      project.actionStates = [{
        actorId: kaeyaId,
        startMs: 0,
        actions,
        initial: Object.fromEntries(sm.states.map(state => [state.key, { value: state.inactiveValue, expiresAtMs: null }])),
      }];
    }

    // Cast Q at 0 energy (energy shortage) + cast E twice 1s apart (cooldown shortage)
    const qId = addSkillAction(project, kaeyaId, 'kaeya.burst', 0);
    const e1Id = addSkillAction(project, kaeyaId, 'kaeya.skill', 1000);
    const e2Id = addSkillAction(project, kaeyaId, 'kaeya.skill', 2000);
    project.timeline.find(r => r.id === qId)!.actionKind = 'burst';
    project.timeline.find(r => r.id === e1Id)!.actionKind = 'skill';
    project.timeline.find(r => r.id === e2Id)!.actionKind = 'skill';

    spawnActionChildren(project, [qId, e1Id, e2Id]);
    expect(project.definitions).toEqual([]);
    expect(hasCustomRuleDefinitions(project)).toBe(false);

    const evaluated = evaluateTimeline(project);
    expect(evaluated.status).toBe('complete');
    expect(evaluated.points.length).toBeGreaterThanOrEqual(3);
    expect(evaluated.points.every(point => typeof point.value === 'number' && point.value > 0)).toBe(true);

    // Feasibility records non-blocking warnings
    expect(evaluated.feasibility?.some(entry => entry.category === 'resource-energy' && entry.status === 'conflict')).toBe(true);
    expect(evaluated.feasibility?.some(entry => entry.category === 'resource-cooldown' && entry.status === 'conflict')).toBe(true);

    // Read-only schedule mirrors the exact action warnings
    const qAction = evaluated.schedule?.actions.find(a => a.actionRecordId === qId);
    const e2Action = evaluated.schedule?.actions.find(a => a.actionRecordId === e2Id);
    expect(qAction?.warnings.some(w => w.kind === 'energy')).toBe(true);
    expect(e2Action?.warnings.some(w => w.kind === 'cooldown')).toBe(true);
  }, 20000);

  it('automatically falls back to evaluateDependencyGraph for custom formula nodes or authored definition effects', () => {
    const customFormulaProject = projectSchema.parse({
      schemaVersion: APP_VERSION,
      rulesVersion: 'timeline-v1',
      id: 'custom-formula-fallback',
      revision: '1',
      definitions: [
        {
          id: 'char-custom',
          name: '自定义角色',
          version: '1',
          source: { kind: 'user', reference: 'custom', verified: false },
          nodes: [{ id: 'atk-buff', op: 'constant', quantity: { value: 0.5, unit: 'scalar' } }],
          effects: [{
            id: 'buff-dmg',
            startMs: 0,
            endMs: 5000,
            recipient: 'self',
            attribute: 'damageBonus',
            unit: 'scalar',
            value: 'atk-buff',
          }],
        },
        {
          id: 'dmg-custom',
          name: '自定义公式伤害',
          version: '1',
          source: { kind: 'user', reference: 'custom', verified: false },
          nodes: [
            { id: 'base', op: 'input', key: 'attack', unit: 'attack' },
            { id: 'mult', op: 'constant', quantity: { value: 2, unit: 'scalar' } },
            { id: 'raw', op: 'multiply', left: 'base', right: 'mult' },
          ],
          damage: 'raw',
          effects: [],
        },
      ],
      candidate: {
        id: 'cand-1',
        actors: [{
          id: 'actor-1',
          name: '测试角色',
          character: 'char-custom',
          inputs: { attack: { value: 1000, unit: 'attack' } },
        }],
      },
      conditions: {},
      timeline: [{
        id: 'hit-1',
        actor: 'actor-1',
        kind: 'damage',
        definition: 'dmg-custom',
        timeMs: 1000,
        order: 0,
      }],
      objective: {},
    });

    expect(hasCustomRuleDefinitions(customFormulaProject)).toBe(true);
    const result = evaluateTimeline(customFormulaProject);
    expect(result.status).toBe('complete');
    // 1000 * 2 * (1 + 0.5) = 3000
    expect(result.objectiveValue).toBeCloseTo(3000, 6);
    expect(result.points[0]?.value).toBeCloseTo(3000, 6);
  });

  it('compares loadouts on a shell-less (definitions: []) axis, keeping actions/times fixed and spawning newly unlocked buffs', async () => {
    const [kaeyaBase, bennettBase, aquila, noblesse] = await Promise.all([
      loadTestBuild('kaeya', 'favoniussword'),
      loadTestBuild('bennett', 'favoniussword', { constellation: 1 }),
      getWeapon('aquilafavonia'),
      getArtifactSet('noblesseoblige'),
    ]);

    const project = makeNativeProject('native-loadout-compare');
    const bennettId = addActorFromBuild(project, bennettBase, '班尼特');
    const kaeyaId = addActorFromBuild(project, kaeyaBase, '凯亚');

    const bennettQId = addSkillAction(project, bennettId, 'bennett.burst', 0);
    const kaeyaHitId = addSkillHit(project, kaeyaId, 'kaeya.skill', 0, 2000, { crit: 'expected', reaction: 'none' });
    spawnBuffsForRecords(project, [bennettQId]);

    expect(project.definitions).toEqual([]);
    expect(project.candidate.actors.every(a => a.character === undefined && a.weapon === undefined)).toBe(true);
    const initialBuffCount = project.buffs!.length;
    expect(initialBuffCount).toBeGreaterThan(0);

    // Candidate 1: swap Kaeya's weapon to Aquila Favonia (higher Base ATK)
    const kaeyaAquila: Build = { ...kaeyaBase, weapon: aquila };
    // Candidate 2: equip Bennett with 4pc Noblesse Oblige (spawns newly unlocked team ATK% buff on Bennett's Q!)
    const bennettNoblesse: Build = {
      ...bennettBase,
      sets: [noblesse],
      artifacts: makeFourPieceArtifacts(noblesse.id, 'bennett-no'),
    };

    const comparison = compareTimelineLoadouts(project, [
      { id: 'cand-aquila', name: '凯亚换风鹰剑', replacements: [{ actorId: kaeyaId, build: kaeyaAquila }] },
      { id: 'cand-noblesse', name: '班尼特换4宗室', replacements: [{ actorId: bennettId, build: bennettNoblesse }] },
    ]);

    expect(comparison.baseline.status).toBe('complete');
    expect(comparison.baseline.objectiveValue).toBeGreaterThan(0);

    const [cAquila, cNoblesse] = comparison.candidates;
    expect(cAquila.result.status).toBe('complete');
    expect(cAquila.delta).toBeGreaterThan(0);
    expect(cAquila.sources.builds).toEqual([{ actorId: kaeyaId, fields: ['weapon'] }]);
    expect(cAquila.points.find(p => p.id === kaeyaHitId)?.delta).toBeGreaterThan(0);
    // Axis actions and hit timestamps remain strictly unchanged
    expect(cAquila.result.plan?.timeline.map(r => [r.id, r.timeMs])).toEqual(project.timeline.map(r => [r.id, r.timeMs]));
    expect(cAquila.result.plan?.definitions).toEqual([]);

    expect(cNoblesse.result.status).toBe('complete');
    expect(cNoblesse.delta).toBeGreaterThan(0);
    expect(cNoblesse.result.plan?.buffs?.some(b => b.actorId === bennettId && b.buff.id.includes('noblesseoblige'))).toBe(true);
    // Existing Bennett Q buff was not duplicated
    const bennettInspirationBuffs = cNoblesse.result.plan?.buffs?.filter(b => b.buff.id === 'bennett.inspiration') ?? [];
    expect(bennettInspirationBuffs).toHaveLength(1);
    expect(cNoblesse.result.plan?.definitions).toEqual([]);
  });

  it('keeps shell definitions out of native timelines (buffs: []) while preserving them in calculator compatibility mode (buffs: undefined)', async () => {
    const kaeya = await loadTestBuild('kaeya', 'favoniussword');

    // 1. Native timeline mode: createEmptyProject(id, timing) -> buffs: []
    const nativeProject = createEmptyProject('mode-native', DEFAULT_PROJECT_TIMING);
    expect(nativeProject.buffs).toEqual([]);
    const nativeActorId = addActorFromBuild(nativeProject, kaeya, '凯亚');
    const nativeActionId = addSkillAction(nativeProject, nativeActorId, 'kaeya.skill', 0);
    addAttributeCapture(nativeProject, nativeActorId, 'kaeya.burst', 500);
    addConfirmedBuff(nativeProject, nativeActorId, { namespace: 'builtin', id: 'bennett.inspiration' }, 800);
    addSkillHit(nativeProject, nativeActorId, 'kaeya.skill', 0, 1000);
    addQuickAction(nativeProject, {
      actorId: nativeActorId,
      kind: 'dash',
      timeMs: 1200,
      comboStep: 1,
      explicitAnchor: true,
    });
    spawnActionChildren(nativeProject, [nativeActionId]);

    expect(nativeProject.definitions).toEqual([]);
    expect(nativeProject.candidate.actors[0].character).toBeUndefined();
    expect(nativeProject.candidate.actors[0].weapon).toBeUndefined();
    expect(nativeProject.timeline.every(record => record.definition === undefined)).toBe(true);
    expect(projectSchema.safeParse(nativeProject).success).toBe(true);
    expect(evaluateTimeline(nativeProject).status).toBe('complete');

    // 2. Legacy / calculator compatibility mode: createEmptyProject(id) -> buffs: undefined
    const compatProject = createEmptyProject('mode-compat');
    expect(compatProject.buffs).toBeUndefined();
    const compatActorId = addActorFromBuild(compatProject, kaeya, '凯亚');
    const compatActionId = addSkillAction(compatProject, compatActorId, 'kaeya.skill', 0);
    const compatCapId = addAttributeCapture(compatProject, compatActorId, 'kaeya.burst', 500);
    const compatBuffId = addConfirmedBuff(compatProject, compatActorId, { namespace: 'builtin', id: 'bennett.inspiration' }, 800);
    const compatHitId = addSkillHit(compatProject, compatActorId, 'kaeya.skill', 0, 1000);
    const compatDash = addQuickAction(compatProject, {
      actorId: compatActorId,
      kind: 'dash',
      timeMs: 1200,
      comboStep: 1,
      explicitAnchor: true,
    });

    const compatDefIds = new Set(compatProject.definitions.map(def => def.id));
    expect(compatDefIds.has(`${compatActorId}-character`)).toBe(true);
    expect(compatDefIds.has(`${compatActorId}-weapon`)).toBe(true);
    expect(compatDefIds.has(`${compatActorId}-real-damage`)).toBe(true);
    expect(compatDefIds.has(`${compatActorId}-action-kaeya.skill`)).toBe(true);
    expect(compatDefIds.has(`${compatActorId}-attribute-capture`)).toBe(true);
    expect(compatDefIds.has(`${compatActorId}-action-dash`)).toBe(true);

    expect(compatProject.candidate.actors[0].character).toBe(`${compatActorId}-character`);
    expect(compatProject.candidate.actors[0].weapon).toBe(`${compatActorId}-weapon`);
    expect(compatProject.timeline.find(r => r.id === compatActionId)?.definition).toBe(`${compatActorId}-action-kaeya.skill`);
    expect(compatProject.timeline.find(r => r.id === compatCapId)?.definition).toBe(`${compatActorId}-attribute-capture`);
    expect(compatProject.timeline.find(r => r.id === compatBuffId)?.definition).toBe(`${compatActorId}-character`);
    expect(compatProject.timeline.find(r => r.id === compatHitId)?.definition).toBe(`${compatActorId}-real-damage`);
    expect(compatProject.timeline.find(r => r.id === compatDash.recordId)?.definition).toBe(`${compatActorId}-action-dash`);
    expect(projectSchema.safeParse(compatProject).success).toBe(true);
    expect(evaluateTimeline(compatProject).status).toBe('complete');
  });
});
