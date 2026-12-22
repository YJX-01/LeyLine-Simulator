import { beforeAll, describe, expect, it } from 'vitest';
import { effectScope, reactive } from 'vue';
import {
  DATA_VERSION,
  getArtifactMain,
  getArtifactSet,
  getBuildSources,
  getCharacter,
  getWeapon,
} from '@leyline/game-data';
import { evaluateTimeline, spawnBuffsForRecords, type OptimizerProgress } from '@leyline/engine';
import {
  characterHitRef,
  type AccountArtifact,
  type ArtifactSetDefinition,
  type Build,
  type DamageCalculatorDocument,
  type Project,
  type StatKey,
} from '@leyline/schema';
import { useArtifactOptimizer } from '../../../../src/web/src/composables/analysis/use-artifact-optimizer';
import {
  collectEquippedOutsideTeamIds,
  filterOptimizationCandidates,
  forceExpectedCritProject,
  runArtifactOptimization,
} from '../../../../src/web/src/domain/analysis/optimization';
import { applyTimelineCandidateBuildsToDraft } from '../../../../src/web/src/domain/analysis/target-derivation';
import type {
  AnalysisWorkerRequest,
  AnalysisWorkerResponse,
} from '../../../../src/web/src/domain/analysis/worker-protocol';
import {
  calculatorCritProject,
  createDamageCalculation,
  prepareCalculatorEvaluationProject,
} from '../../../../src/web/src/domain/calculator';
import { addActorFromBuild, addSkillAction, addSkillHit, defaultEnemy } from '../../../../src/web/src/domain/workbench/project-mutations';
import { createEmptyProject } from '../../../../src/web/src/domain/workbench/project-mutations';

let artifactMain: Awaited<ReturnType<typeof getArtifactMain>>;
let buildSources: Awaited<ReturnType<typeof getBuildSources>>;
let gladSet: ArtifactSetDefinition;
let shimeSet: ArtifactSetDefinition;
let emblemSet: ArtifactSetDefinition;
let noblesseSet: ArtifactSetDefinition;

beforeAll(async () => {
  [artifactMain, buildSources, gladSet, shimeSet, emblemSet, noblesseSet] = await Promise.all([
    getArtifactMain(),
    getBuildSources(),
    getArtifactSet('gladiatorsfinale'),
    getArtifactSet('shimenawasreminiscence'),
    getArtifactSet('emblemofseveredfate'),
    getArtifactSet('noblesseoblige'),
  ]);
});

async function makeBuild(
  characterId: string,
  weaponId: string,
  options: {
    sets?: ArtifactSetDefinition[];
    artifacts?: Build['artifacts'];
    constellation?: number;
  } = {},
): Promise<Build> {
  const [character, weapon] = await Promise.all([
    getCharacter(characterId),
    getWeapon(weaponId),
  ]);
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

function makeAccountArtifact(
  id: string,
  slot: AccountArtifact['slot'],
  setId: string,
  mainStat: StatKey,
  substats: { stat: StatKey; value: number }[] = [],
  overrides: {
    rarity?: 4 | 5;
    level?: number;
    setIdentityPending?: boolean;
    legacyOnly?: boolean;
  } = {},
): AccountArtifact {
  const rarity = overrides.rarity ?? 5;
  const level = overrides.level ?? (rarity === 5 ? 20 : 16);
  const base: AccountArtifact = {
    id,
    name: `${setId} ${slot}`,
    slot,
    attack: 0,
    ...(overrides.legacyOnly
      ? {}
      : {
          real: {
            id,
            slot,
            setId,
            rarity,
            level,
            mainStat,
            substats,
          },
        }),
    ...(overrides.setIdentityPending
      ? {
          mona: {
            mainValue: 0,
            omit: false,
            setIdentityPending: true,
          },
        }
      : {}),
  };
  return base;
}

describe('filterOptimizationCandidates', () => {
  it('filters pending, legacy, low-level, 4-star, equipped-by-others, unfavorited, and disallowed main stats', () => {
    const inventory: AccountArtifact[] = [
      makeAccountArtifact('ok-flower', 'flower', gladSet.id, 'hp', [{ stat: 'critRate', value: 0.066 }]),
      makeAccountArtifact('ok-plume', 'plume', gladSet.id, 'attack', [{ stat: 'critDamage', value: 0.14 }]),
      makeAccountArtifact('ok-sands-atk', 'sands', gladSet.id, 'attackPercent', [{ stat: 'critRate', value: 0.099 }]),
      makeAccountArtifact('bad-sands-def', 'sands', gladSet.id, 'defensePercent', [{ stat: 'critRate', value: 0.099 }]),
      makeAccountArtifact('ok-goblet', 'goblet', gladSet.id, 'anemoBonus', [{ stat: 'critDamage', value: 0.14 }]),
      makeAccountArtifact('ok-circlet', 'circlet', noblesseSet.id, 'critRate', [{ stat: 'critDamage', value: 0.21 }]),
      makeAccountArtifact('pending-item', 'flower', gladSet.id, 'hp', [], { setIdentityPending: true }),
      makeAccountArtifact('legacy-item', 'plume', gladSet.id, 'attack', [], { legacyOnly: true }),
      makeAccountArtifact('low-level-item', 'sands', gladSet.id, 'attackPercent', [], { level: 16 }),
      makeAccountArtifact('four-star-item', 'circlet', gladSet.id, 'critDamage', [], { rarity: 4, level: 16 }),
      makeAccountArtifact('other-equipped', 'goblet', gladSet.id, 'anemoBonus', []),
    ];

    const filtered = filterOptimizationCandidates({
      inventory,
      artifactMain,
      equippedByOthersIds: ['other-equipped'],
      favoriteIds: ['ok-flower', 'ok-plume', 'ok-sands-atk', 'ok-goblet', 'ok-circlet'],
      filter: {
        minLevel: 20,
        fiveStarOnly: true,
        excludeEquippedByOthers: true,
        favoritesOnly: true,
        mainStats: {
          sands: ['attackPercent'],
          goblet: ['anemoBonus'],
          circlet: ['critRate', 'critDamage'],
        },
      },
    });

    expect(filtered.map(entry => entry.item.id)).toEqual([
      'ok-flower',
      'ok-plume',
      'ok-sands-atk',
      'ok-goblet',
      'ok-circlet',
    ]);

    const sands = filtered.find(entry => entry.item.id === 'ok-sands-atk')!;
    expect(sands.fastPiece.mainValue).toBeCloseTo(artifactMain[5].attackPercent[20], 9);
    const circlet = filtered.find(entry => entry.item.id === 'ok-circlet')!;
    expect(circlet.fastPiece.mainValue).toBeCloseTo(artifactMain[5].critRate[20], 9);

    // Without favoritesOnly or excludeEquippedByOthers, other-equipped passes; empty circlet mainStats allows 4-star when fiveStarOnly=false.
    const relaxed = filterOptimizationCandidates({
      inventory,
      artifactMain,
      equippedByOthersIds: ['other-equipped'],
      filter: {
        minLevel: 16,
        fiveStarOnly: false,
        excludeEquippedByOthers: false,
        favoritesOnly: false,
        mainStats: {
          circlet: [],
        },
      },
    });
    const relaxedIds = relaxed.map(entry => entry.item.id);
    expect(relaxedIds).toContain('other-equipped');
    expect(relaxedIds).toContain('low-level-item');
    expect(relaxedIds).toContain('four-star-item');
    expect(relaxedIds).not.toContain('pending-item');
    expect(relaxedIds).not.toContain('legacy-item');
  });
});

describe('runArtifactOptimization', () => {
  it('enforces expected-damage mode even when calculator record is critical, re-evaluates canonically, and computes multiplierDiff', async () => {
    const baselineJean = await makeBuild('jean', 'favoniussword', {
      sets: [noblesseSet],
      artifacts: [
        {
          id: 'base-flower',
          slot: 'flower',
          setId: noblesseSet.id,
          rarity: 5,
          level: 20,
          mainStat: 'hp',
          substats: [],
          inventory: null,
          sourceRefs: [],
        },
        {
          id: 'base-plume',
          slot: 'plume',
          setId: noblesseSet.id,
          rarity: 5,
          level: 20,
          mainStat: 'attack',
          substats: [],
          inventory: null,
          sourceRefs: [],
        },
      ],
    });
    const bennett = await makeBuild('bennett', 'favoniussword');

    // Explicitly create calculator document in 'critical' mode to verify expected-damage enforcement.
    const doc = createDamageCalculation(
      baselineJean,
      { hit: characterHitRef(baselineJean.character, 'jean.normal.param1'), crit: 'critical', reaction: 'none' },
      defaultEnemy(),
    );
    addActorFromBuild(doc.project, bennett);

    // Build an inventory where a CR circlet yields higher expected damage than a CD circlet
    // (with 5% base CR and ~92% CD, expected mode picks CR circlet while critical mode would pick CD circlet).
    const inventory: AccountArtifact[] = [
      makeAccountArtifact('g-flower', 'flower', gladSet.id, 'hp', [
        { stat: 'critDamage', value: 0.14 },
        { stat: 'attackPercent', value: 0.099 },
      ]),
      makeAccountArtifact('g-plume', 'plume', gladSet.id, 'attack', [
        { stat: 'critDamage', value: 0.14 },
        { stat: 'attackPercent', value: 0.099 },
      ]),
      makeAccountArtifact('g-sands', 'sands', gladSet.id, 'attackPercent', [
        { stat: 'critDamage', value: 0.14 },
      ]),
      makeAccountArtifact('g-goblet', 'goblet', gladSet.id, 'physicalBonus', [
        { stat: 'attackPercent', value: 0.099 },
      ]),
      makeAccountArtifact('off-circlet-cr', 'circlet', shimeSet.id, 'critRate', [
        { stat: 'attackPercent', value: 0.099 },
        { stat: 'critDamage', value: 0.14 },
      ]),
      makeAccountArtifact('off-circlet-cd', 'circlet', shimeSet.id, 'critDamage', [
        { stat: 'attackPercent', value: 0.099 },
      ]),
    ];

    const progressUpdates: OptimizerProgress[] = [];
    const result = runArtifactOptimization(
      {
        document: doc,
        inventory,
        candidateSets: [gladSet, shimeSet],
        options: {
          setConstraint: { mode: 'set4', setId: gladSet.id },
          searchMode: 'exact-bnb',
          topK: 5,
        },
      },
      {
        onProgress: progress => progressUpdates.push(progress),
      },
    );

    expect(result.status).toBe('completed');
    expect(result.candidatePieceCount).toBe(6);
    expect(progressUpdates.length).toBeGreaterThanOrEqual(1);
    expect(result.candidates).toHaveLength(2);

    // Cross-check baselineDamage against canonical expected-mode timeline evaluation (not critical mode!).
    const preparedBase = prepareCalculatorEvaluationProject(doc.project, doc.actorId, doc.recordId!);
    const expectedBase = evaluateTimeline(calculatorCritProject(preparedBase, doc.recordId!, 'expected'))
      .points.find(p => p.id === doc.recordId)!.value!;
    const criticalBase = evaluateTimeline(calculatorCritProject(preparedBase, doc.recordId!, 'critical'))
      .points.find(p => p.id === doc.recordId)!.value!;
    expect(result.baselineDamage).toBeCloseTo(expectedBase, 9);
    expect(result.baselineDamage).not.toBeCloseTo(criticalBase, 2);

    const top1 = result.candidates[0];
    const top2 = result.candidates[1];
    expect(top1.rank).toBe(1);
    expect(top2.rank).toBe(2);
    expect(top1.setCounts[gladSet.id]).toBe(4);
    expect(top1.pieces.map(p => p.id)).toContain('off-circlet-cr');
    expect(top1.expectedDamage).toBeGreaterThan(top2.expectedDamage);
    expect(top1.expectedDamage).toBeGreaterThan(expectedBase);
    expect(top1.delta).toBeCloseTo(top1.expectedDamage - expectedBase, 9);
    expect(top1.deltaPercent).toBeCloseTo((top1.expectedDamage - expectedBase) / expectedBase, 9);

    // Verify canonical re-evaluation parity and multiplierDiff integrity.
    expect(top1.multiplierDiff).not.toBeNull();
    const diff = top1.multiplierDiff!;
    expect(diff.baselineDamage).toBeCloseTo(expectedBase, 9);
    expect(diff.candidateDamage).toBeCloseTo(top1.expectedDamage, 9);
    const bucketProduct = diff.buckets.reduce((prod, bucket) => prod * (1 + bucket.ratioChange), 1);
    expect(bucketProduct).toBeCloseTo(1 + diff.totalRatioChange, 8);
  });

  it('optimizes multi-pair set22 combinations with statConstraints', async () => {
    const jean = await makeBuild('jean', 'favoniussword');
    const doc = createDamageCalculation(
      jean,
      { hit: characterHitRef(jean.character, 'jean.skill.param1'), crit: 'expected', reaction: 'none' },
      defaultEnemy(),
    );

    const inventory: AccountArtifact[] = [
      makeAccountArtifact('f-glad', 'flower', gladSet.id, 'hp', [
        { stat: 'critRate', value: 0.099 },
        { stat: 'critDamage', value: 0.14 },
        { stat: 'energyRecharge', value: 0.11 },
      ]),
      makeAccountArtifact('f-emblem', 'flower', emblemSet.id, 'hp', [
        { stat: 'critRate', value: 0.066 },
        { stat: 'energyRecharge', value: 0.162 },
      ]),
      makeAccountArtifact('p-glad', 'plume', gladSet.id, 'attack', [
        { stat: 'critRate', value: 0.066 },
        { stat: 'critDamage', value: 0.21 },
      ]),
      makeAccountArtifact('p-shime', 'plume', shimeSet.id, 'attack', [
        { stat: 'critRate', value: 0.099 },
        { stat: 'attackPercent', value: 0.099 },
      ]),
      makeAccountArtifact('s-shime-atk', 'sands', shimeSet.id, 'attackPercent', [
        { stat: 'critRate', value: 0.099 },
        { stat: 'critDamage', value: 0.14 },
      ]),
      makeAccountArtifact('s-emblem-er', 'sands', emblemSet.id, 'energyRecharge', [
        { stat: 'critRate', value: 0.066 },
        { stat: 'critDamage', value: 0.14 },
      ]),
      makeAccountArtifact('g-shime', 'goblet', shimeSet.id, 'anemoBonus', [
        { stat: 'critRate', value: 0.066 },
        { stat: 'critDamage', value: 0.14 },
      ]),
      makeAccountArtifact('g-emblem', 'goblet', emblemSet.id, 'anemoBonus', [
        { stat: 'critRate', value: 0.099 },
        { stat: 'energyRecharge', value: 0.11 },
      ]),
      makeAccountArtifact('c-glad', 'circlet', gladSet.id, 'critRate', [
        { stat: 'critDamage', value: 0.21 },
      ]),
      makeAccountArtifact('c-emblem', 'circlet', emblemSet.id, 'critDamage', [
        { stat: 'critRate', value: 0.099 },
      ]),
    ];

    const result = runArtifactOptimization({
      document: doc,
      inventory,
      candidateSets: [gladSet, shimeSet, emblemSet],
      options: {
        setConstraint: {
          mode: 'set22',
          pairs: [
            [gladSet.id, shimeSet.id],
            [shimeSet.id, emblemSet.id],
          ],
        },
        statConstraints: {
          minEnergyRecharge: 1.55,
        },
        searchMode: 'exact-bnb',
        topK: 5,
      },
    });

    expect(result.status).toBe('completed');
    expect(result.candidates.length).toBeGreaterThan(0);
    for (let i = 0; i < result.candidates.length; i++) {
      const candidate = result.candidates[i];
      expect(candidate.rank).toBe(i + 1);
      expect(candidate.panel.energyRecharge).toBeGreaterThanOrEqual(1.55 - 1e-9);
      const validGladShime = (candidate.setCounts[gladSet.id] ?? 0) >= 2 && (candidate.setCounts[shimeSet.id] ?? 0) >= 2;
      const validShimeEmblem = (candidate.setCounts[shimeSet.id] ?? 0) >= 2 && (candidate.setCounts[emblemSet.id] ?? 0) >= 2;
      expect(validGladShime || validShimeEmblem).toBe(true);
      if (i > 0) {
        expect(result.candidates[i - 1].expectedDamage).toBeGreaterThanOrEqual(candidate.expectedDamage);
      }
    }
  });

  it('supports shouldAbort, onProgress streaming, and infeasible/unsupported outcomes', async () => {
    const jean = await makeBuild('jean', 'favoniussword');
    const doc = createDamageCalculation(
      jean,
      { hit: characterHitRef(jean.character, 'jean.skill.param1'), crit: 'expected', reaction: 'none' },
      defaultEnemy(),
    );

    // 1. Missing recordId returns unsupported cleanly.
    const noRecordDoc: DamageCalculatorDocument = { ...doc, recordId: undefined };
    const unsupported = runArtifactOptimization({
      document: noRecordDoc,
      inventory: [],
      candidateSets: [gladSet],
      options: { setConstraint: { mode: 'set4', setId: gladSet.id } },
    });
    expect(unsupported.status).toBe('unsupported');
    expect(unsupported.candidates).toEqual([]);

    // 2. Empty inventory returns infeasible cleanly.
    const infeasible = runArtifactOptimization({
      document: doc,
      inventory: [],
      candidateSets: [gladSet],
      options: { setConstraint: { mode: 'set4', setId: gladSet.id } },
    });
    expect(infeasible.status).toBe('infeasible');
    expect(infeasible.candidates).toEqual([]);

    // 3. Large enough non-dominated search space triggers progress callbacks (>2048 evals) and aborts when shouldAbort flips true.
    const largePool: AccountArtifact[] = [];
    const slots: AccountArtifact['slot'][] = ['flower', 'plume', 'sands', 'goblet', 'circlet'];
    const sets = [gladSet.id, shimeSet.id, emblemSet.id, noblesseSet.id];
    const sandsMains: StatKey[] = ['attackPercent', 'energyRecharge', 'elementalMastery', 'hpPercent'];
    const gobletMains: StatKey[] = ['anemoBonus', 'attackPercent', 'pyroBonus', 'elementalMastery'];
    const circletMains: StatKey[] = ['critRate', 'critDamage', 'attackPercent', 'healingBonus'];
    const subPool: StatKey[] = ['critRate', 'critDamage', 'attackPercent', 'hpPercent', 'elementalMastery', 'energyRecharge', 'attack', 'hp'];
    let rngState = 20261203;
    const nextRand = () => {
      rngState = (rngState + 0x6d2b79f5) | 0;
      let t = Math.imul(rngState ^ (rngState >>> 15), 1 | rngState);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    for (let i = 0; i < 300; i++) {
      const slot = slots[i % 5];
      const setId = sets[Math.floor(i / 5) % sets.length];
      const mainStat: StatKey = slot === 'flower'
        ? 'hp'
        : slot === 'plume'
          ? 'attack'
          : slot === 'sands'
            ? sandsMains[Math.floor(nextRand() * sandsMains.length)]
            : slot === 'goblet'
              ? gobletMains[Math.floor(nextRand() * gobletMains.length)]
              : circletMains[Math.floor(nextRand() * circletMains.length)];
      const chosenSubs = subPool.filter(s => s !== mainStat).sort(() => nextRand() - 0.5).slice(0, 4);
      const substats = chosenSubs.map(stat => ({
        stat,
        value: stat === 'critRate'
          ? 0.03 + nextRand() * 0.09
          : stat === 'critDamage'
            ? 0.06 + nextRand() * 0.18
            : stat === 'elementalMastery'
              ? 18 + Math.round(nextRand() * 45)
              : stat === 'attack' || stat === 'hp'
                ? 15 + Math.round(nextRand() * 350)
                : 0.045 + nextRand() * 0.12,
      }));
      largePool.push(makeAccountArtifact(`pool-${i}`, slot, setId, mainStat, substats));
    }

    let abortFlag = false;
    const streamed: OptimizerProgress[] = [];
    const aborted = runArtifactOptimization(
      {
        document: doc,
        inventory: largePool,
        candidateSets: [gladSet, shimeSet, emblemSet, noblesseSet],
        options: {
          setConstraint: {
            mode: 'set22',
            pairs: [
              [gladSet.id, shimeSet.id],
              [shimeSet.id, emblemSet.id],
              [gladSet.id, emblemSet.id],
              [gladSet.id, noblesseSet.id],
              [shimeSet.id, noblesseSet.id],
              [emblemSet.id, noblesseSet.id],
            ],
          },
          searchMode: 'exact-bnb',
          topK: 10,
        },
      },
      {
        onProgress: progress => {
          streamed.push(progress);
          if (progress.evaluated >= 2048) {
            abortFlag = true;
          }
        },
        shouldAbort: () => abortFlag,
      },
    );

    expect(abortFlag).toBe(true);
    expect(streamed.length).toBeGreaterThanOrEqual(1);
    expect(aborted.status).toBe('aborted');
    expect(aborted.candidates).toEqual([]);

    // Immediate abort before optimization starts also exits cleanly.
    const immediateAbort = runArtifactOptimization(
      {
        document: doc,
        inventory: largePool,
        candidateSets: [gladSet, shimeSet, emblemSet, noblesseSet],
        options: {
          setConstraint: { mode: 'set4', setId: gladSet.id },
        },
      },
      { shouldAbort: () => true },
    );
    expect(immediateAbort.status).toBe('aborted');
    expect(immediateAbort.candidates).toEqual([]);
  });
});

class FakeOptimizerWorker {
  onmessage: ((event: MessageEvent<AnalysisWorkerResponse>) => void) | null = null;
  onmessageerror: (() => void) | null = null;
  onerror: (() => void) | null = null;
  requests: AnalysisWorkerRequest[] = [];
  terminated = false;

  postMessage(request: AnalysisWorkerRequest) {
    // structuredClone verifies zero Vue reactive proxies leak into Worker messages.
    this.requests.push(structuredClone(request));
  }

  terminate() {
    this.terminated = true;
  }

  emitProgress(taskId: number, progress: OptimizerProgress) {
    this.onmessage?.({
      data: {
        taskId,
        kind: 'optimize-progress',
        progress,
      },
    } as MessageEvent<AnalysisWorkerResponse>);
  }

  emitLatestResult() {
    const req = this.requests.at(-1);
    if (!req || req.kind !== 'optimize') return;
    const result = runArtifactOptimization({
      document: req.document,
      inventory: req.inventory,
      candidateSets: req.candidateSets,
      actorId: req.actorId,
      equippedByOthersIds: req.equippedByOthersIds,
      favoriteIds: req.favoriteIds,
      options: req.options,
    });
    this.onmessage?.({
      data: {
        taskId: req.taskId,
        kind: 'optimize-result',
        result,
      },
    } as MessageEvent<AnalysisWorkerResponse>);
  }
}

describe('useArtifactOptimizer', () => {
  it('deduplicates set loading, streams progress, serializes reactive inputs, and terminates on cancel/dispose', async () => {
    const jean = await makeBuild('jean', 'favoniussword', { sets: [gladSet] });
    const rawDoc = createDamageCalculation(
      jean,
      { hit: characterHitRef(jean.character, 'jean.skill.param1'), crit: 'expected', reaction: 'none' },
      defaultEnemy(),
    );
    const reactiveDoc = reactive(rawDoc);
    const reactiveInventory = reactive<AccountArtifact[]>([
      makeAccountArtifact('opt-f', 'flower', gladSet.id, 'hp', [{ stat: 'critRate', value: 0.066 }]),
      makeAccountArtifact('opt-p', 'plume', gladSet.id, 'attack', [{ stat: 'critDamage', value: 0.14 }]),
      makeAccountArtifact('opt-s', 'sands', shimeSet.id, 'attackPercent', [{ stat: 'critRate', value: 0.066 }]),
      makeAccountArtifact('opt-g', 'goblet', shimeSet.id, 'anemoBonus', [{ stat: 'critDamage', value: 0.14 }]),
      makeAccountArtifact('opt-c', 'circlet', emblemSet.id, 'critRate', [{ stat: 'critDamage', value: 0.14 }]),
    ]);

    const loadedSetIds: string[] = [];
    const workers: FakeOptimizerWorker[] = [];
    const scope = effectScope();
    const optimizer = scope.run(() => useArtifactOptimizer({
      loadArtifactSet: async id => {
        loadedSetIds.push(id);
        return getArtifactSet(id);
      },
      createWorker: () => {
        const worker = new FakeOptimizerWorker();
        workers.push(worker);
        return worker as unknown as Worker;
      },
    }))!;

    const firstRun = optimizer.optimize({
      document: reactiveDoc,
      inventory: reactiveInventory,
      options: reactive({
        setConstraint: {
          mode: 'set22' as const,
          pairs: [[gladSet.id, shimeSet.id]] as [string, string][],
        },
        searchMode: 'exact-bnb' as const,
        topK: 5,
      }),
    });

    // Wait for async set loading and postMessage.
    await new Promise(resolve => setTimeout(resolve, 20));

    expect(optimizer.running.value).toBe(true);
    expect(workers).toHaveLength(1);
    // gladSet is already in actor.build.sets, so only shimeSet & emblemSet should be loaded once each.
    expect(loadedSetIds.sort()).toEqual([emblemSet.id, shimeSet.id].sort());

    const req = workers[0].requests[0];
    expect(req.kind).toBe('optimize');

    workers[0].emitProgress(req.taskId, {
      evaluated: 120,
      pruned: 10,
      estimatedTotal: 500,
      ratio: 0.24,
      bestScore: 9999,
      phase: 'searching',
    });
    expect(optimizer.progress.value?.evaluated).toBe(120);
    expect(optimizer.progress.value?.ratio).toBeCloseTo(0.24, 6);

    workers[0].emitLatestResult();
    const res = await firstRun;
    expect(res).not.toBeNull();
    expect(res!.status).toBe('completed');
    expect(optimizer.running.value).toBe(false);
    expect(optimizer.error.value).toBe('');
    expect(optimizer.result.value).toBe(res);

    // Cancelling an active run immediately terminates the dedicated worker.
    const secondRun = optimizer.optimize({
      document: reactiveDoc,
      inventory: reactiveInventory,
      options: {
        setConstraint: { mode: 'set4', setId: gladSet.id },
      },
    });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(optimizer.running.value).toBe(true);
    optimizer.cancel();
    expect(workers[0].terminated).toBe(true);
    expect(optimizer.running.value).toBe(false);
    expect(optimizer.progress.value).toBeNull();
    expect(await secondRun).toBeNull();

    // Clear resets result and error; scope disposal terminates any new worker.
    optimizer.clear();
    expect(optimizer.result.value).toBeNull();
    expect(optimizer.error.value).toBe('');

    const thirdRun = optimizer.optimize({
      document: reactiveDoc,
      inventory: reactiveInventory,
      options: {
        setConstraint: { mode: 'set22', pairs: [[gladSet.id, shimeSet.id]] },
      },
    });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(workers).toHaveLength(2);
    scope.stop();
    expect(workers[1].terminated).toBe(true);
    expect(await thirdRun).toBeNull();
  });

  it('runs dynamic timeline multi-hit single-actor and team joint optimization with fixed existing sets and zero piece overlap', async () => {
    const [crimsonSet, vvSet, bennettBuild, kazuhaBuild] = await Promise.all([
      getArtifactSet('crimsonwitchofflames'),
      getArtifactSet('viridescentvenerer'),
      makeBuild('bennett', 'primordialjadecutter'),
      makeBuild('kaedeharakazuha', 'ironsting'),
    ]);

    const initCrimson = [
      makeAccountArtifact('init-b-fl', 'flower', crimsonSet.id, 'hp'),
      makeAccountArtifact('init-b-pl', 'plume', crimsonSet.id, 'attack'),
      makeAccountArtifact('init-b-sa', 'sands', crimsonSet.id, 'attackPercent'),
      makeAccountArtifact('init-b-go', 'goblet', crimsonSet.id, 'pyroBonus'),
      makeAccountArtifact('init-b-ci', 'circlet', crimsonSet.id, 'critRate'),
    ];
    const initVv = [
      makeAccountArtifact('init-k-fl', 'flower', vvSet.id, 'hp'),
      makeAccountArtifact('init-k-pl', 'plume', vvSet.id, 'attack'),
      makeAccountArtifact('init-k-sa', 'sands', vvSet.id, 'elementalMastery'),
      makeAccountArtifact('init-k-go', 'goblet', vvSet.id, 'elementalMastery'),
      makeAccountArtifact('init-k-ci', 'circlet', vvSet.id, 'elementalMastery'),
    ];
    bennettBuild.sets = [crimsonSet];
    bennettBuild.artifacts = initCrimson.map(item => ({ ...item.real!, inventory: null, sourceRefs: [] }));
    kazuhaBuild.sets = [vvSet];
    kazuhaBuild.artifacts = initVv.map(item => ({ ...item.real!, inventory: null, sourceRefs: [] }));

    const project = createEmptyProject();
    project.enemy = defaultEnemy();
    const bennettId = addActorFromBuild(project, bennettBuild);
    const kazuhaId = addActorFromBuild(project, kazuhaBuild);
    project.buffs = [
      {
        id: 'buff-kz-a4-pyro',
        actorId: kazuhaId,
        buff: { namespace: 'builtin', id: 'kaedeharakazuha.a1.poetics-pyro' },
        startMs: 0,
        endMs: 8000,
      },
    ];
    const h1 = addSkillHit(project, bennettId, 'bennett.skill', 0, 1000, { crit: 'critical', reaction: 'none' });
    const h2 = addSkillHit(project, bennettId, 'bennett.skill', 0, 2000, { crit: 'noncritical', reaction: 'none' });
    const target = { source: 'timeline' as const, project, recordIds: [h1, h2] };

    const inventory: AccountArtifact[] = [
      makeAccountArtifact('cw-fl', 'flower', crimsonSet.id, 'hp', [{ stat: 'critRate', value: 0.1 }, { stat: 'critDamage', value: 0.2 }]),
      makeAccountArtifact('cw-pl', 'plume', crimsonSet.id, 'attack', [{ stat: 'critRate', value: 0.09 }, { stat: 'critDamage', value: 0.18 }]),
      makeAccountArtifact('cw-sa', 'sands', crimsonSet.id, 'attackPercent', [{ stat: 'critDamage', value: 0.2 }]),
      makeAccountArtifact('cw-go', 'goblet', crimsonSet.id, 'pyroBonus', [{ stat: 'critRate', value: 0.08 }]),
      makeAccountArtifact('cw-ci', 'circlet', crimsonSet.id, 'critDamage', [{ stat: 'critRate', value: 0.1 }]),

      makeAccountArtifact('vv-fl', 'flower', vvSet.id, 'hp', [{ stat: 'elementalMastery', value: 78 }, { stat: 'energyRecharge', value: 0.11 }]),
      makeAccountArtifact('vv-pl', 'plume', vvSet.id, 'attack', [{ stat: 'elementalMastery', value: 72 }, { stat: 'energyRecharge', value: 0.11 }]),
      makeAccountArtifact('vv-sa-em', 'sands', vvSet.id, 'elementalMastery', [{ stat: 'energyRecharge', value: 0.16 }]),
      makeAccountArtifact('vv-sa-atk', 'sands', vvSet.id, 'attackPercent', [{ stat: 'energyRecharge', value: 0.16 }]),
      makeAccountArtifact('vv-go-em', 'goblet', vvSet.id, 'elementalMastery', [{ stat: 'energyRecharge', value: 0.12 }]),
      makeAccountArtifact('vv-ci-em', 'circlet', vvSet.id, 'elementalMastery', [{ stat: 'energyRecharge', value: 0.12 }]),
      makeAccountArtifact('off-fl-shared', 'flower', gladSet.id, 'hp', [
        { stat: 'elementalMastery', value: 63 },
        { stat: 'critRate', value: 0.07 },
        { stat: 'critDamage', value: 0.14 },
        { stat: 'energyRecharge', value: 0.058 },
      ]),
    ];

    const teamRes = runArtifactOptimization({
      target,
      inventory,
      candidateSets: [crimsonSet, vvSet, gladSet],
      options: {
        mode: 'team',
        teamSetPreset: 'fixed-existing-sets',
        teamActors: [
          { actorId: bennettId, statConstraints: { minCritRate: 0.5 } },
          { actorId: kazuhaId, statConstraints: { minEnergyRecharge: 1.4 } },
        ],
        setConstraint: { mode: 'any' },
        topK: 5,
      },
    });

    expect(teamRes.status).toBe('completed');
    expect(teamRes.mode).toBe('team');
    expect(teamRes.recordCount).toBe(2);
    expect(teamRes.resolvedConstraints?.[bennettId]).toEqual({ mode: 'set4', setId: crimsonSet.id });
    expect(teamRes.resolvedConstraints?.[kazuhaId]).toEqual({ mode: 'set4', setId: vvSet.id });
    expect(teamRes.candidates.length).toBeGreaterThan(0);
    expect(teamRes.baselineDamage).not.toBeNull();

    const top = teamRes.candidates[0];
    expect(top.actors).toHaveLength(2);
    const allIds = top.actors!.flatMap(a => a.pieces.map(p => p.id));
    expect(new Set(allIds).size).toBe(10);
    expect(top.actors![1].pieces.some(p => p.id === 'vv-sa-em')).toBe(true);
    expect(top.expectedDamage).toBeGreaterThan(teamRes.baselineDamage!);

    const singleRes = runArtifactOptimization({
      target,
      actorId: bennettId,
      inventory,
      candidateSets: [crimsonSet, vvSet, gladSet],
      options: {
        mode: 'single',
        setConstraint: { mode: 'set4', setId: crimsonSet.id },
        statConstraints: { minCritRate: 0.5 },
        topK: 3,
      },
    });
    expect(singleRes.status).toBe('completed');
    expect(singleRes.mode).toBe('single');
    expect(singleRes.recordCount).toBe(2);
    expect(singleRes.candidates[0].actors).toHaveLength(1);
    expect(singleRes.candidates[0].actors![0].actorId).toBe(bennettId);
  });

  it('prunes stale 4pc buffs when swapping to 4pc+1pc off-set, isolates unrelated backpack sets from monotonicity checks, and scopes equipped-by-others to active actors', async () => {
    const [noblesseSet, crimsonSet, berserkerSet, bennettBuild, jeanBuild] = await Promise.all([
      getArtifactSet('noblesseoblige'),
      getArtifactSet('crimsonwitchofflames'),
      getArtifactSet('berserker'),
      makeBuild('bennett', 'aquilafavonia'),
      makeBuild('jean', 'primordialjadecutter'),
    ]);

    const initNoblesse = [
      makeAccountArtifact('nb-init-fl', 'flower', noblesseSet.id, 'hp'),
      makeAccountArtifact('nb-init-pl', 'plume', noblesseSet.id, 'attack'),
      makeAccountArtifact('nb-init-sa', 'sands', noblesseSet.id, 'attackPercent'),
      makeAccountArtifact('nb-init-go', 'goblet', noblesseSet.id, 'pyroBonus'),
      makeAccountArtifact('nb-init-ci', 'circlet', noblesseSet.id, 'critRate'),
    ];
    bennettBuild.sets = [noblesseSet];
    bennettBuild.artifacts = initNoblesse.map(item => ({ ...item.real!, inventory: null, sourceRefs: [] }));

    const project = createEmptyProject();
    project.enemy = defaultEnemy();
    project.buffs = [];
    const bennettId = addActorFromBuild(project, bennettBuild);
    const jeanId = addActorFromBuild(project, jeanBuild);
    const burstId = addSkillAction(project, bennettId, 'bennett.burst', 0);
    const bennettHitId = addSkillHit(project, bennettId, 'bennett.skill', 0, 1000, { crit: 'expected', reaction: 'none' });
    const jeanHitId = addSkillHit(project, jeanId, 'jean.skill', 0, 1500, { crit: 'expected', reaction: 'none' });
    spawnBuffsForRecords(project, [burstId]);

    expect(project.buffs.some(interval => interval.buff.id.includes('noblesse'))).toBe(true);

    // Swap Bennett from 4pc Noblesse -> 4pc Crimson + 1pc Noblesse off-piece circlet!
    // Also include an unrelated 1pc Berserker piece in inventory + candidateSets to verify monotonicity isolation.
    const inventory: AccountArtifact[] = [
      makeAccountArtifact('cw-fl-1', 'flower', crimsonSet.id, 'hp', [{ stat: 'critRate', value: 0.08 }]),
      makeAccountArtifact('cw-pl-1', 'plume', crimsonSet.id, 'attack', [{ stat: 'critDamage', value: 0.14 }]),
      makeAccountArtifact('cw-sa-1', 'sands', crimsonSet.id, 'attackPercent', [{ stat: 'critRate', value: 0.08 }]),
      makeAccountArtifact('cw-go-1', 'goblet', crimsonSet.id, 'pyroBonus', [{ stat: 'critDamage', value: 0.14 }]),
      makeAccountArtifact('nb-off-ci', 'circlet', noblesseSet.id, 'critRate', [{ stat: 'critDamage', value: 0.14 }]),
      makeAccountArtifact('bsk-extra', 'flower', berserkerSet.id, 'hp', [{ stat: 'defense', value: 16 }]),
    ];

    const res = runArtifactOptimization({
      target: { source: 'timeline', project, recordIds: [bennettHitId, jeanHitId] },
      actorId: bennettId,
      inventory,
      candidateSets: [noblesseSet, crimsonSet, berserkerSet],
      options: {
        mode: 'single',
        setConstraint: { mode: 'set4', setId: crimsonSet.id },
        topK: 3,
      },
    });

    expect(res.status).toBe('completed');
    expect(res.hasNonMonotonicWarning).toBe(false);
    expect(res.candidates).toHaveLength(1);
    const chosen = res.candidates[0];
    expect(chosen.pieces.some(piece => piece.id === 'nb-off-ci')).toBe(true);

    // Canonical check: draft writeback removes stale Noblesse 4pc buff even though 1pc Noblesse remains in build.sets!
    const draft: Project = structuredClone(project);
    const nextBuild: Build = {
      ...bennettBuild,
      sets: [crimsonSet, noblesseSet],
      artifacts: chosen.pieces.map(piece => ({ ...piece.real!, inventory: null, sourceRefs: [] })),
    };
    applyTimelineCandidateBuildsToDraft(draft, new Map([[bennettId, nextBuild]]));
    expect(draft.buffs!.some(interval => interval.buff.id.includes('noblesse'))).toBe(false);
    expect(draft.buffs!.some(interval => interval.buff.id.includes('bennett'))).toBe(true);

    const canonicalSum = evaluateTimeline(draft).points
      .filter(point => point.id === bennettHitId || point.id === jeanHitId)
      .reduce((sum, point) => sum + (point.value ?? 0), 0);
    expect(chosen.expectedDamage).toBeCloseTo(canonicalSum, 6);

    // Equipped-by-others scoping: single-actor optimization excludes unoptimized teammates as well as outsiders.
    const accountChars = [
      { id: 'c-bennett', build: bennettBuild, equipment: { flower: 'art-bennett' } },
      { id: 'c-jean', build: jeanBuild, equipment: { flower: 'art-jean' } },
      { id: 'c-other', equipment: { flower: 'art-other' } },
    ];
    expect(collectEquippedOutsideTeamIds(accountChars, project, [bennettId]).sort()).toEqual(['art-jean', 'art-other']);
    expect(collectEquippedOutsideTeamIds(accountChars, project, [bennettId, jeanId])).toEqual(['art-other']);
    // When Jean is the active target, Bennett's timeline-worn artifacts (nb-init-*) are also excluded even if different from accountChars.
    expect(collectEquippedOutsideTeamIds(accountChars, project, [jeanId]).sort()).toEqual([
      'art-bennett',
      'art-other',
      'nb-init-ci',
      'nb-init-fl',
      'nb-init-go',
      'nb-init-pl',
      'nb-init-sa',
    ]);
  });

  it('preserves reactionEvent.jointCrit in forceExpectedCritProject when all contributors are expected, and spawns newly activated 4pc buffs on draft writeback', async () => {
    const [noblesseSet, crimsonSet, bennettBuild, jeanBuild] = await Promise.all([
      getArtifactSet('noblesseoblige'),
      getArtifactSet('crimsonwitchofflames'),
      makeBuild('bennett', 'aquilafavonia'),
      makeBuild('jean', 'primordialjadecutter'),
    ]);

    const initCrimson = [
      makeAccountArtifact('cw-fl', 'flower', crimsonSet.id, 'hp'),
      makeAccountArtifact('cw-pl', 'plume', crimsonSet.id, 'attack'),
      makeAccountArtifact('cw-sa', 'sands', crimsonSet.id, 'attackPercent'),
      makeAccountArtifact('cw-go', 'goblet', crimsonSet.id, 'pyroBonus'),
      makeAccountArtifact('cw-ci', 'circlet', crimsonSet.id, 'critRate'),
    ];
    const nextNoblesse = [
      makeAccountArtifact('nb-fl', 'flower', noblesseSet.id, 'hp'),
      makeAccountArtifact('nb-pl', 'plume', noblesseSet.id, 'attack'),
      makeAccountArtifact('nb-sa', 'sands', noblesseSet.id, 'attackPercent'),
      makeAccountArtifact('nb-go', 'goblet', noblesseSet.id, 'pyroBonus'),
      makeAccountArtifact('nb-ci', 'circlet', noblesseSet.id, 'critRate'),
    ];
    bennettBuild.sets = [crimsonSet];
    bennettBuild.artifacts = initCrimson.map(item => ({ ...item.real!, inventory: null, sourceRefs: [] }));

    const project = createEmptyProject();
    project.enemy = defaultEnemy();
    project.buffs = [];
    const bennettId = addActorFromBuild(project, bennettBuild);
    const jeanId = addActorFromBuild(project, jeanBuild);
    const burstId = addSkillAction(project, bennettId, 'bennett.burst', 0);
    spawnBuffsForRecords(project, [burstId]);
    expect(project.buffs.some(interval => interval.buff.id.includes('noblesse'))).toBe(false);

    // Joint-crit preservation parity with visualization/engine.
    const jointCritStates = [
      { id: 'both', probability: 0.25, critical: { [bennettId]: true, [jeanId]: true } },
      { id: 'none', probability: 0.75, critical: { [bennettId]: false, [jeanId]: false } },
    ];
    const expectedReactionId = 'rec-joint-expected';
    const mixedReactionId = 'rec-joint-mixed';
    project.timeline.push(
      {
        id: expectedReactionId,
        actor: bennettId,
        kind: 'damage',
        definition: `${bennettId}-reaction`,
        timeMs: 1000,
        order: 1,
        reactionEvent: {
          family: 'lunar-charged',
          element: 'electro',
          contributors: [
            { actorId: bennettId, qualified: true, crit: 'expected' },
            { actorId: jeanId, qualified: true, crit: 'expected' },
          ],
          jointCrit: jointCritStates,
        },
      },
      {
        id: mixedReactionId,
        actor: bennettId,
        kind: 'damage',
        definition: `${bennettId}-reaction-mixed`,
        timeMs: 1200,
        order: 2,
        reactionEvent: {
          family: 'lunar-charged',
          element: 'electro',
          contributors: [
            { actorId: bennettId, qualified: true, crit: 'critical' },
            { actorId: jeanId, qualified: true, crit: 'expected' },
          ],
          jointCrit: jointCritStates,
        },
      },
    );

    const forced = forceExpectedCritProject(project, [expectedReactionId, mixedReactionId]);
    const forcedExpectedRec = forced.timeline.find(entry => entry.id === expectedReactionId)!;
    const forcedMixedRec = forced.timeline.find(entry => entry.id === mixedReactionId)!;
    expect(forcedExpectedRec.reactionEvent?.jointCrit).toEqual(jointCritStates);
    expect(forcedMixedRec.reactionEvent?.jointCrit).toBeUndefined();
    expect(forcedMixedRec.reactionEvent?.contributors.every(c => c.crit === 'expected')).toBe(true);

    // Swapping Crimson -> Noblesse spawns newly activated 4pc Noblesse buff on draft writeback.
    const draft: Project = structuredClone(project);
    const nextBuild: Build = {
      ...bennettBuild,
      sets: [noblesseSet],
      artifacts: nextNoblesse.map(item => ({ ...item.real!, inventory: null, sourceRefs: [] })),
    };
    applyTimelineCandidateBuildsToDraft(draft, new Map([[bennettId, nextBuild]]));
    expect(draft.buffs!.some(interval => interval.buff.id.includes('noblesse'))).toBe(true);
    expect(draft.buffs!.some(interval => interval.buff.id.includes('bennett'))).toBe(true);
  });
});
