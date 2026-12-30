import { beforeAll, describe, expect, it } from 'vitest';
import {
  actorBurstCapacity,
  buildActorEnergySeries,
  calculationEffectInstanceId,
  collectActorSpawnedBuffKeys,
  collectActorStateKeys,
  compareTimelineLoadouts,
  computeDamageHeadlineTotals,
  createCombatStateReader,
  createOnFieldResolver,
  createTimelinePanelReader,
  estimateActionTiming,
  evaluateTimeline,
  grantedBuildEffects,
  isPermanentConditionalGrant,
  isStateTrackOwnedGrant,
  projectActorBuffSpans,
  projectGlobalBuffSpans,
  readStateTrackBooleanAt,
  readTimelinePanelAt,
  resolveDamageRecordIdsInRange,
  resolveEffectiveEnemyAt,
  resolveSelectedDamageRecordIds,
  resolveTimelineBuffCore,
  spawnActionChildren,
  spawnBuffsForRecords,
  spawnStatesForRecords,
  splitStateOverrideAt,
  splitTimelineBuffInterval,
  summarizeTimelineDamageCore,
  upsertStateOverrideInterval,
  upsertTimelineBuffInterval,
} from '@leyline/engine';
import { evaluateNativeTimeline } from '../../src/engine/src/timeline/evaluate';
import { prepareProjectRuntime } from '../../src/engine/src/calculation/project/project';
import { runtimeEffectViews } from '../../src/engine/src/calculation/project/project-eval';
import { getArtifactSet, getCharacterActions, getWeapon, loadBattleScenes } from '@leyline/game-data';
import {
  DEFAULT_COMBAT_BASELINE,
  definitionKey,
  projectSchema,
  putHitFact,
  resolveStateOverrideSpans,
  type ArtifactSetDefinition,
  type Build,
  type Project,
  type WeaponDefinition,
} from '@leyline/schema';
import { loadTestBuild } from '../helpers/test-fixtures';
import {
  addTimelineAction,
  addTimelineActor,
  addTimelineFieldSwitch,
  addTimelineHit,
  attachFourPieceSet,
  createTimelineProject,
} from '../helpers/timeline-fixtures';

function hitValue(project: Project, hitId: string): number {
  const result = evaluateTimeline(project);
  expect(result.status).toBe('complete');
  const point = result.points.find(entry => entry.id === hitId);
  expect(point?.value).toBeTypeOf('number');
  return point!.value!;
}

async function attachOfficialActions(project: Project, actorId: string) {
  const actor = project.candidate.actors.find(entry => entry.id === actorId)!;
  const actions = await getCharacterActions(actor.build!.character);
  if (!actions) throw new Error(`Missing actions for ${actorId}`);
  project.actorActions = [...(project.actorActions ?? []), { actorId, actions }];
}

describe('timeline buff intervals, mechanism state track, cursor panel, baseline, and native evaluation', () => {
  let kaeya: Build;
  let bennettC1: Build;
  let xiangling: Build;
  let rosaria: Build;
  let diluc: Build;
  let kazuha: Build;
  let barbara: Build;
  let monaC4: Build;
  let fischl: Build;
  let saraC6: Build;
  let alhaitham: Build;
  let aloy: Build;
  let anastasya: Build;
  let arlecchino: Build;
  let raiden: Build;
  let furina: Build;
  let mitya: Build;
  let danica: Build;
  let hutao: Build;
  let vesnaC2: Build;
  let vv: ArtifactSetDefinition;
  let noblesse: ArtifactSetDefinition;
  let aquila: WeaponDefinition;

  beforeAll(async () => {
    [
      kaeya,
      bennettC1,
      xiangling,
      rosaria,
      diluc,
      kazuha,
      barbara,
      monaC4,
      fischl,
      saraC6,
      alhaitham,
      aloy,
      anastasya,
      arlecchino,
      raiden,
      furina,
      mitya,
      danica,
      hutao,
      vesnaC2,
      vv,
      noblesse,
      aquila,
    ] = await Promise.all([
      loadTestBuild('kaeya', 'favoniussword'),
      loadTestBuild('bennett', 'favoniussword', { constellation: 1 }),
      loadTestBuild('xiangling', 'favoniuslance'),
      loadTestBuild('rosaria', 'favoniuslance'),
      loadTestBuild('diluc', 'favoniusgreatsword'),
      loadTestBuild('kaedeharakazuha', 'ironsting'),
      loadTestBuild('barbara', 'thrillingtalesofdragonslayers', { refinement: 5 }),
      loadTestBuild('mona', 'favoniuscodex', { constellation: 4 }),
      loadTestBuild('fischl', 'favoniuswarbow'),
      loadTestBuild('kujousara', 'favoniuswarbow', { constellation: 6 }),
      loadTestBuild('alhaitham', 'favoniussword'),
      loadTestBuild('aloy', 'favoniuswarbow'),
      loadTestBuild('anastasya', 'favoniuswarbow'),
      loadTestBuild('arlecchino', 'favoniuslance'),
      loadTestBuild('raidenshogun', 'favoniuslance'),
      loadTestBuild('furina', 'favoniussword'),
      loadTestBuild('mitya', 'favoniuscodex'),
      loadTestBuild('danica', 'favoniusgreatsword'),
      loadTestBuild('hutao', 'favoniuslance'),
      loadTestBuild('vesna', 'favoniussword', { ascension: 6, constellation: 2 }),
      getArtifactSet('viridescentvenerer'),
      getArtifactSet('noblesseoblige'),
      getWeapon('aquilafavonia'),
    ]);
  });

  it('evaluates timed buff intervals strictly in [startMs, endMs) with revisions and zero residue on delete', () => {
    const project = createTimelineProject('cb-bennett');
    addTimelineActor(project, kaeya, 'kaeya');
    addTimelineActor(project, bennettC1, 'bennett');
    const hBefore = addTimelineHit(project, 'kaeya', 'kaeya.skill.param1', 999);
    const hStart = addTimelineHit(project, 'kaeya', 'kaeya.skill.param1', 1000);
    const hMid = addTimelineHit(project, 'kaeya', 'kaeya.skill.param1', 3000);
    const hEnd = addTimelineHit(project, 'kaeya', 'kaeya.skill.param1', 5000);

    const baseVal = hitValue(project, hStart);
    const buffRef = { namespace: 'builtin' as const, id: 'bennett.inspiration' };
    project.buffs = [{ id: 'cb-bennett-q', actorId: 'bennett', buff: buffRef, startMs: 1000, endMs: 5000 }];
    const activeEval = evaluateTimeline(project);
    const boosted = activeEval.points.find(p => p.id === hStart)!.value!;
    expect(activeEval.points.find(p => p.id === hBefore)!.value!).toBeCloseTo(baseVal, 6);
    expect(boosted).toBeGreaterThan(baseVal);
    expect(activeEval.points.find(p => p.id === hMid)!.value!).toBeCloseTo(boosted, 6);
    expect(activeEval.points.find(p => p.id === hEnd)!.value!).toBeCloseTo(baseVal, 6);

    const instId = calculationEffectInstanceId('bennett', buffRef, 'cb-bennett-q');
    project.buffs[0].startMs = 2000;
    project.buffs[0].endMs = 3000;
    expect(hitValue(project, hStart)).toBeCloseTo(baseVal, 6);
    expect(hitValue(project, hMid)).toBeCloseTo(baseVal, 6);

    project.buffs[0].startMs = 1000;
    project.buffs[0].endMs = 5000;
    project.effectRevisions = [{ instanceId: instId, disabled: false, value: { value: 1500, unit: 'attack' } }];
    expect(hitValue(project, hMid)).toBeGreaterThan(boosted);

    project.buffs[0].disabled = true;
    project.effectRevisions = [];
    expect(hitValue(project, hMid)).toBeCloseTo(baseVal, 6);
    const prep = prepareProjectRuntime(project);
    expect(prep.ok).toBe(true);
    if (prep.ok) {
      expect(runtimeEffectViews(prep.runtime, () => true).find(e => e.id === instId)?.disabled).toBe(true);
    }

    project.buffs = [];
    expect(hitValue(project, hStart)).toBeCloseTo(baseVal, 6);
  });

  it('applies Kazuha A1, VV shred, and TTDS recipient-only handoff intervals accurately', async () => {
    const kazuhaVv = await attachFourPieceSet(kazuha, vv);
    const p = createTimelineProject('cb-kazuha-vv');
    addTimelineActor(p, diluc, 'diluc');
    addTimelineActor(p, kazuhaVv, 'kazuha');
    const hIn = addTimelineHit(p, 'diluc', 'diluc.skill.param1', 1500);
    const hOut = addTimelineHit(p, 'diluc', 'diluc.skill.param1', 10000);
    const baseVal = hitValue(p, hIn);

    p.buffs = [{ id: 'a1', actorId: 'kazuha', buff: { namespace: 'builtin', id: 'kaedeharakazuha.a1.poetics-pyro' }, startMs: 1000, endMs: 9000 }];
    const withA1 = hitValue(p, hIn);
    expect(withA1).toBeGreaterThan(baseVal);
    expect(hitValue(p, hOut)).toBeCloseTo(baseVal, 6);

    p.buffs.push({ id: 'vv', actorId: 'kazuha', buff: { namespace: 'builtin', id: 'viridescentvenerer.shred-pyro' }, startMs: 1000, endMs: 9000 });
    expect(hitValue(p, hIn)).toBeCloseTo(withA1 * (1.15 / 0.9), 5);

    const ttds = createTimelineProject('cb-ttds');
    addTimelineActor(ttds, kaeya, 'kaeya');
    addTimelineActor(ttds, xiangling, 'xiangling');
    addTimelineActor(ttds, barbara, 'barbara');
    const kIn = addTimelineHit(ttds, 'kaeya', 'kaeya.skill.param1', 2000);
    const kOut = addTimelineHit(ttds, 'kaeya', 'kaeya.skill.param1', 12000);
    const xIn = addTimelineHit(ttds, 'xiangling', 'xiangling.skill.param1', 2000);
    const baseK = hitValue(ttds, kIn);
    const baseX = hitValue(ttds, xIn);
    ttds.buffs = [{
      id: 'ttds-1',
      actorId: 'barbara',
      recipientId: 'kaeya',
      buff: { namespace: 'builtin', id: 'thrillingtalesofdragonslayers.handoff-attack' },
      startMs: 1000,
      endMs: 11000,
    }];
    expect(hitValue(ttds, kIn)).toBeGreaterThan(baseK);
    expect(hitValue(ttds, kOut)).toBeCloseTo(baseK, 6);
    expect(hitValue(ttds, xIn)).toBeCloseTo(baseX, 6);
  });

  it('tracks live cursor panel with on-field switches while filtering offPanel/hit-scoped buffs', () => {
    const p = createTimelineProject('cursor-panel');
    addTimelineActor(p, kaeya, 'kaeya');
    addTimelineActor(p, bennettC1, 'bennett');
    addTimelineActor(p, xiangling, 'xiangling');
    addTimelineActor(p, rosaria, 'rosaria');
    p.buffs = [{ id: 'bq', actorId: 'bennett', buff: { namespace: 'builtin', id: 'bennett.inspiration' }, startMs: 1000, endMs: 5000 }];
    addTimelineFieldSwitch(p, 'xiangling', 3000);

    const reader = createTimelinePanelReader(p);
    const before = reader.readAt('kaeya', 999);
    const active = reader.readAt('kaeya', 2500);
    const switched = reader.readAt('kaeya', 3500);
    expect(active.stats.attack!).toBeGreaterThan(before.stats.attack! + 400);
    expect(switched.stats.attack!).toBeCloseTo(before.stats.attack!, 4);
    expect(reader.readAt('xiangling', 3500).stats.attack!).toBeGreaterThan(reader.readAt('xiangling', 2500).stats.attack! + 400);

    const monaProj = createTimelineProject('offpanel-mona');
    addTimelineActor(monaProj, kaeya, 'kaeya');
    addTimelineActor(monaProj, monaC4, 'mona');
    addTimelineHit(monaProj, 'kaeya', 'kaeya.skill.param1', 2000);
    const basePanel = readTimelinePanelAt(monaProj, 'kaeya', 2000);
    const baseDmg = evaluateTimeline(monaProj).points[0].value!;
    monaProj.buffs = [{ id: 'm-c4', actorId: 'mona', buff: { namespace: 'builtin', id: 'mona.c4-omen-crit' }, startMs: 1000, endMs: 5000 }];
    expect(readTimelinePanelAt(monaProj, 'kaeya', 2000).stats.critRate).toBeCloseTo(basePanel.stats.critRate!, 6);
    expect(evaluateTimeline(monaProj).points[0].value!).toBeGreaterThan(baseDmg);

    const saraProj = createTimelineProject('offpanel-sara');
    addTimelineActor(saraProj, fischl, 'fischl');
    addTimelineActor(saraProj, saraC6, 'sara');
    const sBase = readTimelinePanelAt(saraProj, 'fischl', 2000);
    saraProj.buffs = [
      { id: 's-atk', actorId: 'sara', recipientId: 'fischl', buff: { namespace: 'builtin', id: 'kujousara.t1.tengu-attack' }, startMs: 1000, endMs: 7000 },
      { id: 's-c6', actorId: 'sara', recipientId: 'fischl', buff: { namespace: 'builtin', id: 'kujousara.c6.tengu-electro-crit' }, startMs: 1000, endMs: 7000 },
    ];
    const sBoost = readTimelinePanelAt(saraProj, 'fischl', 2000);
    expect(sBoost.stats.attack!).toBeGreaterThan(sBase.stats.attack! + 200);
    expect(sBoost.stats.critDamage).toBeCloseTo(sBase.stats.critDamage!, 6);
  });

  it('projects declarative states into explicit stateOverrides with clipping, one-shot leftField trims, and idempotency', async () => {
    // 1. Alhaitham infusion projected by spawnActionChildren + one-shot fieldSwitch leftField trim.
    const alProj = createTimelineProject('state-alhaitham');
    addTimelineActor(alProj, alhaitham, 'alhaitham');
    addTimelineActor(alProj, kaeya, 'kaeya');
    await attachOfficialActions(alProj, 'alhaitham');
    const alSkill = addTimelineAction(alProj, 'alhaitham', 'alhaitham.skill', 1000, { actionId: 'alhaitham.skill' });
    spawnActionChildren(alProj, [alSkill]);
    expect(alProj.stateOverrides).toEqual([
      expect.objectContaining({
        actor: 'alhaitham',
        stateKey: 'alhaitham.chiselLightMirror',
        startMs: 1000,
        endMs: 12650,
        parentId: alSkill,
        value: { kind: 'boolean', value: true },
      }),
    ]);
    const swId = addTimelineFieldSwitch(alProj, 'kaeya', 9000);
    spawnStatesForRecords(alProj, [swId]);
    expect(alProj.stateOverrides).toEqual([
      expect.objectContaining({
        actor: 'alhaitham',
        stateKey: 'alhaitham.chiselLightMirror',
        startMs: 1000,
        endMs: 9000,
        parentId: alSkill,
        value: { kind: 'boolean', value: true },
      }),
    ]);
    // Moving or deleting fieldSwitch afterwards must NOT retroactively alter the trimmed stateOverride.
    alProj.timeline.find(entry => entry.id === swId)!.timeMs = 5000;
    expect(alProj.stateOverrides![0].endMs).toBe(9000);
    alProj.timeline = alProj.timeline.filter(entry => entry.id !== swId);
    expect(alProj.stateOverrides![0].endMs).toBe(9000);
    expect(readStateTrackBooleanAt(alProj, 'alhaitham', 'alhaitham.chiselLightMirror', 8999)).toBe(true);
    expect(readStateTrackBooleanAt(alProj, 'alhaitham', 'alhaitham.chiselLightMirror', 9000)).toBeUndefined();

    // 2. Arlecchino and Raiden Shogun open-ended keyframes (endMs === undefined, not guessed).
    const arlProj = createTimelineProject('state-arlecchino');
    addTimelineActor(arlProj, arlecchino, 'arlecchino');
    await attachOfficialActions(arlProj, 'arlecchino');
    const arlCa = addTimelineAction(arlProj, 'arlecchino', 'arlecchino.normal', 5000, { actionId: 'arlecchino.charged' });
    addTimelineHit(arlProj, 'arlecchino', 'arlecchino.normal.param1', 6000);
    const arlBase = evaluateTimeline(arlProj).points[0].value!;
    const arlStates = spawnStatesForRecords(arlProj, [arlCa]);
    expect(arlStates.find(entry => entry.stateKey === 'arlecchino.masqueRedDeath')).toMatchObject({
      startMs: 5000,
      parentId: arlCa,
      value: { kind: 'boolean', value: true },
    });
    expect(arlStates.find(entry => entry.stateKey === 'arlecchino.masqueRedDeath')?.endMs).toBeUndefined();
    const arlBol = arlStates.find(entry => entry.stateKey === 'arlecchino.bondOfLifeRatio');
    expect(arlBol).toMatchObject({
      startMs: 5000,
      parentId: arlCa,
      value: { kind: 'quantity', unit: 'scalar', value: 1.3 },
    });
    expect(arlBol?.endMs).toBeUndefined();
    const arlWithMasque = evaluateTimeline(arlProj).points[0].value!;
    expect(arlWithMasque).toBeGreaterThan(arlBase);
    upsertStateOverrideInterval(arlProj, {
      id: 'ovr-bol',
      actor: 'arlecchino',
      stateKey: 'arlecchino.bondOfLifeRatio',
      startMs: 5500,
      value: { kind: 'quantity', unit: 'scalar', value: 1.8 },
    });
    expect(evaluateTimeline(arlProj).points[0].value!).toBeGreaterThan(arlWithMasque);

    const rdnProj = createTimelineProject('state-raiden');
    addTimelineActor(rdnProj, raiden, 'raiden');
    await attachOfficialActions(rdnProj, 'raiden');
    addTimelineAction(rdnProj, 'raiden', 'raidenshogun.burst', 10000, { actionId: 'raidenshogun.burst' });
    addTimelineHit(rdnProj, 'raiden', 'raidenshogun.burst.param1', 11000);
    rdnProj.stateOverrides = [{ id: 'res-open', actor: 'raiden', stateKey: 'resolve', startMs: 8000, value: { kind: 'quantity', unit: 'scalar', value: 0 } }];
    expect(rdnProj.stateOverrides[0].endMs).toBeUndefined();
    const zeroDmg = evaluateTimeline(rdnProj).points[0].value!;
    upsertStateOverrideInterval(rdnProj, {
      id: 'res-open',
      actor: 'raiden',
      stateKey: 'resolve',
      startMs: 8000,
      value: { kind: 'quantity', unit: 'scalar', value: 60 },
    });
    expect(rdnProj.stateOverrides[0].endMs).toBeUndefined();
    const fullDmg = evaluateTimeline(rdnProj).points[0].value!;
    expect(fullDmg).toBeGreaterThan(zeroDmg * 1.4);

    // 3. Aloy hit-triggered coilStacks start strictly at record.timeMs (no +1ms offset).
    const aloyProj = createTimelineProject('state-aloy-hit-only');
    addTimelineActor(aloyProj, aloy, 'aloy');
    await attachOfficialActions(aloyProj, 'aloy');
    const aloyHit1 = addTimelineHit(aloyProj, 'aloy', 'aloy.skill.param1', 0);
    const aloyHit2 = addTimelineHit(aloyProj, 'aloy', 'aloy.skill.param2', 1000);
    const aloyIceId = addTimelineHit(aloyProj, 'aloy', 'aloy.normal.ice-1', 2000);
    const aloyIceHit = aloyProj.timeline.find(entry => entry.id === aloyIceId)!;
    putHitFact(aloyIceHit.damage!.facts ??= [], { kind: 'actor', id: 'aloy' }, 'aloy.rushingIce', { kind: 'boolean', value: true }, 'preset');
    spawnStatesForRecords(aloyProj, [aloyHit1, aloyHit2]);
    expect(aloyProj.stateOverrides).toEqual([
      expect.objectContaining({ actor: 'aloy', stateKey: 'aloy.coilStacks', startMs: 0, endMs: 1000, parentId: aloyHit1, value: { kind: 'quantity', unit: 'count', value: 1 } }),
      expect.objectContaining({ actor: 'aloy', stateKey: 'aloy.coilStacks', startMs: 1000, endMs: 31000, parentId: aloyHit2, value: { kind: 'quantity', unit: 'count', value: 2 } }),
    ]);
    const aloyEval = evaluateTimeline(aloyProj);
    expect(aloyEval.status).toBe('complete');
    expect(aloyEval.points.find(p => p.id === aloyIceId)?.value).toBeGreaterThan(0);

    // 4. Mitya (stacked) and Danica flat stepped stacking refresh total duration with 1:1 parentId.
    const mityaProj = createTimelineProject('state-mitya-stacked');
    addTimelineActor(mityaProj, mitya, 'mitya');
    await attachOfficialActions(mityaProj, 'mitya');
    const mQ1 = addTimelineAction(mityaProj, 'mitya', 'mitya.burst', 0, { actionId: 'mitya.burst' });
    const mQ2 = addTimelineAction(mityaProj, 'mitya', 'mitya.burst', 2000, { actionId: 'mitya.burst' });
    spawnStatesForRecords(mityaProj, [mQ1, mQ2]);
    expect(mityaProj.stateOverrides).toEqual([
      expect.objectContaining({ stateKey: 'mitya.createdBeaconStacks', startMs: 0, endMs: 2000, parentId: mQ1, value: { kind: 'quantity', unit: 'count', value: 3 } }),
      expect.objectContaining({ stateKey: 'mitya.createdBeaconStacks', startMs: 2000, endMs: 17000, parentId: mQ2, value: { kind: 'quantity', unit: 'count', value: 4 } }),
    ]);

    const danicaProj = createTimelineProject('state-danica-stacked');
    addTimelineActor(danicaProj, danica, 'danica');
    await attachOfficialActions(danicaProj, 'danica');
    const dP1 = addTimelineAction(danicaProj, 'danica', 'danica.skill', 0, { actionId: 'danica.skill.purge' });
    const dP2 = addTimelineAction(danicaProj, 'danica', 'danica.skill', 3000, { actionId: 'danica.skill.purge' });
    spawnStatesForRecords(danicaProj, [dP1, dP2]);
    expect(danicaProj.stateOverrides?.filter(entry => entry.stateKey === 'danica.purgeStacks')).toEqual([
      expect.objectContaining({ startMs: 0, endMs: 3000, parentId: dP1, value: { kind: 'quantity', unit: 'count', value: 1 } }),
      expect.objectContaining({ startMs: 3000, endMs: 28000, parentId: dP2, value: { kind: 'quantity', unit: 'count', value: 2 } }),
    ]);

    // 5. Cross-actor & same-actor mixed inputs read stateOverrides cleanly without guessing `anastasya.sealed`.
    const crossProj = createTimelineProject('state-mixed-cross-actor');
    addTimelineActor(crossProj, bennettC1, 'bennett');
    addTimelineActor(crossProj, anastasya, 'anastasya');
    await attachOfficialActions(crossProj, 'anastasya');
    const benQ = addTimelineAction(crossProj, 'bennett', 'bennett.burst', 0);
    spawnStatesForRecords(crossProj, [benQ]);
    const crossHitId = addTimelineHit(crossProj, 'anastasya', 'anastasya.burst.param14', 2000);
    const crossFacts = crossProj.timeline.find(entry => entry.id === crossHitId)!.damage!.facts ??= [];
    putHitFact(crossFacts, { kind: 'actor', id: 'anastasya' }, 'anastasya.honorBlessing', { kind: 'boolean', value: true }, 'preset');
    putHitFact(crossFacts, { kind: 'actor', id: 'anastasya' }, 'anastasya.loveBlessing', { kind: 'boolean', value: false }, 'preset');
    const crossEval = evaluateTimeline(crossProj);
    expect(crossEval.status).toBe('complete');
    expect(crossEval.points.find(p => p.id === crossHitId)?.value).toBeGreaterThan(0);
    expect(crossProj.stateOverrides ?? []).toEqual([]);

    const sameProj = createTimelineProject('state-mixed-same-actor');
    addTimelineActor(sameProj, anastasya, 'anastasya');
    await attachOfficialActions(sameProj, 'anastasya');
    const h0 = addTimelineHit(sameProj, 'anastasya', 'anastasya.burst.param14', 0);
    const h0Facts = sameProj.timeline.find(entry => entry.id === h0)!.damage!.facts ??= [];
    putHitFact(h0Facts, { kind: 'actor', id: 'anastasya' }, 'anastasya.honorBlessing', { kind: 'boolean', value: true }, 'preset');
    putHitFact(h0Facts, { kind: 'actor', id: 'anastasya' }, 'anastasya.loveBlessing', { kind: 'boolean', value: false }, 'preset');
    const anaTap = addTimelineAction(sameProj, 'anastasya', 'anastasya.skill', 5000, { actionId: 'anastasya.skill.tap' });
    spawnStatesForRecords(sameProj, [anaTap]);
    expect(sameProj.stateOverrides?.some(entry => entry.stateKey === 'anastasya.sealed')).toBe(false);
    expect(sameProj.stateOverrides).toEqual([
      expect.objectContaining({ actor: 'anastasya', stateKey: 'anastasya.loveBlessing', startMs: 5000, endMs: 25000, parentId: anaTap, value: { kind: 'boolean', value: true } }),
    ]);
    const h6 = addTimelineHit(sameProj, 'anastasya', 'anastasya.burst.param5', 6000);
    const h6Facts = sameProj.timeline.find(entry => entry.id === h6)!.damage!.facts ??= [];
    putHitFact(h6Facts, { kind: 'actor', id: 'anastasya' }, 'anastasya.loveBlessing', { kind: 'boolean', value: true }, 'preset');
    putHitFact(h6Facts, { kind: 'actor', id: 'anastasya' }, 'anastasya.honorBlessing', { kind: 'boolean', value: false }, 'preset');
    const h7 = addTimelineHit(sameProj, 'anastasya', 'anastasya.burst.param14', 7000);
    const h7Facts = sameProj.timeline.find(entry => entry.id === h7)!.damage!.facts ??= [];
    putHitFact(h7Facts, { kind: 'actor', id: 'anastasya' }, 'anastasya.honorBlessing', { kind: 'boolean', value: true }, 'preset');
    putHitFact(h7Facts, { kind: 'actor', id: 'anastasya' }, 'anastasya.loveBlessing', { kind: 'boolean', value: false }, 'preset');
    const sameEval = evaluateTimeline(sameProj);
    expect(sameEval.status).toBe('complete');
    expect(sameEval.points.find(p => p.id === h0)?.value).toBeGreaterThan(0);
    expect(sameEval.points.find(p => p.id === h6)?.value).toBeGreaterThan(0);
    expect(sameEval.points.find(p => p.id === h7)?.value).toBe(0);

    // 1-to-1 mutual exclusion: tap E sets loveBlessing; hold E clears loveBlessing and sets honorBlessing.
    const switchProj = createTimelineProject('state-anastasya-switch');
    addTimelineActor(switchProj, anastasya, 'anastasya');
    await attachOfficialActions(switchProj, 'anastasya');
    const tapId = addTimelineAction(switchProj, 'anastasya', 'anastasya.skill', 1000, { actionId: 'anastasya.skill.tap' });
    const holdId = addTimelineAction(switchProj, 'anastasya', 'anastasya.skill', 4000, { actionId: 'anastasya.skill.hold' });
    spawnStatesForRecords(switchProj, [tapId, holdId]);
    expect(switchProj.stateOverrides).toEqual([
      expect.objectContaining({ stateKey: 'anastasya.loveBlessing', startMs: 1000, endMs: 4000, parentId: tapId, value: { kind: 'boolean', value: true } }),
      expect.objectContaining({ stateKey: 'anastasya.honorBlessing', startMs: 4000, endMs: 24000, parentId: holdId, value: { kind: 'boolean', value: true } }),
    ]);

    // 6. Re-casting E clips overlapping intervals; splitting a parent-linked bar keeps front parentId and clears tail parentId.
    const splitProj = createTimelineProject('state-overlap-split');
    addTimelineActor(splitProj, alhaitham, 'alhaitham');
    await attachOfficialActions(splitProj, 'alhaitham');
    const longAct = addTimelineAction(splitProj, 'alhaitham', 'alhaitham.skill', 0, { actionId: 'alhaitham.skill' });
    const recastAct = addTimelineAction(splitProj, 'alhaitham', 'alhaitham.skill', 5000, { actionId: 'alhaitham.skill' });
    spawnStatesForRecords(splitProj, [longAct, recastAct]);
    expect(splitProj.stateOverrides).toEqual([
      expect.objectContaining({ startMs: 0, endMs: 5000, parentId: longAct, value: { kind: 'boolean', value: true } }),
      expect.objectContaining({ startMs: 5000, endMs: 16650, parentId: recastAct, value: { kind: 'boolean', value: true } }),
    ]);
    const orig = splitProj.stateOverrides![0];
    upsertStateOverrideInterval(splitProj, {
      id: 'mid-cut',
      actor: 'alhaitham',
      stateKey: 'alhaitham.chiselLightMirror',
      startMs: 1000,
      endMs: 3000,
      value: { kind: 'boolean', value: false },
    });
    const splitBars = splitProj.stateOverrides!.filter(entry => entry.startMs < 5000);
    expect(splitBars).toHaveLength(3);
    expect(splitBars[0]).toMatchObject({ id: orig.id, startMs: 0, endMs: 1000, parentId: longAct, value: { kind: 'boolean', value: true } });
    expect(splitBars[1]).toMatchObject({ id: 'mid-cut', startMs: 1000, endMs: 3000, value: { kind: 'boolean', value: false } });
    expect(splitBars[1].parentId).toBeUndefined();
    expect(splitBars[2]).toMatchObject({ startMs: 3000, endMs: 5000, value: { kind: 'boolean', value: true } });
    expect(splitBars[2].id).not.toBe(orig.id);
    expect(splitBars[2].parentId).toBeUndefined();

    // 7. Hu Tao leftField with operation: 'set' is NOT triggered on fieldSwitch (only operation: 'clear' trims).
    const htProj = createTimelineProject('state-hutao-leftfield');
    addTimelineActor(htProj, { ...hutao, ascension: 6 }, 'hutao');
    addTimelineActor(htProj, kaeya, 'kaeya');
    await attachOfficialActions(htProj, 'hutao');
    const htE = addTimelineAction(htProj, 'hutao', 'hutao.skill', 0, { actionId: 'hutao.skill' });
    spawnStatesForRecords(htProj, [htE]);
    const htSw = addTimelineFieldSwitch(htProj, 'kaeya', 4000);
    spawnStatesForRecords(htProj, [htSw]);
    expect(htProj.stateOverrides).toEqual([
      expect.objectContaining({ actor: 'hutao', stateKey: 'hutao.paramitaPapilio', startMs: 0, endMs: 4000, parentId: htE, value: { kind: 'boolean', value: true } }),
    ]);
    expect(htProj.stateOverrides?.some(entry => entry.stateKey === 'hutao.butterflyRetirement')).toBe(false);

    // 8. Vesna casting vesna.special.1 without prior stance is NOT marked invalid, and C2+ idempotency preserves disciplineStacks = 6.
    const vesnaNoStance = createTimelineProject('state-vesna-no-stance');
    addTimelineActor(vesnaNoStance, vesnaC2, 'vesna');
    await attachOfficialActions(vesnaNoStance, 'vesna');
    const sp1 = addTimelineAction(vesnaNoStance, 'vesna', 'vesna.skill', 0, { actionId: 'vesna.special.1' });
    spawnActionChildren(vesnaNoStance, [sp1]);
    const sp1Eval = evaluateTimeline(vesnaNoStance);
    expect(sp1Eval.status).toBe('complete');

    const vesnaIdem = createTimelineProject('state-vesna-idempotent');
    addTimelineActor(vesnaIdem, vesnaC2, 'vesna');
    await attachOfficialActions(vesnaIdem, 'vesna');
    const enterId = addTimelineAction(vesnaIdem, 'vesna', 'vesna.skill', 0, { actionId: 'vesna.skill-enter' });
    spawnStatesForRecords(vesnaIdem, [enterId]);
    const firstDiscipline = vesnaIdem.stateOverrides?.find(entry => entry.stateKey === 'vesna.disciplineStacks');
    expect(firstDiscipline).toMatchObject({ parentId: enterId, startMs: 0, endMs: 20000, value: { kind: 'quantity', unit: 'count', value: 6 } });
    spawnStatesForRecords(vesnaIdem, [enterId]);
    const afterSecond = vesnaIdem.stateOverrides?.filter(entry => entry.stateKey === 'vesna.disciplineStacks');
    expect(afterSecond).toEqual([firstDiscipline]);

    // 9. Legacy actionStates field is destructively rejected by projectSchema.
    const legacy = { ...createTimelineProject('legacy-action-states'), actionStates: [] };
    expect(projectSchema.safeParse(legacy).success).toBe(false);
  });

  it('keeps combat baseline presence consistent and evaluates shell-less native loadout comparisons', async () => {
    const baseProj = createTimelineProject('baseline');
    baseProj.combatBaseline = { ...DEFAULT_COMBAT_BASELINE, shielded: true };
    addTimelineActor(baseProj, kaeya, 'a');
    addTimelineActor(baseProj, kaeya, 'b');
    addTimelineFieldSwitch(baseProj, 'b', 100);
    addTimelineFieldSwitch(baseProj, 'a', 300);
    const hitId = addTimelineHit(baseProj, 'a', 'kaeya.skill.param1', 450);
    const hit = baseProj.timeline.find(r => r.id === hitId)!;
    expect(createCombatStateReader(baseProj)('a', { ...hit, timeMs: 0 }).conditions.onField).toBe(true);
    expect(createCombatStateReader(baseProj)('b', { ...hit, timeMs: 150 }).conditions.onField).toBe(true);
    putHitFact(hit.damage!.facts ??= [], { kind: 'actor', id: 'a' }, 'onField', null);
    expect(createCombatStateReader(baseProj)('a', hit).conditions).toEqual({ onField: null, shielded: true });

    const furinaProj = createTimelineProject('furina-safe-zero');
    furinaProj.combatBaseline = { ...DEFAULT_COMBAT_BASELINE };
    addTimelineActor(furinaProj, furina, 'furina');
    furinaProj.buffs = [{ id: 'f-q', actorId: 'furina', buff: { namespace: 'builtin', id: 'furina.fanfare' }, startMs: 0, endMs: 18000 }];
    addTimelineHit(furinaProj, 'furina', 'furina.burst.param1', 300);
    expect(evaluateTimeline(furinaProj).points[0].real?.assumptions?.some(a => a.category === 'buff-fallback')).toBe(true);

    // Native shell-less timeline evaluation and loadout comparison.
    const native = createTimelineProject('native-compare');
    native.combatBaseline = { ...DEFAULT_COMBAT_BASELINE };
    addTimelineActor(native, bennettC1, 'bennett');
    addTimelineActor(native, kaeya, 'kaeya');
    const bq = addTimelineAction(native, 'bennett', 'bennett.burst', 0);
    addTimelineHit(native, 'kaeya', 'kaeya.skill.param1', 2000, { crit: 'expected', reaction: 'none' });
    addTimelineHit(native, 'kaeya', 'kaeya.skill.param1', 2500, { crit: 'expected', reaction: { type: 'melt', trigger: 'record-owner' } });
    spawnBuffsForRecords(native, [bq]);
    for (const actor of native.candidate.actors) {
      delete actor.character;
      delete actor.weapon;
    }
    for (const rec of native.timeline) {
      delete rec.definition;
    }
    expect(projectSchema.safeParse(native).success).toBe(true);
    const direct = evaluateNativeTimeline(native);
    const full = evaluateTimeline(native);
    expect(full.objectiveValue).toBeCloseTo(direct.objectiveValue!, 6);

    const bennettNo = await attachFourPieceSet(bennettC1, noblesse);
    const cmp = compareTimelineLoadouts(native, [
      { id: 'aquila', name: '风鹰剑', replacements: [{ actorId: 'kaeya', build: { ...kaeya, weapon: aquila } }] },
      { id: 'noblesse', name: '4宗室', replacements: [{ actorId: 'bennett', build: bennettNo }] },
    ]);
    expect(cmp.candidates[0].delta).toBeGreaterThan(0);
    expect(cmp.candidates[1].delta).toBeGreaterThan(0);
    expect(cmp.candidates[1].result.plan?.buffs?.some(b => b.buff.id.includes('noblesseoblige'))).toBe(true);
    for (const candidate of cmp.candidates) {
      expect(projectSchema.safeParse(candidate.result.plan).success).toBe(true);
      const buffIds = (candidate.result.plan?.buffs ?? []).map(b => b.id);
      expect(new Set(buffIds).size).toBe(buffIds.length);
    }
    expect(cmp.candidates[0].result.plan?.buffs?.filter(b => b.actorId === 'bennett')).toEqual(
      native.buffs?.filter(b => b.actorId === 'bennett'),
    );
    expect(cmp.candidates[1].result.plan?.buffs?.filter(b => b.actorId === 'kaeya')).toEqual(
      native.buffs?.filter(b => b.actorId === 'kaeya'),
    );

    // Batch spawn consistency for repeated E/Q casts.
    const rep = createTimelineProject('repeat-eq');
    addTimelineActor(rep, kaeya, 'k');
    addTimelineAction(rep, 'k', 'kaeya.skill', 0);
    addTimelineAction(rep, 'k', 'kaeya.burst', 800);
    spawnActionChildren(rep, rep.timeline.map(r => r.id));
    expect(evaluateTimeline(rep).status).toBe('complete');

    // Pure timeline projections: on-field resolver, timing/cooldown, energy series, enemy segments, buff spans, and damage summary.
    const resolver = createOnFieldResolver(baseProj);
    expect(resolver.resolveAt(150).actorId).toBe('b');
    expect(resolver.resolveAt(450).actorId).toBe('a');
    expect(estimateActionTiming(rep, rep.timeline[0]).cooldownMs).toBeGreaterThan(0);

    const cap = actorBurstCapacity(rep, rep.candidate.actors[0]);
    expect(cap).toBe(60);
    rep.timeline[0].facts = { currentEnergy: { value: { kind: 'quantity', unit: 'scalar', value: 30 }, provenance: 'explicit', sourceRefs: [] } };
    expect(buildActorEnergySeries('k', cap, rep.timeline).energyCurve[0].ratio).toBeCloseTo(0.5, 8);

    native.enemySegments = [{ id: 'seg1', startMs: 1500, endMs: 3000, resistances: { pyro: 0.1, hydro: 0.1, electro: 0.1, cryo: -0.2, anemo: 0.1, geo: 0.1, dendro: 0.1, physical: 0.1 } }];
    expect(resolveEffectiveEnemyAt(native, 2000).resistances.cryo).toBe(-0.2);

    const spans = projectActorBuffSpans(native, full.effectInstances ?? [], 'bennett', { durationMs: 10000 });
    expect(spans.length).toBeGreaterThan(0);
    expect(Array.isArray(projectGlobalBuffSpans(native, full.effectInstances ?? [], 10000))).toBe(true);
    const resolvedBuff = resolveTimelineBuffCore(native, native.buffs![0])!;
    expect(resolvedBuff.instanceIds.length).toBeGreaterThan(0);
    expect(isPermanentConditionalGrant(resolvedBuff.grants[0], 'bennett')).toBe(false);
    native.stateOverrides = [{ id: 'st-ov', actor: 'bennett', stateKey: 'testFlag', startMs: 0, endMs: 1000, value: { kind: 'boolean', value: true } }];
    expect(readStateTrackBooleanAt(native, 'bennett', 'testFlag', 500)).toBe(true);
    const dmgIds = native.timeline.filter(r => r.kind === 'damage').map(r => r.id);
    expect(resolveSelectedDamageRecordIds(native, [dmgIds[0]])).toEqual([dmgIds[0]]);
    expect(resolveDamageRecordIdsInRange(native, { startMs: 2200, endMs: 2600 })).toEqual([dmgIds[1]]);
    const summary = summarizeTimelineDamageCore(native, full, dmgIds);
    expect(summary.hitCount).toBe(2);
    expect(summary.totalExpectedDamage).toBeGreaterThan(0);
    expect(summary.dps).toBeGreaterThan(0);
    expect(computeDamageHeadlineTotals(full.points[0], undefined).expectedDamage).toBeCloseTo(full.points[0].value!, 6);
  });

  it('treats disabled stateOverrides as absent across evaluation and clips/splits buff and state intervals', async () => {
    const anastasyaC6 = await loadTestBuild('anastasya', 'favoniuswarbow', { constellation: 6 });

    // Alhaitham: disabling chiselLightMirror reverts Dendro infusion to Physical damage.
    const alProj = createTimelineProject('disabled-alhaitham');
    Object.assign(alProj.enemy!.resistances, { dendro: -0.5, physical: 0.7 });
    addTimelineActor(alProj, alhaitham, 'alhaitham');
    await attachOfficialActions(alProj, 'alhaitham');
    spawnStatesForRecords(alProj, [addTimelineAction(alProj, 'alhaitham', 'alhaitham.skill', 0, { actionId: 'alhaitham.skill' })]);
    const naId = addTimelineHit(alProj, 'alhaitham', 'alhaitham.normal.param1', 2000);
    const mirror = alProj.stateOverrides!.find(entry => entry.stateKey === 'alhaitham.chiselLightMirror')!;
    const physBase = structuredClone(alProj);
    physBase.stateOverrides = [];
    const physVal = hitValue(physBase, naId);
    expect(hitValue(alProj, naId)).toBeGreaterThan(physVal);
    mirror.disabled = true;
    expect(hitValue(alProj, naId)).toBeCloseTo(physVal, 6);
    expect(readStateTrackBooleanAt(alProj, 'alhaitham', 'alhaitham.chiselLightMirror', 2000)).toBeUndefined();

    // Numeric add stacking skips disabled base while { includeDisabled: true } retains value.
    const numProj = createTimelineProject('disabled-numeric-danica');
    addTimelineActor(numProj, danica, 'danica');
    await attachOfficialActions(numProj, 'danica');
    spawnStatesForRecords(numProj, [addTimelineAction(numProj, 'danica', 'danica.skill', 0, { actionId: 'danica.skill.purge' })]);
    const purge1 = numProj.stateOverrides!.find(entry => entry.stateKey === 'danica.purgeStacks')!;
    purge1.disabled = true;
    expect(resolveStateOverrideSpans([purge1], 30000)).toEqual([]);
    expect(resolveStateOverrideSpans([purge1], 30000, { includeDisabled: true })).toMatchObject([
      { disabled: true, startMs: 0, endMs: 25000, override: { value: { kind: 'quantity', unit: 'count', value: 1 } } },
    ]);
    const p2 = addTimelineAction(numProj, 'danica', 'danica.skill', 3000, { actionId: 'danica.skill.purge' });
    spawnStatesForRecords(numProj, [p2]);
    expect(numProj.stateOverrides!.filter(entry => entry.stateKey === 'danica.purgeStacks')).toMatchObject([
      { id: purge1.id, startMs: 0, endMs: 3000, disabled: true, value: { value: 1 } },
      { startMs: 3000, endMs: 28000, parentId: p2, value: { value: 1 } },
    ]);

    // Anastasya C6: disabled honorBlessing matches absent state (positive, drops sealed-honor tier); false stays 0.
    const anaProj = createTimelineProject('disabled-anastasya');
    addTimelineActor(anaProj, anastasyaC6, 'anastasya');
    addTimelineActor(anaProj, kaeya, 'kaeya');
    await attachOfficialActions(anaProj, 'anastasya');
    const holdId = addTimelineAction(anaProj, 'anastasya', 'anastasya.skill', 0, { actionId: 'anastasya.skill.hold' });
    spawnStatesForRecords(anaProj, [holdId]);
    spawnBuffsForRecords(anaProj, [holdId]);
    upsertStateOverrideInterval(anaProj, { id: 'state-sealed', actor: 'anastasya', stateKey: 'anastasya.sealed', startMs: 0, endMs: 20000, value: { kind: 'boolean', value: true } });
    const param7Id = addTimelineHit(anaProj, 'anastasya', 'anastasya.burst.param7', 2000);
    const honor = anaProj.stateOverrides!.find(entry => entry.stateKey === 'anastasya.honorBlessing')!;
    const enabledVal = hitValue(anaProj, param7Id);
    honor.disabled = true;
    const disabledVal = hitValue(anaProj, param7Id);
    const noHonor = structuredClone(anaProj);
    noHonor.stateOverrides = noHonor.stateOverrides!.filter(entry => entry.id !== honor.id);
    expect(disabledVal).toBeGreaterThan(0);
    expect(disabledVal).toBeLessThan(enabledVal);
    expect(disabledVal).toBeCloseTo(hitValue(noHonor, param7Id), 6);
    delete honor.disabled;
    honor.value = { kind: 'boolean', value: false };
    expect(hitValue(anaProj, param7Id)).toBe(0);

    // Buff interval straddle, disabled clipping, and same/cross-recipient splits.
    const ops = createTimelineProject('interval-ops');
    addTimelineActor(ops, kaeya, 'kaeya');
    addTimelineActor(ops, bennettC1, 'bennett');
    const ref = { namespace: 'builtin' as const, id: 'bennett.inspiration' };
    const facts = { demo: { kind: 'boolean' as const, value: true } };
    const lane = (recipientId: string) => ops.buffs!.filter(entry => entry.recipientId === recipientId);
    upsertTimelineBuffInterval(ops, { id: 'b-orig', actorId: 'bennett', recipientId: 'kaeya', buff: ref, startMs: 1000, endMs: 9000, parentId: 'act-q', stacks: 2, disabled: true, facts });
    upsertTimelineBuffInterval(ops, { id: 'b-ben', actorId: 'bennett', recipientId: 'bennett', buff: ref, startMs: 1000, endMs: 12000, parentId: 'act-b' });
    upsertTimelineBuffInterval(ops, { id: 'b-mid', actorId: 'bennett', recipientId: 'kaeya', buff: ref, startMs: 3000, endMs: 5000, stacks: 3 });
    expect(lane('kaeya')).toMatchObject([
      { id: 'b-orig', startMs: 1000, endMs: 3000, parentId: 'act-q', stacks: 2, disabled: true },
      { id: 'b-mid', startMs: 3000, endMs: 5000, stacks: 3 },
      { startMs: 5000, endMs: 9000, stacks: 2, disabled: true, facts },
    ]);
    expect(lane('kaeya')[1].disabled).toBeUndefined();
    expect(lane('kaeya')[2].parentId).toBeUndefined();
    upsertTimelineBuffInterval(ops, { id: 'b-cover', actorId: 'bennett', recipientId: 'kaeya', buff: ref, startMs: 0, endMs: 10000, parentId: 'act-q', stacks: 2, disabled: true, facts });
    expect(lane('kaeya').map(entry => entry.id)).toEqual(['b-cover']);
    expect(splitTimelineBuffInterval(ops, 'b-cover', 0)).toBeNull();
    expect(splitTimelineBuffInterval(ops, 'b-cover', 5000, { recipientId: 'missing' })).toBeNull();
    const sameTail = splitTimelineBuffInterval(ops, 'b-cover', 3000)!;
    expect(sameTail).toMatchObject({ startMs: 3000, endMs: 10000, recipientId: 'kaeya', stacks: 2, disabled: true, facts });
    expect(sameTail.parentId).toBeUndefined();
    expect(splitTimelineBuffInterval(ops, sameTail.id, 4500, { recipientId: 'bennett' })).toMatchObject({ startMs: 4500, endMs: 10000, recipientId: 'bennett' });
    expect(lane('bennett').map(entry => [entry.startMs, entry.endMs])).toEqual([[1000, 4500], [4500, 10000], [10000, 12000]]);
    expect(lane('bennett')[2].parentId).toBeUndefined();

    // State override split: finite, open-ended endMs: undefined, and reject cutMs >= nextStart.
    ops.stateOverrides = [
      { id: 'st-fin', actor: 'kaeya', stateKey: 'test.fin', startMs: 1000, endMs: 5000, parentId: 'act-1', disabled: true, value: { kind: 'quantity', unit: 'count', value: 2 } },
      { id: 'st-open', actor: 'kaeya', stateKey: 'test.open', startMs: 1000, parentId: 'act-1', disabled: true, value: { kind: 'boolean', value: true } },
      { id: 'st-next', actor: 'kaeya', stateKey: 'test.open', startMs: 6000, value: { kind: 'boolean', value: false } },
    ];
    const finTail = splitStateOverrideAt(ops, 'st-fin', 2500)!;
    expect(finTail).toMatchObject({ startMs: 2500, endMs: 5000, disabled: true, value: { value: 2 } });
    expect(finTail.parentId).toBeUndefined();
    expect(splitStateOverrideAt(ops, 'st-open', 6000)).toBeNull();
    expect(splitStateOverrideAt(ops, 'st-open', 7000)).toBeNull();
    const openTail = splitStateOverrideAt(ops, 'st-open', 3500)!;
    expect(openTail).toMatchObject({ startMs: 3500, disabled: true, value: { value: true } });
    expect(openTail.endMs).toBeUndefined();
    expect(openTail.parentId).toBeUndefined();
  });

  it('expands TimelineBuff.stacks, enforces maxStacks caps, and steps auto-spawns idempotently', async () => {
    const [mh, cw, rawDilucWb] = await Promise.all([
      getArtifactSet('marechausseehunter'),
      getArtifactSet('crimsonwitchofflames'),
      loadTestBuild('diluc', 'whiteblind', { refinement: 1 }),
    ]);
    const [kaeyaMh, dilucCwWb] = await Promise.all([attachFourPieceSet(kaeya, mh), attachFourPieceSet(rawDilucWb, cw)]);

    // 4pc Marechaussee: stacks 1/3 equal 1/3 separate instances, stacks: 5 clamps to 3.
    const mhRef = { namespace: 'builtin' as const, id: 'marechausseehunter.hp-change' };
    const mhProj = createTimelineProject('mh');
    addTimelineActor(mhProj, kaeyaMh, 'kaeya');
    const mhHit = addTimelineHit(mhProj, 'kaeya', 'kaeya.normal.param1', 2000, { crit: 'expected' });
    const evalMh = (buffs: NonNullable<Project['buffs']>) => ((mhProj.buffs = buffs), hitValue(mhProj, mhHit));
    const sep = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `mh-${i}`, actorId: 'kaeya', buff: mhRef, startMs: 0, endMs: 5000 }));
    const mh1 = evalMh([{ id: 'mh', actorId: 'kaeya', buff: mhRef, startMs: 0, endMs: 5000, stacks: 1 }]);
    const mh3 = evalMh([{ id: 'mh', actorId: 'kaeya', buff: mhRef, startMs: 0, endMs: 5000, stacks: 3 }]);
    expect(mh1).toBeCloseTo(evalMh(sep(1)), 6);
    expect(mh3).toBeCloseTo(evalMh(sep(3)), 6);
    expect(mh3).toBeGreaterThan(mh1);
    expect(evalMh([{ id: 'mh', actorId: 'kaeya', buff: mhRef, startMs: 0, endMs: 5000, stacks: 5 }])).toBeCloseTo(mh3, 6);

    // One project for Whiteblind overflow cap (3 + 2 -> 4) and stepped Crimson Witch auto-spawn.
    const p = createTimelineProject('stack-cap-and-spawn');
    addTimelineActor(p, dilucCwWb, 'diluc');
    const hit = addTimelineHit(p, 'diluc', 'diluc.normal.param1', 2000, { crit: 'expected' });
    const wbRef = { namespace: 'builtin' as const, id: 'whiteblind.normal-charged-stacks' };
    const cwRef = { namespace: 'builtin' as const, id: 'crimsonwitchofflames.skill-pyro' };
    const evalWb = (buffs: NonNullable<Project['buffs']>) => ((p.buffs = buffs), hitValue(p, hit));
    const wb3 = evalWb([{ id: 'wb', actorId: 'diluc', buff: wbRef, startMs: 0, endMs: 6000, stacks: 3 }]);
    const wb4 = evalWb([{ id: 'wb', actorId: 'diluc', buff: wbRef, startMs: 0, endMs: 6000, stacks: 4 }]);
    expect(wb4).toBeGreaterThan(wb3);
    expect(evalWb([{ id: 'wb-a', actorId: 'diluc', buff: wbRef, startMs: 0, endMs: 6000, stacks: 3 }, { id: 'wb-b', actorId: 'diluc', buff: wbRef, startMs: 1000, endMs: 7000, stacks: 2 }])).toBeCloseTo(wb4, 6);

    p.buffs = [];
    const skills = [0, 2000, 4000].map(t => addTimelineAction(p, 'diluc', 'diluc.skill', t, { actionKind: 'skill' }));
    spawnBuffsForRecords(p, skills);
    expect(p.buffs.filter(entry => entry.buff.id === cwRef.id)).toMatchObject([
      { startMs: 0, endMs: 2000, parentId: skills[0], stacks: 1 },
      { startMs: 2000, endMs: 4000, parentId: skills[1], stacks: 2 },
      { startMs: 4000, endMs: 14000, parentId: skills[2], stacks: 3 },
    ]);
    const snapshot = structuredClone(p.buffs);
    spawnBuffsForRecords(p, skills);
    expect(p.buffs).toEqual(snapshot);
    p.buffs = [{ id: 'cw-legacy', actorId: 'diluc', buff: cwRef, startMs: 0, endMs: 10000 }];
    spawnBuffsForRecords(p, [skills[1]]);
    expect(p.buffs.filter(entry => entry.buff.id === cwRef.id)).toMatchObject([
      { id: 'cw-legacy', startMs: 0, endMs: 2000 },
      { startMs: 2000, endMs: 12000, parentId: skills[1], stacks: 2 },
    ]);
  });

  it('enforces strict single-track permanent projection and optional-activation hygiene', async () => {
    const [
      odetteC6,
      arlecchinoC6,
      clorindeC4,
      dehyaC6,
      mavuika,
      monaC6,
      shenheC4,
      kinich,
      mualani,
      sigewinne,
      naviaC2,
      razorBuild,
      scenes,
    ] = await Promise.all([
      loadTestBuild('odette', 'splendoroftranquilwaters', { constellation: 6 }),
      loadTestBuild('arlecchino', 'favoniuslance', { constellation: 6 }),
      loadTestBuild('clorinde', 'favoniussword', { constellation: 4 }),
      loadTestBuild('dehya', 'favoniusgreatsword', { constellation: 6 }),
      loadTestBuild('mavuika', 'favoniusgreatsword'),
      loadTestBuild('mona', 'favoniuscodex', { constellation: 6 }),
      loadTestBuild('shenhe', 'favoniuslance', { constellation: 4 }),
      loadTestBuild('kinich', 'favoniusgreatsword'),
      loadTestBuild('mualani', 'favoniuscodex'),
      loadTestBuild('sigewinne', 'favoniuswarbow'),
      loadTestBuild('navia', 'favoniusgreatsword', { constellation: 2 }),
      loadTestBuild('razor', 'favoniusgreatsword', { constellation: 0 }),
      loadBattleScenes(),
    ]);

    const permIdsFor = (project: Project, actorId: string, durationMs = 20000) => {
      const res = evaluateTimeline(project);
      expect(res.status, JSON.stringify(res.diagnostics)).toBe('complete');
      return projectActorBuffSpans(project, res.effectInstances ?? [], actorId, { durationMs, showPermanent: true })
        .filter(span => span.meta.permanent)
        .map(span => span.meta.effectRef?.id);
    };

    // 1. Strict single-track permanent projection: Odette C6 + stackable weapon + teammate, before & after odette.skill.
    const odetteProj = createTimelineProject('odette-perm-filter');
    addTimelineActor(odetteProj, odetteC6, 'odette');
    addTimelineActor(odetteProj, kaeya, 'kaeya');
    await attachOfficialActions(odetteProj, 'odette');
    await attachOfficialActions(odetteProj, 'kaeya');
    const assertOdetteProjection = () => {
      const odettePermIds = permIdsFor(odetteProj, 'odette');
      const kaeyaPermIds = permIdsFor(odetteProj, 'kaeya');
      expect(odettePermIds).toEqual(expect.arrayContaining([
        'odette.a1.overstreamed-attack',
        'odette.c6-personal-elevation',
        'odette.reaction-blessing',
      ]));
      for (const excluded of [
        'odette.a1.splendor-reaction-damage',
        'odette.c2.splendor-attack',
        'splendoroftranquilwaters.teammate-hp-change',
        'odette.c4.swan-dream-shared',
      ]) {
        expect(odettePermIds).not.toContain(excluded);
        expect(kaeyaPermIds).not.toContain(excluded);
      }
    };
    assertOdetteProjection();
    const odetteSkillId = addTimelineAction(odetteProj, 'odette', 'odette.skill', 0, { actionId: 'odette.skill' });
    spawnBuffsForRecords(odetteProj, [odetteSkillId]);
    spawnStatesForRecords(odetteProj, [odetteSkillId]);
    assertOdetteProjection();
    odetteProj.stateOverrides = [
      { id: 'st-odette-active', actor: 'odette', stateKey: 'odette.swanDream', startMs: 0, endMs: 10000, value: { kind: 'boolean', value: true } },
    ];
    expect(permIdsFor(odetteProj, 'odette')).not.toContain('odette.c4.swan-dream-shared');

    // Pure state-track passives do not leak into permanent spans even when stateOverrides are active.
    const stateOwnedProj = createTimelineProject('state-owned-no-leak');
    addTimelineActor(stateOwnedProj, arlecchinoC6, 'arlecchino');
    addTimelineActor(stateOwnedProj, clorindeC4, 'clorinde');
    addTimelineActor(stateOwnedProj, vesnaC2, 'vesna');
    addTimelineActor(stateOwnedProj, razorBuild, 'razor');
    await Promise.all(['arlecchino', 'clorinde', 'vesna', 'razor'].map(id => attachOfficialActions(stateOwnedProj, id)));
    stateOwnedProj.stateOverrides = [
      { id: 'st-arle-bol', actor: 'arlecchino', stateKey: 'arlecchino.bondOfLifeRatio', startMs: 0, endMs: 10000, value: { kind: 'quantity', unit: 'scalar', value: 1.3 } },
      { id: 'st-clo-bol', actor: 'clorinde', stateKey: 'clorinde.bondOfLifeRatio', startMs: 0, endMs: 10000, value: { kind: 'quantity', unit: 'scalar', value: 1 } },
      { id: 'st-disc', actor: 'vesna', stateKey: 'vesna.disciplineStacks', startMs: 0, endMs: 10000, value: { kind: 'quantity', unit: 'count', value: 3 } },
    ];
    expect(permIdsFor(stateOwnedProj, 'arlecchino')).not.toContain('arlecchino.c6.burst-bond');
    expect(permIdsFor(stateOwnedProj, 'clorinde')).not.toContain('clorinde.c4.last-light-pact');
    expect(permIdsFor(stateOwnedProj, 'vesna')).not.toContain('vesna.discipline.effect');

    // Razor spawnsBuffs exemption keeps action-spawned electro sigil recharge out of state-track-only ownership.
    const razorSigilGrant = grantedBuildEffects(razorBuild).find(
      g => (g.effect.buff?.id ?? g.effect.identity.id) === 'razor.t1.electro-sigil-recharge',
    )!;
    const razorSpawnedKeys = collectActorSpawnedBuffKeys(stateOwnedProj, 'razor');
    expect(razorSpawnedKeys.has(definitionKey({ id: 'razor.t1.electro-sigil-recharge' }))).toBe(true);
    expect(isStateTrackOwnedGrant(razorSigilGrant, collectActorStateKeys(stateOwnedProj, 'razor'), razorSpawnedKeys)).toBe(false);

    // Split mixed buffs, hit-input-owned grants, migrated timed-stack buffs, and non-hitInput query buffs (kept <= 4 actors per project).
    const makeAlignProj = async (id: string, entries: readonly [string, Build][]) => {
      const proj = createTimelineProject(id);
      for (const [actorId, build] of entries) {
        addTimelineActor(proj, build, actorId);
        await attachOfficialActions(proj, actorId);
      }
      return proj;
    };
    const splitAndHitInputProj = await makeAlignProj('permanent-split-hit-input', [
      ['dehya', dehyaC6],
      ['furina', furina],
      ['mavuika', mavuika],
    ]);
    const dehyaPerm = permIdsFor(splitAndHitInputProj, 'dehya');
    expect(dehyaPerm).toContain('dehya.c6.lioness-crit-rate');
    expect(dehyaPerm).not.toContain('dehya.c6.lioness-crit');
    expect(permIdsFor(splitAndHitInputProj, 'furina')).toContain('furina.salon-allies');
    expect(permIdsFor(splitAndHitInputProj, 'mavuika')).toContain('mavuika.fighting-spirit-slash');

    const migratedStackProj = await makeAlignProj('permanent-migrated-stacks', [
      ['mona', monaC6],
      ['shenhe', shenheC4],
      ['kinich', kinich],
      ['mualani', mualani],
    ]);
    expect(permIdsFor(migratedStackProj, 'mona')).not.toContain('mona.c6-rhetoric');
    expect(permIdsFor(migratedStackProj, 'shenhe')).not.toContain('shenhe.c4-frost');
    expect(permIdsFor(migratedStackProj, 'kinich')).not.toContain('kinich.a1.hunter-experience');
    expect(permIdsFor(migratedStackProj, 'mualani')).not.toContain('mualani.a1.wavechaser-hp');

    const queryBuffProj = await makeAlignProj('permanent-query-buffs', [
      ['sigewinne', sigewinne],
      ['navia', naviaC2],
    ]);
    expect(permIdsFor(queryBuffProj, 'sigewinne')).not.toContain('sigewinne.skill.bubble-charge');
    expect(permIdsFor(queryBuffProj, 'navia')).not.toContain('navia.c2.shrapnel-crit');

    // Permanent scene effect filtering: unconditional scene projects, conditional scene with unrecorded fact does not.
    const globalPermIdsFor = (definition: (typeof scenes)[number]) => {
      const sceneProj = createTimelineProject(`scene-perm-${definition.id}`);
      addTimelineActor(sceneProj, kaeya, 'kaeya');
      sceneProj.sceneEffects = [{ definition, startMs: 0, endMs: 20000 }];
      const sceneEval = evaluateTimeline(sceneProj);
      expect(sceneEval.status, JSON.stringify(sceneEval.diagnostics)).toBe('complete');
      return projectGlobalBuffSpans(sceneProj, sceneEval.effectInstances ?? [], 20000, true)
        .filter(span => span.meta.permanent)
        .map(span => span.meta.effectRef?.id);
    };
    const uncondScene = scenes.find(scene => scene.id === 'scene.field.domainofblessingnecropolisi.0')!;
    const condScene = scenes.find(scene => scene.id === 'scene.field.domainofblessingautumnhunti.1')!;
    expect(globalPermIdsFor(uncondScene)).toContain('scene.field.domainofblessingnecropolisi.0.active');
    expect(globalPermIdsFor(condScene)).not.toContain('scene.field.domainofblessingautumnhunti.1.active');

    // 2. Runtime optional-activation hygiene: no neutral 0 / ×1 entries or spurious buff-fallback assumptions.
    const runtimeProj = createTimelineProject('optional-activation-hygiene');
    addTimelineActor(runtimeProj, odetteC6, 'odette');
    addTimelineActor(runtimeProj, arlecchinoC6, 'arlecchino');
    addTimelineActor(runtimeProj, clorindeC4, 'clorinde');
    addTimelineActor(runtimeProj, vesnaC2, 'vesna');
    await Promise.all(['odette', 'arlecchino', 'clorinde', 'vesna'].map(id => attachOfficialActions(runtimeProj, id)));
    const odetteHitId = addTimelineHit(runtimeProj, 'odette', 'odette.skill.param1', 1000, { crit: 'expected' });
    const arleHitId = addTimelineHit(runtimeProj, 'arlecchino', 'arlecchino.burst.param1', 1000, { crit: 'expected' });
    const cloHitId = addTimelineHit(runtimeProj, 'clorinde', 'clorinde.burst.param1', 1000, { crit: 'expected' });
    const vesnaHitId = addTimelineHit(runtimeProj, 'vesna', 'vesna.burst.param1', 1000, { crit: 'expected' });

    const baselineEval = evaluateTimeline(runtimeProj);
    const effectEntries = (evalResult: typeof baselineEval, pointId: string, fragment: string) => {
      const point = evalResult.points.find(p => p.id === pointId);
      const panelHits = (point?.real?.panel.effectValues ?? [])
        .filter(ev => ev.instanceId.includes(fragment) || ev.modifierId.includes(fragment))
        .map(ev => ev.value);
      const traceHits = (point?.real?.structured?.trace ?? [])
        .filter(node => node.kind === 'effect' && (node.context?.effectInstanceId?.includes(fragment) || node.nodeId.includes(fragment)))
        .map(node => (node.value?.kind === 'quantity' ? node.value.value : null));
      return [...panelHits, ...traceHits];
    };
    const hasBuffFallback = (point: (typeof baselineEval.points)[number], key: string) =>
      [...(point.real?.assumptions ?? []), ...(point.real?.panel.assumptions ?? [])]
        .some(a => a.category === 'buff-fallback' && a.key === key);

    expect(effectEntries(baselineEval, odetteHitId, 'odette.c2.splendor-attack')).toEqual([]);
    expect(effectEntries(baselineEval, odetteHitId, 'splendoroftranquilwaters.teammate-hp-change')).toEqual([]);
    const arleBase = baselineEval.points.find(p => p.id === arleHitId)!;
    const cloBase = baselineEval.points.find(p => p.id === cloHitId)!;
    const vesnaBase = baselineEval.points.find(p => p.id === vesnaHitId)!;
    expect(effectEntries(baselineEval, arleHitId, 'arlecchino.c6.burst-bond')).toEqual([]);
    expect(effectEntries(baselineEval, cloHitId, 'clorinde.c4.last-light-pact')).toEqual([]);
    expect(effectEntries(baselineEval, vesnaHitId, 'vesna.discipline.effect')).toEqual([]);
    expect(hasBuffFallback(arleBase, 'arlecchino.bondOfLifeRatio')).toBe(false);
    expect(hasBuffFallback(cloBase, 'clorinde.bondOfLifeRatio')).toBe(false);
    expect(hasBuffFallback(vesnaBase, 'vesna.disciplineStacks')).toBe(false);

    runtimeProj.stateOverrides = [
      { id: 'st-arle-bol', actor: 'arlecchino', stateKey: 'arlecchino.bondOfLifeRatio', startMs: 0, endMs: 5000, value: { kind: 'quantity', unit: 'scalar', value: 1.3 } },
      { id: 'st-clo-bol', actor: 'clorinde', stateKey: 'clorinde.bondOfLifeRatio', startMs: 0, endMs: 5000, value: { kind: 'quantity', unit: 'scalar', value: 1 } },
      { id: 'st-vesna-disc', actor: 'vesna', stateKey: 'vesna.disciplineStacks', startMs: 0, endMs: 5000, value: { kind: 'quantity', unit: 'count', value: 3 } },
    ];
    const boostedEval = evaluateTimeline(runtimeProj);
    expect(boostedEval.points.find(p => p.id === arleHitId)!.value!).toBeGreaterThan(arleBase.value!);
    expect(boostedEval.points.find(p => p.id === cloHitId)!.value!).toBeGreaterThan(cloBase.value!);
    expect(boostedEval.points.find(p => p.id === vesnaHitId)!.value!).toBeGreaterThan(vesnaBase.value!);
    expect(effectEntries(boostedEval, arleHitId, 'arlecchino.c6.burst-bond').some(v => (v ?? 0) > 0)).toBe(true);
    expect(effectEntries(boostedEval, cloHitId, 'clorinde.c4.last-light-pact').some(v => (v ?? 0) > 0)).toBe(true);
    expect(effectEntries(boostedEval, vesnaHitId, 'vesna.discipline.effect').some(v => (v ?? 0) > 1)).toBe(true);
  });
});
