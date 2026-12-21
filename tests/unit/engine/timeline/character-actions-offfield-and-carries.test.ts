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

const BATCH_1_IDS = [
  'xiangling', 'xingqiu', 'yelan', 'nahida', 'fischl', 'sucrose',
  'zhongli', 'raidenshogun', 'neuvillette', 'arlecchino', 'hutao', 'alhaitham',
  'navia', 'clorinde', 'xianyun', 'chevreuse', 'faruzan', 'shenhe',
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

describe('off-field and carry roster character-actions compilation and timeline expansion', () => {
  it('compiles all 18 off-field and carry character-actions cleanly and verifies all spawnsBuffs references exist', async () => {
    for (const id of BATCH_1_IDS) {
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

  it('expands off-field summons, particles, and buffs for Xiangling + Xingqiu + Fischl + Sucrose', async () => {
    const project = createTestProject('offfield-core-rotation');
    project.timing = { ...DEFAULT_PROJECT_TIMING, mode: 'optimal', delaysMs: { ...OPTIMAL_ACTION_DELAYS_MS }, autoExpand: true };
    const [xiangling, xingqiu, fischl, sucrose] = await Promise.all([
      addConfiguredActor(project, 'xiangling'),
      addConfiguredActor(project, 'xingqiu'),
      addConfiguredActor(project, 'fischl'),
      addConfiguredActor(project, 'sucrose'),
    ]);

    const xlE = addTestAction(project, xiangling.actorId, 'xiangling.skill', 0, { actionKind: 'skill', actionVariant: 'tap' });
    const xlQ = addTestAction(project, xiangling.actorId, 'xiangling.burst', 800, { actionKind: 'burst', actionVariant: 'burst' });
    const xqE = addTestAction(project, xingqiu.actorId, 'xingqiu.skill', 2200, { actionKind: 'skill', actionVariant: 'tap' });
    const fiE = addTestAction(project, fischl.actorId, 'fischl.skill', 3400, { actionKind: 'skill', actionVariant: 'tap' });
    const suE = addTestAction(project, sucrose.actorId, 'sucrose.skill', 4500, { actionKind: 'skill', actionVariant: 'tap' });
    const suQ = addTestAction(project, sucrose.actorId, 'sucrose.burst', 5500, { actionKind: 'burst', actionVariant: 'burst' });

    const res = spawnAllActions(project);
    expect(projectSchema.safeParse(res.project).success).toBe(true);
    expect(res.schedule.actions.every(a => a.timingSource === 'measured')).toBe(true);

    // Xiangling Guoba 4 ticks; Burst 3 swings + 9 C0 Pyronado ticks
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === xlE)).toHaveLength(4);
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === xlQ)).toHaveLength(12);
    // Xingqiu E 2 slashes + 5 Hydro particles
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === xqE)).toHaveLength(2);
    expect(res.schedule.particles.some(p => p.actionRecordId === xqE && p.element === 'hydro' && p.expectedCount === 5)).toBe(true);
    // Fischl E 1 summon hit + 10 C0 Oz ticks
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === fiE)).toHaveLength(11);
    // Sucrose E 1 hit + 4 Anemo particles; Q 3 C0 ticks
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === suE)).toHaveLength(1);
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === suQ)).toHaveLength(3);

    const evaluated = evaluateTimeline(res.project);
    expect(evaluated.diagnostics.filter(d => STRUCTURAL_ERROR_CODES.has(d.code))).toEqual([]);
  }, 25000);

  it('expands stance, channeling, and multi-hit actions for Raiden + Neuvillette + Navia + Shenhe', async () => {
    const project = createTestProject('batch1-stance-and-supports');
    project.timing = { ...DEFAULT_PROJECT_TIMING, mode: 'optimal', delaysMs: { ...OPTIMAL_ACTION_DELAYS_MS }, autoExpand: true };
    const [raiden, neuvillette, navia, shenhe] = await Promise.all([
      addConfiguredActor(project, 'raidenshogun'),
      addConfiguredActor(project, 'neuvillette'),
      addConfiguredActor(project, 'navia'),
      addConfiguredActor(project, 'shenhe'),
    ]);

    const eiE = addTestAction(project, raiden.actorId, 'raidenshogun.skill', 0, { actionKind: 'skill', actionVariant: 'tap' });
    const eiQ = addTestAction(project, raiden.actorId, 'raidenshogun.burst', 800, { actionKind: 'burst', actionVariant: 'burst' });
    const nvCA = addTestAction(project, neuvillette.actorId, 'neuvillette.normal', 3000, { actionId: 'neuvillette.charged.judgment', actionKind: 'charged' });
    const naQ = addTestAction(project, navia.actorId, 'navia.burst', 6500, { actionKind: 'burst', actionVariant: 'burst' });
    const shE = addTestAction(project, shenhe.actorId, 'shenhe.skill', 8500, { actionKind: 'skill', actionVariant: 'hold' });
    const shQ = addTestAction(project, shenhe.actorId, 'shenhe.burst', 9800, { actionKind: 'burst', actionVariant: 'burst' });

    const res = spawnAllActions(project);
    expect(projectSchema.safeParse(res.project).success).toBe(true);
    expect(res.schedule.actions.every(a => a.timingSource === 'measured')).toBe(true);

    // Raiden E initial hit + Eye summon ticks; Q initial slash
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === eiE).length).toBeGreaterThanOrEqual(20);
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === eiQ)).toHaveLength(1);
    // Neuvillette Equitable Judgment expands 8 water beam hits
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === nvCA)).toHaveLength(8);
    // Navia Q initial hit + 17 artillery ticks
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === naQ)).toHaveLength(18);
    // Shenhe Hold E 1 hit + 4 Cryo particles; Q initial hit + 12 C0 field ticks
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === shE)).toHaveLength(1);
    expect(res.schedule.particles.some(p => p.actionRecordId === shE && p.element === 'cryo' && p.expectedCount === 4)).toBe(true);
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === shQ)).toHaveLength(13);

    const evaluated = evaluateTimeline(res.project);
    expect(evaluated.diagnostics.filter(d => STRUCTURAL_ERROR_CODES.has(d.code))).toEqual([]);
  }, 25000);
});
