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

const BATCH_6_IDS = [
  'kachina',
  'aether', 'aether-anemo', 'aether-geo', 'aether-electro', 'aether-dendro', 'aether-hydro', 'aether-pyro', 'aether-cryo',
  'lumine', 'lumine-anemo', 'lumine-geo', 'lumine-electro', 'lumine-dendro', 'lumine-hydro', 'lumine-pyro', 'lumine-cryo',
  'manekin', 'manekin-anemo', 'manekin-geo', 'manekin-electro', 'manekin-dendro', 'manekin-hydro', 'manekin-pyro', 'manekin-cryo',
  'manekina', 'manekina-anemo', 'manekina-geo', 'manekina-electro', 'manekina-dendro', 'manekina-hydro', 'manekina-pyro', 'manekina-cryo',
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

describe('Travelers, Kachina, and Manekin character-actions compilation and timeline expansion', () => {
  it('compiles all 33 Traveler, Kachina, and Manekin character-actions cleanly and verifies all spawnsBuffs references exist', async () => {
    for (const id of BATCH_6_IDS) {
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
  }, 45000);

  it('preserves distinct Aether vs Lumine gender normal-attack frames and expands Kachina + Travelers + Manekin cleanly', async () => {
    const project = createTestProject('traveler-kachina-manekin-rotation');
    project.timing = { ...DEFAULT_PROJECT_TIMING, mode: 'optimal', delaysMs: { ...OPTIMAL_ACTION_DELAYS_MS }, autoExpand: true };
    const [kachina, aetherDendro, lumineAnemo, manekinPyro] = await Promise.all([
      addConfiguredActor(project, 'kachina'),
      addConfiguredActor(project, 'aether-dendro'),
      addConfiguredActor(project, 'lumine-anemo'),
      addConfiguredActor(project, 'manekin-pyro'),
    ]);

    // Verify Aether (gender 0) and Lumine (gender 1) keep distinct N1 animation frames (28f vs 32f)
    const aetherN1 = aetherDendro.actions.actions.find(a => a.kind === 'normal' && a.variant === 'a1')!;
    const lumineN1 = lumineAnemo.actions.actions.find(a => a.kind === 'normal' && a.variant === 'a1')!;
    expect(aetherN1.frames?.anim).toBe(28);
    expect(lumineN1.frames?.anim).toBe(32);

    const kaE = addTestAction(project, kachina.actorId, 'kachina.skill', 0, { actionKind: 'skill', actionVariant: 'tap' });
    const kaQ = addTestAction(project, kachina.actorId, 'kachina.burst', 800, { actionKind: 'burst', actionVariant: 'burst' });
    const aeQ = addTestAction(project, aetherDendro.actorId, 'aether-dendro.burst', 2200, { actionKind: 'burst', actionVariant: 'burst' });
    const luQ = addTestAction(project, lumineAnemo.actorId, 'lumine-anemo.burst', 3800, { actionKind: 'burst', actionVariant: 'burst' });
    const mkE = addTestAction(project, manekinPyro.actorId, 'manekin-pyro.skill', 5600, { actionKind: 'skill', actionVariant: 'tap' });

    const res = spawnAllActions(project);
    expect(projectSchema.safeParse(res.project).success).toBe(true);

    const byRecord = new Map(res.schedule.actions.map(a => [a.actionRecordId, a]));
    expect(byRecord.get(kaE)?.timingSource).toBe('measured');
    expect(byRecord.get(kaQ)?.timingSource).toBe('measured');
    expect(byRecord.get(aeQ)?.timingSource).toBe('measured');
    expect(byRecord.get(luQ)?.timingSource).toBe('measured');
    expect(byRecord.get(mkE)?.timingSource).toBe('estimated');

    // Kachina E: 6 Turbo Twirly ticks; Q: 1 field cast hit
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === kaE)).toHaveLength(6);
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === kaQ)).toHaveLength(1);
    // Aether-Dendro Q: 8 C0 Lea Lotus Lamp ticks
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === aeQ)).toHaveLength(8);
    // Lumine-Anemo Q: 9 tornado ticks
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === luQ)).toHaveLength(9);
    // Manekin-Pyro E: expands 1 estimated hit cleanly
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === mkE)).toHaveLength(1);

    const evaluated = evaluateTimeline(res.project);
    expect(evaluated.diagnostics.filter(d => STRUCTURAL_ERROR_CODES.has(d.code))).toEqual([]);
  }, 25000);
});
