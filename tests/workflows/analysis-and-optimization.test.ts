import { beforeAll, describe, expect, it } from 'vitest';
import { effectScope, reactive } from 'vue';
import {
  calculatorCritProject,
  createDefaultEnemy,
  enableCalculatorBuff,
  evaluateTimeline,
  forceExpectedCritProject,
  prepareCalculatorEvaluationProject,
  resolveBuffSelection,
  spawnBuffsForRecords,
  STANDARD_FIVE_STAR_ROLL_STEPS,
} from '@leyline/engine';
import {
  DATA_VERSION,
  getArtifactMain,
  getArtifactSet,
  getBuildSources,
  getCharacter,
  getReactionCalculationBundle,
  getWeapon,
} from '@leyline/game-data';
import {
  characterHitRef,
  projectSchema,
  type AccountArtifact,
  type ArtifactSetDefinition,
  type Build,
  type CalculationBundle,
  type DamageCalculatorDocument,
  type Project,
  type StatKey,
} from '@leyline/schema';
import { useArtifactOptimizer } from '../../src/web/src/features/analysis/use-artifact-optimizer';
import { buildRollSteps, useDamageAnalysis } from '../../src/web/src/features/analysis/use-damage-analysis-page';
import {
  filterOptimizationCandidates,
  runArtifactOptimization,
} from '../../src/web/src/features/analysis/optimization';
import {
  applyTimelineCandidateBuildsToDraft,
  collectEquippedOutsideTeamIds,
  resolveTimelineScopeRecordIds,
} from '../../src/web/src/entities/project/analysis/target-derivation';
import { runVisualizationAnalysis } from '../../src/web/src/features/analysis/visualization';
import type { AnalysisWorkerRequest, AnalysisWorkerResponse } from '../../src/web/src/workers/analysis.worker';
import {
  applyCalculatorBuffs,
  calculatorBuffChoices,
  createDamageCalculation,
} from '../../src/web/src/entities/combat';
import {
  addActorFromBuild,
  addSingleContributorReaction,
  addSkillAction,
  addSkillHit,
  createEmptyProject,
} from '../../src/web/src/entities/combat/project/mutations';

let artifactMain: Awaited<ReturnType<typeof getArtifactMain>>;
let buildSources: Awaited<ReturnType<typeof getBuildSources>>;
let reactionRules: CalculationBundle;
let gladSet: ArtifactSetDefinition;
let shimeSet: ArtifactSetDefinition;
let emblemSet: ArtifactSetDefinition;
let noblesseSet: ArtifactSetDefinition;
let crimsonSet: ArtifactSetDefinition;
let vvSet: ArtifactSetDefinition;

async function makeBuild(
  characterId: string,
  weaponId: string,
  options: { sets?: ArtifactSetDefinition[]; artifacts?: Build['artifacts']; constellation?: number } = {},
): Promise<Build> {
  const [character, weapon] = await Promise.all([getCharacter(characterId), getWeapon(weaponId)]);
  return {
    kind: 'calculation-build',
    ...buildSources,
    dataVersion: DATA_VERSION,
    character,
    weapon,
    sets: options.sets ?? [],
    artifacts: options.artifacts ?? [],
    artifactMain,
    level: 90,
    ascension: 6,
    constellation: options.constellation ?? 0,
    talents: { normal: 9, skill: 9, burst: 9 },
    weaponLevel: weapon.rarity >= 3 ? 90 : 70,
    weaponAscension: weapon.rarity >= 3 ? 6 : 4,
    refinement: 1,
  };
}

function makePiece(
  id: string,
  slot: AccountArtifact['slot'],
  setId: string,
  mainStat: StatKey,
  substats: { stat: StatKey; value: number }[] = [],
  overrides: { rarity?: 4 | 5; level?: number; setIdentityPending?: boolean; legacyOnly?: boolean } = {},
): AccountArtifact {
  const rarity = overrides.rarity ?? 5;
  const level = overrides.level ?? (rarity === 5 ? 20 : 16);
  return {
    id,
    name: `${setId} ${slot}`,
    slot,
    attack: 0,
    ...(overrides.legacyOnly ? {} : { real: { id, slot, setId, rarity, level, mainStat, substats } }),
    ...(overrides.setIdentityPending ? { mona: { mainValue: 0, omit: false, setIdentityPending: true } } : {}),
  };
}

function enableBuffs(document: DamageCalculatorDocument, effectIds: readonly string[]): DamageCalculatorDocument {
  const recordId = document.recordId!;
  const prepared = prepareCalculatorEvaluationProject(document.project, document.actorId, recordId);
  const record = prepared.timeline.find(entry => entry.id === recordId)!;
  const damage = structuredClone(record.damage!);
  const choices = calculatorBuffChoices(prepared, record.actor, damage, record.timeMs, recordId);
  const changes = new Map<string, boolean>();
  for (const id of effectIds) {
    const match = choices.find(choice => choice.effect.id === id)!;
    enableCalculatorBuff(match, damage, {}, record.actor);
    changes.set(match.id, true);
  }
  const selected = resolveBuffSelection(choices, damage, {}, record.actor, changes);
  const applied = applyCalculatorBuffs(prepared, damage, choices, selected, record.timeMs, recordId);
  applied.project.timeline.find(entry => entry.id === recordId)!.damage = { ...damage, effectApplications: applied.applications };
  return { ...document, project: applied.project };
}

beforeAll(async () => {
  [artifactMain, buildSources, reactionRules, gladSet, shimeSet, emblemSet, noblesseSet, crimsonSet, vvSet] = await Promise.all([
    getArtifactMain(),
    getBuildSources(),
    getReactionCalculationBundle(),
    getArtifactSet('gladiatorsfinale'),
    getArtifactSet('shimenawasreminiscence'),
    getArtifactSet('emblemofseveredfate'),
    getArtifactSet('noblesseoblige'),
    getArtifactSet('crimsonwitchofflames'),
    getArtifactSet('viridescentvenerer'),
  ]);
});

describe('damage visualization analysis orchestration', () => {
  it('computes marginals, attributions, multiplierDiff, and crit balance on a team build', async () => {
    const [baseJean, candJean, bennett, xiangling, lisa] = await Promise.all([
      makeBuild('jean', 'favoniussword', {
        sets: [gladSet],
        artifacts: [
          { ...makePiece('bf', 'flower', gladSet.id, 'hp', [{ stat: 'critRate', value: 0.066 }]).real!, inventory: null, sourceRefs: [] },
          { ...makePiece('bp', 'plume', gladSet.id, 'attack', [{ stat: 'critDamage', value: 0.14 }]).real!, inventory: null, sourceRefs: [] },
        ],
      }),
      makeBuild('jean', 'primordialjadecutter', {
        sets: [gladSet],
        artifacts: [
          { ...makePiece('cf', 'flower', gladSet.id, 'hp', [{ stat: 'critRate', value: 0.099 }, { stat: 'critDamage', value: 0.21 }, { stat: 'hpPercent', value: 0.099 }]).real!, inventory: null, sourceRefs: [] },
          { ...makePiece('cp', 'plume', gladSet.id, 'attack', [{ stat: 'attackPercent', value: 0.149 }, { stat: 'critRate', value: 0.066 }]).real!, inventory: null, sourceRefs: [] },
          { ...makePiece('cs', 'sands', gladSet.id, 'attackPercent', [{ stat: 'critDamage', value: 0.14 }]).real!, inventory: null, sourceRefs: [] },
          { ...makePiece('cc', 'circlet', gladSet.id, 'critDamage', [{ stat: 'critRate', value: 0.066 }]).real!, inventory: null, sourceRefs: [] },
        ],
      }),
      makeBuild('bennett', 'favoniussword', {
        constellation: 1,
        sets: [noblesseSet],
        artifacts: ['flower', 'plume', 'sands', 'circlet'].map(slot => ({
          ...makePiece(`bn-${slot}`, slot as AccountArtifact['slot'], noblesseSet.id, slot === 'flower' ? 'hp' : slot === 'plume' ? 'attack' : slot === 'sands' ? 'energyRecharge' : 'healingBonus').real!,
          inventory: null,
          sourceRefs: [],
        })),
      }),
      makeBuild('xiangling', 'beginnersprotector'),
      makeBuild('lisa', 'apprenticesnotes'),
    ]);

    const doc = createDamageCalculation(baseJean, { hit: characterHitRef(baseJean.character, 'jean.normal.param1'), crit: 'expected', reaction: 'none' }, createDefaultEnemy());
    addActorFromBuild(doc.project, bennett);
    addActorFromBuild(doc.project, xiangling);
    addActorFromBuild(doc.project, lisa);
    const buffed = enableBuffs(doc, ['bennett.inspiration', 'noblesseoblige.burst-team-attack.team-attack']);
    buffed.baseline = projectSchema.parse(buffed.project);
    buffed.project.candidate.actors[0].build = candJean;

    const result = runVisualizationAnalysis(buffed, { tier: 'average', critMode: 'expected', rollSteps: buildRollSteps('average') });
    const prepared = prepareCalculatorEvaluationProject(buffed.project, buffed.actorId, buffed.recordId!);
    const directExp = evaluateTimeline(calculatorCritProject(prepared, buffed.recordId!, 'expected')).points.find(p => p.id === buffed.recordId)!.real!;
    expect(result.marginal!.baseDamage).toBeCloseTo(directExp.value!, 8);
    expect(result.attributions!.entries.length).toBeGreaterThanOrEqual(5);
    expect(new Set(result.attributions!.entries.map(e => e.id)).size).toBe(result.attributions!.entries.length);
    const bucketProd = result.multiplierDiff!.buckets.reduce((p, b) => p * (1 + b.ratioChange), 1);
    expect(bucketProd).toBeCloseTo(1 + result.multiplierDiff!.totalRatioChange, 8);
    expect(result.critBalance!.expectedDamage).toBeCloseTo(directExp.value!, 8);

    // Transformative standalone reaction + missing recordId error.
    const kuki = await makeBuild('kukishinobu', 'ironsting');
    const rxDoc = createDamageCalculation(kuki, { hit: characterHitRef(kuki.character, 'kukishinobu.skill.param1'), crit: 'expected', reaction: 'none' }, createDefaultEnemy());
    rxDoc.recordId = addSingleContributorReaction(rxDoc.project, rxDoc.actorId, 'hyperbloom', 'dendro', 0, reactionRules, rxDoc.recordId);
    const rxRes = runVisualizationAnalysis(rxDoc, { tier: 'average', critMode: 'expected' });
    expect(rxRes.marginal!.entries.map(e => e.stat)).toEqual(['elementalMastery']);
    expect(() => runVisualizationAnalysis({ ...rxDoc, recordId: undefined }, { tier: 'average', critMode: 'expected' })).toThrow('伤害记录');

    // Dynamic timeline multi-hit target groups duplicate buff windows and avoids resurrecting cleared selections.
    const kazuha = await makeBuild('kaedeharakazuha', 'ironsting', { sets: [vvSet] });
    const tl = createEmptyProject();
    tl.enemy = createDefaultEnemy();
    const bId = addActorFromBuild(tl, bennett);
    const kId = addActorFromBuild(tl, kazuha);
    tl.buffs = [
      { id: 'kz-1', actorId: kId, buff: { namespace: 'builtin', id: 'kaedeharakazuha.a1.poetics-pyro' }, startMs: 0, endMs: 8000 },
      { id: 'kz-2', actorId: kId, buff: { namespace: 'builtin', id: 'kaedeharakazuha.a1.poetics-pyro' }, startMs: 9000, endMs: 15000 },
    ];
    const h1 = addSkillHit(tl, bId, 'bennett.skill', 0, 1000, { crit: 'critical', reaction: 'none' });
    const h2 = addSkillHit(tl, bId, 'bennett.skill', 0, 10000, { crit: 'noncritical', reaction: 'none' });
    const multi = runVisualizationAnalysis({ source: 'timeline', project: tl, recordIds: [h1, h2] }, { tier: 'average', critMode: 'critical', maxSteps: 3 });
    expect(multi.recordCount).toBe(2);
    expect(multi.marginalsByActor?.some(m => m.actorId === kId)).toBe(true);
    expect(resolveTimelineScopeRecordIds(tl, [], [h2], null).selection).toEqual([h2]);
    expect(resolveTimelineScopeRecordIds(tl, [], [], null).selection).toEqual([]);
  });

  it('manages analysis worker lifecycle cleanly across reactive inputs and superseding runs', async () => {
    expect(buildRollSteps('average').critRate).toBeCloseTo(STANDARD_FIVE_STAR_ROLL_STEPS.average.critRate, 6);
    const jean = await makeBuild('jean', 'primordialjadecutter');
    const rawDoc = createDamageCalculation(jean, { hit: characterHitRef(jean.character, 'jean.skill.param1'), crit: 'expected', reaction: 'none' }, createDefaultEnemy());
    const workers: { terminated: boolean; onmessage: ((e: MessageEvent<AnalysisWorkerResponse>) => void) | null; req?: AnalysisWorkerRequest }[] = [];
    const scope = effectScope();
    const state = scope.run(() => useDamageAnalysis({
      createWorker: () => {
        const w = {
          terminated: false,
          onmessage: null as ((e: MessageEvent<AnalysisWorkerResponse>) => void) | null,
          onmessageerror: null,
          onerror: null,
          req: undefined as AnalysisWorkerRequest | undefined,
          postMessage(request: AnalysisWorkerRequest) {
            this.req = structuredClone(request);
          },
          terminate() {
            this.terminated = true;
          },
        };
        workers.push(w);
        return w as unknown as Worker;
      },
    }))!;

    const p1 = state.analyze(reactive(rawDoc), { tier: 'average', critMode: 'expected' });
    const p2 = state.analyze(reactive(rawDoc), { tier: 'max', critMode: 'critical' });
    expect(workers[0].terminated).toBe(true);
    expect(await p1).toBeNull();
    const req = workers[1].req!;
    if (req.kind === 'visualize') {
      workers[1].onmessage?.({ data: { taskId: req.taskId, kind: 'visualize', result: runVisualizationAnalysis(rawDoc, req.options) } } as MessageEvent<AnalysisWorkerResponse>);
    }
    expect(await p2).not.toBeNull();
    scope.stop();
    expect(workers[1].terminated).toBe(true);
  });
});

describe('artifact optimization and draft writeback', () => {
  it('filters candidate pools, enforces expected mode, supports set22 constraints, and handles abort/infeasible', async () => {
    const inventory: AccountArtifact[] = [
      makePiece('ok-f', 'flower', gladSet.id, 'hp', [{ stat: 'critRate', value: 0.066 }]),
      makePiece('ok-p', 'plume', gladSet.id, 'attack', [{ stat: 'critDamage', value: 0.14 }]),
      makePiece('ok-s', 'sands', gladSet.id, 'attackPercent', [{ stat: 'critRate', value: 0.099 }]),
      makePiece('bad-s', 'sands', gladSet.id, 'defensePercent'),
      makePiece('ok-g', 'goblet', gladSet.id, 'anemoBonus'),
      makePiece('ok-c', 'circlet', noblesseSet.id, 'critRate'),
      makePiece('pending', 'flower', gladSet.id, 'hp', [], { setIdentityPending: true }),
      makePiece('legacy', 'plume', gladSet.id, 'attack', [], { legacyOnly: true }),
      makePiece('low', 'sands', gladSet.id, 'attackPercent', [], { level: 16 }),
      makePiece('four', 'circlet', gladSet.id, 'critDamage', [], { rarity: 4, level: 16 }),
      makePiece('other', 'goblet', gladSet.id, 'anemoBonus'),
    ];
    const filtered = filterOptimizationCandidates({
      inventory,
      artifactMain,
      equippedByOthersIds: ['other'],
      favoriteIds: ['ok-f', 'ok-p', 'ok-s', 'ok-g', 'ok-c'],
      filter: { minLevel: 20, fiveStarOnly: true, excludeEquippedByOthers: true, favoritesOnly: true, mainStats: { sands: ['attackPercent'], goblet: ['anemoBonus'], circlet: ['critRate', 'critDamage'] } },
    });
    expect(filtered.map(item => item.item.id)).toEqual(['ok-f', 'ok-p', 'ok-s', 'ok-g', 'ok-c']);

    const jean = await makeBuild('jean', 'favoniussword');
    const doc = createDamageCalculation(jean, { hit: characterHitRef(jean.character, 'jean.normal.param1'), crit: 'critical', reaction: 'none' }, createDefaultEnemy());
    const pool = [
      makePiece('g-f', 'flower', gladSet.id, 'hp', [{ stat: 'critDamage', value: 0.14 }, { stat: 'attackPercent', value: 0.099 }]),
      makePiece('g-p', 'plume', gladSet.id, 'attack', [{ stat: 'critDamage', value: 0.14 }, { stat: 'attackPercent', value: 0.099 }]),
      makePiece('g-s', 'sands', gladSet.id, 'attackPercent', [{ stat: 'critDamage', value: 0.14 }]),
      makePiece('g-g', 'goblet', gladSet.id, 'physicalBonus', [{ stat: 'attackPercent', value: 0.099 }]),
      makePiece('c-cr', 'circlet', shimeSet.id, 'critRate', [{ stat: 'attackPercent', value: 0.099 }, { stat: 'critDamage', value: 0.14 }]),
      makePiece('c-cd', 'circlet', shimeSet.id, 'critDamage', [{ stat: 'attackPercent', value: 0.099 }]),
    ];
    const res = runArtifactOptimization({
      document: doc,
      inventory: pool,
      candidateSets: [gladSet, shimeSet],
      options: { setConstraint: { mode: 'set4', setId: gladSet.id }, searchMode: 'exact-bnb', topK: 5 },
    });
    const prepared = prepareCalculatorEvaluationProject(doc.project, doc.actorId, doc.recordId!);
    const expectedBase = evaluateTimeline(calculatorCritProject(prepared, doc.recordId!, 'expected')).points[0].value!;
    expect(res.status).toBe('completed');
    expect(res.baselineDamage).toBeCloseTo(expectedBase, 8);
    expect(res.candidates[0].pieces.some(p => p.id === 'c-cr')).toBe(true);
    expect(res.candidates[0].multiplierDiff!.candidateDamage).toBeCloseTo(res.candidates[0].expectedDamage, 8);

    // set22 + statConstraints + infeasible/unsupported/aborted.
    const erPool = [
      makePiece('f1', 'flower', gladSet.id, 'hp', [{ stat: 'energyRecharge', value: 0.11 }]),
      makePiece('p1', 'plume', gladSet.id, 'attack', [{ stat: 'critRate', value: 0.066 }]),
      makePiece('s1', 'sands', emblemSet.id, 'energyRecharge', [{ stat: 'critRate', value: 0.066 }]),
      makePiece('g1', 'goblet', emblemSet.id, 'anemoBonus', [{ stat: 'energyRecharge', value: 0.11 }]),
      makePiece('c1', 'circlet', shimeSet.id, 'critRate', [{ stat: 'critDamage', value: 0.21 }]),
    ];
    const set22 = runArtifactOptimization({
      document: doc,
      inventory: erPool,
      candidateSets: [gladSet, emblemSet, shimeSet],
      options: { setConstraint: { mode: 'set22', pairs: [[gladSet.id, emblemSet.id]] }, statConstraints: { minEnergyRecharge: 1.55 }, searchMode: 'exact-bnb', topK: 3 },
    });
    expect(set22.status).toBe('completed');
    expect(set22.candidates[0].panel.energyRecharge).toBeGreaterThanOrEqual(1.55 - 1e-9);
    expect(runArtifactOptimization({ document: { ...doc, recordId: undefined }, inventory: [], candidateSets: [gladSet], options: { setConstraint: { mode: 'set4', setId: gladSet.id } } }).status).toBe('unsupported');
    expect(runArtifactOptimization({ document: doc, inventory: [], candidateSets: [gladSet], options: { setConstraint: { mode: 'set4', setId: gladSet.id } } }).status).toBe('infeasible');
    expect(runArtifactOptimization({ document: doc, inventory: pool, candidateSets: [gladSet], options: { setConstraint: { mode: 'set4', setId: gladSet.id } } }, { shouldAbort: () => true }).status).toBe('aborted');
  });

  it('optimizes timeline teams, syncs 4pc buffs on writeback, preserves jointCrit, and runs composable worker cleanly', async () => {
    const [bennett, jean] = await Promise.all([
      makeBuild('bennett', 'aquilafavonia', {
        sets: [noblesseSet],
        artifacts: (['flower', 'plume', 'sands', 'goblet', 'circlet'] as const).map(slot => ({
          ...makePiece(`nb-init-${slot}`, slot, noblesseSet.id, slot === 'flower' ? 'hp' : slot === 'plume' ? 'attack' : slot === 'sands' ? 'attackPercent' : slot === 'goblet' ? 'pyroBonus' : 'critRate').real!,
          inventory: null,
          sourceRefs: [],
        })),
      }),
      makeBuild('jean', 'primordialjadecutter'),
    ]);
    const project = createEmptyProject();
    project.enemy = createDefaultEnemy();
    project.buffs = [];
    const benId = addActorFromBuild(project, bennett);
    const jeanId = addActorFromBuild(project, jean);
    const burstId = addSkillAction(project, benId, 'bennett.burst', 0);
    const benHit = addSkillHit(project, benId, 'bennett.skill', 0, 1000, { crit: 'expected', reaction: 'none' });
    const jeanHit = addSkillHit(project, jeanId, 'jean.skill', 0, 1500, { crit: 'expected', reaction: 'none' });
    spawnBuffsForRecords(project, [burstId]);
    expect(project.buffs.some(b => b.buff.id.includes('noblesse'))).toBe(true);

    const swapPool = [
      makePiece('cw-fl', 'flower', crimsonSet.id, 'hp', [{ stat: 'critRate', value: 0.08 }]),
      makePiece('cw-pl', 'plume', crimsonSet.id, 'attack', [{ stat: 'critDamage', value: 0.14 }]),
      makePiece('cw-sa', 'sands', crimsonSet.id, 'attackPercent', [{ stat: 'critRate', value: 0.08 }]),
      makePiece('cw-go', 'goblet', crimsonSet.id, 'pyroBonus', [{ stat: 'critDamage', value: 0.14 }]),
      makePiece('nb-ci', 'circlet', noblesseSet.id, 'critRate', [{ stat: 'critDamage', value: 0.14 }]),
    ];
    const opt = runArtifactOptimization({
      target: { source: 'timeline', project, recordIds: [benHit, jeanHit] },
      actorId: benId,
      inventory: swapPool,
      candidateSets: [noblesseSet, crimsonSet],
      options: { setConstraint: { mode: 'set4', setId: crimsonSet.id }, topK: 3 },
    });
    expect(opt.status).toBe('completed');
    const draft: Project = structuredClone(project);
    applyTimelineCandidateBuildsToDraft(draft, new Map([[benId, { ...bennett, sets: [crimsonSet, noblesseSet], artifacts: opt.candidates[0].pieces.map(p => ({ ...p.real!, inventory: null, sourceRefs: [] })) }]]));
    expect(draft.buffs!.some(b => b.buff.id.includes('noblesse'))).toBe(false);
    const canonical = evaluateTimeline(draft).points.filter(p => p.id === benHit || p.id === jeanHit).reduce((s, p) => s + (p.value ?? 0), 0);
    expect(opt.candidates[0].expectedDamage).toBeCloseTo(canonical, 6);

    // Equipped-by-others scoping and jointCrit preservation.
    expect(collectEquippedOutsideTeamIds([{ id: 'b', build: bennett, equipment: { flower: 'ab' } }, { id: 'j', build: jean, equipment: { flower: 'aj' } }], project, [jeanId]).sort())
      .toContain('ab');
    const jointCrit = [
      { id: 'both', probability: 0.25, critical: { [benId]: true, [jeanId]: true } },
      { id: 'none', probability: 0.75, critical: { [benId]: false, [jeanId]: false } },
    ];
    project.timeline.push({
      id: 'jr',
      actor: benId,
      kind: 'damage',
      timeMs: 1200,
      order: 9,
      reactionEvent: {
        family: 'lunar-charged',
        element: 'electro',
        contributors: [
          { actorId: benId, qualified: true, crit: 'expected' },
          { actorId: jeanId, qualified: true, crit: 'expected' },
        ],
        jointCrit,
      },
    });
    expect(forceExpectedCritProject(project, ['jr']).timeline.find(r => r.id === 'jr')?.reactionEvent?.jointCrit).toEqual(jointCrit);

    // Composable worker deduplicates set loading and cleans up on dispose.
    const loadedSets: string[] = [];
    const workers: { terminated: boolean; onmessage: ((e: MessageEvent<AnalysisWorkerResponse>) => void) | null }[] = [];
    const scope = effectScope();
    const composable = scope.run(() => useArtifactOptimizer({
      loadArtifactSet: async id => {
        loadedSets.push(id);
        return getArtifactSet(id);
      },
      createWorker: () => {
        const w = {
          terminated: false,
          onmessage: null as ((e: MessageEvent<AnalysisWorkerResponse>) => void) | null,
          onmessageerror: null,
          onerror: null,
          postMessage(req: AnalysisWorkerRequest) {
            if (req.kind !== 'optimize') return;
            queueMicrotask(() => {
              const result = runArtifactOptimization({
                document: req.document,
                inventory: req.inventory,
                candidateSets: req.candidateSets,
                options: req.options,
              });
              this.onmessage?.({
                data: { taskId: req.taskId, kind: 'optimize-result', result },
              } as MessageEvent<AnalysisWorkerResponse>);
            });
          },
          terminate() {
            this.terminated = true;
          },
        };
        workers.push(w);
        return w as unknown as Worker;
      },
    }))!;
    const doc = createDamageCalculation(jean, { hit: characterHitRef(jean.character, 'jean.skill.param1'), crit: 'expected', reaction: 'none' }, createDefaultEnemy());
    const runResult = await composable.optimize({ document: reactive(doc), inventory: reactive(swapPool), options: { setConstraint: { mode: 'set4', setId: crimsonSet.id }, topK: 2 } });
    expect(runResult?.status).toBe('completed');
    expect(loadedSets).toContain(crimsonSet.id);
    scope.stop();
    expect(workers[0].terminated).toBe(true);
  });
});
