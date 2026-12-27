import { beforeAll, describe, expect, it } from 'vitest';
import { effectScope, reactive } from 'vue';
import {
  calculatorCritProject,
  createDefaultEnemy,
  enableCalculatorBuff,
  evaluateTimeline,
  prepareCalculatorEvaluationProject,
  presetEnhanceStrategy,
  reconcileCalculatorHitState,
  resolveBuffSelection,
} from '@leyline/engine';
import {
  DATA_VERSION,
  getArtifactMain,
  getArtifactSet,
  getBuildSources,
  getCharacter,
  getFiveStarSubstatTiers,
  getReactionCalculationBundle,
  getWeapon,
} from '@leyline/game-data';
import {
  DEFAULT_COMBAT_BASELINE,
  characterHitRef,
  putHitFact,
  type AccountArtifact,
  type ArtifactRollTiers,
  type ArtifactSetDefinition,
  type Build,
  type CalculationBundle,
  type StatKey,
} from '@leyline/schema';
import { useArtifactProjection } from '../../src/web/src/features/projection/use-artifact-projection';
import {
  collectTeamReverseBuffCards,
  estimateReverseSearchSpace,
  runReverseDamageSearch,
} from '../../src/web/src/features/reverse/reverse-damage';
import type { AnalysisWorkerRequest, AnalysisWorkerResponse } from '../../src/web/src/workers/analysis.worker';
import {
  applyCalculatorBuffs,
  calculatorBuffChoices,
  createDamageCalculation,
  emptyDamageRequest,
} from '../../src/web/src/entities/combat';
import { runProjectionTask, toProjectionArtifactInput } from '../../src/web/src/features/projection/runner';
import {
  addActorFromBuild,
  addSkillHit,
  createEmptyProject,
} from '../../src/web/src/entities/combat/project/mutations';

let artifactMain: Awaited<ReturnType<typeof getArtifactMain>>;
let buildSources: Awaited<ReturnType<typeof getBuildSources>>;
let substatTiers: ReturnType<typeof getFiveStarSubstatTiers>;
let reactionRules: CalculationBundle;
let gladSet: ArtifactSetDefinition;
let shimeSet: ArtifactSetDefinition;
let emblemSet: ArtifactSetDefinition;
let noblesseSet: ArtifactSetDefinition;

async function makeBuild(
  characterId: string,
  weaponId: string,
  options: { setIds?: string[]; artifacts?: Build['artifacts']; constellation?: number; refinement?: number } = {},
): Promise<Build> {
  const [character, weapon, sets] = await Promise.all([
    getCharacter(characterId),
    getWeapon(weaponId),
    Promise.all((options.setIds ?? []).map(id => getArtifactSet(id))),
  ]);
  return {
    kind: 'calculation-build',
    ...buildSources,
    dataVersion: DATA_VERSION,
    character,
    weapon,
    sets,
    artifacts: options.artifacts ?? [],
    artifactMain,
    level: 90,
    ascension: 6,
    constellation: options.constellation ?? 0,
    talents: { normal: 9, skill: 9, burst: 9 },
    weaponLevel: weapon.rarity >= 3 ? 90 : 70,
    weaponAscension: weapon.rarity >= 3 ? 6 : 4,
    refinement: options.refinement ?? 1,
  };
}

function makeAccountPiece(
  id: string,
  slot: AccountArtifact['slot'],
  setId: string,
  mainStat: StatKey,
  substats: { stat: StatKey; value: number; rolls?: number; tiers?: ArtifactRollTiers }[] = [],
  level = 20,
): AccountArtifact {
  return { id, name: `${setId} ${slot}`, slot, attack: 0, real: { id, slot, setId, rarity: 5, level, mainStat, substats } };
}

function makeEquipped(setId: string, prefix: string): AccountArtifact[] {
  return [
    makeAccountPiece(`${prefix}-f`, 'flower', setId, 'hp', [
      { stat: 'critRate', value: 0.039, rolls: 1 }, { stat: 'critDamage', value: 0.14, rolls: 2 },
      { stat: 'attackPercent', value: 0.099, rolls: 2 }, { stat: 'hpPercent', value: 0.146, rolls: 3 },
    ]),
    makeAccountPiece(`${prefix}-p`, 'plume', setId, 'attack', [
      { stat: 'critRate', value: 0.066, rolls: 2 }, { stat: 'critDamage', value: 0.078, rolls: 1 },
      { stat: 'defense', value: 58, rolls: 3 }, { stat: 'hp', value: 478, rolls: 2 },
    ]),
    makeAccountPiece(`${prefix}-s`, 'sands', setId, 'attackPercent', [
      { stat: 'critRate', value: 0.039, rolls: 1 }, { stat: 'critDamage', value: 0.14, rolls: 2 },
      { stat: 'defensePercent', value: 0.197, rolls: 3 }, { stat: 'hp', value: 538, rolls: 2 },
    ]),
    makeAccountPiece(`${prefix}-g`, 'goblet', setId, 'anemoBonus', [
      { stat: 'critRate', value: 0.066, rolls: 2 }, { stat: 'critDamage', value: 0.078, rolls: 1 },
      { stat: 'hpPercent', value: 0.152, rolls: 3 }, { stat: 'defense', value: 42, rolls: 2 },
    ]),
    makeAccountPiece(`${prefix}-c`, 'circlet', setId, 'critRate', [
      { stat: 'critDamage', value: 0.14, rolls: 2 }, { stat: 'attackPercent', value: 0.058, rolls: 1 },
      { stat: 'defensePercent', value: 0.197, rolls: 3 }, { stat: 'hp', value: 478, rolls: 2 },
    ]),
  ];
}

beforeAll(async () => {
  [artifactMain, buildSources, reactionRules, gladSet, shimeSet, emblemSet, noblesseSet] = await Promise.all([
    getArtifactMain(),
    getBuildSources(),
    getReactionCalculationBundle(),
    getArtifactSet('gladiatorsfinale'),
    getArtifactSet('shimenawasreminiscence'),
    getArtifactSet('emblemofseveredfate'),
    getArtifactSet('noblesseoblige'),
  ]);
  substatTiers = getFiveStarSubstatTiers();
});

describe('artifact projection runner and composable', () => {
  it('reconstructs base-roll posteriors and runs dust, elixir, upgrade, evolution, roi, and generate tasks', async () => {
    const threeLine = makeAccountPiece('p3', 'flower', gladSet.id, 'hp', [
      { stat: 'critRate', value: 0.039, rolls: 1 },
      { stat: 'critDamage', value: substatTiers.critDamage[1] + substatTiers.critDamage[2], rolls: 2, tiers: [0, 1, 1, 0] },
      { stat: 'hpPercent', value: 0.146, rolls: 3 },
      { stat: 'defense', value: 39, rolls: 2 },
    ]);
    const input3 = toProjectionArtifactInput(threeLine, artifactMain, substatTiers)!;
    expect(input3.initialFourLineProbability).toBe(0);
    expect(input3.substats[0].baseRollDistribution).toEqual([{ value: 0.039, probability: 1 }]);

    const ambiguous = makeAccountPiece('pa', 'flower', gladSet.id, 'hp', [
      { stat: 'critRate', value: 0.039 },
      { stat: 'critDamage', value: 0.14 },
      { stat: 'attackPercent', value: 0.099 },
      { stat: 'hp', value: 866 },
    ]);
    const inputA = toProjectionArtifactInput(ambiguous, artifactMain, substatTiers)!;
    expect(inputA.initialFourLineProbability).toBeGreaterThan(0);
    expect(inputA.initialFourLineProbability).toBeLessThan(1);

    const equipped = makeEquipped(gladSet.id, 'eq');
    const jean = await makeBuild('jean', 'favoniussword', { setIds: [gladSet.id], artifacts: equipped.map(i => ({ ...i.real!, inventory: null, sourceRefs: [] })) });
    const doc = createDamageCalculation(jean, { hit: characterHitRef(jean.character, 'jean.skill.param1'), crit: 'expected', reaction: 'none' }, createDefaultEnemy());

    const dustSingle = runProjectionTask({ subkind: 'dust-single', document: doc, candidateSets: [gladSet], targetArtifact: equipped[1], guaranteeTier: 2 });
    expect(dustSingle.subkind === 'dust-single' && dustSingle.data.bestOption.expectedGain >= 0).toBe(true);

    const dustRank = runProjectionTask({ subkind: 'dust-rank', document: doc, candidateSets: [gladSet], inventory: equipped, guaranteeTier: 2, topN: 5 });
    expect(dustRank.subkind === 'dust-rank' && dustRank.data.entries.length > 0).toBe(true);

    const elixir = runProjectionTask({ subkind: 'elixir', document: doc, candidateSets: [gladSet], targetSetId: gladSet.id, slots: ['flower', 'sands'], samples: 60, seed: 11 });
    expect(elixir.subkind === 'elixir' && elixir.data.entries.length > 0).toBe(true);

    const upgrade = runProjectionTask({
      subkind: 'upgrade',
      document: doc,
      candidateSets: [gladSet],
      candidateArtifact: makeAccountPiece('up-8', 'plume', gladSet.id, 'attack', [
        { stat: 'critRate', value: 0.078 }, { stat: 'critDamage', value: 0.155 },
        { stat: 'attackPercent', value: 0.058 }, { stat: 'energyRecharge', value: 0.065 },
      ], 8),
      samples: 80,
      seed: 12,
    });
    expect(upgrade.subkind === 'upgrade' && upgrade.data.checkpoints.map(c => c.targetLevel).join(',') === '12,16,20').toBe(true);

    const evo = runProjectionTask({
      subkind: 'evolution',
      document: doc,
      candidateSets: [gladSet, shimeSet],
      startMode: 'current-build',
      inventory: [],
      setConstraint: { mode: 'set4', setId: gladSet.id },
      channel: { id: 'ch', label: '角斗士', domainSetId: gladSet.id, companionSetId: shimeSet.id, strategy: presetEnhanceStrategy('standard') },
      maxRuns: 15,
      resinPerDay: 180,
      trials: 20,
      seed: 13,
    });
    expect(evo.subkind === 'evolution' && evo.data.solverUsed === 'analytic').toBe(true);

    const gen = runProjectionTask({
      subkind: 'generate',
      document: doc,
      candidateSets: [gladSet, shimeSet],
      mode: 'budget-optimal',
      setConstraint: { mode: 'set4', setId: gladSet.id },
      totalEffectiveRolls: 24,
      rollTierPolicy: 'average',
      seed: 14,
    });
    expect(gen.subkind === 'generate' && gen.data.pieces.length === 5).toBe(true);
  });

  it('runs team projection tasks and routes worker results cleanly in useArtifactProjection', async () => {
    const jeanEq = makeEquipped(gladSet.id, 'tj');
    const benEq = makeEquipped(noblesseSet.id, 'tb');
    const [jean, bennett] = await Promise.all([
      makeBuild('jean', 'favoniussword', { setIds: [gladSet.id], artifacts: jeanEq.map(i => ({ ...i.real!, inventory: null, sourceRefs: [] })) }),
      makeBuild('bennett', 'aquilafavonia', { setIds: [noblesseSet.id], artifacts: benEq.map(i => ({ ...i.real!, inventory: null, sourceRefs: [] })) }),
    ]);
    const project = createEmptyProject();
    project.enemy = createDefaultEnemy();
    const jId = addActorFromBuild(project, jean);
    const bId = addActorFromBuild(project, bennett);
    const jHit = addSkillHit(project, jId, 'jean.skill', 0, 1000, { crit: 'critical', reaction: 'none' });
    const bHit = addSkillHit(project, bId, 'bennett.skill', 0, 1000, { crit: 'critical', reaction: 'none' });
    const target = { source: 'timeline' as const, project, recordIds: [jHit, bHit] };
    const actors = [
      { actorId: jId, actorName: '琴', setConstraint: { mode: 'set4' as const, setId: gladSet.id } },
      { actorId: bId, actorName: '班尼特', setConstraint: { mode: 'set4' as const, setId: noblesseSet.id } },
    ];

    const teamEvo = runProjectionTask({
      subkind: 'team-evolution',
      target,
      candidateSets: [gladSet, shimeSet, noblesseSet],
      actors,
      startMode: 'current-build',
      inventory: [],
      channel: { id: 'tc', label: '组合', domainSetId: gladSet.id, companionSetId: shimeSet.id, strongboxSetId: noblesseSet.id, strategy: presetEnhanceStrategy('standard') },
      maxRuns: 10,
      resinPerDay: 180,
      trials: 12,
      seed: 21,
    });
    expect(teamEvo.subkind === 'team-evolution' && teamEvo.data.actorBreakdowns.length === 2).toBe(true);

    const teamRoi = runProjectionTask({
      subkind: 'team-roi',
      target,
      candidateSets: [gladSet, shimeSet, noblesseSet],
      actors,
      startMode: 'current-build',
      inventory: [],
      runs: 10,
      resinPerDay: 180,
      channels: [
        { id: 'c1', label: '角斗士', domainSetId: gladSet.id, strongboxSetId: noblesseSet.id, strategy: presetEnhanceStrategy('standard') },
        { id: 'c2', label: '追忆', domainSetId: shimeSet.id, strategy: presetEnhanceStrategy('standard') },
      ],
      trials: 12,
      seed: 22,
    });
    expect(teamRoi.subkind === 'team-roi' && teamRoi.data.entries.length === 2).toBe(true);

    const teamDust = runProjectionTask({ subkind: 'team-dust-rank', target, candidateSets: [gladSet, noblesseSet], actors, inventory: [], guaranteeTier: 2, topN: 4 });
    expect(teamDust.subkind === 'team-dust-rank' && teamDust.data.entries.length > 0).toBe(true);

    // Composable auto-loads sets, routes per-subkind result, clears, and terminates worker on dispose.
    const workers: { terminated: boolean; onmessage: ((e: MessageEvent<AnalysisWorkerResponse>) => void) | null }[] = [];
    const scope = effectScope();
    const proj = scope.run(() => useArtifactProjection({
      loadArtifactSet: async id => getArtifactSet(id),
      createWorker: () => {
        const w = {
          terminated: false,
          onmessage: null as ((e: MessageEvent<AnalysisWorkerResponse>) => void) | null,
          onmessageerror: null,
          onerror: null,
          postMessage(req: AnalysisWorkerRequest) {
            if (req.kind !== 'projection') return;
            queueMicrotask(() => {
              const result = runProjectionTask(req.payload);
              this.onmessage?.({
                data: { taskId: req.taskId, kind: 'projection-result', result },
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
    const res = await proj.runProjection({
      subkind: 'team-elixir',
      target,
      actors: [{ actorId: jId, actorName: '琴', setConstraint: reactive({ mode: 'set4' as const, setId: emblemSet.id }) }],
      slots: ['flower'],
      topN: 2,
    });
    expect(res?.subkind).toBe('team-elixir');
    expect(proj.teamElixirResult.value).toEqual(res?.data);
    proj.clearResult('team-elixir');
    expect(proj.teamElixirResult.value).toBeNull();
    scope.stop();
    expect(workers[0].terminated).toBe(true);
  });
});

describe('reverse damage solver workflow', () => {
  it('infers Xiangling vaporize hit with Bennett buffs and narrows space with constraints', async () => {
    const [xiangling, bennett] = await Promise.all([
      makeBuild('xiangling', 'thecatch', {
        setIds: ['emblemofseveredfate'],
        constellation: 6,
        refinement: 5,
        artifacts: [
          {
            ...makeAccountPiece('xl-f', 'flower', emblemSet.id, 'hp', [
              { stat: 'critRate', value: 0.066 }, { stat: 'critDamage', value: 0.194 }, { stat: 'elementalMastery', value: 42 },
            ]).real!,
            inventory: null,
            sourceRefs: [],
          },
          { ...makeAccountPiece('xl-p', 'plume', emblemSet.id, 'attack', [{ stat: 'critDamage', value: 0.14 }, { stat: 'energyRecharge', value: 0.162 }]).real!, inventory: null, sourceRefs: [] },
          { ...makeAccountPiece('xl-s', 'sands', emblemSet.id, 'energyRecharge', [{ stat: 'critRate', value: 0.097 }, { stat: 'critDamage', value: 0.132 }]).real!, inventory: null, sourceRefs: [] },
          { ...makeAccountPiece('xl-g', 'goblet', emblemSet.id, 'pyroBonus', [{ stat: 'critDamage', value: 0.21 }, { stat: 'attackPercent', value: 0.099 }]).real!, inventory: null, sourceRefs: [] },
          { ...makeAccountPiece('xl-c', 'circlet', emblemSet.id, 'critRate', [{ stat: 'critDamage', value: 0.202 }, { stat: 'elementalMastery', value: 37 }]).real!, inventory: null, sourceRefs: [] },
        ],
      }),
      makeBuild('bennett', 'aquilafavonia', {
        setIds: ['noblesseoblige'],
        constellation: 5,
        artifacts: (['flower', 'plume', 'sands', 'goblet', 'circlet'] as const).map(slot => {
          const main = slot === 'flower' ? 'hp'
            : slot === 'plume' ? 'attack'
              : slot === 'sands' ? 'energyRecharge'
                : slot === 'goblet' ? 'hpPercent' : 'healingBonus';
          return { ...makeAccountPiece(`bn-${slot}`, slot, noblesseSet.id, main).real!, inventory: null, sourceRefs: [] };
        }),
      }),
    ]);

    const project = createEmptyProject();
    project.combatBaseline = { ...DEFAULT_COMBAT_BASELINE };
    project.enemy = createDefaultEnemy(100);
    project.reactionRules = reactionRules;
    const xlId = addActorFromBuild(project, xiangling);
    addActorFromBuild(project, bennett);

    const burst = xiangling.character.talents.find(t => t.category === 'burst')!;
    const pyronado = burst.hits.find(h => h.name.includes('旋火轮')) ?? burst.hits.at(-1)!;
    const ref = characterHitRef(xiangling.character, pyronado.id);
    const gt = structuredClone(project);
    const dmg = emptyDamageRequest();
    dmg.hit = ref;
    dmg.crit = 'critical';
    dmg.reaction = { type: 'vaporize', trigger: 'record-owner' };
    gt.timeline.push({ id: 'gt', actor: xlId, kind: 'damage', timeMs: 0, order: 0, damage: dmg });
    const rec = reconcileCalculatorHitState(gt, xlId, dmg, 0, 'gt');
    const choices = calculatorBuffChoices(rec.project, xlId, rec.damage, 0, 'gt');
    const changes = new Map<string, boolean>();
    for (const c of [choices.find(x => x.effect.id.includes('bennett.inspiration'))!, choices.find(x => x.effect.id.includes('noblesseoblige'))!]) {
      enableCalculatorBuff(c, rec.damage, {}, xlId);
      changes.set(c.id, true);
    }
    const applied = applyCalculatorBuffs(rec.project, rec.damage, choices, resolveBuffSelection(choices, rec.damage, {}, xlId, changes), 0, 'gt');
    rec.damage.effectApplications = applied.applications;
    applied.project.timeline[0].damage = rec.damage;
    const gtValue = evaluateTimeline(calculatorCritProject(prepareCalculatorEvaluationProject(applied.project, xlId, 'gt'), 'gt', 'critical')).points[0].value!;

    const search = runReverseDamageSearch({
      project,
      actorId: xlId,
      maxResults: 6,
      options: { targetDamage: Math.round(gtValue), critFilter: 'any', includeStandaloneReactions: false, buffConstraints: {}, enableBinarySearchStacks: true },
    });
    expect(search.status).toBe('completed');
    const best = search.matches[0];
    expect(best.hitChoice?.ref.hitId).toBe(pyronado.id);
    expect(best.reaction).toBe('vaporize');
    expect(best.crit).toBe('critical');
    expect(best.absDelta).toBeLessThanOrEqual(1);
    expect(evaluateTimeline(best.document.project).points[0].value).toBeCloseTo(best.predictedDamage, 4);

    const { cards } = collectTeamReverseBuffCards(project, xlId);
    const bnCard = cards.find(c => c.primary.source === '班尼特' && c.primary.category === 'character')!;
    const full = estimateReverseSearchSpace({
      project,
      actorId: xlId,
      options: {
        targetDamage: Math.round(gtValue),
        critFilter: 'any',
        includeStandaloneReactions: false,
        buffConstraints: {},
        enableBinarySearchStacks: true,
      },
    });
    const narrowed = estimateReverseSearchSpace({
      project,
      actorId: xlId,
      options: {
        targetDamage: Math.round(gtValue),
        critFilter: 'critical',
        includeStandaloneReactions: false,
        damageGroups: ['burst'],
        reactions: ['vaporize'],
        buffConstraints: { [bnCard.key]: { cardKey: bnCard.key, state: 'on' } },
        enableBinarySearchStacks: true,
      },
    });
    expect(narrowed.estimatedCombinations).toBeLessThan(full.estimatedCombinations);
  });

  it('binary-searches Furina fanfare points and keeps linked Odette C2 + Furnace buffs synchronized', async () => {
    const [furina, bennett] = await Promise.all([
      makeBuild('furina', 'splendoroftranquilwaters', { setIds: ['goldentroupe'] }),
      makeBuild('bennett', 'aquilafavonia'),
    ]);
    const fProj = createEmptyProject();
    fProj.combatBaseline = { ...DEFAULT_COMBAT_BASELINE };
    fProj.enemy = createDefaultEnemy(100);
    const fId = addActorFromBuild(fProj, furina);
    addActorFromBuild(fProj, bennett);
    const fHit = furina.character.talents.find(t => t.category === 'skill')!.hits[0];
    const fRef = characterHitRef(furina.character, fHit.id);
    const { cards } = collectTeamReverseBuffCards(fProj, fId, { kind: 'hit', hitRef: fRef, hitId: fHit.id });
    const fanfare = cards.find(c => c.primary.controls.fields.some(f => f.key === 'furina.fanfarePoints'))!;

    const gtF = structuredClone(fProj);
    const dmgF = emptyDamageRequest();
    dmgF.hit = fRef;
    dmgF.crit = 'critical';
    dmgF.reaction = 'none';
    gtF.timeline.push({ id: 'gt-f', actor: fId, kind: 'damage', timeMs: 0, order: 0, damage: dmgF });
    const recF = reconcileCalculatorHitState(gtF, fId, dmgF, 0, 'gt-f');
    const chF = calculatorBuffChoices(recF.project, fId, recF.damage, 0, 'gt-f');
    const fanCh = chF.find(c => c.id === fanfare.primary.id)!;
    enableCalculatorBuff(fanCh, recF.damage, {}, fId);
    putHitFact(recF.damage.facts ??= [], { kind: 'actor', id: fId }, 'furina.fanfarePoints', { kind: 'quantity', unit: 'scalar', value: 173 }, 'explicit');
    const appF = applyCalculatorBuffs(recF.project, recF.damage, chF, resolveBuffSelection(chF, recF.damage, {}, fId, new Map([[fanCh.id, true]])), 0, 'gt-f');
    recF.damage.effectApplications = appF.applications;
    appF.project.timeline[0].damage = recF.damage;
    const fVal = evaluateTimeline(calculatorCritProject(prepareCalculatorEvaluationProject(appF.project, fId, 'gt-f'), 'gt-f', 'critical')).points[0].value!;
    const constraints = Object.fromEntries(cards.filter(c => c.key !== fanfare.key && !(c.inherent && c.checked)).map(c => [c.key, { cardKey: c.key, state: 'off' as const }]));
    const fSearch = runReverseDamageSearch({
      project: fProj,
      actorId: fId,
      lockedHit: { kind: 'hit', hitRef: fRef, hitId: fHit.id },
      options: {
        targetDamage: Math.round(fVal),
        critFilter: 'critical',
        includeStandaloneReactions: false,
        reactions: ['none'],
        buffConstraints: constraints,
        enableBinarySearchStacks: true,
      },
    });
    expect(fSearch.matches[0].activeBuffs.some(b => b.cardKey === fanfare.key && b.stackSummary === '173点')).toBe(true);

    // Linked shared-fact synchronization on Odette C2 + 4pc Furnace.
    const [odette, vesna, fischl] = await Promise.all([
      makeBuild('odette', 'aquilafavonia', {
        setIds: ['heartofthefurnace'],
        constellation: 2,
        artifacts: (['flower', 'plume', 'sands', 'goblet', 'circlet'] as const).map(slot => ({
          ...makeAccountPiece(`od-${slot}`, slot, 'heartofthefurnace', slot === 'flower' ? 'hp' : slot === 'plume' ? 'attack' : slot === 'circlet' ? 'critDamage' : 'attackPercent').real!,
          inventory: null,
          sourceRefs: [],
        })),
      }),
      makeBuild('vesna', 'aquilafavonia', { setIds: ['noblesseoblige'] }),
      makeBuild('fischl', 'thestringless', { constellation: 6 }),
    ]);
    const oProj = createEmptyProject();
    oProj.combatBaseline = { ...DEFAULT_COMBAT_BASELINE };
    oProj.enemy = createDefaultEnemy(100);
    oProj.reactionRules = reactionRules;
    const oId = addActorFromBuild(oProj, odette);
    addActorFromBuild(oProj, vesna);
    addActorFromBuild(oProj, fischl);
    const oRef = characterHitRef(odette.character, 'odette.c1.finale-conduct');
    const gtO = structuredClone(oProj);
    const dmgO = emptyDamageRequest();
    dmgO.hit = oRef;
    dmgO.crit = 'critical';
    gtO.timeline.push({ id: 'gt-o', actor: oId, kind: 'damage', timeMs: 0, order: 0, damage: dmgO });
    const recO = reconcileCalculatorHitState(gtO, oId, dmgO, 0, 'gt-o');
    const chO = calculatorBuffChoices(recO.project, oId, recO.damage, 0, 'gt-o');
    const changesO = new Map<string, boolean>();
    for (const id of ['odette.a1.splendor-reaction-damage', 'odette.c2.splendor-attack', 'heartofthefurnace.stellar-attack', 'heartofthefurnace.stellar-conduct']) {
      const ch = chO.find(c => c.effect.id === id)!;
      enableCalculatorBuff(ch, recO.damage, {}, oId);
      changesO.set(ch.id, true);
    }
    putHitFact(recO.damage.facts ??= [], { kind: 'actor', id: oId }, 'odette.splendorStacks', { kind: 'quantity', unit: 'count', value: 5 }, 'explicit');
    const appO = applyCalculatorBuffs(recO.project, recO.damage, chO, resolveBuffSelection(chO, recO.damage, {}, oId, changesO), 0, 'gt-o');
    recO.damage.effectApplications = appO.applications;
    appO.project.timeline[0].damage = recO.damage;
    const oVal = evaluateTimeline(calculatorCritProject(prepareCalculatorEvaluationProject(appO.project, oId, 'gt-o'), 'gt-o', 'critical')).points[0].value!;
    const oSearch = runReverseDamageSearch({
      project: oProj,
      actorId: oId,
      maxResults: 6,
      lockedHit: { kind: 'hit', hitRef: oRef, hitId: 'odette.c1.finale-conduct' },
      options: {
        targetDamage: Math.round(oVal),
        critFilter: 'critical',
        includeStandaloneReactions: false,
        buffConstraints: {},
        enableBinarySearchStacks: true,
      },
    });
    for (const match of oSearch.matches) {
      const a1 = match.activeBuffs.find(b => b.title.includes('华彩星烁增伤'));
      const c2 = match.activeBuffs.find(b => b.title.includes('二命华彩加攻'));
      expect(Boolean(a1)).toBe(Boolean(c2));
      if (a1 && c2) expect(a1.stackSummary).toBe(c2.stackSummary);
    }
    expect(oSearch.matches[0].activeBuffs.find(b => b.title.includes('华彩星烁增伤'))?.stackSummary).toBe('5层');
  });
});
