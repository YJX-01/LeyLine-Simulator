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

const BATCH_4_5_IDS = [
  'kamisatoayaka', 'yoimiya', 'sayu', 'kujousara', 'sangonomiyakokomi',
  'thoma', 'aratakiitto', 'gorou', 'yunjin', 'yaemiko', 'kamisatoayato',
  'kukishinobu', 'shikanoinheizou',
  'albedo', 'aloy', 'amber', 'barbara', 'beidou', 'chongyun', 'diluc',
  'diona', 'eula', 'ganyu', 'jean', 'kaeya', 'keqing', 'klee', 'lisa',
  'mona', 'ningguang', 'noelle', 'qiqi', 'razor', 'rosaria', 'tartaglia',
  'venti', 'xiao', 'xinyan', 'yanfei',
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

describe('Mondstadt, Liyue, and Inazuma roster character-actions compilation and timeline expansion', () => {
  it('compiles all 39 Mondstadt, Liyue, and Inazuma character-actions cleanly and verifies all spawnsBuffs references exist', async () => {
    for (const id of BATCH_4_5_IDS) {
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

  it('expands Inazuma summons, multi-hit bursts, and evict-oldest totems (Ayaka + Kokomi + Yae + Ayato)', async () => {
    const project = createTestProject('inazuma-summon-rotation');
    project.timing = { ...DEFAULT_PROJECT_TIMING, mode: 'optimal', delaysMs: { ...OPTIMAL_ACTION_DELAYS_MS }, autoExpand: true };
    const [ayaka, kokomi, yae, ayato] = await Promise.all([
      addConfiguredActor(project, 'kamisatoayaka'),
      addConfiguredActor(project, 'sangonomiyakokomi'),
      addConfiguredActor(project, 'yaemiko'),
      addConfiguredActor(project, 'kamisatoayato'),
    ]);

    const ayE = addTestAction(project, ayaka.actorId, 'kamisatoayaka.skill', 0, { actionKind: 'skill', actionVariant: 'tap' });
    const ayQ = addTestAction(project, ayaka.actorId, 'kamisatoayaka.burst', 800, { actionKind: 'burst', actionVariant: 'burst' });
    const koE = addTestAction(project, kokomi.actorId, 'sangonomiyakokomi.skill', 2600, { actionKind: 'skill', actionVariant: 'tap' });
    const yaE = addTestAction(project, yae.actorId, 'yaemiko.skill', 3600, { actionKind: 'skill', actionVariant: 'tap' });
    const yaQ = addTestAction(project, yae.actorId, 'yaemiko.burst', 4400, { actionKind: 'burst', actionVariant: 'burst' });
    const atQ = addTestAction(project, ayato.actorId, 'kamisatoayato.burst', 6600, { actionKind: 'burst', actionVariant: 'burst' });

    const res = spawnAllActions(project);
    expect(projectSchema.safeParse(res.project).success).toBe(true);
    expect(res.schedule.actions.every(a => a.timingSource === 'measured')).toBe(true);

    // Ayaka E 1 hit + Q 19 cutting ticks + 1 bloom = 20
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === ayE)).toHaveLength(1);
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === ayQ)).toHaveLength(20);
    // Kokomi E 7 Jellyfish ticks
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === koE)).toHaveLength(7);
    // Yae E 5 totem ticks; Q 1 initial + 3 Tenko Thunderbolts = 4
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === yaE)).toHaveLength(5);
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === yaQ)).toHaveLength(4);
    // Ayato Q 36 bloomwater blade ticks
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === atQ)).toHaveLength(36);

    const evaluated = evaluateTimeline(res.project);
    expect(evaluated.diagnostics.filter(d => STRUCTURAL_ERROR_CODES.has(d.code))).toEqual([]);
  }, 25000);

  it('expands classic 1.x delayed detonations and multi-tick bursts (Ganyu + Venti + Eula + Rosaria)', async () => {
    const project = createTestProject('batch5-mondstadt-liyue');
    project.timing = { ...DEFAULT_PROJECT_TIMING, mode: 'optimal', delaysMs: { ...OPTIMAL_ACTION_DELAYS_MS }, autoExpand: true };
    const [ganyu, venti, eula, rosaria] = await Promise.all([
      addConfiguredActor(project, 'ganyu'),
      addConfiguredActor(project, 'venti'),
      addConfiguredActor(project, 'eula'),
      addConfiguredActor(project, 'rosaria'),
    ]);

    const gaAim = addTestAction(project, ganyu.actorId, 'ganyu.normal', 0, { actionKind: 'aim', actionVariant: 'aim' });
    const gaQ = addTestAction(project, ganyu.actorId, 'ganyu.burst', 2000, { actionKind: 'burst', actionVariant: 'burst' });
    const veE = addTestAction(project, venti.actorId, 'venti.skill', 4200, { actionKind: 'skill', actionVariant: 'tap' });
    const veQ = addTestAction(project, venti.actorId, 'venti.burst', 5200, { actionKind: 'burst', actionVariant: 'burst' });
    const euQ = addTestAction(project, eula.actorId, 'eula.burst', 7000, { actionKind: 'burst', actionVariant: 'burst' });
    const roE = addTestAction(project, rosaria.actorId, 'rosaria.skill', 9000, { actionKind: 'skill', actionVariant: 'tap' });
    const roQ = addTestAction(project, rosaria.actorId, 'rosaria.burst', 9800, { actionKind: 'burst', actionVariant: 'burst' });

    const res = spawnAllActions(project);
    expect(projectSchema.safeParse(res.project).success).toBe(true);
    expect(res.schedule.actions.every(a => a.timingSource === 'measured')).toBe(true);

    // Ganyu Lv.2 Aim: 1 Frostflake Arrow + 1 delayed Bloom = 2; Q: 50 icicles
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === gaAim)).toHaveLength(2);
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === gaQ)).toHaveLength(50);
    // Venti E: 3 Anemo particles; Q: 20 Stormeye ticks
    expect(res.schedule.particles.some(p => p.actionRecordId === veE && p.element === 'anemo' && p.expectedCount === 3)).toBe(true);
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === veQ)).toHaveLength(20);
    // Eula Q: 1 Cryo slash + 1 delayed Lightfall Sword explosion = 2
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === euQ)).toHaveLength(2);
    // Rosaria E: 2 Cryo hits + 3 particles; Q: 2 initial hits + 4 C0 Ice Lance ticks = 6
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === roE)).toHaveLength(2);
    expect(res.schedule.particles.some(p => p.actionRecordId === roE && p.element === 'cryo' && p.expectedCount === 3)).toBe(true);
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === roQ)).toHaveLength(6);

    const evaluated = evaluateTimeline(res.project);
    expect(evaluated.diagnostics.filter(d => STRUCTURAL_ERROR_CODES.has(d.code))).toEqual([]);
  }, 25000);
});
