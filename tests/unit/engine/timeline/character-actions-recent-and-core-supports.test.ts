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
import { addTestAction, addTestActor, createTestProject, loadTestBuild, makeCustomActionsDef } from '../../../helpers/timeline-action-fixture';

const WEAPON_BY_TYPE: Record<string, string> = {
  WEAPON_SWORD_ONE_HAND: 'favoniussword',
  WEAPON_CLAYMORE: 'favoniusgreatsword',
  WEAPON_POLE: 'favoniuslance',
  WEAPON_CATALYST: 'favoniuscodex',
  WEAPON_BOW: 'favoniuswarbow',
};

const TIER_1_IDS = [
  'odette', 'alyosha', 'sandrone', 'prune', 'nicole', 'varka',
  'vesna', 'vodyanitsa', 'valeriy', 'mitya', 'linnea', 'lohen',
] as const;

const TIER_2_IDS = [
  'columbina', 'flins', 'lauma', 'ineffa', 'zibai',
  'illuga', 'durin', 'jahoda', 'aino', 'nefer',
] as const;

const TIER_3_IDS = [
  'skirk', 'escoffier', 'mavuika', 'citlali',
  'xilonen', 'bennett', 'furina', 'kaedeharakazuha',
] as const;

const ALL_BATCH_IDS = [...TIER_1_IDS, ...TIER_2_IDS, ...TIER_3_IDS] as const;
const FRAMELESS_IDS = new Set<string>(['vesna', 'valeriy', 'mitya', 'lohen']);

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
  spawnActionChildren(clone, actionIds);
  return { project: clone, schedule: summarizeTimelineSchedule(clone) };
}

const STRUCTURAL_ERROR_CODES = new Set([
  'invalid-input',
  'missing-reference',
  'duplicate-id',
  'cycle',
  'unit',
  'arithmetic',
  'stale-revision',
]);

describe('recent and core support character-actions compilation and timeline expansion', () => {
  it('restarts custom summon clocks from a renamed mode and interleaves their declared slot ordinals', async () => {
    const project = createTestProject();
    const build = await loadTestBuild('furina');
    const source = (await getCharacterActions(build.character))!;
    const identity = { id: 'clock-test', namespace: 'custom:clock' };
    build.character = { ...build.character, ...identity, origin: 'custom', metadata: { ...build.character.metadata, ...identity } };

    const cast = structuredClone(source.actions.find(action => action.id === 'furina.skill')!);
    cast.id = 'place-clock';
    cast.sources = ['test.source'];
    cast.summonModeVariant = { mode: 'dormant', variant: 'silent' };
    cast.variants = { silent: cast.variants!.pneuma };
    cast.summonCadences = cast.summonCadences!.slice(0, 2).map((cadence, index) => ({
      ...cadence, id: 'clock-' + index, firstTickOffsetMs: 100 + 200 * index,
      intervalMs: 400, durationMs: 8000, suspendInMode: 'dormant',
      sharedSlot: { key: 'pendulum', stride: 2, offset: index },
    }));
    const toggle = structuredClone(source.actions.find(action => action.id === 'furina.charged')!);
    toggle.id = 'wake-clock';
    toggle.sources = ['test.source'];
    toggle.behavior = { ...toggle.behavior, toggleSummonModeAfterLastHit: { mode: 'dormant', delayMs: 123 } };
    const actions = makeCustomActionsDef(build, [cast, toggle]);
    expect(compileCharacterActions(actions, build.character).diagnostics).toEqual([]);
    const actorId = addTestActor(project, build, 'owner');
    attachActionState(project, actorId, actions);
    const castId = addTestAction(project, actorId, cast.skillId!, 0, { actionId: cast.id, actionVariant: 'silent' });
    expect(spawnAllActions(project).project.timeline.filter(row => row.damage || row.derivedParticle)).toHaveLength(0);
    const toggleId = addTestAction(project, actorId, toggle.skillId!, 1000, { actionId: toggle.id, actionKind: 'charged' });
    const timeline = spawnAllActions(project).project.timeline;
    const impact = timeline.find(row => row.derivedFrom?.actionRecordId === toggleId && row.damage)!;
    const ticks = timeline.filter(row => row.derivedFrom?.actionRecordId === castId && row.damage).sort((a, b) => a.timeMs - b.timeMs);
    expect(ticks.slice(0, 4).map(row => [row.timeMs - impact.timeMs, row.derivedFrom!.slotKey, row.derivedFrom!.ordinal]))
      .toEqual([[223, 'summon:pendulum', 0], [423, 'summon:pendulum', 1], [623, 'summon:pendulum', 2], [823, 'summon:pendulum', 3]]);
  });

  it('compiles all 30 Tier 1–3 official character-actions definitions cleanly against canonical characters', async () => {
    for (const id of ALL_BATCH_IDS) {
      const character = await getCharacter(id);
      const actions = await getCharacterActions(character);
      expect(actions, `${id} should provide official character-actions`).not.toBeNull();
      const parsed = characterActionsDefinitionSchema.safeParse(actions);
      expect(parsed.success, `${id} schema validation failed`).toBe(true);
      const compiled = compileCharacterActions(actions, character);
      expect(compiled.ok, `${id} compileCharacterActions failed: ${JSON.stringify(compiled.diagnostics)}`).toBe(true);
    }
  }, 30000);

  it('keeps frameless 7.x characters honest with null timings and estimated scheduler fallback', async () => {
    for (const id of FRAMELESS_IDS) {
      const project = createTestProject(`frameless-${id}`);
      project.timing = { mode: 'optimal', delaysMs: { ...OPTIMAL_ACTION_DELAYS_MS }, autoExpand: true };
      const { actorId, actions } = await addConfiguredActor(project, id);
      const skillAction = actions.actions.find(a => a.skillId === `${id}.skill`)!;
      expect(skillAction.durationMs).toBeNull();
      expect(skillAction.frames?.anim ?? null).toBeNull();

      addTestAction(project, actorId, `${id}.skill`, 0, { actionId: skillAction.id, actionKind: 'skill' });
      const expanded = spawnAllActions(project);
      expect(projectSchema.safeParse(expanded.project).success).toBe(true);
      expect(expanded.schedule.actions).toHaveLength(1);
      expect(expanded.schedule.actions[0].timingSource).toBe('estimated');
      expect(expanded.schedule.gaps.some(g => g.area === 'timing')).toBe(true);
    }
  }, 20000);

  it('expands Tier 1 7.x stellar/hexerei rotation (Odette + Alyosha + Nicole + Varka) with measured frames, summons, and particles', async () => {
    const project = createTestProject('tier1-stellar-team');
    project.timing = { ...DEFAULT_PROJECT_TIMING, mode: 'optimal', delaysMs: { ...OPTIMAL_ACTION_DELAYS_MS }, autoExpand: true };

    const [odette, alyosha, nicole, varka] = await Promise.all([
      addConfiguredActor(project, 'odette'),
      addConfiguredActor(project, 'alyosha'),
      addConfiguredActor(project, 'nicole'),
      addConfiguredActor(project, 'varka'),
    ]);

    const odE = addTestAction(project, odette.actorId, 'odette.skill', 0, { actionKind: 'skill', actionVariant: 'tap' });
    const odQ = addTestAction(project, odette.actorId, 'odette.burst', 700, { actionKind: 'burst', actionVariant: 'burst' });
    const odCoda = addTestAction(project, odette.actorId, 'odette.skill', 2600, { actionKind: 'skill', actionVariant: 'special-skill' });
    const alE = addTestAction(project, alyosha.actorId, 'alyosha.skill', 4000, { actionKind: 'skill', actionVariant: 'tap' });
    const alQ = addTestAction(project, alyosha.actorId, 'alyosha.burst', 4600, { actionKind: 'burst', actionVariant: 'burst' });
    const niE = addTestAction(project, nicole.actorId, 'nicole.skill', 5600, { actionKind: 'skill', actionVariant: 'tap' });
    const niQ = addTestAction(project, nicole.actorId, 'nicole.burst', 6200, { actionKind: 'burst', actionVariant: 'burst' });
    const vaE = addTestAction(project, varka.actorId, 'varka.skill', 8200, { actionKind: 'skill', actionVariant: 'tap' });
    const vaSpE = addTestAction(project, varka.actorId, 'varka.skill', 9100, { actionKind: 'skill', actionVariant: 'special-skill' });
    const vaQ = addTestAction(project, varka.actorId, 'varka.burst', 10200, { actionKind: 'burst', actionVariant: 'burst' });

    const expanded = spawnAllActions(project);
    expect(projectSchema.safeParse(expanded.project).success).toBe(true);
    expect(expanded.schedule.actions).toHaveLength(10);
    expect(expanded.schedule.actions.every(a => a.timingSource === 'measured')).toBe(true);

    // Odette E anim=42f (700ms), cancel to Q=41f (683ms); Q anim=126f (2100ms), 4 slash hits (3 + 1 final)
    const odESum = expanded.schedule.actions.find(a => a.actionRecordId === odE)!;
    expect(odESum.endMs - odESum.startMs).toBe(700);
    expect(odESum.cancelReadyMs - odESum.startMs).toBe(683);

    const odQHits = expanded.project.timeline.filter(r => r.derivedFrom?.actionRecordId === odQ && r.derivedFrom.slotKey.startsWith('hit:'));
    expect(odQHits).toHaveLength(4);
    const odCodaHits = expanded.project.timeline.filter(r => r.derivedFrom?.actionRecordId === odCoda && r.derivedFrom.slotKey.startsWith('hit:'));
    expect(odCodaHits).toHaveLength(4);

    // Alyosha Q Fulgurite Hunting Field summon ticks + Odette Solo Dance Double summon ticks
    const alSummonTicks = expanded.project.timeline.filter(r => r.derivedFrom?.actionRecordId === alQ && r.derivedFrom.slotKey === 'summon:alyosha.fulgurite-hunting-field');
    expect(alSummonTicks.length).toBeGreaterThanOrEqual(6);
    const odSummonTicks = expanded.project.timeline.filter(r => r.derivedFrom?.actionRecordId === odQ && r.derivedFrom.slotKey === 'summon:odette.solo-dance-double');
    expect(odSummonTicks.length).toBeGreaterThanOrEqual(8);
    for (const tick of odSummonTicks) {
      expect(tick.damage?.hit.hitId).toBe(tick.derivedFrom!.ordinal % 2 ? 'odette.skill.param8' : 'odette.skill.param5');
    }

    // Particles emitted by Odette (5 cryo), Alyosha (5 electro), Nicole (5 pyro), Varka (6 anemo)
    const particleByAction = new Map(expanded.schedule.particles.map(p => [p.actionRecordId, p]));
    expect(particleByAction.get(odE)).toMatchObject({ element: 'cryo', expectedCount: 5 });
    expect(particleByAction.get(alE)).toMatchObject({ element: 'electro', expectedCount: 5 });
    expect(particleByAction.get(niE)).toMatchObject({ element: 'pyro', expectedCount: 5 });
    expect(particleByAction.get(vaE)).toMatchObject({ element: 'anemo', expectedCount: 6 });

    // Varka special E emits 2 hits, Q emits 2 hits; Nicole E/Q emit 1 hit each
    expect(expanded.project.timeline.filter(r => r.derivedFrom?.actionRecordId === vaSpE)).toHaveLength(2);
    expect(expanded.project.timeline.filter(r => r.derivedFrom?.actionRecordId === vaQ)).toHaveLength(2);
    expect(expanded.project.timeline.filter(r => r.derivedFrom?.actionRecordId === niQ)).toHaveLength(1);

    const evaluated = evaluateTimeline(expanded.project);
    expect(evaluated.points.length).toBeGreaterThan(20);
    expect(evaluated.diagnostics.filter(d => STRUCTURAL_ERROR_CODES.has(d.code))).toEqual([]);
  }, 25000);

  it('expands Tier 2 6.x lunar/Nod-Krai rotation (Columbina + Flins + Ineffa + Durin) cleanly', async () => {
    const project = createTestProject('tier2-lunar-team');
    project.timing = { ...DEFAULT_PROJECT_TIMING, mode: 'optimal', delaysMs: { ...OPTIMAL_ACTION_DELAYS_MS }, autoExpand: true };

    const [columbina, flins, ineffa, durin] = await Promise.all([
      addConfiguredActor(project, 'columbina'),
      addConfiguredActor(project, 'flins'),
      addConfiguredActor(project, 'ineffa'),
      addConfiguredActor(project, 'durin'),
    ]);

    const colE = addTestAction(project, columbina.actorId, 'columbina.skill', 0, { actionKind: 'skill', actionVariant: 'tap' });
    const colQ = addTestAction(project, columbina.actorId, 'columbina.burst', 500, { actionKind: 'burst', actionVariant: 'burst' });
    const colCA = addTestAction(project, columbina.actorId, 'columbina.normal', 2600, { actionKind: 'charged', actionVariant: 'moondew-cleanse' });
    const inE = addTestAction(project, ineffa.actorId, 'ineffa.skill', 3500, { actionKind: 'skill', actionVariant: 'tap' });
    const duE = addTestAction(project, durin.actorId, 'durin.skill', 4200, { actionKind: 'skill', actionVariant: 'special-skill' });
    const duQ = addTestAction(project, durin.actorId, 'durin.burst', 5100, { actionKind: 'burst', actionVariant: 'burst' });
    const flE = addTestAction(project, flins.actorId, 'flins.skill', 7000, { actionKind: 'skill', actionVariant: 'special-skill' });
    const flQ = addTestAction(project, flins.actorId, 'flins.burst', 7600, { actionKind: 'burst', actionVariant: 'special-burst' });

    const expanded = spawnAllActions(project);
    expect(projectSchema.safeParse(expanded.project).success).toBe(true);
    expect(expanded.schedule.actions).toHaveLength(8);
    expect(expanded.schedule.actions.every(a => a.timingSource === 'measured')).toBe(true);

    // Columbina Moondew Cleanse variant expands 3 direct Lunar-Bloom hits
    expect(expanded.project.timeline.filter(r => r.derivedFrom?.actionRecordId === colCA)).toHaveLength(3);
    // Columbina Gravity Ripple summon ticks + Ineffa Birgitta summon ticks + Durin Dragon of White Flame cyclic ticks
    expect(expanded.project.timeline.filter(r => r.derivedFrom?.actionRecordId === colE && r.derivedFrom.slotKey === 'summon:columbina.gravity-ripple').length).toBeGreaterThanOrEqual(10);
    expect(expanded.project.timeline.filter(r => r.derivedFrom?.actionRecordId === inE && r.derivedFrom.slotKey === 'summon:ineffa.birgitta').length).toBeGreaterThanOrEqual(8);
    expect(expanded.project.timeline.filter(r => r.derivedFrom?.actionRecordId === duQ && r.derivedFrom.slotKey === 'summon:durin.dragon-of-white-flame').length).toBeGreaterThanOrEqual(15);
    expect(expanded.project.timeline.filter(r => r.derivedFrom?.actionRecordId === colQ)).toHaveLength(1);
    expect(expanded.project.timeline.filter(r => r.derivedFrom?.actionRecordId === flQ)).toHaveLength(1);

    const particleEventsFor = (actionId: string) => expanded.schedule.particles.filter(p => p.actionRecordId === actionId);
    const totalExpectedParticles = (actionId: string) => particleEventsFor(actionId).reduce((sum, p) => sum + p.expectedCount, 0);
    // Columbina E: 67% 1 / 33% 2 -> 1.33 per qualifying tick (3s ICD)
    expect(particleEventsFor(colE).length).toBeGreaterThanOrEqual(6);
    expect(particleEventsFor(colE)[0]).toMatchObject({ element: 'hydro', countMin: 1, countMax: 2 });
    expect(particleEventsFor(colE)[0].expectedCount).toBeCloseTo(1.33, 6);
    // Ineffa E: 10 Birgitta ticks * 0.66 = 6.6 expected Electro particles
    expect(particleEventsFor(inE)).toHaveLength(10);
    expect(totalExpectedParticles(inE)).toBeCloseTo(6.6, 6);
    expect(particleEventsFor(duE)[0]).toMatchObject({ element: 'pyro', expectedCount: 4 });
    expect(particleEventsFor(flE)[0]).toMatchObject({ element: 'electro', expectedCount: 1 });

    const evaluated = evaluateTimeline(expanded.project);
    expect(evaluated.points.length).toBeGreaterThan(30);
    expect(evaluated.diagnostics.filter(d => STRUCTURAL_ERROR_CODES.has(d.code))).toEqual([]);
  }, 25000);

  it('expands Tier 3 5.x core & universal support rotations (Mavuika Melt + Skirk Freeze) with exact particles and summons', async () => {
    const meltProject = createTestProject('tier3-mavuika-melt');
    meltProject.timing = { ...DEFAULT_PROJECT_TIMING, mode: 'optimal', delaysMs: { ...OPTIMAL_ACTION_DELAYS_MS }, autoExpand: true };
    const [mavuika, citlali, xilonen, bennett] = await Promise.all([
      addConfiguredActor(meltProject, 'mavuika'),
      addConfiguredActor(meltProject, 'citlali'),
      addConfiguredActor(meltProject, 'xilonen'),
      addConfiguredActor(meltProject, 'bennett'),
    ]);

    const xiE = addTestAction(meltProject, xilonen.actorId, 'xilonen.skill', 0, { actionKind: 'skill', actionVariant: 'tap' });
    const beE = addTestAction(meltProject, bennett.actorId, 'bennett.skill', 600, { actionKind: 'skill', actionVariant: 'tap' });
    const beQ = addTestAction(meltProject, bennett.actorId, 'bennett.burst', 1300, { actionKind: 'burst', actionVariant: 'burst' });
    const ciE = addTestAction(meltProject, citlali.actorId, 'citlali.skill', 2200, { actionKind: 'skill', actionVariant: 'tap' });
    const ciQ = addTestAction(meltProject, citlali.actorId, 'citlali.burst', 3000, { actionKind: 'burst', actionVariant: 'burst' });
    const maE = addTestAction(meltProject, mavuika.actorId, 'mavuika.skill', 5000, { actionKind: 'skill', actionVariant: 'tap' });
    const maQ = addTestAction(meltProject, mavuika.actorId, 'mavuika.burst', 5500, { actionKind: 'burst', actionVariant: 'burst' });

    const meltRes = spawnAllActions(meltProject);
    expect(projectSchema.safeParse(meltRes.project).success).toBe(true);
    expect(meltRes.schedule.actions.every(a => a.timingSource === 'measured')).toBe(true);

    const meltParticles = new Map(meltRes.schedule.particles.map(p => [p.actionRecordId, p]));
    expect(meltParticles.get(xiE)).toMatchObject({ element: 'geo', expectedCount: 4 });
    // Bennett tap E: 75% 2 / 25% 3 -> 2.25 expected Pyro particles
    expect(meltParticles.get(beE)).toMatchObject({ element: 'pyro', countMin: 2, countMax: 3 });
    expect(meltParticles.get(beE)!.expectedCount).toBeCloseTo(2.25, 6);
    expect(meltParticles.get(beE)!.arriveMs - meltParticles.get(beE)!.spawnMs).toBe(1333);
    expect(meltParticles.get(ciE)).toMatchObject({ element: 'cryo', expectedCount: 5 });
    expect(meltParticles.get(maE)).toMatchObject({ element: 'pyro', expectedCount: 5 });
    expect(meltRes.project.timeline.filter(r => r.derivedFrom?.actionRecordId === ciQ)).toHaveLength(2);
    expect(meltRes.project.timeline.filter(r => r.derivedFrom?.actionRecordId === beQ)).toHaveLength(1);
    expect(meltRes.project.timeline.filter(r => r.derivedFrom?.actionRecordId === maQ)).toHaveLength(1);
    expect(meltRes.project.timeline.filter(r => r.derivedFrom?.actionRecordId === maE && r.derivedFrom.slotKey === 'summon:mavuika.rings-of-searing-radiance').length).toBeGreaterThanOrEqual(5);

    const meltEval = evaluateTimeline(meltRes.project);
    expect(meltEval.diagnostics.filter(d => STRUCTURAL_ERROR_CODES.has(d.code))).toEqual([]);

    const freezeProject = createTestProject('tier3-skirk-freeze');
    freezeProject.timing = { ...DEFAULT_PROJECT_TIMING, mode: 'optimal', delaysMs: { ...OPTIMAL_ACTION_DELAYS_MS }, autoExpand: true };
    const [skirk, escoffier, furina, kazuha] = await Promise.all([
      addConfiguredActor(freezeProject, 'skirk'),
      addConfiguredActor(freezeProject, 'escoffier'),
      addConfiguredActor(freezeProject, 'furina'),
      addConfiguredActor(freezeProject, 'kaedeharakazuha'),
    ]);

    const fuE = addTestAction(freezeProject, furina.actorId, 'furina.skill', 0, { actionKind: 'skill', actionVariant: 'tap' });
    const esE = addTestAction(freezeProject, escoffier.actorId, 'escoffier.skill', 1000, { actionKind: 'skill', actionVariant: 'tap' });
    const kaE = addTestAction(freezeProject, kazuha.actorId, 'kaedeharakazuha.skill', 1800, { actionKind: 'skill', actionVariant: 'hold' });
    const kaQ = addTestAction(freezeProject, kazuha.actorId, 'kaedeharakazuha.burst', 3000, { actionKind: 'burst', actionVariant: 'burst' });
    const skQ = addTestAction(freezeProject, skirk.actorId, 'skirk.burst', 4800, { actionKind: 'burst', actionVariant: 'burst' });

    const freezeRes = spawnAllActions(freezeProject);
    expect(projectSchema.safeParse(freezeRes.project).success).toBe(true);
    expect(freezeRes.schedule.actions.every(a => a.timingSource === 'measured')).toBe(true);
    expect(freezeRes.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === skQ)).toHaveLength(6); // 5 slashes + 1 final
    expect(freezeRes.project.timeline.filter(r => r.derivedFrom?.actionRecordId === esE && r.derivedFrom.slotKey === 'summon:escoffier.cooking-mek')).toHaveLength(21);
    expect(freezeRes.project.timeline.filter(r => r.derivedFrom?.actionRecordId === kaQ && r.derivedFrom.slotKey === 'summon:kaedeharakazuha.autumn-whirlwind')).toHaveLength(5);
    // Furina Ousia E expands all 3 Salon Solitaire members (Chevalmarin 17, Usher 9, Crabaletta 6)
    expect(freezeRes.project.timeline.filter(r => r.derivedFrom?.actionRecordId === fuE && r.damage?.hit.hitId === 'furina.skill.param4')).toHaveLength(17);
    expect(freezeRes.project.timeline.filter(r => r.derivedFrom?.actionRecordId === fuE && r.damage?.hit.hitId === 'furina.skill.param3')).toHaveLength(9);
    expect(freezeRes.project.timeline.filter(r => r.derivedFrom?.actionRecordId === fuE && r.damage?.hit.hitId === 'furina.skill.param5')).toHaveLength(6);

    const freezeParticles = new Map(freezeRes.schedule.particles.map(p => [p.actionRecordId, p]));
    expect(freezeParticles.get(esE)).toMatchObject({ element: 'cryo', expectedCount: 4 });
    expect(freezeParticles.get(kaE)).toMatchObject({ element: 'anemo', expectedCount: 4 });

    const freezeEval = evaluateTimeline(freezeRes.project);
    expect(freezeEval.diagnostics.filter(d => STRUCTURAL_ERROR_CODES.has(d.code))).toEqual([]);
  }, 30000);

  it('expands newly gap-filled Vodyanitsa, Linnea, and Nefer actions with exact measured frames, particles, and variants', async () => {
    const project = createTestProject('pr-gap-filled-trio');
    project.timing = { ...DEFAULT_PROJECT_TIMING, mode: 'optimal', delaysMs: { ...OPTIMAL_ACTION_DELAYS_MS }, autoExpand: true };
    const [vodyanitsa, linnea, nefer] = await Promise.all([
      addConfiguredActor(project, 'vodyanitsa'),
      addConfiguredActor(project, 'linnea'),
      addConfiguredActor(project, 'nefer'),
    ]);

    const voE = addTestAction(project, vodyanitsa.actorId, 'vodyanitsa.skill', 0, { actionKind: 'skill', actionVariant: 'tap' });
    const voQ = addTestAction(project, vodyanitsa.actorId, 'vodyanitsa.burst', 1100, { actionKind: 'burst', actionVariant: 'burst' });
    const liE = addTestAction(project, linnea.actorId, 'linnea.skill', 3000, { actionKind: 'skill', actionVariant: 'tap' });
    const liSpE = addTestAction(project, linnea.actorId, 'linnea.skill', 3800, { actionKind: 'skill', actionVariant: 'special-skill' });
    const liAim = addTestAction(project, linnea.actorId, 'linnea.normal', 4600, { actionKind: 'aim', actionVariant: 'aim' });
    const liN3 = addTestAction(project, linnea.actorId, 'linnea.normal', 6200, { actionKind: 'normal', actionVariant: 'a3' });
    const neE = addTestAction(project, nefer.actorId, 'nefer.skill', 7200, { actionKind: 'skill', actionVariant: 'tap' });
    const nePh = addTestAction(project, nefer.actorId, 'nefer.normal', 8100, { actionKind: 'charged', actionVariant: 'phantasm' });
    const neQ = addTestAction(project, nefer.actorId, 'nefer.burst', 10000, { actionKind: 'burst', actionVariant: 'burst' });

    const res = spawnAllActions(project);
    expect(projectSchema.safeParse(res.project).success).toBe(true);
    expect(res.schedule.actions).toHaveLength(9);
    expect(res.schedule.actions.every(a => a.timingSource === 'measured')).toBe(true);

    // Vodyanitsa E spawns Horn ticks + 1 Hydro particle; Q lands 1 hit
    expect(res.project.timeline.filter(r => r.derivedFrom?.actionRecordId === voE && r.derivedFrom.slotKey === 'summon:vodyanitsa.horn-of-springs-call').length).toBeGreaterThanOrEqual(5);
    expect(res.project.timeline.filter(r => r.derivedFrom?.actionRecordId === voQ)).toHaveLength(1);

    // Linnea E spawns Lumi ticks + 3 Geo particles; special E lands Million Ton Crush; aim & N3 have measured hit offsets
    expect(res.project.timeline.filter(r => r.derivedFrom?.actionRecordId === liE && r.derivedFrom.slotKey === 'summon:linnea.lumi').length).toBeGreaterThanOrEqual(10);
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === liSpE)).toHaveLength(1);
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === liAim)).toHaveLength(1);
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === liN3)).toHaveLength(1);

    // Nefer E generates 2..3 Dendro particles (34% 2 / 66% 3 -> 2.66); Phantasm CA expands all 5 hits (2 self + 3 shade); Q lands 2 hits
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === nePh)).toHaveLength(5);
    expect(res.project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === neQ)).toHaveLength(2);

    const particles = new Map(res.schedule.particles.map(p => [p.actionRecordId, p]));
    expect(particles.get(voE)).toMatchObject({ element: 'hydro', expectedCount: 1 });
    expect(particles.get(liE)).toMatchObject({ element: 'geo', expectedCount: 3 });
    expect(particles.get(liSpE)).toMatchObject({ element: 'geo', expectedCount: 3 });
    expect(particles.get(neE)).toMatchObject({ element: 'dendro', countMin: 2, countMax: 3 });
    expect(particles.get(neE)!.expectedCount).toBeCloseTo(2.66, 6);

    const evaluated = evaluateTimeline(res.project);
    expect(evaluated.diagnostics.filter(d => STRUCTURAL_ERROR_CODES.has(d.code))).toEqual([]);
  }, 25000);
});
