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

const BATCH_2_IDS = [
  'mualani', 'kinich', 'chasca', 'ororon', 'varesa',
  'iansan', 'ifa', 'lanyan', 'yumemizukimizuki', 'dahlia',
  'emilie', 'sigewinne', 'chiori', 'gaming',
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

describe('Natlan and Fontaine roster character-actions compilation and timeline expansion', () => {
  it('compiles all 14 Natlan and Fontaine character-actions cleanly and verifies all spawnsBuffs references exist', async () => {
    for (const id of BATCH_2_IDS) {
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

  it('expands Natlan Nightsoul & Burning team (Kinich + Emilie + Ororon + Varesa) with exact summons, particles, and special burst', async () => {
    const project = createTestProject('natlan-burning-rotation');
    project.timing = { ...DEFAULT_PROJECT_TIMING, mode: 'optimal', delaysMs: { ...OPTIMAL_ACTION_DELAYS_MS }, autoExpand: true };
    const [kinich, emilie, ororon, varesa] = await Promise.all([
      addConfiguredActor(project, 'kinich'),
      addConfiguredActor(project, 'emilie'),
      addConfiguredActor(project, 'ororon'),
      addConfiguredActor(project, 'varesa'),
    ]);

    const emE = addTestAction(project, emilie.actorId, 'emilie.skill', 0, { actionKind: 'skill', actionVariant: 'tap' });
    const emQ = addTestAction(project, emilie.actorId, 'emilie.burst', 800, { actionKind: 'burst', actionVariant: 'burst' });
    const orE = addTestAction(project, ororon.actorId, 'ororon.skill', 2400, { actionKind: 'skill', actionVariant: 'tap' });
    const orQ = addTestAction(project, ororon.actorId, 'ororon.burst', 3200, { actionKind: 'burst', actionVariant: 'burst' });
    const kiCan = addTestAction(project, kinich.actorId, 'kinich.skill', 4500, { actionId: 'kinich.skill.cannon', actionKind: 'skill' });
    const kiQ = addTestAction(project, kinich.actorId, 'kinich.burst', 5600, { actionKind: 'burst', actionVariant: 'burst' });
    const vaE = addTestAction(project, varesa.actorId, 'varesa.skill', 8600, { actionKind: 'skill', actionVariant: 'tap' });
    const vaSpQ = addTestAction(project, varesa.actorId, 'varesa.burst', 9400, { actionKind: 'burst', actionVariant: 'special-burst' });

    const res = spawnAllActions(project);
    expect(projectSchema.safeParse(res.project).success).toBe(true);
    expect(res.schedule.actions.every(a => a.timingSource === 'measured')).toBe(true);

    // Emilie E: initial hit + 14 lvl1 ticks + 1 Arkhe thorn = 16; Q: 4 C0 lvl3 ticks
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === emE)).toHaveLength(16);
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === emQ)).toHaveLength(4);
    // Ororon E: 1 hit + 3 Electro particles; Q: 1 initial + 9 C0 Supersonic Oculus ticks = 10
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === orE)).toHaveLength(1);
    expect(res.schedule.particles.some(p => p.actionRecordId === orE && p.element === 'electro' && p.expectedCount === 3)).toBe(true);
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === orQ)).toHaveLength(10);
    // Kinich Cannon: 1 hit + 5 Dendro particles; Q: 1 initial + 6 Ajaw ticks = 7
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === kiCan)).toHaveLength(1);
    expect(res.schedule.particles.some(p => p.actionRecordId === kiCan && p.element === 'dendro' && p.expectedCount === 5)).toBe(true);
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === kiQ)).toHaveLength(7);
    // Varesa E + Special Burst (Volcanic Kablam)
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === vaE)).toHaveLength(1);
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === vaSpQ)).toHaveLength(1);

    const evaluated = evaluateTimeline(res.project);
    expect(evaluated.diagnostics.filter(d => STRUCTURAL_ERROR_CODES.has(d.code))).toEqual([]);
  }, 25000);

  it('expands summons, particles, and plunges for Chiori + Sigewinne + Mizuki + Gaming', async () => {
    const project = createTestProject('batch2-summon-and-plunge');
    project.timing = { ...DEFAULT_PROJECT_TIMING, mode: 'optimal', delaysMs: { ...OPTIMAL_ACTION_DELAYS_MS }, autoExpand: true };
    const [chiori, sigewinne, mizuki, gaming] = await Promise.all([
      addConfiguredActor(project, 'chiori'),
      addConfiguredActor(project, 'sigewinne'),
      addConfiguredActor(project, 'yumemizukimizuki'),
      addConfiguredActor(project, 'gaming'),
    ]);

    const chE = addTestAction(project, chiori.actorId, 'chiori.skill', 0, { actionKind: 'skill', actionVariant: 'tap' });
    const siE = addTestAction(project, sigewinne.actorId, 'sigewinne.skill', 1000, { actionKind: 'skill', actionVariant: 'tap' });
    const siQ = addTestAction(project, sigewinne.actorId, 'sigewinne.burst', 2200, { actionKind: 'burst', actionVariant: 'burst' });
    const mzE = addTestAction(project, mizuki.actorId, 'yumemizukimizuki.skill', 7200, { actionKind: 'skill', actionVariant: 'tap' });
    const mzQ = addTestAction(project, mizuki.actorId, 'yumemizukimizuki.burst', 8200, { actionKind: 'burst', actionVariant: 'burst' });
    const gaPl = addTestAction(project, gaming.actorId, 'gaming.skill', 10500, { actionId: 'gaming.plunge.cloudstrider', actionKind: 'plunge' });

    const res = spawnAllActions(project);
    expect(projectSchema.safeParse(res.project).success).toBe(true);
    expect(res.schedule.actions.every(a => a.timingSource === 'measured')).toBe(true);

    // Chiori E: 1 upward sweep + 5 Tamoto ticks = 6
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === chE)).toHaveLength(6);
    // Sigewinne E: 5 C0 bubble bounces + 1 Arkhe blade = 6 + 4 Hydro particles; Q: 6 C0 syringe ticks
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === siE)).toHaveLength(6);
    expect(res.schedule.particles.some(p => p.actionRecordId === siE && p.element === 'hydro' && p.expectedCount === 4)).toBe(true);
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === siQ)).toHaveLength(6);
    // Mizuki E: 1 cast hit + 7 base dreamdrifter cloud ticks = 8; Q: 1 initial + 8 snack ticks = 9
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === mzE)).toHaveLength(8);
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === mzQ)).toHaveLength(9);
    // Gaming Cloudstrider Plunge: 1 hit + 2 Pyro particles
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === gaPl)).toHaveLength(1);
    expect(res.schedule.particles.some(p => p.actionRecordId === gaPl && p.element === 'pyro' && p.expectedCount === 2)).toBe(true);

    const evaluated = evaluateTimeline(res.project);
    expect(evaluated.diagnostics.filter(d => STRUCTURAL_ERROR_CODES.has(d.code))).toEqual([]);
  }, 25000);
});
