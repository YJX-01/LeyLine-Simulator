import { beforeAll, describe, expect, it } from 'vitest';
import { evaluateTimeline, spawnActionChildren, summarizeTimelineSchedule } from '@leyline/engine';
import {
  DATA_VERSION,
  getArtifactMain,
  getBuildSources,
  getCharacter,
  getCharacterActions,
  getWeapon,
  loadCatalog,
} from '@leyline/game-data';
import {
  APP_VERSION,
  DEFAULT_COMBAT_BASELINE,
  DEFAULT_PROJECT_TIMING,
  OPTIMAL_ACTION_DELAYS_MS,
  projectSchema,
  type Build,
  type Project,
  type WeaponDefinition,
} from '@leyline/schema';
import { addTestAction, addTestActor, createTestProject } from '../../../helpers/timeline-action-fixture';

const WEAPON_BY_TYPE: Record<string, string> = {
  WEAPON_SWORD_ONE_HAND: 'favoniussword',
  WEAPON_CLAYMORE: 'favoniusgreatsword',
  WEAPON_POLE: 'favoniuslance',
  WEAPON_CATALYST: 'favoniuscodex',
  WEAPON_BOW: 'favoniuswarbow',
};

let catalog: Awaited<ReturnType<typeof loadCatalog>>;
let artifactMain: Awaited<ReturnType<typeof getArtifactMain>>;
let buildSources: Awaited<ReturnType<typeof getBuildSources>>;
const weaponsByType = new Map<string, WeaponDefinition>();

beforeAll(async () => {
  [catalog, artifactMain, buildSources] = await Promise.all([
    loadCatalog(),
    getArtifactMain(),
    getBuildSources(),
  ]);
  const loadedWeapons = await Promise.all(
    Object.entries(WEAPON_BY_TYPE).map(async ([type, id]) => [type, await getWeapon(id)] as const),
  );
  for (const [type, weapon] of loadedWeapons) weaponsByType.set(type, weapon);
}, 30000);

function makeBuild(character: Awaited<ReturnType<typeof getCharacter>>): Build {
  const weapon = weaponsByType.get(character.identity.weaponType) ?? weaponsByType.get('WEAPON_SWORD_ONE_HAND')!;
  return {
    schemaVersion: APP_VERSION,
    kind: 'calculation-build',
    dataVersion: character.dataVersion ?? DATA_VERSION,
    character,
    weapon,
    sets: [],
    artifacts: [],
    artifactMain,
    ...buildSources,
    level: 90,
    ascension: 6,
    constellation: 0,
    talents: { normal: 9, skill: 9, burst: 9 },
    weaponLevel: 90,
    weaponAscension: 6,
    refinement: 1,
  };
}

describe('All 154 characters: record A / E / Q -> spawnActionChildren -> evaluateTimeline', () => {
  it('spawns calculable derived hits and evaluates finite damage for all 154 characters across A / E / Q', async () => {
    const entries = catalog.characters;
    expect(entries.length).toBe(154);

    const failures: string[] = [];
    let withActionsCount = 0;
    let withoutActionsCount = 0;
    let totalActionsChecked = 0;
    let totalDamagePointsEvaluated = 0;

    for (const entry of entries) {
      const character = await getCharacter(entry.id);
      const build = makeBuild(character);

      const project: Project = createTestProject(`all-154-${entry.id}`);
      project.combatBaseline = { ...DEFAULT_COMBAT_BASELINE };
      project.buffs = [];
      project.timing = { ...DEFAULT_PROJECT_TIMING, mode: 'optimal', delaysMs: { ...OPTIMAL_ACTION_DELAYS_MS } };
      const actorId = addTestActor(project, build, entry.id, character.identity.name);

      const officialActions = await getCharacterActions(character);
      if (officialActions) {
        withActionsCount++;
        const sm = officialActions.calculation.bundle.stateMachines[0];
        project.actionStates = [{
          actorId,
          startMs: 0,
          actions: officialActions,
          initial: Object.fromEntries(sm.states.map(state => [state.key, { value: state.inactiveValue, expiresAtMs: null }])),
        }];
      } else {
        withoutActionsCount++;
      }

      const probes: { category: 'normal' | 'skill' | 'burst'; kind: 'normal' | 'skill' | 'burst'; variant: string; timeMs: number }[] = [
        { category: 'normal', kind: 'normal', variant: 'a1', timeMs: 0 },
        { category: 'skill', kind: 'skill', variant: 'tap', timeMs: 1000 },
        { category: 'burst', kind: 'burst', variant: 'burst', timeMs: 2500 },
      ];

      const actionIds: string[] = [];
      const expectedDamagingActionIds: string[] = [];
      for (const probe of probes) {
        const talent = character.talents.find(t => t.category === probe.category);
        if (!talent) continue;
        const actionId = addTestAction(project, actorId, talent.id, probe.timeMs, {
          actionKind: probe.kind,
          actionVariant: probe.variant,
        });
        actionIds.push(actionId);
        totalActionsChecked++;
        if (!talent.noIndependentDamage && talent.hits.length > 0) {
          expectedDamagingActionIds.push(actionId);
        }
      }

      if (!actionIds.length) continue;

      const spawned = spawnActionChildren(project, actionIds);
      const schemaCheck = projectSchema.safeParse(project);
      if (!schemaCheck.success) {
        failures.push(`${entry.id}: schema invalid (${schemaCheck.error.issues[0]?.message})`);
        continue;
      }

      for (const actId of expectedDamagingActionIds) {
        const actRecord = project.timeline.find(r => r.id === actId)!;
        const hits = project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === actId);
        if (!officialActions && hits.length === 0) {
          failures.push(`${entry.id}/${actRecord.actionKind}: expected spawned hit(s) for frameless character, got 0`);
        }
      }

      const evaluated = evaluateTimeline(project);
      if (evaluated.status !== 'complete') {
        failures.push(`${entry.id}: status=${evaluated.status}, diagnostics=${JSON.stringify(evaluated.diagnostics.slice(0, 2))}`);
        continue;
      }
      if (!evaluated.schedule || evaluated.schedule.actions.length !== actionIds.length || evaluated.schedule.conflicts.length !== 0) {
        failures.push(`${entry.id}: invalid readonly schedule`);
        continue;
      }

      const spawnedHits = spawned.spawnedRecords.filter(r => r.kind === 'damage');
      const pointsById = new Map(evaluated.points.map(point => [point.id, point]));
      for (const hit of spawnedHits) {
        const point = pointsById.get(hit.id);
        if (!point) {
          failures.push(`${entry.id}: missing evaluated point for spawned hit ${hit.id}`);
          continue;
        }
        if (typeof point.value !== 'number' || !Number.isFinite(point.value) || point.value < 0) {
          failures.push(`${entry.id}: point ${point.id} has non-finite/null value (${String(point.value)})`);
        }
      }
      for (const point of evaluated.points) {
        if (typeof point.value !== 'number' || !Number.isFinite(point.value) || point.value < 0) {
          failures.push(`${entry.id}: extra point ${point.id} has non-finite/null value (${String(point.value)})`);
        }
      }
      totalDamagePointsEvaluated += evaluated.points.length;
    }

    expect(withActionsCount).toBe(30);
    expect(withoutActionsCount).toBe(124);
    expect(failures).toEqual([]);
    expect(totalActionsChecked).toBeGreaterThanOrEqual(450);
    expect(totalDamagePointsEvaluated).toBeGreaterThanOrEqual(400);
  }, 60000);

  it('guarantees one-shot spawn without resurrecting deleted children or altering prior actions on subsequent spawns', async () => {
    const bennett = await getCharacter('bennett');
    const build = makeBuild(bennett);
    const actions = (await getCharacterActions(bennett))!;
    const sm = actions.calculation.bundle.stateMachines[0];

    const project: Project = createTestProject('one-shot-nle');
    project.combatBaseline = { ...DEFAULT_COMBAT_BASELINE };
    project.buffs = [];
    project.timing = { ...DEFAULT_PROJECT_TIMING, mode: 'optimal', delaysMs: { ...OPTIMAL_ACTION_DELAYS_MS } };
    const bid = addTestActor(project, build, 'bennett', '班尼特');
    project.actionStates = [{
      actorId: bid,
      startMs: 0,
      actions,
      initial: Object.fromEntries(sm.states.map(state => [state.key, { value: state.inactiveValue, expiresAtMs: null }])),
    }];

    // 1. Add E1 -> one-shot spawns hit + particle
    const e1 = addTestAction(project, bid, 'bennett.skill', 0, { actionKind: 'skill', actionVariant: 'tap' });
    const s1 = spawnActionChildren(project, [e1]);
    const e1Hit = s1.spawnedRecords.find(r => r.kind === 'damage')!;
    const e1Particle = s1.spawnedRecords.find(r => Boolean(r.derivedParticle))!;
    expect(e1Hit).toBeDefined();
    expect(e1Particle).toBeDefined();

    // 2. Delete e1Hit alone -> evaluateTimeline must NOT resurrect it
    project.timeline = project.timeline.filter(r => r.id !== e1Hit.id);
    const afterDelete = evaluateTimeline(project);
    expect(afterDelete.points).toHaveLength(0);
    expect(project.timeline.some(r => r.id === e1Hit.id)).toBe(false);

    // 3. Add Q1 -> spawnActionChildren([q1]) spawns Q1 hit + buffs without touching or resurrecting E1's deleted hit!
    const q1 = addTestAction(project, bid, 'bennett.burst', 1000, { actionKind: 'burst', actionVariant: 'burst' });
    const s2 = spawnActionChildren(project, [q1]);
    expect(s2.spawnedRecords.some(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === q1)).toBe(true);
    expect(project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === e1)).toHaveLength(0);

    const schedule = summarizeTimelineSchedule(project);
    expect(schedule.actions).toHaveLength(2);
    expect(schedule.conflicts).toEqual([]);
    const finalEval = evaluateTimeline(project);
    expect(finalEval.status).toBe('complete');
    expect(finalEval.points).toHaveLength(1);
    expect(finalEval.points[0].value).toBeGreaterThan(0);
  }, 20000);
});
