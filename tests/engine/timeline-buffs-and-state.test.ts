import { beforeAll, describe, expect, it } from 'vitest';
import {
  actorBurstCapacity,
  buildActorEnergySeries,
  calculationEffectInstanceId,
  compareTimelineLoadouts,
  computeDamageHeadlineTotals,
  createCombatStateReader,
  createOnFieldResolver,
  createTimelinePanelReader,
  estimateActionTiming,
  evaluateTimeline,
  isPermanentConditionalGrant,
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
  summarizeTimelineDamageCore,
} from '@leyline/engine';
import { evaluateNativeTimeline } from '../../src/engine/src/timeline/evaluate';
import { prepareProjectRuntime } from '../../src/engine/src/calculation/project/project';
import { runtimeEffectViews } from '../../src/engine/src/calculation/project/project-eval';
import { getArtifactSet, getCharacterActions, getWeapon } from '@leyline/game-data';
import {
  DEFAULT_COMBAT_BASELINE,
  definitionKey,
  projectSchema,
  putHitFact,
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

async function attachOfficialActionState(project: Project, actorId: string) {
  const actor = project.candidate.actors.find(entry => entry.id === actorId)!;
  const actions = await getCharacterActions(actor.build!.character);
  if (!actions) throw new Error(`Missing actions for ${actorId}`);
  const calculation = actions.calculation;
  if (!calculation) throw new Error(`Missing calculation for ${actorId}`);
  const smKey = definitionKey(calculation.stateMachine);
  const sm = calculation.bundle.stateMachines.find(entry => definitionKey(entry.identity) === smKey)!;
  const initial = Object.fromEntries(sm.states.map(state => [state.key, { value: state.inactiveValue, expiresAtMs: null }]));
  project.actionStates = [...(project.actionStates ?? []), { actorId, startMs: 0, actions, initial }];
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

  it('derives Alhaitham infusion, Arlecchino Bond of Life overrides, and Raiden Resolve overrides', async () => {
    const alProj = createTimelineProject('state-alhaitham');
    addTimelineActor(alProj, alhaitham, 'alhaitham');
    addTimelineActor(alProj, kaeya, 'kaeya');
    await attachOfficialActionState(alProj, 'alhaitham');
    addTimelineAction(alProj, 'alhaitham', 'alhaitham.skill', 1000, { actionId: 'alhaitham.skill' });
    addTimelineAction(alProj, 'alhaitham', 'alhaitham.normal', 4000, { actionId: 'alhaitham.charged' });
    addTimelineHit(alProj, 'alhaitham', 'alhaitham.normal.param1', 5000);
    addTimelineFieldSwitch(alProj, 'kaeya', 9000);
    const alEval = evaluateTimeline(alProj);
    expect(alEval.actionStateRuns?.find(r => r.actorId === 'alhaitham')?.segments).toEqual([
      { stateKey: 'alhaitham.chiselLightMirror', startMs: 1000, endMs: 9000, value: { kind: 'boolean', value: true }, source: 'derived' },
    ]);

    const arlProj = createTimelineProject('state-arlecchino');
    addTimelineActor(arlProj, arlecchino, 'arlecchino');
    await attachOfficialActionState(arlProj, 'arlecchino');
    addTimelineAction(arlProj, 'arlecchino', 'arlecchino.skill', 500, { actionId: 'arlecchino.skill' });
    addTimelineAction(arlProj, 'arlecchino', 'arlecchino.normal', 5000, { actionId: 'arlecchino.charged' });
    addTimelineHit(arlProj, 'arlecchino', 'arlecchino.normal.param1', 6000);
    const arlBase = evaluateTimeline(arlProj).points[0].value!;
    arlProj.stateOverrides = [{ id: 'ovr-bol', actor: 'arlecchino', stateKey: 'arlecchino.bondOfLifeRatio', startMs: 5500, endMs: 8000, value: { kind: 'quantity', unit: 'scalar', value: 1.8 } }];
    expect(evaluateTimeline(arlProj).points[0].value!).toBeGreaterThan(arlBase);

    const rdnProj = createTimelineProject('state-raiden');
    addTimelineActor(rdnProj, raiden, 'raiden');
    await attachOfficialActionState(rdnProj, 'raiden');
    addTimelineAction(rdnProj, 'raiden', 'raidenshogun.burst', 10000, { actionId: 'raidenshogun.burst' });
    addTimelineHit(rdnProj, 'raiden', 'raidenshogun.burst.param1', 11000);
    rdnProj.stateOverrides = [{ id: 'res-0', actor: 'raiden', stateKey: 'resolve', startMs: 8000, endMs: 18000, value: { kind: 'quantity', unit: 'scalar', value: 0 } }];
    const zeroDmg = evaluateTimeline(rdnProj).points[0].value!;
    rdnProj.stateOverrides[0].value = { kind: 'quantity', unit: 'scalar', value: 60 };
    const fullDmg = evaluateTimeline(rdnProj).points[0].value!;
    expect(fullDmg).toBeGreaterThan(zeroDmg * 1.4);

    // Hit-only timeline still drives hit-triggered state machines (Aloy coilStacks) without clobbering untouched state premises.
    const aloyProj = createTimelineProject('state-aloy-hit-only');
    addTimelineActor(aloyProj, aloy, 'aloy');
    await attachOfficialActionState(aloyProj, 'aloy');
    addTimelineHit(aloyProj, 'aloy', 'aloy.skill.param1', 0);
    addTimelineHit(aloyProj, 'aloy', 'aloy.skill.param2', 1000);
    const aloyIceId = addTimelineHit(aloyProj, 'aloy', 'aloy.normal.ice-1', 2000);
    const aloyIceHit = aloyProj.timeline.find(entry => entry.id === aloyIceId)!;
    putHitFact(aloyIceHit.damage!.facts ??= [], { kind: 'actor', id: 'aloy' }, 'aloy.rushingIce', { kind: 'boolean', value: true }, 'preset');
    const aloyEval = evaluateTimeline(aloyProj);
    expect(aloyEval.status).toBe('complete');
    expect(aloyEval.actionStateRuns?.find(r => r.actorId === 'aloy')?.segments).toEqual([
      { stateKey: 'aloy.coilStacks', startMs: 0, endMs: 1000, value: { kind: 'quantity', unit: 'count', value: 1 }, source: 'derived' },
      { stateKey: 'aloy.coilStacks', startMs: 1000, endMs: 31000, value: { kind: 'quantity', unit: 'count', value: 2 }, source: 'derived' },
    ]);
    expect(aloyEval.points.find(p => p.id === aloyIceId)?.value).toBeGreaterThan(0);

    // Cross-actor mixed input: Bennett's action must not cause Anastasya's untouched default machine to emit default segments.
    const crossProj = createTimelineProject('state-mixed-cross-actor');
    addTimelineActor(crossProj, bennettC1, 'bennett');
    addTimelineActor(crossProj, anastasya, 'anastasya');
    await attachOfficialActionState(crossProj, 'anastasya');
    addTimelineAction(crossProj, 'bennett', 'bennett.burst', 0);
    const crossHitId = addTimelineHit(crossProj, 'anastasya', 'anastasya.burst.param14', 2000);
    const crossFacts = crossProj.timeline.find(entry => entry.id === crossHitId)!.damage!.facts ??= [];
    putHitFact(crossFacts, { kind: 'actor', id: 'anastasya' }, 'anastasya.honorBlessing', { kind: 'boolean', value: true }, 'preset');
    putHitFact(crossFacts, { kind: 'actor', id: 'anastasya' }, 'anastasya.loveBlessing', { kind: 'boolean', value: false }, 'preset');
    const crossEval = evaluateTimeline(crossProj);
    expect(crossEval.status).toBe('complete');
    expect(crossEval.points.find(p => p.id === crossHitId)?.value).toBeGreaterThan(0);
    expect(crossEval.actionStateRuns?.find(r => r.actorId === 'anastasya')?.segments).toEqual([]);

    // Same-actor mixed input: untouched default premise applies before the first action transition, then derived state governs.
    const sameProj = createTimelineProject('state-mixed-same-actor');
    addTimelineActor(sameProj, anastasya, 'anastasya');
    await attachOfficialActionState(sameProj, 'anastasya');
    const h0 = addTimelineHit(sameProj, 'anastasya', 'anastasya.burst.param14', 0);
    const h0Facts = sameProj.timeline.find(entry => entry.id === h0)!.damage!.facts ??= [];
    putHitFact(h0Facts, { kind: 'actor', id: 'anastasya' }, 'anastasya.honorBlessing', { kind: 'boolean', value: true }, 'preset');
    putHitFact(h0Facts, { kind: 'actor', id: 'anastasya' }, 'anastasya.loveBlessing', { kind: 'boolean', value: false }, 'preset');
    addTimelineAction(sameProj, 'anastasya', 'anastasya.skill', 5000, { actionId: 'anastasya.skill.tap' });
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
    await attachOfficialActionState(switchProj, 'anastasya');
    addTimelineAction(switchProj, 'anastasya', 'anastasya.skill', 1000, { actionId: 'anastasya.skill.tap' });
    addTimelineAction(switchProj, 'anastasya', 'anastasya.skill', 4000, { actionId: 'anastasya.skill.hold' });
    const switchEval = evaluateTimeline(switchProj);
    expect(switchEval.status).toBe('complete');
    expect(switchEval.actionStateRuns?.find(r => r.actorId === 'anastasya')?.segments).toEqual([
      { stateKey: 'anastasya.loveBlessing', startMs: 1000, endMs: 4000, value: { kind: 'boolean', value: true }, source: 'derived' },
      { stateKey: 'anastasya.honorBlessing', startMs: 4000, endMs: 24000, value: { kind: 'boolean', value: true }, source: 'derived' },
    ]);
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
    expect(readStateTrackBooleanAt(native, full, 'bennett', 'testFlag', 500)).toBe(true);
    const dmgIds = native.timeline.filter(r => r.kind === 'damage').map(r => r.id);
    expect(resolveSelectedDamageRecordIds(native, [dmgIds[0]])).toEqual([dmgIds[0]]);
    expect(resolveDamageRecordIdsInRange(native, { startMs: 2200, endMs: 2600 })).toEqual([dmgIds[1]]);
    const summary = summarizeTimelineDamageCore(native, full, dmgIds);
    expect(summary.hitCount).toBe(2);
    expect(summary.totalExpectedDamage).toBeGreaterThan(0);
    expect(summary.dps).toBeGreaterThan(0);
    expect(computeDamageHeadlineTotals(full.points[0], undefined).expectedDamage).toBeCloseTo(full.points[0].value!, 6);
  });
});
