import { beforeAll, describe, expect, it } from 'vitest';
import {
  collectCalculationRoots,
  evaluateTimeline,
  spawnActionChildren,
  summarizeTimelineSchedule,
} from '@leyline/engine';
import { getArtifactSet, getCharacterActions } from '@leyline/game-data';
import { linkCharacterFile } from '@leyline/game-data/character-file';
import {
  DEFAULT_COMBAT_BASELINE,
  DEFAULT_PROJECT_TIMING,
  OPTIMAL_ACTION_DELAYS_MS,
  projectSchema,
  type Build,
  type CharacterActionsDefinition,
  type Project,
} from '@leyline/schema';
import { prepareProjectRuntime } from '../../src/engine/src/calculation/project/project';
import { readRuntimePanel } from '../../src/engine/src/calculation/project/project-eval';
import { loadTestBuild } from '../helpers/test-fixtures';
import {
  addTimelineAction,
  addTimelineActor,
  addTimelineFieldSwitch,
  addTimelineHit,
  attachFourPieceSet,
  createTimelineProject,
  firstHitId,
  makeCustomActionsDef,
} from '../helpers/timeline-fixtures';

const initialReady = { ready: { value: { kind: 'boolean' as const, value: false }, expiresAtMs: null } };

function attachOfficial(project: Project, actorId: string, actions: CharacterActionsDefinition): void {
  const sm = actions.calculation?.bundle.stateMachines[0];
  project.actionStates = [
    ...(project.actionStates ?? []),
    {
      actorId,
      startMs: 0,
      actions,
      initial: sm
        ? Object.fromEntries(sm.states.map(state => [state.key, { value: state.inactiveValue, expiresAtMs: null }]))
        : {},
    },
  ];
}

function cloneAsCustom(build: Build): Build {
  const source = build.character;
  const id = `custom-${source.id}`;
  const raw = JSON.stringify(source.metadata).replaceAll(`"${source.id}.`, `"${id}.`);
  const metadata = JSON.parse(raw) as typeof source.metadata;
  metadata.id = id;
  metadata.namespace = 'custom:timeline-regression';
  metadata.derivedFrom = { id: source.id, name: source.identity.name };
  const character = linkCharacterFile(metadata, source.dataVersion, collectCalculationRoots);
  return { ...build, character };
}

describe('timeline summons, particles, high-frequency triggers, and 3 representative 4-person rotations', () => {
  const builds = new Map<string, Build>();
  const actionDefs = new Map<string, CharacterActionsDefinition>();

  beforeAll(async () => {
    const specs: [string, string, number?][] = [
      ['kaeya', 'favoniussword'],
      ['lisa', 'favoniuscodex'],
      ['bennett', 'favoniussword', 6],
      ['kaedeharakazuha', 'ironsting', 2],
      ['xiangling', 'favoniuslance'],
      ['xingqiu', 'favoniussword'],
      ['kinich', 'favoniusgreatsword'],
      ['emilie', 'favoniuslance'],
      ['ororon', 'favoniuswarbow'],
      ['varesa', 'favoniuscodex'],
      ['furina', 'splendoroftranquilwaters'],
      ['ineffa', 'favoniuslance'],
      ['fischl', 'favoniuswarbow'],
      ['sucrose', 'favoniuscodex'],
    ];
    const loaded = await Promise.all(
      specs.map(async ([id, weapon, c]) => {
        const build = await loadTestBuild(id, weapon, { constellation: c ?? 0 });
        const actions = await getCharacterActions(build.character);
        return [id, build, actions] as const;
      }),
    );
    for (const [id, build, actions] of loaded) {
      builds.set(id, build);
      if (actions) actionDefs.set(id, actions);
    }
    const [noblesse, vv] = await Promise.all([
      getArtifactSet('noblesseoblige'),
      getArtifactSet('viridescentvenerer'),
    ]);
    builds.set('bennett-no', await attachFourPieceSet(builds.get('bennett')!, noblesse));
    builds.set('kazuha-vv', await attachFourPieceSet(builds.get('kaedeharakazuha')!, vv));
  });

  function setupActor(project: Project, key: string, actorId = key.split('-')[0]): string {
    const build = builds.get(key)!;
    const id = addTimelineActor(project, build, actorId);
    const actions = actionDefs.get(build.character.id);
    if (actions) attachOfficial(project, id, actions);
    return id;
  }

  it('supports extend and evict-oldest summon replay policies plus null-interval gap handling', () => {
    const kaeya = builds.get('kaeya')!;
    const skillHitId = firstHitId(kaeya, 'skill');

    const ext = createTimelineProject('summon-extend');
    const kid = addTimelineActor(ext, kaeya, 'kaeya');
    ext.actionStates = [{
      actorId: kid,
      startMs: 0,
      initial: initialReady,
      actions: makeCustomActionsDef(kaeya, [{
        id: 'kaeya.summon.extend',
        skillId: 'kaeya.skill',
        kind: 'skill',
        activation: {},
        durationMs: 400,
        cancelAfterMs: 300,
        hits: [],
        summonCadence: { id: 'turret', spawnOffsetMs: 0, firstTickOffsetMs: 500, intervalMs: 1000, durationMs: 2000, hitId: skillHitId, replayPolicy: 'extend' },
        sources: ['s'],
      }]),
    }];
    const e1 = addTimelineAction(ext, kid, 'kaeya.skill', 0, { actionId: 'kaeya.summon.extend' });
    const e2 = addTimelineAction(ext, kid, 'kaeya.skill', 1000, { actionId: 'kaeya.summon.extend' });
    spawnActionChildren(ext, [e1, e2]);
    expect(ext.timeline.filter(r => r.provenance === 'derived').map(r => r.timeMs)).toEqual([500, 1500, 2500]);

    const evict = createTimelineProject('summon-evict');
    const eid = addTimelineActor(evict, kaeya, 'kaeya');
    evict.actionStates = [{
      actorId: eid,
      startMs: 0,
      initial: initialReady,
      actions: makeCustomActionsDef(kaeya, [{
        id: 'kaeya.summon.evict',
        skillId: 'kaeya.skill',
        kind: 'skill',
        activation: {},
        durationMs: 300,
        cancelAfterMs: 200,
        hits: [],
        summonCadence: { id: 'totem', spawnOffsetMs: 0, firstTickOffsetMs: 500, intervalMs: 1000, durationMs: 1200, capacity: 2, hitId: skillHitId, replayPolicy: 'evict-oldest' },
        sources: ['s'],
      }]),
    }];
    const a1 = addTimelineAction(evict, eid, 'kaeya.skill', 0, { actionId: 'kaeya.summon.evict' });
    const a2 = addTimelineAction(evict, eid, 'kaeya.skill', 200, { actionId: 'kaeya.summon.evict' });
    const a3 = addTimelineAction(evict, eid, 'kaeya.skill', 400, { actionId: 'kaeya.summon.evict' });
    spawnActionChildren(evict, [a1, a2, a3]);
    expect(evict.timeline.filter(r => r.derivedFrom?.actionRecordId === a1)).toHaveLength(0);
    expect(evict.timeline.filter(r => r.derivedFrom?.actionRecordId === a2).map(r => r.timeMs)).toEqual([700]);
    expect(evict.timeline.filter(r => r.derivedFrom?.actionRecordId === a3).map(r => r.timeMs)).toEqual([900]);

    // Null interval keeps known prefix ticks while reporting a summon gap; tickCap=1 suppresses interval gap.
    const nullProj = createTimelineProject('summon-null');
    const nid = addTimelineActor(nullProj, kaeya, 'kaeya');
    nullProj.actionStates = [{
      actorId: nid,
      startMs: 0,
      initial: initialReady,
      actions: makeCustomActionsDef(kaeya, [
        {
          id: 'seq',
          skillId: 'kaeya.skill',
          kind: 'skill',
          activation: {},
          durationMs: 400,
          cancelAfterMs: 300,
          hits: [],
          summonCadence: {
            id: 'irr',
            spawnOffsetMs: 0,
            firstTickOffsetMs: 200,
            intervalsMs: [500, null, 500],
            durationMs: 4000,
            hitId: skillHitId,
            replayPolicy: 'replace',
          },
          sources: ['s'],
        },
        {
          id: 'cap',
          skillId: 'kaeya.burst',
          kind: 'burst',
          activation: {},
          durationMs: 400,
          cancelAfterMs: 300,
          hits: [],
          summonCadence: {
            id: 'one',
            spawnOffsetMs: 0,
            firstTickOffsetMs: 100,
            intervalMs: null,
            durationMs: 1000,
            tickCap: 1,
            hitId: skillHitId,
            replayPolicy: 'replace',
          },
          sources: ['s'],
        },
      ]),
    }];
    const seqAct = addTimelineAction(nullProj, nid, 'kaeya.skill', 0, { actionId: 'seq' });
    const capAct = addTimelineAction(nullProj, nid, 'kaeya.burst', 5000, { actionId: 'cap' });
    const res = spawnActionChildren(nullProj, [seqAct, capAct]);
    expect(nullProj.timeline.filter(r => r.derivedFrom?.actionRecordId === seqAct).map(r => r.timeMs)).toEqual([200, 700]);
    expect(res.gaps.some(g => g.actionRecordId === seqAct && g.area === 'summon')).toBe(true);
    expect(res.gaps.some(g => g.actionRecordId === capAct && g.area === 'summon')).toBe(false);
  });

  it('settles summon tick particles (Ineffa 10->6.6, replace 3->1.98), Furina Salon recast, and custom buff intervals', () => {
    const ineffaProj = createTimelineProject('ineffa-ticks');
    ineffaProj.timing = { ...DEFAULT_PROJECT_TIMING, mode: 'optimal', delaysMs: { ...OPTIMAL_ACTION_DELAYS_MS }, autoExpand: true };
    const iid = setupActor(ineffaProj, 'ineffa');
    const ie1 = addTimelineAction(ineffaProj, iid, 'ineffa.skill', 0, { actionVariant: 'tap' });
    spawnActionChildren(ineffaProj, [ie1]);
    const ieEval = evaluateTimeline(ineffaProj);
    const ticks = ieEval.plan!.timeline.filter(r => r.derivedFrom?.actionRecordId === ie1 && r.derivedFrom.slotKey === 'summon:ineffa.birgitta');
    expect(ticks).toHaveLength(10);
    expect(ieEval.schedule!.particles.filter(p => p.actionRecordId === ie1).reduce((s, p) => s + p.expectedCount, 0)).toBeCloseTo(6.6, 6);

    const replaceProj = createTimelineProject('ineffa-replace');
    replaceProj.timing = { ...DEFAULT_PROJECT_TIMING, mode: 'optimal', delaysMs: { ...OPTIMAL_ACTION_DELAYS_MS }, autoExpand: true };
    const rid = setupActor(replaceProj, 'ineffa');
    const re1 = addTimelineAction(replaceProj, rid, 'ineffa.skill', 0, { actionVariant: 'tap' });
    const re2 = addTimelineAction(replaceProj, rid, 'ineffa.skill', 6000, { actionVariant: 'tap' });
    spawnActionChildren(replaceProj, [re1, re2]);
    expect(summarizeTimelineSchedule(replaceProj).particles.filter(p => p.actionRecordId === re1).reduce((s, p) => s + p.expectedCount, 0)).toBeCloseTo(1.98, 6);

    // Furina Ousia E spawns all 3 Salon members individually and replaces them on recast.
    const fProj = createTimelineProject('furina-salon');
    fProj.timing = { ...DEFAULT_PROJECT_TIMING, mode: 'optimal', delaysMs: { ...OPTIMAL_ACTION_DELAYS_MS }, autoExpand: true };
    const fid = setupActor(fProj, 'furina');
    const fe1 = addTimelineAction(fProj, fid, 'furina.skill', 0, { actionVariant: 'tap' });
    const fe2 = addTimelineAction(fProj, fid, 'furina.skill', 10000, { actionVariant: 'tap' });
    spawnActionChildren(fProj, [fe1, fe2]);
    const hitsOf = (actId: string, hitId: string) => fProj.timeline.filter(r => r.derivedFrom?.actionRecordId === actId && r.damage?.hit.hitId === hitId);
    expect(hitsOf(fe1, 'furina.skill.param4').every(r => r.timeMs < 10300)).toBe(true);
    expect(hitsOf(fe2, 'furina.skill.param4')).toHaveLength(17);
    expect(hitsOf(fe2, 'furina.skill.param3')).toHaveLength(9);
    expect(hitsOf(fe2, 'furina.skill.param5')).toHaveLength(6);

    // Relinking high-frequency buff intervals on custom character clones matches built-in results.
    const dealer = builds.get('kaeya')!;
    for (const [id, buffSuffix, duration, stat] of [
      ['bennett', 'inspiration', 12000, 'attack'],
      ['kaedeharakazuha', 'c2.autumn-em', 8000, 'elementalMastery'],
    ] as const) {
      const sample = (supportBuild: Build) => {
        const p = createTimelineProject(`hf-${id}`);
        p.combatBaseline = { ...DEFAULT_COMBAT_BASELINE };
        addTimelineActor(p, supportBuild, 'support');
        addTimelineActor(p, dealer, 'dealer');
        const castId = addTimelineAction(p, 'support', `${supportBuild.character.id}.burst`, 0);
        p.buffs = [{ id: 'buff-field', actorId: 'support', buff: { namespace: supportBuild.character.namespace, id: `${supportBuild.character.id}.${buffSuffix}` }, startMs: 0, endMs: duration, parentId: castId }];
        addTimelineFieldSwitch(p, 'dealer', 600);
        const hIn = addTimelineHit(p, 'dealer', 'kaeya.normal.param1', duration - 1);
        const hOut = addTimelineHit(p, 'dealer', 'kaeya.normal.param1', duration);
        const prep = prepareProjectRuntime(p);
        if (!prep.ok) throw new Error(JSON.stringify(prep.issues));
        return [hIn, hOut].map(h => readRuntimePanel(prep.runtime, 'dealer', p.timeline.find(e => e.id === h)!).stats[stat]!);
      };
      const expected = sample(builds.get(id)!);
      expect(expected[0]).toBeGreaterThan(expected[1]);
      expect(sample(cloneAsCustom(builds.get(id)!))).toEqual(expected);
    }
  });

  it('rotation 1: Bennett (4pc Noblesse) + Kazuha (4pc VV) + Xiangling + Xingqiu expands and evaluates cleanly', () => {
    const p = createTimelineProject('rot-national');
    p.timing = { ...DEFAULT_PROJECT_TIMING, mode: 'optimal', delaysMs: { ...OPTIMAL_ACTION_DELAYS_MS }, autoExpand: true };
    const bId = setupActor(p, 'bennett-no', 'bennett');
    const kId = setupActor(p, 'kazuha-vv', 'kazuha');
    const xqId = setupActor(p, 'xingqiu');
    const xlId = setupActor(p, 'xiangling');

    addTimelineAction(p, bId, 'bennett.burst', 0, { actionKind: 'burst', actionVariant: 'burst' });
    addTimelineAction(p, kId, 'kaedeharakazuha.skill', 1000, { actionKind: 'skill', actionVariant: 'tap' });
    addTimelineAction(p, kId, 'kaedeharakazuha.burst', 1800, { actionKind: 'burst', actionVariant: 'burst' });
    addTimelineAction(p, xqId, 'xingqiu.skill', 3200, { actionKind: 'skill', actionVariant: 'tap' });
    const xlQ = addTimelineAction(p, xlId, 'xiangling.burst', 4200, { actionKind: 'burst', actionVariant: 'burst' });

    spawnActionChildren(p, p.timeline.map(r => r.id));
    expect(projectSchema.safeParse(p).success).toBe(true);
    expect(p.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === xlQ).length).toBeGreaterThanOrEqual(10);
    const res = evaluateTimeline(p);
    expect(res.status).toBe('complete');
    expect(res.totalValue).toBeGreaterThan(0);
    expect(res.effectInstances?.some(e => e.effect.includes('noblesseoblige'))).toBe(true);
  });

  it('rotation 2: Natlan Nightsoul/Burning (Kinich + Emilie + Ororon + Varesa) expands summons and special burst', () => {
    const p = createTimelineProject('rot-natlan');
    p.timing = { ...DEFAULT_PROJECT_TIMING, mode: 'optimal', delaysMs: { ...OPTIMAL_ACTION_DELAYS_MS }, autoExpand: true };
    const emId = setupActor(p, 'emilie');
    const orId = setupActor(p, 'ororon');
    const kiId = setupActor(p, 'kinich');
    const vaId = setupActor(p, 'varesa');

    addTimelineAction(p, emId, 'emilie.skill', 0, { actionKind: 'skill', actionVariant: 'tap' });
    addTimelineAction(p, emId, 'emilie.burst', 800, { actionKind: 'burst', actionVariant: 'burst' });
    addTimelineAction(p, orId, 'ororon.skill', 2400, { actionKind: 'skill', actionVariant: 'tap' });
    addTimelineAction(p, orId, 'ororon.burst', 3200, { actionKind: 'burst', actionVariant: 'burst' });
    addTimelineAction(p, kiId, 'kinich.skill', 4500, { actionId: 'kinich.skill.cannon', actionKind: 'skill' });
    addTimelineAction(p, kiId, 'kinich.burst', 5600, { actionKind: 'burst', actionVariant: 'burst' });
    addTimelineAction(p, vaId, 'varesa.skill', 8600, { actionKind: 'skill', actionVariant: 'tap' });
    addTimelineAction(p, vaId, 'varesa.burst', 9400, { actionKind: 'burst', actionVariant: 'special-burst' });

    spawnActionChildren(p, p.timeline.map(r => r.id));
    expect(projectSchema.safeParse(p).success).toBe(true);
    const schedule = summarizeTimelineSchedule(p);
    expect(schedule.actions.every(a => a.timingSource === 'measured')).toBe(true);
    const res = evaluateTimeline(p);
    expect(res.status).toBe('complete');
    expect(res.totalValue).toBeGreaterThan(0);
  });

  it('rotation 3: Off-field summon core (Furina + Ineffa + Fischl + Sucrose) expands and evaluates cleanly', () => {
    const p = createTimelineProject('rot-summons');
    p.timing = { ...DEFAULT_PROJECT_TIMING, mode: 'optimal', delaysMs: { ...OPTIMAL_ACTION_DELAYS_MS }, autoExpand: true };
    const fId = setupActor(p, 'furina');
    const iId = setupActor(p, 'ineffa');
    const fiId = setupActor(p, 'fischl');
    const sId = setupActor(p, 'sucrose');

    addTimelineAction(p, fId, 'furina.skill', 0, { actionKind: 'skill', actionVariant: 'tap' });
    addTimelineAction(p, iId, 'ineffa.skill', 1000, { actionKind: 'skill', actionVariant: 'tap' });
    addTimelineAction(p, fiId, 'fischl.skill', 2200, { actionKind: 'skill', actionVariant: 'tap' });
    addTimelineAction(p, sId, 'sucrose.skill', 3400, { actionKind: 'skill', actionVariant: 'tap' });
    addTimelineAction(p, sId, 'sucrose.burst', 4400, { actionKind: 'burst', actionVariant: 'burst' });

    spawnActionChildren(p, p.timeline.map(r => r.id));
    expect(projectSchema.safeParse(p).success).toBe(true);
    const schedule = summarizeTimelineSchedule(p);
    expect(schedule.particles.length).toBeGreaterThanOrEqual(15);
    const res = evaluateTimeline(p);
    expect(res.status).toBe('complete');
    expect(res.points.length).toBeGreaterThan(30);
    expect(res.totalValue).toBeGreaterThan(0);
  });
});
