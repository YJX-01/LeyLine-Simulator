import { describe, expect, it } from 'vitest';
import { compileCharacterActions, evaluateTimeline, spawnActionChildren, summarizeTimelineSchedule } from '@leyline/engine';
import { getCharacter, getCharacterActions } from '@leyline/game-data';
import {
  characterActionsDefinitionSchema,
  DEFAULT_PROJECT_TIMING,
  OPTIMAL_ACTION_DELAYS_MS,
  projectSchema,
  type Build,
  type CharacterActionsDefinition,
  type Project,
} from '@leyline/schema';
import { addTestAction, addTestActor, createTestProject, loadTestBuild } from '../../../helpers/timeline-action-fixture';

const WEAPON_BY_TYPE: Record<string, string> = {
  WEAPON_SWORD_ONE_HAND: 'favoniussword',
  WEAPON_CLAYMORE: 'favoniusgreatsword',
  WEAPON_POLE: 'favoniuslance',
  WEAPON_CATALYST: 'favoniuscodex',
  WEAPON_BOW: 'favoniuswarbow',
};

const BATCH_3_IDS = [
  'lyney', 'lynette', 'freminet', 'wriothesley', 'charlotte',
  'tighnari', 'collei', 'dori', 'cyno', 'candace',
  'nilou', 'layla', 'wanderer', 'yaoyao', 'dehya',
  'mika', 'baizhu', 'kaveh', 'kirara', 'sethos',
] as const;

const STRUCTURAL_ERROR_CODES = new Set([
  'invalid-input',
  'missing-reference',
  'duplicate-id',
  'cycle',
  'unit',
  'arithmetic',
  'stale-revision',
]);

function attachActionState(project: Project, actorId: string, actions: CharacterActionsDefinition): void {
  const sm = actions.calculation.bundle.stateMachines[0];
  project.actionStates = [
    ...(project.actionStates ?? []),
    {
      actorId,
      startMs: 0,
      actions,
      initial: Object.fromEntries(sm.states.map(state => [state.key, { value: state.inactiveValue, expiresAtMs: null }])),
    },
  ];
}

async function addConfiguredActor(project: Project, charId: string): Promise<{ actorId: string; build: Build; actions: CharacterActionsDefinition }> {
  const character = await getCharacter(charId);
  const weaponId = WEAPON_BY_TYPE[character.identity.weaponType] ?? 'favoniussword';
  const build = await loadTestBuild(charId, weaponId);
  const actions = await getCharacterActions(build.character);
  if (!actions) throw new Error(`Missing official character-actions for ${charId}`);
  const actorId = addTestActor(project, build, charId, character.identity.name);
  attachActionState(project, actorId, actions);
  return { actorId, build, actions };
}

function spawnAllActions(project: Project) {
  const clone = JSON.parse(JSON.stringify(project)) as Project;
  const actionIds = clone.timeline.filter(r => r.kind === 'action').map(r => r.id);
  const spawned = spawnActionChildren(clone, actionIds);
  return { project: clone, schedule: summarizeTimelineSchedule(clone), spawned };
}

describe('Fontaine and Sumeru roster character-actions compilation and timeline expansion', () => {
  it('compiles all 20 Fontaine and Sumeru character-actions cleanly and verifies all spawnsBuffs references exist', async () => {
    for (const id of BATCH_3_IDS) {
      const character = await getCharacter(id);
      const actions = await getCharacterActions(character);
      expect(actions, `${id} should provide official character-actions`).not.toBeNull();
      const parsed = characterActionsDefinitionSchema.safeParse(actions);
      expect(parsed.success, `${id} schema validation failed`).toBe(true);
      const compiled = compileCharacterActions(actions, character);
      expect(compiled.ok, `${id} compileCharacterActions failed: ${JSON.stringify(compiled.diagnostics)}`).toBe(true);

      const knownBuffIds = new Set(
        (character.calculation.bundle.effects ?? []).map(eff => eff.buff?.id ?? eff.identity.id),
      );
      for (const action of actions!.actions) {
        for (const spawn of action.spawnsBuffs ?? []) {
          expect(knownBuffIds.has(spawn.buff.id), `${id}:${action.id} spawns unknown buff ${spawn.buff.id}`).toBe(true);
        }
        for (const [vk, variant] of Object.entries(action.variants ?? {})) {
          for (const spawn of variant.spawnsBuffs ?? []) {
            expect(knownBuffIds.has(spawn.buff.id), `${id}:${action.id}[${vk}] spawns unknown buff ${spawn.buff.id}`).toBe(true);
          }
        }
      }
    }
  }, 30000);

  it('expands Fontaine team (Lyney + Lynette + Wriothesley + Charlotte) summons, particles, and Arkhe hits', async () => {
    const project = createTestProject('fontaine-arkhe-rotation');
    project.timing = { ...DEFAULT_PROJECT_TIMING, mode: 'optimal', delaysMs: { ...OPTIMAL_ACTION_DELAYS_MS }, autoExpand: true };
    const [lyney, lynette, wriothesley, charlotte] = await Promise.all([
      addConfiguredActor(project, 'lyney'),
      addConfiguredActor(project, 'lynette'),
      addConfiguredActor(project, 'wriothesley'),
      addConfiguredActor(project, 'charlotte'),
    ]);

    const lnE = addTestAction(project, lynette.actorId, 'lynette.skill', 0, { actionKind: 'skill', actionVariant: 'tap' });
    const lnQ = addTestAction(project, lynette.actorId, 'lynette.burst', 800, { actionKind: 'burst', actionVariant: 'burst' });
    const chE = addTestAction(project, charlotte.actorId, 'charlotte.skill', 2400, { actionKind: 'skill', actionVariant: 'tap' });
    const chQ = addTestAction(project, charlotte.actorId, 'charlotte.burst', 3200, { actionKind: 'burst', actionVariant: 'burst' });
    const lyE = addTestAction(project, lyney.actorId, 'lyney.skill', 5000, { actionKind: 'skill', actionVariant: 'tap' });
    const wrQ = addTestAction(project, wriothesley.actorId, 'wriothesley.burst', 6000, { actionKind: 'burst', actionVariant: 'burst' });

    const res = spawnAllActions(project);
    expect(projectSchema.safeParse(res.project).success).toBe(true);
    expect(res.schedule.actions.every(a => a.timingSource === 'measured')).toBe(true);

    // Lynette E: 1 thrust + 1 Arkhe surging blade = 2 + 4 Anemo particles; Q: 1 initial + 11 box + 5 vivid = 17
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === lnE)).toHaveLength(2);
    expect(res.schedule.particles.some(p => p.actionRecordId === lnE && p.element === 'anemo' && p.expectedCount === 4)).toBe(true);
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === lnQ)).toHaveLength(17);
    // Charlotte E tap: 1 hit + 4 silhouette ticks = 5 + 3 Cryo particles; Q: 1 initial + 8 field ticks = 9
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === chE)).toHaveLength(5);
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === chQ)).toHaveLength(9);
    // Lyney E: 5 Pyro particles; Wriothesley Q: 5 slashes + 1 Arkhe surging blade = 6
    expect(res.schedule.particles.some(p => p.actionRecordId === lyE && p.element === 'pyro' && p.expectedCount === 5)).toBe(true);
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === wrQ)).toHaveLength(6);

    const evaluated = evaluateTimeline(res.project);
    expect(evaluated.diagnostics.filter(d => STRUCTURAL_ERROR_CODES.has(d.code))).toEqual([]);
  }, 25000);

  it('expands Sumeru team (Tighnari + Collei + Baizhu + Wanderer) multi-hits, summons, and stances', async () => {
    const project = createTestProject('batch3-sumeru');
    project.timing = { ...DEFAULT_PROJECT_TIMING, mode: 'optimal', delaysMs: { ...OPTIMAL_ACTION_DELAYS_MS }, autoExpand: true };
    const [tighnari, collei, baizhu, wanderer] = await Promise.all([
      addConfiguredActor(project, 'tighnari'),
      addConfiguredActor(project, 'collei'),
      addConfiguredActor(project, 'baizhu'),
      addConfiguredActor(project, 'wanderer'),
    ]);

    const tiQ = addTestAction(project, tighnari.actorId, 'tighnari.burst', 0, { actionKind: 'burst', actionVariant: 'burst' });
    const coE = addTestAction(project, collei.actorId, 'collei.skill', 2000, { actionKind: 'skill', actionVariant: 'tap' });
    const coQ = addTestAction(project, collei.actorId, 'collei.burst', 3000, { actionKind: 'burst', actionVariant: 'burst' });
    const bzE = addTestAction(project, baizhu.actorId, 'baizhu.skill', 4500, { actionKind: 'skill', actionVariant: 'tap' });
    const bzQ = addTestAction(project, baizhu.actorId, 'baizhu.burst', 5500, { actionKind: 'burst', actionVariant: 'burst' });
    const waQ = addTestAction(project, wanderer.actorId, 'wanderer.burst', 7500, { actionKind: 'burst', actionVariant: 'burst' });

    const res = spawnAllActions(project);
    expect(projectSchema.safeParse(res.project).success).toBe(true);
    expect(res.schedule.actions.every(a => a.timingSource === 'measured')).toBe(true);

    // Tighnari Q: 6 + 6 = 12 Tanglevine Shafts
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === tiQ)).toHaveLength(12);
    // Collei E: 2 boomerang hits (+ 2 A1 sprout ticks = 4) + 3 Dendro particles; Q: 1 explosion + 12 Cuilein-Anbar ticks = 13
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === coE).length).toBeGreaterThanOrEqual(2);
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === coQ)).toHaveLength(13);
    // Baizhu E: 3 Gossamer Sprite hits; Q: 6 Spiritvein ticks
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === bzE)).toHaveLength(3);
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === bzQ)).toHaveLength(6);
    // Wanderer Q: 5 Anemo hits
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === waQ)).toHaveLength(5);

    const evaluated = evaluateTimeline(res.project);
    expect(evaluated.diagnostics.filter(d => STRUCTURAL_ERROR_CODES.has(d.code))).toEqual([]);
  }, 25000);
});
