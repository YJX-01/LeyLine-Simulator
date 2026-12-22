import { beforeAll, describe, expect, it } from 'vitest';
import { effectScope, reactive } from 'vue';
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
  STANDARD_FIVE_STAR_ROLL_STEPS,
  evaluateTimeline,
} from '@leyline/engine';
import {
  characterHitRef,
  projectSchema,
  type Build,
  type CalculationBundle,
  type DamageCalculatorDocument,
  type StatKey,
} from '@leyline/schema';
import { buildRollSteps, useDamageAnalysis } from '../../../../src/web/src/composables/analysis/use-damage-analysis';
import { runVisualizationAnalysis } from '../../../../src/web/src/domain/analysis/visualization';
import type {
  AnalysisWorkerRequest,
  AnalysisWorkerResponse,
} from '../../../../src/web/src/domain/analysis/worker-protocol';

type VisualizeWorkerRequest = Extract<AnalysisWorkerRequest, { kind: 'visualize' }>;
import {
  applyCalculatorBuffs,
  calculatorBuffChoices,
  calculatorCritProject,
  createDamageCalculation,
  enableCalculatorBuff,
  prepareCalculatorEvaluationProject,
  resolveBuffSelection,
} from '../../../../src/web/src/domain/calculator';
import {
  addActorFromBuild,
  addSingleContributorReaction,
  addSkillAction,
  addSkillHit,
  defaultEnemy,
} from '../../../../src/web/src/domain/workbench/project-mutations';
import { createEmptyProject } from '../../../../src/web/src/domain/workbench/project-mutations';
import { resolveTimelineScopeRecordIds } from '../../../../src/web/src/domain/analysis/target-derivation';

let artifactMain: Awaited<ReturnType<typeof getArtifactMain>>;
let buildSources: Awaited<ReturnType<typeof getBuildSources>>;
let reactionRules: CalculationBundle;

beforeAll(async () => {
  [artifactMain, buildSources, reactionRules] = await Promise.all([
    getArtifactMain(),
    getBuildSources(),
    getReactionCalculationBundle(),
  ]);
});

async function makeBuild(
  characterId: string,
  weaponId: string,
  options: {
    setIds?: string[];
    artifacts?: Build['artifacts'];
    constellation?: number;
    refinement?: number;
  } = {},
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

function makeArtifact(
  id: string,
  slot: Build['artifacts'][number]['slot'],
  setId: string,
  mainStat: StatKey,
  substats: { stat: StatKey; value: number }[] = [],
): Build['artifacts'][number] {
  return {
    id,
    slot,
    setId,
    rarity: 5,
    level: 20,
    mainStat,
    substats,
    inventory: null,
    sourceRefs: [],
  };
}

function enableBuffsOnDocument(
  document: DamageCalculatorDocument,
  effectIds: readonly string[],
): DamageCalculatorDocument {
  const recordId = document.recordId!;
  const prepared = prepareCalculatorEvaluationProject(document.project, document.actorId, recordId);
  const record = prepared.timeline.find(entry => entry.id === recordId)!;
  const damage = structuredClone(record.damage!);
  const choices = calculatorBuffChoices(prepared, record.actor, damage, record.timeMs, recordId);
  const changes = new Map<string, boolean>();
  for (const effectId of effectIds) {
    const match = choices.find(choice => choice.effect.id === effectId);
    expect(match, `missing buff choice ${effectId}`).toBeDefined();
    enableCalculatorBuff(match!, damage, {}, record.actor);
    changes.set(match!.id, true);
  }
  const selected = resolveBuffSelection(choices, damage, {}, record.actor, changes);
  const applied = applyCalculatorBuffs(prepared, damage, choices, selected, record.timeMs, recordId);
  const nextRecord = applied.project.timeline.find(entry => entry.id === recordId)!;
  nextRecord.damage = { ...damage, effectApplications: applied.applications };
  return {
    ...document,
    project: applied.project,
  };
}

describe('runVisualizationAnalysis', () => {
  it('computes marginals, effect attributions, multiplier diff, and crit balance on a built-in team build', async () => {
    const baselineJean = await makeBuild('jean', 'favoniussword', {
      setIds: ['gladiatorsfinale'],
      artifacts: [
        makeArtifact('base-flower', 'flower', 'gladiatorsfinale', 'hp', [
          { stat: 'critRate', value: 0.066 },
        ]),
        makeArtifact('base-plume', 'plume', 'gladiatorsfinale', 'attack', [
          { stat: 'critDamage', value: 0.14 },
        ]),
      ],
    });
    const candidateJean = await makeBuild('jean', 'primordialjadecutter', {
      setIds: ['gladiatorsfinale'],
      artifacts: [
        makeArtifact('cand-flower', 'flower', 'gladiatorsfinale', 'hp', [
          { stat: 'critRate', value: 0.099 },
          { stat: 'critDamage', value: 0.21 },
          { stat: 'hpPercent', value: 0.099 },
        ]),
        makeArtifact('cand-plume', 'plume', 'gladiatorsfinale', 'attack', [
          { stat: 'attackPercent', value: 0.149 },
          { stat: 'critRate', value: 0.066 },
        ]),
        makeArtifact('cand-sands', 'sands', 'gladiatorsfinale', 'attackPercent', [
          { stat: 'critDamage', value: 0.14 },
        ]),
        makeArtifact('cand-circlet', 'circlet', 'gladiatorsfinale', 'critDamage', [
          { stat: 'critRate', value: 0.066 },
        ]),
      ],
    });
    const bennett = await makeBuild('bennett', 'favoniussword', {
      constellation: 1,
      setIds: ['noblesseoblige'],
      artifacts: [
        makeArtifact('ben-flower', 'flower', 'noblesseoblige', 'hp'),
        makeArtifact('ben-plume', 'plume', 'noblesseoblige', 'attack'),
        makeArtifact('ben-sands', 'sands', 'noblesseoblige', 'energyRecharge'),
        makeArtifact('ben-circlet', 'circlet', 'noblesseoblige', 'healingBonus'),
      ],
    });
    const xiangling = await makeBuild('xiangling', 'beginnersprotector');
    const lisa = await makeBuild('lisa', 'apprenticesnotes');

    const rawDoc = createDamageCalculation(
      baselineJean,
      { hit: characterHitRef(baselineJean.character, 'jean.normal.param1'), crit: 'expected', reaction: 'none' },
      defaultEnemy(),
    );
    addActorFromBuild(rawDoc.project, bennett);
    addActorFromBuild(rawDoc.project, xiangling);
    addActorFromBuild(rawDoc.project, lisa);

    const withBuffsDoc = enableBuffsOnDocument(rawDoc, [
      'bennett.inspiration',
      'noblesseoblige.burst-team-attack.team-attack',
    ]);
    withBuffsDoc.baseline = projectSchema.parse(withBuffsDoc.project);
    withBuffsDoc.project.candidate.actors[0].build = candidateJean;

    const result = runVisualizationAnalysis(withBuffsDoc, {
      tier: 'average',
      critMode: 'expected',
      rollSteps: buildRollSteps('average'),
    });

    // Cross-check baseDamage against direct timeline evaluation.
    const preparedCand = prepareCalculatorEvaluationProject(withBuffsDoc.project, withBuffsDoc.actorId, withBuffsDoc.recordId!);
    const directExpected = evaluateTimeline(calculatorCritProject(preparedCand, withBuffsDoc.recordId!, 'expected'))
      .points.find(p => p.id === withBuffsDoc.recordId)!.real!;
    const directCritical = evaluateTimeline(calculatorCritProject(preparedCand, withBuffsDoc.recordId!, 'critical'))
      .points.find(p => p.id === withBuffsDoc.recordId)!.real!;

    expect(result.marginal).not.toBeNull();
    expect(result.marginal!.baseDamage).toBeCloseTo(directExpected.value!, 8);
    expect(result.marginal!.tier).toBe('average');
    expect(result.marginal!.maxSteps).toBe(10);
    expect(result.marginal!.entries.length).toBeGreaterThanOrEqual(4);
    expect(result.marginal!.entries[0].equivalentRatio).toBeCloseTo(1, 10);

    const marginalStats = result.marginal!.entries.map(entry => entry.stat);
    expect(marginalStats).toContain('critRate');
    expect(marginalStats).toContain('critDamage');
    expect(marginalStats).toContain('attackPercent');
    expect(marginalStats).toContain('hpPercent');
    expect(result.marginal!.entries.every(entry => entry.curve.length === 10)).toBe(true);

    // Effect attributions include active skill/team buffs AND permanent weapon/set/resonance passives without duplicate IDs.
    expect(result.attributions).not.toBeNull();
    const attrEntries = result.attributions!.entries;
    expect(attrEntries.length).toBeGreaterThanOrEqual(5);
    expect(new Set(attrEntries.map(entry => entry.id)).size).toBe(attrEntries.length);
    for (let i = 1; i < attrEntries.length; i++) {
      expect(attrEntries[i - 1].gainRatio).toBeGreaterThanOrEqual(attrEntries[i].gainRatio);
    }

    const combinedText = attrEntries.map(entry => `${entry.id}|${entry.label}|${entry.source}|${entry.category}`).join('\n');
    expect(combinedText).toContain('primordialjadecutter');
    expect(combinedText).toContain('gladiatorsfinale.static-attackPercent');
    expect(combinedText).toContain('gladiatorsfinale.normal');
    expect(combinedText).toContain('bennett.inspiration');
    expect(combinedText).toContain('noblesseoblige');
    expect(combinedText).toContain('resonance.pyro');

    const weaponEntry = attrEntries.find(entry => entry.id.includes('primordialjadecutter.hp-to-attack'))!;
    expect(weaponEntry.tone).toBe('geo');
    expect(weaponEntry.category).toBe('weapon');
    expect(weaponEntry.gainRatio).toBeGreaterThan(0);

    const setEntry = attrEntries.find(entry => entry.id.includes('gladiatorsfinale.normal'))!;
    expect(setEntry.tone).toBe('dendro');
    expect(setEntry.category).toBe('artifact');
    expect(setEntry.gainRatio).toBeGreaterThan(0);

    // Multiplier diff compares baseline (Favonius + 2pc) vs candidate (Jade Cutter + 4pc + extra artifacts).
    expect(result.multiplierDiff).not.toBeNull();
    expect(result.multiplierDiff!.candidateDamage).toBeCloseTo(directExpected.value!, 8);
    expect(result.multiplierDiff!.candidateDamage).toBeGreaterThan(result.multiplierDiff!.baselineDamage);
    const bucketIds = result.multiplierDiff!.buckets.map(bucket => bucket.id);
    expect(bucketIds).toEqual(['base', 'bonus', 'crit', 'defense', 'resistance']);
    const bucketProduct = result.multiplierDiff!.buckets.reduce((prod, bucket) => prod * (1 + bucket.ratioChange), 1);
    expect(bucketProduct).toBeCloseTo(1 + result.multiplierDiff!.totalRatioChange, 8);

    // Crit balance is consistent across non-crit, expected, and critical readouts.
    expect(result.critBalance!.crittable).toBe(true);
    expect(result.critBalance!.guaranteedCrit).toBe(false);
    expect(result.critBalance!.expectedDamage).toBeCloseTo(directExpected.value!, 8);
    expect(result.critBalance!.critDamageValue).toBeCloseTo(directCritical.value!, 8);
    expect(result.critBalance!.nonCritDamage!).toBeLessThan(result.critBalance!.expectedDamage!);
    expect(result.critBalance!.expectedDamage!).toBeLessThan(result.critBalance!.critDamageValue!);
    expect(result.critBalance!.efficiency!).toBeGreaterThan(0);
    expect(result.critBalance!.efficiency!).toBeLessThanOrEqual(1);

    // Switching critMode to 'critical' reuses critical evaluation and changes critRate marginal impact.
    const criticalModeResult = runVisualizationAnalysis(withBuffsDoc, {
      tier: 'max',
      critMode: 'critical',
      maxSteps: 5,
    });
    expect(criticalModeResult.marginal!.baseDamage).toBeCloseTo(directCritical.value!, 8);
    expect(criticalModeResult.marginal!.maxSteps).toBe(5);
    expect(criticalModeResult.marginal!.entries.some(entry => entry.stat === 'critRate')).toBe(false);
    expect(criticalModeResult.critBalance!.expectedDamage).toBeCloseTo(directExpected.value!, 8);
    expect(criticalModeResult.critBalance!.critDamageValue).toBeCloseTo(directCritical.value!, 8);
  }, 20000);

  it('resolves uncovered teammate permanent passives from trace without duplicating instances', async () => {
    const nahida = await makeBuild('nahida', 'thewidsith');
    const kuki = await makeBuild('kukishinobu', 'ironsting', {
      setIds: ['gildeddreams'],
      artifacts: [
        makeArtifact('kuki-flower', 'flower', 'gildeddreams', 'hp'),
        makeArtifact('kuki-plume', 'plume', 'gildeddreams', 'attack'),
        makeArtifact('kuki-sands', 'sands', 'gildeddreams', 'elementalMastery'),
        makeArtifact('kuki-goblet', 'goblet', 'gildeddreams', 'elementalMastery'),
        makeArtifact('kuki-circlet', 'circlet', 'gildeddreams', 'elementalMastery'),
      ],
    });
    const doc = createDamageCalculation(
      nahida,
      { hit: characterHitRef(nahida.character, 'nahida.skill.param3'), crit: 'expected', reaction: 'none' },
      defaultEnemy(),
    );
    addActorFromBuild(doc.project, kuki);
    const withShrine = enableBuffsOnDocument(doc, ['nahida.compassion']);

    const result = runVisualizationAnalysis(withShrine, {
      tier: 'average',
      critMode: 'expected',
    });

    expect(result.attributions).not.toBeNull();
    const entries = result.attributions!.entries;
    expect(new Set(entries.map(entry => entry.id)).size).toBe(entries.length);
    // Kuki's Gilded Dreams 2pc +80 EM feeds Nahida A1 team max EM and is resolved via trace fallback.
    const kukiSet = entries.find(entry => entry.id.includes('gildeddreams.static-elementalMastery'));
    expect(kukiSet).toBeDefined();
    expect(kukiSet!.source).toBe(kuki.character.identity.name);
    expect(kukiSet!.tone).toBe('dendro');
    expect(kukiSet!.gainRatio).toBeGreaterThan(0);
  });

  it('handles standalone transformative reaction records and rejects missing recordId', async () => {
    const kuki = await makeBuild('kukishinobu', 'ironsting', {
      setIds: ['gildeddreams'],
      artifacts: [
        makeArtifact('art-1', 'sands', 'gildeddreams', 'elementalMastery'),
        makeArtifact('art-2', 'goblet', 'gildeddreams', 'elementalMastery'),
      ],
    });
    const doc = createDamageCalculation(
      kuki,
      { hit: characterHitRef(kuki.character, 'kukishinobu.skill.param1'), crit: 'expected', reaction: 'none' },
      defaultEnemy(),
    );
    const reactionId = addSingleContributorReaction(
      doc.project,
      doc.actorId,
      'hyperbloom',
      'dendro',
      0,
      reactionRules,
      doc.recordId,
    );
    doc.recordId = reactionId;

    const result = runVisualizationAnalysis(doc, {
      tier: 'average',
      critMode: 'expected',
    });

    expect(result.marginal!.entries.map(entry => entry.stat)).toEqual(['elementalMastery']);
    expect(result.critBalance!.crittable).toBe(false);
    expect(result.critBalance!.guaranteedCrit).toBe(false);
    expect(result.multiplierDiff).toBeNull();

    const noRecord: DamageCalculatorDocument = { ...doc, recordId: undefined };
    expect(() => runVisualizationAnalysis(noRecord, { tier: 'average', critMode: 'expected' })).toThrow('伤害记录');
  });

  it('evaluates dynamic timeline multi-hit target uniformly in expected mode with team marginals and grouped buff attributions', async () => {
    const bennett = await makeBuild('bennett', 'primordialjadecutter', {
      setIds: ['crimsonwitchofflames'],
      artifacts: [
        makeArtifact('ben-flower', 'flower', 'crimsonwitchofflames', 'hp', [
          { stat: 'critDamage', value: 0.14 },
        ]),
      ],
    });
    const kazuha = await makeBuild('kaedeharakazuha', 'ironsting', {
      setIds: ['viridescentvenerer'],
      artifacts: [
        makeArtifact('kz-sands', 'sands', 'viridescentvenerer', 'elementalMastery'),
      ],
    });

    const project = createEmptyProject();
    project.enemy = defaultEnemy();
    const bennettId = addActorFromBuild(project, bennett);
    const kazuhaId = addActorFromBuild(project, kazuha);
    project.buffs = [
      {
        id: 'buff-kz-1',
        actorId: kazuhaId,
        buff: { namespace: 'builtin', id: 'kaedeharakazuha.a1.poetics-pyro' },
        startMs: 0,
        endMs: 8000,
      },
      {
        id: 'buff-kz-2',
        actorId: kazuhaId,
        buff: { namespace: 'builtin', id: 'kaedeharakazuha.a1.poetics-pyro' },
        startMs: 9000,
        endMs: 15000,
      },
    ];
    const hit1 = addSkillHit(project, bennettId, 'bennett.skill', 0, 1000, {
      crit: 'critical',
      reaction: 'none',
    });
    const hit2 = addSkillHit(project, bennettId, 'bennett.skill', 0, 10000, {
      crit: 'noncritical',
      reaction: 'none',
    });

    const expectedClone = structuredClone(project);
    for (const entry of expectedClone.timeline) {
      if (entry.damage) entry.damage.crit = 'expected';
    }
    const directPoints = evaluateTimeline(expectedClone).points;
    const directTotal = directPoints.reduce((sum, point) => sum + (point.value ?? 0), 0);

    // Multi-hit dynamic target: unified expected damage, grouped Kazuha A4 across both windows, team marginals include Kazuha EM.
    const multi = runVisualizationAnalysis(
      { source: 'timeline', project, recordIds: [hit1, hit2] },
      { tier: 'average', critMode: 'critical', maxSteps: 3 },
    );
    expect(multi.recordCount).toBe(2);
    expect(multi.totalExpectedDamage).toBeCloseTo(directTotal, 8);
    expect(multi.critBalance).toBeNull();
    expect(multi.multiplierDiff).toBeNull();
    expect(multi.marginal!.baseDamage).toBeCloseTo(directTotal, 8);

    const kazuhaMarginal = multi.marginalsByActor?.find(entry => entry.actorId === kazuhaId);
    expect(kazuhaMarginal).toBeDefined();
    expect(kazuhaMarginal!.marginal.entries.map(entry => entry.stat)).toEqual(['elementalMastery']);

    const kazuhaAttr = multi.attributions?.entries.find(entry => entry.id.includes('kaedeharakazuha.a1.poetics-pyro'));
    expect(kazuhaAttr).toBeDefined();
    expect(kazuhaAttr!.affectedRecordCount).toBe(2);
    expect(kazuhaAttr!.totalRecordCount).toBe(2);
    expect(kazuhaAttr!.gainRatio).toBeGreaterThan(0);

    // Single-hit dynamic target: preserves critBalance while still evaluating natively.
    const single = runVisualizationAnalysis(
      { source: 'timeline', project, recordIds: [hit1] },
      { tier: 'average', critMode: 'expected', maxSteps: 3 },
    );
    expect(single.recordCount).toBe(1);
    expect(single.critBalance).not.toBeNull();
    expect(single.critBalance!.crittable).toBe(true);
    expect(single.totalExpectedDamage).toBeCloseTo(directPoints.find(p => p.id === hit1)!.value!, 8);
  });

  it('deduplicates multi-modifier buffs sharing the same buff identity in dynamic timeline attributions', async () => {
    const diluc = await makeBuild('diluc', 'athousandblazingsuns');
    const project = createEmptyProject();
    project.enemy = defaultEnemy();
    const dilucId = addActorFromBuild(project, diluc);
    // Scorching Brilliance grants both critDamage and attackPercent under one logical buff identity.
    project.buffs = [
      {
        id: 'buff-sun-1',
        actorId: dilucId,
        buff: { namespace: 'builtin', id: 'athousandblazingsuns.scorching-brilliance' },
        startMs: 0,
        endMs: 6000,
      },
    ];
    const hit1 = addSkillHit(project, dilucId, 'diluc.skill', 0, 1000, {
      crit: 'expected',
      reaction: 'none',
    });

    const result = runVisualizationAnalysis(
      { source: 'timeline', project, recordIds: [hit1] },
      { tier: 'average', critMode: 'expected', maxSteps: 2 },
    );
    const scorchingEntries = (result.attributions?.entries ?? []).filter(entry =>
      entry.id.includes('athousandblazingsuns.scorching-brilliance'),
    );
    expect(scorchingEntries).toHaveLength(1);
    expect(scorchingEntries[0].gainRatio).toBeGreaterThan(0);
    expect(scorchingEntries[0].affectedRecordCount).toBe(1);
    expect(scorchingEntries[0].totalRecordCount).toBe(1);
  });
});

class FakeAnalysisWorker {
  onmessage: ((event: MessageEvent<AnalysisWorkerResponse>) => void) | null = null;
  onmessageerror: (() => void) | null = null;
  onerror: (() => void) | null = null;
  requests: VisualizeWorkerRequest[] = [];
  terminated = false;

  postMessage(request: AnalysisWorkerRequest) {
    // structuredClone verifies no Vue reactive proxies leak into postMessage payload.
    const cloned = structuredClone(request);
    if (cloned.kind !== 'visualize') throw new Error('Unexpected request kind in visualization test worker');
    this.requests.push(cloned);
  }

  terminate() {
    this.terminated = true;
  }

  respondLatest(document: DamageCalculatorDocument) {
    const req = this.requests.at(-1)!;
    const result = runVisualizationAnalysis(document, req.options);
    this.onmessage?.({
      data: {
        taskId: req.taskId,
        kind: 'visualize',
        result,
      },
    } as MessageEvent<AnalysisWorkerResponse>);
  }
}

describe('buildRollSteps & useDamageAnalysis', () => {
  it('builds 5-star roll steps matching standard average/max steps', () => {
    const avg = buildRollSteps('average');
    const max = buildRollSteps('max');
    expect(avg.critRate).toBeCloseTo(STANDARD_FIVE_STAR_ROLL_STEPS.average.critRate, 6);
    expect(avg.critDamage).toBeCloseTo(STANDARD_FIVE_STAR_ROLL_STEPS.average.critDamage, 6);
    expect(avg.elementalMastery).toBeCloseTo(STANDARD_FIVE_STAR_ROLL_STEPS.average.elementalMastery, 6);
    expect(max.critRate).toBeCloseTo(STANDARD_FIVE_STAR_ROLL_STEPS.max.critRate, 6);
    expect(max.critDamage).toBeCloseTo(STANDARD_FIVE_STAR_ROLL_STEPS.max.critDamage, 6);
    expect(max.hp).toBeCloseTo(STANDARD_FIVE_STAR_ROLL_STEPS.max.hp, 6);
  });

  it('serializes reactive documents safely, supersedes stale runs, and cleans up on invalidate/dispose', async () => {
    const jean = await makeBuild('jean', 'primordialjadecutter');
    const rawDoc = createDamageCalculation(
      jean,
      { hit: characterHitRef(jean.character, 'jean.skill.param1'), crit: 'expected', reaction: 'none' },
      defaultEnemy(),
    );
    const reactiveDoc = reactive(rawDoc);

    const workers: FakeAnalysisWorker[] = [];
    const scope = effectScope();
    const state = scope.run(() => useDamageAnalysis({
      createWorker: () => {
        const worker = new FakeAnalysisWorker();
        workers.push(worker);
        return worker as unknown as Worker;
      },
    }))!;

    const firstPromise = state.analyze(reactiveDoc, { tier: 'average', critMode: 'expected' });
    expect(state.loading.value).toBe(true);
    expect(workers).toHaveLength(1);
    expect(workers[0].requests[0].options.rollSteps?.critRate).toBeCloseTo(STANDARD_FIVE_STAR_ROLL_STEPS.average.critRate, 6);

    // Rapid second call supersedes and terminates the busy first worker.
    const secondPromise = state.analyze(reactiveDoc, { tier: 'max', critMode: 'critical' });
    expect(workers[0].terminated).toBe(true);
    expect(workers).toHaveLength(2);
    expect(await firstPromise).toBeNull();

    workers[1].respondLatest(rawDoc);
    const secondResult = await secondPromise;
    expect(secondResult).not.toBeNull();
    expect(state.loading.value).toBe(false);
    expect(state.error.value).toBe('');
    expect(state.result.value).toBe(secondResult);

    // Idle worker stays warm and is reused for subsequent analyze calls.
    const thirdPromise = state.analyze(reactiveDoc, { tier: 'average', critMode: 'expected' });
    expect(workers).toHaveLength(2);
    workers[1].respondLatest(rawDoc);
    await thirdPromise;
    expect(workers[1].terminated).toBe(false);

    // Invalidate clears state and aborts any in-flight run.
    const abortedPromise = state.analyze(reactiveDoc, { tier: 'average', critMode: 'expected' });
    state.invalidate();
    expect(workers[1].terminated).toBe(true);
    expect(state.loading.value).toBe(false);
    expect(state.result.value).toBeNull();
    expect(state.error.value).toBe('');
    expect(await abortedPromise).toBeNull();

    // Re-run and verify scope disposal terminates the worker.
    const finalPromise = state.analyze(reactiveDoc, { tier: 'average', critMode: 'expected' });
    expect(workers).toHaveLength(3);
    scope.stop();
    expect(workers[2].terminated).toBe(true);
    expect(await finalPromise).toBeNull();
  });
});

describe('resolveTimelineScopeRecordIds', () => {
  it('does not resurrect cleared selection when pinnedIds is empty and only falls back when selectedIds is empty', async () => {
    const bennett = await makeBuild('bennett', 'favoniussword');
    const project = createEmptyProject();
    project.enemy = defaultEnemy();
    const bennettId = addActorFromBuild(project, bennett);
    const actionId = addSkillAction(project, bennettId, 'bennett.burst', 0);
    const hit1 = addSkillHit(project, bennettId, 'bennett.skill', 0, 1000, { crit: 'expected', reaction: 'none' });
    const hit2 = addSkillHit(project, bennettId, 'bennett.skill', 0, 2500, { crit: 'expected', reaction: 'none' });

    // 1. Live selection present.
    expect(resolveTimelineScopeRecordIds(project, [hit1], [], null).selection).toEqual([hit1]);

    // 2. Selection cleared and pinnedIds cleared -> no resurrection.
    expect(resolveTimelineScopeRecordIds(project, [], [], null).selection).toEqual([]);

    // 3. Before editor hydrates (selectedIds empty) with pending pinnedIds -> falls back cleanly.
    expect(resolveTimelineScopeRecordIds(project, [], [hit2], null).selection).toEqual([hit2]);

    // 4. Selecting a non-damage record in editor never resurrects pinnedIds.
    expect(resolveTimelineScopeRecordIds(project, [actionId], [hit2], null).selection).toEqual([]);
  });
});
