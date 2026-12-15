import { describe, expect, it } from 'vitest';
import { evaluateTimeline } from '@leyline/engine';
import { getCharacterActions } from '@leyline/game-data';
import { definitionKey, type Project } from '@leyline/schema';
import { projectTimelineView } from '../../../../src/web/src/domain/timeline';
import { buildDamageFormulaTree } from '../../../../src/web/src/domain/calculator';
import {
  addTestAction,
  addTestActor,
  addTestFieldSwitch,
  addTestHit,
  createTestProject,
  loadTestBuild,
} from '../../../helpers/timeline-action-fixture';

async function attachOfficialActionState(project: Project, actorId: string) {
  const actor = project.candidate.actors.find(entry => entry.id === actorId)!;
  const actions = await getCharacterActions(actor.build!.character);
  expect(actions).toBeDefined();
  const smKey = definitionKey(actions!.calculation.stateMachine);
  const sm = actions!.calculation.bundle.stateMachines.find(entry => definitionKey(entry.identity) === smKey)!;
  const initial = Object.fromEntries(sm.states.map(state => [state.key, { value: state.inactiveValue, expiresAtMs: null }]));
  project.actionStates = [...(project.actionStates ?? []), { actorId, startMs: 0, actions: actions!, initial }];
}

describe('mechanism state machine segments, manual overrides, and state track projection', () => {
  it('derives Alhaitham mirror stacks and dendro infusion segments and clears on expiry or switch', async () => {
    const project = createTestProject();
    const alhaitham = await loadTestBuild('alhaitham');
    const kaeya = await loadTestBuild('kaeya');
    addTestActor(project, alhaitham, 'alhaitham');
    addTestActor(project, kaeya, 'kaeya');
    await attachOfficialActionState(project, 'alhaitham');

    addTestAction(project, 'alhaitham', 'alhaitham.skill', 1000, { actionId: 'alhaitham.skill' });
    addTestAction(project, 'alhaitham', 'alhaitham.normal', 4000, { actionId: 'alhaitham.charged' });
    addTestHit(project, 'alhaitham', 'alhaitham.normal.param1', 5000);

    const evaluated = evaluateTimeline(project);
    expect(evaluated.status).toBe('complete');
    const run = evaluated.actionStateRuns?.find(entry => entry.actorId === 'alhaitham');
    expect(run?.segments).toEqual(expect.arrayContaining([
      { stateKey: 'alhaitham.chiselLightMirrorCount', startMs: 1000, endMs: 4000, value: { kind: 'quantity', unit: 'count', value: 2 }, source: 'derived' },
      { stateKey: 'alhaitham.chiselLightMirrorCount', startMs: 4000, endMs: 15650, value: { kind: 'quantity', unit: 'count', value: 3 }, source: 'derived' },
      { stateKey: 'alhaitham.chiselLightMirror', startMs: 1000, endMs: 15650, value: { kind: 'boolean', value: true }, source: 'derived' },
    ]));

    // Normal attack hit gets Dendro infusion automatically from boolean chiselLightMirror state
    // Verify by comparing against high Dendro resistance (would not change Physical damage)
    const hitPoint = evaluated.points[0];
    expect(hitPoint.value).toBeGreaterThan(0);
    const highDendroRes = structuredClone(project);
    highDendroRes.enemy!.resistances.dendro = 0.7;
    const resistedHit = evaluateTimeline(highDendroRes).points[0];
    expect(resistedHit.value!).toBeLessThan(hitPoint.value! * 0.5);

    // Switching out at 9000ms ends both mirror stacks and infusion cleanly at 9000ms
    addTestFieldSwitch(project, 'kaeya', 9000);
    const switchedEval = evaluateTimeline(project);
    const switchedRun = switchedEval.actionStateRuns?.find(entry => entry.actorId === 'alhaitham');
    expect(switchedRun?.segments).toEqual(expect.arrayContaining([
      { stateKey: 'alhaitham.chiselLightMirrorCount', startMs: 4000, endMs: 9000, value: { kind: 'quantity', unit: 'count', value: 3 }, source: 'derived' },
      { stateKey: 'alhaitham.chiselLightMirror', startMs: 1000, endMs: 9000, value: { kind: 'boolean', value: true }, source: 'derived' },
    ]));

    const view = projectTimelineView(project, switchedEval);
    const lane = view.byActor.get('alhaitham')!;
    expect(lane.stateRowCount).toBe(2);
    expect(lane.states.some(item => item.label === '琢光镜 2/3' && item.startMs === 1000 && item.endMs === 4000)).toBe(true);
    expect(lane.states.some(item => item.label === '琢光镜 3/3' && item.startMs === 4000 && item.endMs === 9000)).toBe(true);
    expect(lane.states.some(item => item.label === '草元素附魔' && item.startMs === 1000 && item.endMs === 9000)).toBe(true);
  });

  it('derives Arlecchino directive, masque, and Bond of Life and lets manual stateOverride boost normal hit damage', async () => {
    const project = createTestProject();
    const arlecchino = await loadTestBuild('arlecchino', 'favoniuslance');
    addTestActor(project, arlecchino, 'arlecchino');
    await attachOfficialActionState(project, 'arlecchino');

    addTestAction(project, 'arlecchino', 'arlecchino.skill', 500, { actionId: 'arlecchino.skill' });
    addTestAction(project, 'arlecchino', 'arlecchino.normal', 5000, { actionId: 'arlecchino.charged' });
    addTestHit(project, 'arlecchino', 'arlecchino.normal.param1', 6000);
    addTestAction(project, 'arlecchino', 'arlecchino.burst', 10000, { actionId: 'arlecchino.burst' });

    const baseEval = evaluateTimeline(project);
    expect(baseEval.status).toBe('complete');
    const baseHit = baseEval.points[0];
    expect(baseHit.value).toBeGreaterThan(0);
    const highPyroRes = structuredClone(project);
    highPyroRes.enemy!.resistances.pyro = 0.7;
    expect(evaluateTimeline(highPyroRes).points[0].value!).toBeLessThan(baseHit.value! * 0.5);

    const baseRun = baseEval.actionStateRuns?.find(entry => entry.actorId === 'arlecchino');
    expect(baseRun?.segments).toEqual(expect.arrayContaining([
      { stateKey: 'arlecchino.directiveMarked', startMs: 500, endMs: 5000, value: { kind: 'boolean', value: true }, source: 'derived' },
      { stateKey: 'arlecchino.masqueRedDeath', startMs: 5000, endMs: 10000, value: { kind: 'boolean', value: true }, source: 'derived' },
      { stateKey: 'arlecchino.bondOfLifeRatio', startMs: 5000, endMs: 10000, value: { kind: 'quantity', unit: 'scalar', value: 1.3 }, source: 'derived' },
    ]));

    // Manual interval override increases Bond of Life from 130% to 180%
    project.stateOverrides = [{
      id: 'ovr-bol',
      actor: 'arlecchino',
      stateKey: 'arlecchino.bondOfLifeRatio',
      startMs: 5500,
      endMs: 8000,
      value: { kind: 'quantity', unit: 'scalar', value: 1.8 },
    }];
    const overriddenEval = evaluateTimeline(project);
    expect(overriddenEval.status).toBe('complete');
    expect(overriddenEval.points[0].value!).toBeGreaterThan(baseHit.value!);

    const view = projectTimelineView(project, overriddenEval);
    const bolItems = view.byActor.get('arlecchino')!.states.filter(item => item.stateKey === 'arlecchino.bondOfLifeRatio');
    expect(bolItems.map(item => [item.kind, item.startMs, item.endMs, item.valueText])).toEqual([
      ['derived', 5000, 5500, '130%'],
      ['override', 5500, 8000, '180%'],
      ['derived', 8000, 10000, '130%'],
    ]);
  });

  it('feeds Raiden Shogun manual point Resolve override directly into Musou no Hitotachi burst damage', async () => {
    const project = createTestProject();
    const raiden = await loadTestBuild('raidenshogun', 'favoniuslance');
    addTestActor(project, raiden, 'raiden');
    await attachOfficialActionState(project, 'raiden');

    addTestAction(project, 'raiden', 'raidenshogun.skill', 500, { actionId: 'raidenshogun.skill' });
    addTestAction(project, 'raiden', 'raidenshogun.burst', 10000, { actionId: 'raidenshogun.burst' });
    addTestHit(project, 'raiden', 'raidenshogun.burst.param1', 11000);

    // 0 Resolve baseline
    project.stateOverrides = [{
      id: 'ovr-resolve-0',
      actor: 'raiden',
      stateKey: 'resolve',
      startMs: 8000,
      value: { kind: 'quantity', unit: 'scalar', value: 0 },
    }];
    const zeroResolveEval = evaluateTimeline(project);
    expect(zeroResolveEval.status).toBe('complete');
    const zeroDmg = zeroResolveEval.points[0].value!;
    expect(zeroDmg).toBeGreaterThan(0);

    // 60 Resolve point keyframe override
    project.stateOverrides = [{
      id: 'ovr-resolve-60',
      actor: 'raiden',
      stateKey: 'resolve',
      startMs: 8000,
      value: { kind: 'quantity', unit: 'scalar', value: 60 },
    }];
    const fullResolveEval = evaluateTimeline(project);
    expect(fullResolveEval.status).toBe('complete');
    const fullDmg = fullResolveEval.points[0].value!;
    expect(fullDmg).toBeGreaterThan(zeroDmg * 1.4);

    const view = projectTimelineView(project, fullResolveEval);
    const lane = view.byActor.get('raiden')!;
    // Eye of Stormy Judgment is a buff on the Buffs track, not a special state on the State track.
    expect(lane.stateRowCount).toBe(2);
    expect(lane.states.some(item => item.stateKey === 'raidenshogun.eyeActive')).toBe(false);
    expect(lane.states.some(item => item.stateKey === 'raidenshogun.musouIsshin' && item.startMs === 10000 && item.endMs === 18633)).toBe(true);
    expect(lane.states.some(item => item.stateKey === 'resolve' && item.kind === 'override' && item.overrideKind === 'point' && item.valueText === '60/60')).toBe(true);

    // Formula drilldown merges Raiden's attack base + resolve bonus into a single multiplier zone (no duplicate '攻击力缩放').
    const burstRecord = project.timeline.find(entry => entry.kind === 'damage')!;
    const tree = buildDamageFormulaTree({ real: fullResolveEval.points[0].real!, damage: burstRecord.damage!, buffs: [], build: raiden });
    const baseZone = tree?.children?.find(node => node.id === 'base');
    const trunk = baseZone?.children?.find(node => node.id === 'ordinary-trunk') ?? baseZone;
    const ratioNode = trunk?.children?.find(node => node.id === 'scaling:ratio:combined');
    expect(ratioNode).toBeDefined();
    expect(ratioNode?.label).toBe('攻击力倍率');
    expect(ratioNode?.children?.map(child => child.label)).toEqual(['基础倍率', '附加倍率']);
    expect(ratioNode?.children?.[1]?.children?.map(child => child.label)).toEqual(['单层倍率', '施放时消耗的愿力']);
    expect(JSON.stringify(tree)).not.toContain('攻击力缩放');
    // Resolved count is exposed on scaling so the floating damage popup displays 60 instead of 0.
    expect(fullResolveEval.points[0].real?.scaling.find(term => term.count?.input === 'resolve')?.count?.value).toBe(60);
  });
});
