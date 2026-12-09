import { describe, expect, it } from 'vitest';
import { getArtifactSet, getCharacterActions } from '@leyline/game-data';
import { linkCharacterFile } from '@leyline/game-data/character-file';
import { DEFAULT_COMBAT_BASELINE, putHitFact, type Build, type Project } from '@leyline/schema';
import { collectCalculationRoots, evaluateTimeline, spawnActionChildren } from '@leyline/engine';
import { resolveSummons } from '../../../../src/engine/src/calculation/project/summons';
import { evaluateRuntimeHit, prepareProjectRuntime, readRuntimePanel } from '../../../../src/engine/src/calculation/project/project';
import { addTestAction, addTestActor, addTestFieldSwitch, addTestHit, createTestProject, loadTestBuild } from '../../../helpers/timeline-action-fixture';

function standard() {
  const project = createTestProject();
  project.combatBaseline = { ...DEFAULT_COMBAT_BASELINE };
  return project;
}
function runtime(project: Project) {
  const prepared = prepareProjectRuntime(project);
  if (!prepared.ok) throw new Error(JSON.stringify(prepared.issues));
  return prepared.runtime;
}
function customClone(build: Build): Build {
  const source = build.character;
  const id = 'custom-' + source.id;
  const metadata: typeof source.metadata = JSON.parse(JSON.stringify(source.metadata).replaceAll('"' + source.id + '.', '"' + id + '.'));
  metadata.id = id;
  metadata.namespace = 'custom:timeline-regression';
  metadata.derivedFrom = { id: source.id, name: source.identity.name };
  const character = linkCharacterFile(metadata, source.dataVersion, collectCalculationRoots);
  expect(character.origin).toBe('custom');
  return { ...build, character };
}

describe('custom character timelines', () => {
  it.each([
    ['bennett', 6, 'inField', 12000, 'attack'],
    ['kaedeharakazuha', 2, 'autumnWhirlwindArea', 8000, 'elementalMastery'],
  ] as const)('relinks the %s field to the incoming actor', async (id, constellation, fact, duration, stat) => {
    const builtin = await loadTestBuild(id, 'favoniussword', { constellation });
    const dealer = await loadTestBuild('kaeya');
    function sample(build: Build) {
      const p = standard(), prefix = build.character.id + '.';
      addTestActor(p, build, 'support');
      addTestActor(p, dealer, 'dealer');
      addTestAction(p, 'support', prefix + 'burst', 0);
      addTestFieldSwitch(p, 'dealer', 600);
      const probes = [duration - 1, duration].map(time => addTestHit(p, 'dealer', 'kaeya.normal.param1', time));
      const r = runtime(p);
      return probes.map(probe => {
        const event = r.context.events.find(e => e.id === probe)!;
        const row = p.timeline.find(e => e.id === probe)!;
        return {
          active: event.derivedStates?.before.dealer[prefix + fact]?.value?.value,
          infusion: event.facts.partyInfusion?.value?.value,
          stat: readRuntimePanel(r, 'dealer', row).stats[stat]!,
        };
      });
    }
    const expected = sample(builtin);
    expect(expected.map(e => e.active)).toEqual([true, false]);
    expect(expected[0].stat).toBeGreaterThan(expected[1].stat);
    if (id === 'bennett') expect(expected.map(e => e.infusion)).toEqual(['pyro', undefined]);
    expect(sample(customClone(builtin))).toEqual(expected);
  });

  it('relinks Salon drain, member count and Fanfare on a custom support', async () => {
    const builtin = await loadTestBuild('furina', 'splendoroftranquilwaters');
    const dealer = await loadTestBuild('kaeya');
    function sample(build: Build) {
      const p = standard(), prefix = build.character.id + '.';
      addTestActor(p, build, 'support');
      addTestActor(p, dealer, 'dealer');
      addTestAction(p, 'support', prefix + 'burst', 0);
      const first = addTestHit(p, 'dealer', 'kaeya.skill.param1', 100);
      const tick = addTestHit(p, 'support', prefix + 'skill.param4', 200);
      const last = addTestHit(p, 'dealer', 'kaeya.skill.param1', 300);
      const r = runtime(p);
      return {
        costs: r.context.events.filter(e => e.sourceEventIds.includes(tick) && e.facts.hpRatioChange)
          .map(e => [e.actorId, e.facts.hpRatioChange.value?.value]),
        members: r.context.events.find(e => e.id === tick)?.facts[prefix + 'salonAllies']?.value?.value,
        damage: [first, last].map(id => evaluateRuntimeHit(r, 'dealer', p.timeline.find(row => row.id === id)!).value!),
      };
    }
    const expected = sample(builtin);
    expect(expected.costs).toEqual([['support', -0.016], ['dealer', -0.016]]);
    expect(expected.members).toBe(2);
    expect(expected.damage[1] / expected.damage[0]).toBeCloseTo(1 + 3.2 * 0.0023, 5);
    expect(sample(customClone(builtin))).toEqual(expected);
  });
});

describe('equipped timeline triggers', () => {
  it('hands R5 Tales to the incoming actor for 10s with an independent 20s cooldown', async () => {
    const p = standard();
    addTestActor(p, await loadTestBuild('barbara', 'thrillingtalesofdragonslayers', { refinement: 5 }), 'holder');
    addTestActor(p, await loadTestBuild('kaeya', 'favoniussword'), 'dealer');
    const times = [0, 1000, 10999, 11000, 21000];
    addTestFieldSwitch(p, 'dealer', 1000);
    addTestFieldSwitch(p, 'holder', 3000);
    addTestFieldSwitch(p, 'dealer', 5000);
    addTestFieldSwitch(p, 'holder', 20000);
    p.timeline.push({ id: 'entry', timeMs: 21000, order: 0, actor: 'dealer', definition: 'dealer-character',
      kind: 'state-change', facts: { enteredField: { value: { kind: 'boolean', value: true }, provenance: 'explicit', sourceRefs: [] } } });
    const probes = times.map(t => addTestHit(p, 'dealer', 'kaeya.skill.param1', t));
    const r = runtime(p);
    const values = probes.map(id => readRuntimePanel(r, 'dealer', p.timeline.find(row => row.id === id)!).stats.attack!);
    expect(values[0]).toBeGreaterThan(0);
    for (const i of [1, 2, 4]) expect(values[i]).toBeCloseTo(values[0] * 1.48, 5);
    expect(values[3]).toBeCloseTo(values[0], 5);
  });

  it('applies Golden Troupe backstage and for exactly two seconds on return', async () => {
    const p = standard(), build = await loadTestBuild('kaeya', 'favoniussword');
    const set = (await getArtifactSet('goldentroupe'))!;
    build.sets = [set];
    build.theoreticalSetSlots = set.slots.slice(0, 4).map(slot => ({ slot, setId: set.id }));
    addTestActor(p, build, 'holder');
    addTestActor(p, await loadTestBuild('bennett', 'favoniussword'), 'other');
    p.combatStates = [{ id: 'off', actor: 'holder', startMs: 1000, endMs: 3000, values: { onField: false } }];
    const probes = [0, 1500, 4999, 5000].map(t => addTestHit(p, 'holder', 'kaeya.skill.param1', t));
    const r = runtime(p);
    const values = probes.map(id => evaluateRuntimeHit(r, 'holder', p.timeline.find(row => row.id === id)!).value);
    expect(values[0]).toBeGreaterThan(0);
    for (const i of [1, 2]) expect(values[i]! / values[0]!).toBeCloseTo(1.70 / 1.45, 6);
    expect(values[3]).toBeCloseTo(values[0]!, 6);
  });

  it('turns a Chevalmarin attack into per-member HP losses and Fanfare', async () => {
    const p = standard();
    addTestActor(p, await loadTestBuild('furina', 'splendoroftranquilwaters'), 'f');
    addTestActor(p, await loadTestBuild('kaeya', 'favoniussword'), 'k');
    addTestAction(p, 'f', 'furina.burst', 0);
    const first = addTestHit(p, 'k', 'kaeya.skill.param1', 100);
    const tick = addTestHit(p, 'f', 'furina.skill.param4', 200);
    const last = addTestHit(p, 'k', 'kaeya.skill.param1', 300);
    const r = runtime(p);
    const changes = r.context.events.filter(e => e.sourceEventIds.includes(tick) && e.facts.hpRatioChange);
    expect(changes.map(e => [e.actorId, e.facts.hpRatioChange.value?.value])).toEqual([['f', -0.016], ['k', -0.016]]);
    const hits = [first, last].map(id => evaluateRuntimeHit(r, 'k', p.timeline.find(row => row.id === id)!));
    expect(hits[0].value).toBeGreaterThan(0);
    expect(hits[1].value! / hits[0].value!).toBeCloseTo(1 + 3.2 * 0.0023, 5);
    expect(r.context.events.find(e => e.id === last)?.derivedStates?.before.f['splendoroftranquilwaters.teammateHpLayers'].value?.value).toBe(1);
  });

  it('stops salon drain at half HP even when subsequent hits carry opening HP presets', async () => {
    const p = standard();
    p.combatBaseline!.hpRatio = 0.51;
    addTestActor(p, await loadTestBuild('furina'), 'f');
    const ids = [100, 2200].map(t => addTestHit(p, 'f', 'furina.skill.param4', t));
    for (const row of p.timeline) putHitFact(row.damage!.facts ??= [], { kind: 'actor', id: 'f' }, 'hpRatio', { kind: 'quantity', unit: 'scalar', value: 0.51 }, 'preset');
    const r = runtime(p);
    expect(r.context.events.filter(e => e.facts.hpRatioChange).map(e => e.sourceEventIds)).toEqual([[ids[0]]]);
    expect(r.context.events.find(e => e.id === ids[1])?.facts['furina.salonAllies'].value?.value).toBe(0);
  });

  it('caps and expires both R1 Splendor effects on separate owner and teammate HP clocks', async () => {
    const p = standard();
    addTestActor(p, await loadTestBuild('kaeya', 'splendoroftranquilwaters'), 'owner');
    addTestActor(p, await loadTestBuild('barbara', 'favoniuscodex'), 'ally');
    const before = addTestHit(p, 'owner', 'kaeya.skill.param1', 0);
    for (const actor of ['owner', 'ally']) for (const timeMs of [100, 150, 300, 500]) {
      p.timeline.push({ id: actor + timeMs, actor, timeMs, order: actor === 'owner' ? 0 : 1, kind: 'state-change', definition: actor + '-character',
        facts: { hpRatioChange: { provenance: 'explicit', sourceRefs: [], value: { kind: 'quantity', unit: 'scalar', value: -0.01 } } } });
    }
    const during = addTestHit(p, 'owner', 'kaeya.skill.param1', 6499);
    const end = addTestHit(p, 'owner', 'kaeya.skill.param1', 6500);
    const r = runtime(p);
    const hits = [before, during, end].map(id => evaluateRuntimeHit(r, 'owner', p.timeline.find(e => e.id === id)!));
    expect(hits[1].value! / hits[0].value!).toBeCloseTo(1.24, 6);
    expect(hits[2].value).toBeCloseTo(hits[0].value!, 6);
    const hp = [before, during, end].map(id => readRuntimePanel(r, 'owner', p.timeline.find(e => e.id === id)!).stats.hp!);
    expect(hp[1] / hp[0]).toBeCloseTo(1.28, 6);
    expect(hp[2]).toBeCloseTo(hp[0], 6);
  });

  it.each([
    ['mavuika', 'favoniusgreatsword', 'flamestrider.n1', 'skill.param4', 317, 1.052075],
    ['skirk', 'favoniussword', 'sevenfold.n1', 'skill.param1', 200, 2.440263],
  ] as const)('expands the %s stance multiplier and impact offset', async (id, weapon, stance, hit, delay, multiplier) => {
    const p = standard(), build = await loadTestBuild(id, weapon);
    addTestActor(p, build, id);
    const actions = (await getCharacterActions(build.character))!;
    p.actionStates = [{ actorId: id, actions, startMs: 0, initial: {} }];
    addTestAction(p, id, id + '.skill', 0, id === 'mavuika' ? { actionId: 'mavuika.skill.hold' } : {});
    const source = addTestAction(p, id, id + '.normal', 1200, { actionId: id + '.' + stance, actionKind: 'normal' });
    spawnActionChildren(p, p.timeline.filter(r => r.kind === 'action').map(r => r.id));
    const expanded = p;
    const row = expanded.timeline.find(e => e.derivedFrom?.actionRecordId === source && e.damage?.hit.hitId === id + '.' + hit)!;
    expect(row?.timeMs).toBe(1200 + delay);
    const r = runtime(expanded), result = evaluateRuntimeHit(r, id, row);
    const state = r.context.events.find(e => e.id === row.id)?.derivedStates?.before[id];
    expect(state?.[id + (id === 'mavuika' ? '.flamestrider' : '.sevenfold')].value?.value).toBe(true);
    expect(result.parts.multiplier).toBeCloseTo(multiplier, 6);
    expect(result.value).toBeGreaterThan(0);
  });

  it.each([
    ['mavuika', 'favoniusgreatsword', 'flamestrider', 'spirit'],
    ['skirk', 'favoniussword', 'sevenfold', 'voidRifts'],
    ['xilonen', 'favoniussword', 'sourceSamplesActive', 'nightsoul'],
  ] as const)('replays the %s resource transitions after renaming its custom character and skill identities', async (id, weapon, flag, resource) => {
    const original = await loadTestBuild(id, weapon);
    const supports = await Promise.all([loadTestBuild('kaeya'), loadTestBuild('barbara', 'favoniuscodex')]);
    function run(build: typeof original) {
      const p = standard(), prefix = build.character.id + '.';
      addTestActor(p, build, 'owner');
      addTestActor(p, supports[0], 'k');
      addTestActor(p, supports[1], 'b');
      const before = addTestHit(p, 'k', 'kaeya.skill.param1', 0);
      addTestAction(p, 'owner', prefix + 'skill', 100, id === 'mavuika' ? { actionId: prefix + 'skill.hold' } : {});
      if (id === 'xilonen') {
        addTestHit(p, 'owner', prefix + 'normal.roller10', 500);
        addTestHit(p, 'owner', prefix + 'normal.roller11', 700);
      } else if (id === 'mavuika') {
        addTestHit(p, 'owner', prefix + 'skill.param4', 500);
      } else {
        p.timeline.push({ id: 'freeze', actor: 'owner', definition: 'owner-character', timeMs: 500, order: 0,
          kind: 'state-change', observedReaction: 'freeze' });
      }
      const after = addTestHit(p, 'k', 'kaeya.skill.param1', 1100);
      const r = runtime(p);
      return [before, after].map(probe => {
        const state = r.context.events.find(e => e.id === probe)!.derivedStates!.before.owner;
        return [state[prefix + flag].value?.value, state[prefix + resource].value?.value];
      });
    }
    const baseline = run(original);
    expect(baseline[0][0]).toBe(false);
    expect(baseline[1][0]).toBe(true);
    if (id === 'mavuika') expect(baseline[1][1]).toBeCloseTo(10.5, 6);
    if (id === 'skirk') expect(baseline[1][1]).toBe(1);
    if (id === 'xilonen') expect(baseline[1][1]).toBe(false);
    expect(run(customClone(original))).toEqual(baseline);
  });

  it('converts consumed Nightsoul and landed normals into Fighting Spirit, then snapshots the burst spend', async () => {
    const p = standard();
    addTestActor(p, await loadTestBuild('mavuika', 'favoniusgreatsword'), 'm');
    addTestActor(p, await loadTestBuild('xilonen'), 'x');
    addTestAction(p, 'm', 'mavuika.skill', 0, { actionId: 'mavuika.skill.hold' });
    addTestHit(p, 'm', 'mavuika.skill.param4', 1000);
    p.timeline.push({ id: 'nightsoul-loss', actor: 'x', definition: 'x-character', timeMs: 1100, order: 0, kind: 'state-change',
      facts: { nightsoulChange: { provenance: 'explicit', sourceRefs: [], value: { kind: 'quantity', unit: 'scalar', value: -90 } } } });
    const burst = addTestAction(p, 'm', 'mavuika.burst', 1200);
    const hit = addTestHit(p, 'm', 'mavuika.burst.param1', 1500);
    const r = runtime(p);
    const spend = r.context.events.find(e => e.id === burst)?.derivedStates?.before.m['mavuika.spirit'].value?.value;
    expect(spend).toBeCloseTo(12 * 0.9 + 1.5 + 90, 6);
    expect(r.context.events.find(e => e.id === hit)?.facts['mavuika.fightingSpirit'].value?.value).toBe(spend);
  });

  it('applies the 2.5 second rift cooldown and absorbs two rifts on Skirk’s special burst', async () => {
    const p = standard();
    addTestActor(p, await loadTestBuild('skirk'), 's');
    addTestAction(p, 's', 'skirk.skill', 0);
    for (const timeMs of [300, 600, 2800]) p.timeline.push({ id: 'freeze-' + timeMs, actor: 's', definition: 's-character',
      timeMs, order: 0, kind: 'state-change', observedReaction: 'freeze' });
    const burst = addTestAction(p, 's', 'skirk.burst', 3100, { actionVariant: 'special-burst' });
    const hit = addTestHit(p, 's', 'skirk.skill.param1', 3200);
    const r = runtime(p), event = r.context.events.find(e => e.id === burst)!;
    expect(event.derivedStates?.before.s['skirk.voidRifts'].value?.value).toBe(2);
    expect(event.derivedStates?.after.s['skirk.voidRifts'].value?.value).toBe(0);
    expect(r.context.events.find(e => e.id === hit)?.facts['skirk.consumedRifts'].value?.value).toBe(2);
  });

  it.each([
    ['noblesseoblige', 'attack', 1.20],
    ['tenacityofthemillelith', 'attack', 1.20],
    ['deepwoodmemories', 'damage', 1.10 / 0.90],
    ['viridescentvenerer', 'damage', 1.15 / 0.90],
    ['scrolloftheheroofcindercity', 'damage', 1.12],
    ['obsidiancodex', 'critRate', 0.40],
    ['instructor', 'elementalMastery', 120],
    ['marechausseehunter', 'critRate', 0.36],
  ] as const)('resolves %s before and after a recorded trigger', async (setId, stat, delta) => {
    const swirl = ['instructor', 'scrolloftheheroofcindercity', 'viridescentvenerer'].includes(setId);
    const p = standard(), holder = await loadTestBuild(swirl ? 'lynette' : 'kaeya', 'favoniussword');
    const set = (await getArtifactSet(setId))!;
    holder.sets = [set];
    holder.theoreticalSetSlots = set.slots.slice(0, 4).map(slot => ({ slot, setId }));
    addTestActor(p, holder, 'holder');
    const dendro = setId === 'deepwoodmemories';
    addTestActor(p, await loadTestBuild(dendro ? 'baizhu' : 'kaeya', dendro ? 'favoniuscodex' : 'favoniussword'), 'dealer');
    const actor = stat === 'critRate' ? 'holder' : 'dealer', hit = dendro ? 'baizhu.skill.param1' : 'kaeya.skill.param1';
    const first = addTestHit(p, actor, hit, 0);
    if (setId === 'noblesseoblige') addTestAction(p, 'holder', 'kaeya.burst', 100);
    else if (setId === 'tenacityofthemillelith' || dendro) addTestHit(p, 'holder', 'kaeya.skill.param1', 100);
    else if (stat === 'critRate') {
      const key = setId === 'obsidiancodex' ? 'nightsoulChange' : 'hpRatioChange';
      for (const timeMs of [100, 400, 700]) p.timeline.push({ id: 'loss-' + timeMs, kind: 'state-change', timeMs, order: 0,
        actor: 'holder', definition: 'holder-character', facts: {
          [key]: { provenance: 'explicit', sourceRefs: [], value: { kind: 'quantity', unit: 'scalar', value: -0.01 } },
        } });
    } else p.timeline.push({ id: 'reaction', kind: 'damage', timeMs: 100, order: 0,
      actor: 'holder', definition: 'holder-real-damage', reactionEvent: {
        family: 'swirl', element: 'cryo', triggerActorId: 'holder', contributors: [{ actorId: 'holder', qualified: true, crit: 'noncritical' }],
      } });
    const last = addTestHit(p, actor, hit, 1000);
    const manualEffect = {
      noblesseoblige: 'burst-team-attack.team-attack', tenacityofthemillelith: 'skill', deepwoodmemories: 'resistance',
      viridescentvenerer: 'shred-cryo', scrolloftheheroofcindercity: 'base-cryo', obsidiancodex: 'nightsoul-consumed',
      instructor: 'reaction-mastery', marechausseehunter: 'hp-change',
    }[setId];
    const layers = setId === 'marechausseehunter' ? 3 : 1;
    for (let order = 0; order < layers; order++) p.timeline.push({ id: 'confirmed-' + order, actor: 'holder',
      timeMs: 30000, order, definition: 'holder-character', kind: 'state-change',
      confirmedBuff: { namespace: 'builtin', id: setId + '.' + manualEffect, remainingMs: 800 } });
    const manual = addTestHit(p, actor, hit, 30799), expired = addTestHit(p, actor, hit, 30800);
    const r = runtime(p);
    const values = [first, last, manual, expired].map(id => {
      const row = p.timeline.find(e => e.id === id)!;
      return stat === 'damage' ? evaluateRuntimeHit(r, actor, row).value : readRuntimePanel(r, actor, row).stats[stat];
    });
    expect(values.every(value => typeof value === 'number')).toBe(true);
    expect(values[2]).toBeCloseTo(values[1]!, 6);
    expect(values[3]).toBeCloseTo(values[0]!, 6);
    if (stat === 'critRate' || stat === 'elementalMastery') expect(values[1]! - values[0]!).toBeCloseTo(delta, 6);
    else expect(values[1]! / values[0]!).toBeCloseTo(delta, 6);
  });

  it('schedules five lunar bloom impacts from 60 gravity and keeps their source identity on replay', async () => {
    const p = standard();
    addTestActor(p, await loadTestBuild('columbina', 'favoniuscodex'), 'c');
    addTestAction(p, 'c', 'columbina.skill', 0);
    for (const timeMs of [400, 2400, 4400]) p.timeline.push({ id: 'bloom-' + timeMs, kind: 'state-change',
      actor: 'c', definition: 'c-character', timeMs, order: 0, observedReaction: 'lunar-bloom' });
    const result = resolveSummons(p).project;
    const marker = result.timeline.find(row => row.facts?.gravityInterference)!;
    expect(marker.timeMs).toBe(6350);
    expect(result.timeline.filter(row => row.sourceEventIds?.includes(marker.id)).map(row => [row.timeMs, row.damage?.hit.hitId]))
      .toEqual([1183, 1267, 1367, 1517, 1700].map(delay => [6350 + delay, 'columbina.skill.param4']));
    expect(resolveSummons(result).project.timeline).toEqual(result.timeline);
    const evaluated = evaluateTimeline(p);
    const ids = result.timeline.filter(row => row.sourceEventIds?.includes(marker.id)).map(row => row.id);
    const impacts = evaluated.points.filter(point => ids.includes(point.id));
    expect(impacts).toHaveLength(5);
    expect(impacts.every(point => typeof point.value === 'number' && point.value > 0)).toBe(true);
  });

  it('ends Bennett C6 infusion at 12 seconds and Kazuha C2 field mastery at 8 seconds', async () => {
    for (const [owner, constellation, key, duration] of [
      ['bennett', 6, 'bennett.inField', 12000],
      ['kaedeharakazuha', 2, 'kaedeharakazuha.autumnWhirlwindArea', 8000],
    ] as const) {
      const p = standard();
      addTestActor(p, await loadTestBuild(owner, 'favoniussword', { constellation }), 'support');
      addTestActor(p, await loadTestBuild('kaeya'), 'dealer');
      addTestAction(p, 'support', owner + '.burst', 0);
      addTestFieldSwitch(p, 'dealer', 600);
      const ids = [duration - 1, duration].map(time => addTestHit(p, 'dealer', 'kaeya.normal.param1', time));
      const r = runtime(p);
      expect(ids.map(id => r.context.events.find(e => e.id === id)?.derivedStates?.before.dealer[key].value?.value)).toEqual([true, false]);
      if (owner === 'bennett') expect(ids.map(id => r.context.events.find(e => e.id === id)?.facts.partyInfusion?.value?.value)).toEqual(['pyro', undefined]);
      else {
        const values = ids.map(id => readRuntimePanel(r, 'dealer', p.timeline.find(e => e.id === id)!).stats.elementalMastery!);
        expect(values[0] - values[1]).toBe(200);
      }
    }
  });

  it('creates a Citlali shield and snapshots her Itzpapa window on the reaction', async () => {
    const p = standard();
    addTestActor(p, await loadTestBuild('citlali', 'favoniuscodex'), 'c');
    addTestActor(p, await loadTestBuild('bennett'), 'b');
    const cast = addTestAction(p, 'c', 'citlali.skill', 0);
    const first = addTestHit(p, 'b', 'bennett.skill.param1', 1000);
    addTestHit(p, 'b', 'bennett.skill.param1', 19000, { reaction: { type: 'melt', trigger: 'record-owner' } });
    const last = addTestHit(p, 'b', 'bennett.skill.param1', 20001);
    const r = runtime(p);
    expect(r.context.events.filter(e => e.sourceEventIds.includes(cast) && e.facts.shieldCreated?.value?.value)).toHaveLength(1);
    const hits = [first, last].map(id => evaluateRuntimeHit(r, 'b', p.timeline.find(e => e.id === id)!).value);
    expect(hits[1]! / hits[0]!).toBeCloseTo(1.05 / 0.90, 6);
  });

  it('activates Xilonen samples on the second roller attack with two convertible samples', async () => {
    const p = standard();
    addTestActor(p, await loadTestBuild('xilonen'), 'x');
    addTestActor(p, await loadTestBuild('kaeya'), 'k');
    addTestActor(p, await loadTestBuild('barbara', 'favoniuscodex'), 'b');
    addTestAction(p, 'x', 'xilonen.skill', 0);
    addTestHit(p, 'x', 'xilonen.normal.roller10', 450);
    const first = addTestHit(p, 'k', 'kaeya.skill.param1', 500);
    addTestHit(p, 'x', 'xilonen.normal.roller11', 650);
    const last = addTestHit(p, 'k', 'kaeya.skill.param1', 700);
    const r = runtime(p);
    const events = [first, last].map(id => r.context.events.find(e => e.id === id)!);
    expect(events.map(e => e.derivedStates?.before.x['xilonen.sourceSamplesActive'].value?.value)).toEqual([false, true]);
    const hits = [first, last].map(id => evaluateRuntimeHit(r, 'k', p.timeline.find(e => e.id === id)!).value);
    expect(hits[1]! / hits[0]!).toBeCloseTo((1 + (0.33 - 0.10) / 2) / 0.90, 6);
  });

  it('transfers Odette’s four Splendor stacks to her teammates over four off-field ticks', async () => {
    const p = standard();
    addTestActor(p, await loadTestBuild('odette'), 'o');
    addTestActor(p, await loadTestBuild('kaeya'), 'k');
    addTestAction(p, 'o', 'odette.skill', 0);
    addTestFieldSwitch(p, 'k', 1000);
    const ids = [800, 2000, 4600, 20400].map(time => addTestHit(p, 'k', 'kaeya.skill.param1', time));
    const r = runtime(p);
    expect(ids.map(id => ['o', 'k'].map(actor => r.context.events.find(e => e.id === id)?.derivedStates?.before[actor]['odette.splendorStacks'].value?.value)))
      .toEqual([[4, 0], [3, 1], [0, 4], [0, 0]]);
  });

  it('links the C1 finale and both upgraded dance moves to their corresponding attacks', async () => {
    const p = standard();
    addTestActor(p, await loadTestBuild('odette', 'favoniussword', { constellation: 1 }), 'o');
    const first = addTestHit(p, 'o', 'odette.skill.param3', 1000);
    p.timeline.push({ id: 'conduct', actor: 'o', definition: 'o-character', kind: 'state-change', observedReaction: 'stellar-conduct', timeMs: 1200, order: 0 });
    const plume = addTestHit(p, 'o', 'odette.skill.param5', 2200);
    const wing = addTestHit(p, 'o', 'odette.skill.param8', 4017);
    addTestHit(p, 'o', 'odette.skill.param8', 8000);
    const resolved = resolveSummons(p).project;
    expect(resolved.timeline.filter(row => row.sourceEventIds?.length).map(row => [row.sourceEventIds![0], row.damage?.hit.hitId]))
      .toEqual([[first, 'odette.c1.finale-conduct'], [plume, 'odette.skill.param6'], [wing, 'odette.skill.param9']]);
    expect(resolveSummons(resolved).project.timeline).toEqual(resolved.timeline);
  });

  it('applies Escoffier’s 55% resistance reduction with four Cryo or Hydro members', async () => {
    const p = standard();
    addTestActor(p, await loadTestBuild('escoffier', 'favoniuslance'), 'e');
    addTestActor(p, await loadTestBuild('kaeya'), 'k');
    addTestActor(p, await loadTestBuild('barbara', 'favoniuscodex'), 'b');
    addTestActor(p, await loadTestBuild('xingqiu'), 'q');
    const before = addTestHit(p, 'k', 'kaeya.skill.param1', 0);
    addTestHit(p, 'e', 'escoffier.skill.param1', 100);
    const after = addTestHit(p, 'k', 'kaeya.skill.param1', 500);
    const r = runtime(p);
    const values = [before, after].map(id => evaluateRuntimeHit(r, 'k', p.timeline.find(e => e.id === id)!).value);
    expect(values[1]! / values[0]!).toBeCloseTo(1.225 / 0.90, 6);
  });

  it('consumes six C6 Furina hits and switches Arkhe after the charged hit', async () => {
    const p = standard();
    addTestActor(p, await loadTestBuild('furina', 'favoniussword', { constellation: 6 }), 'f');
    addTestAction(p, 'f', 'furina.skill', 0);
    const hits = Array.from({ length: 7 }, (_, i) => addTestHit(p, 'f', i === 0 ? 'furina.normal.c6-param5' : 'furina.normal.c6-param1', 600 + 300 * i));
    const r = runtime(p);
    const states = hits.map(id => r.context.events.find(e => e.id === id)?.derivedStates?.before.f);
    expect(states.map(f => f?.['furina.c6Center'].value?.value)).toEqual([true,true,true,true,true,true,false]);
    expect(states.map(f => f?.['furina.pneuma'].value?.value)).toEqual([false,true,true,true,true,true,true]);
  });

  it('keeps the Singer silent and restarts the Salon from the returning charged attack', async () => {
    const p = standard(), build = await loadTestBuild('furina');
    addTestActor(p, build, 'f');
    p.actionStates = [{ actorId: 'f', actions: (await getCharacterActions(build.character))!, startMs: 0, initial: {} }];
    const cast = addTestAction(p, 'f', 'furina.skill', 0, { actionVariant: 'pneuma' });
    const pOnly = JSON.parse(JSON.stringify(p)) as Project;
    spawnActionChildren(pOnly, [cast]);
    expect(pOnly.timeline.filter(row => row.damage || row.derivedParticle)).toHaveLength(0);
    const charged = addTestAction(p, 'f', 'furina.normal', 4200, { actionId: 'furina.charged', actionKind: 'charged' });
    spawnActionChildren(p, [cast, charged]);
    const timeline = p.timeline;
    const impact = timeline.find(row => row.derivedFrom?.actionRecordId === charged && row.damage)!;
    const ticks = timeline.filter(row => row.derivedFrom?.actionRecordId === cast && row.damage).sort((a, b) => a.timeMs - b.timeMs);
    expect(ticks[0].damage?.hit.hitId).toBe('furina.skill.param4');
    expect(ticks[0].timeMs - impact.timeMs).toBe(17 + 1539);
    expect(ticks.at(-1)!.timeMs).toBeLessThan(30000);
  });
});

it.each(['columbina', 'odette'] as const)('replays %s follow-ups and their source links under a custom character identity', async id => {
  const original = await loadTestBuild(id, id === 'columbina' ? 'favoniuscodex' : 'favoniussword', { constellation: id === 'odette' ? 1 : 0 });
  const clone = customClone(original);
  expect(clone.character.origin).toBe('custom');
  expect(clone.character.id).not.toBe(original.character.id);
  function run(build: typeof original) {
    const project = standard(), owner = 'owner', prefix = build.character.id + '.';
    addTestActor(project, build, owner);
    if (id === 'columbina') {
      addTestAction(project, owner, prefix + 'skill', 0);
      for (const timeMs of [400, 2400, 4400]) project.timeline.push({ id: 'bloom-' + timeMs, actor: owner, timeMs, order: 0,
        kind: 'state-change', definition: 'owner-character', observedReaction: 'lunar-bloom' });
    } else {
      addTestHit(project, owner, prefix + 'skill.param3', 1000);
      project.timeline.push({ id: 'conduct', actor: owner, timeMs: 1200, order: 0, kind: 'state-change', definition: 'owner-character', observedReaction: 'stellar-conduct' });
      addTestHit(project, owner, prefix + 'skill.param5', 2200);
      addTestHit(project, owner, prefix + 'skill.param8', 4017);
    }
    const { project: expanded, diagnostics } = resolveSummons(project);
    expect(diagnostics).toEqual([]);
    const generated = expanded.timeline.slice(project.timeline.length);
    expect(generated).toHaveLength(id === 'columbina' ? 6 : 3);
    expect(resolveSummons(expanded).project.timeline).toEqual(expanded.timeline);
    return generated.map(row => {
      if (row.damage) {
        expect(row.damage.hit.definition).toMatchObject({ id: build.character.id, namespace: build.character.namespace });
        expect(row.damage.hit.hitId.startsWith(prefix)).toBe(true);
      }
      return { id: row.id, timeMs: row.timeMs, order: row.order, sources: row.sourceEventIds,
        hit: row.damage?.hit.hitId.slice(prefix.length), facts: row.facts,
        hitFacts: row.damage?.facts?.map(f => ({ subject: f.subject, values: Object.fromEntries(
          Object.entries(f.values).map(([key, value]) => [key.startsWith(prefix) ? key.slice(prefix.length) : key, value])) })) };
    });
  }
  expect(run(clone)).toEqual(run(original));
});
