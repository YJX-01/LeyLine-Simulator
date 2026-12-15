import { describe, expect, it } from 'vitest';
import { evaluateTimeline, spawnActionChildren } from '@leyline/engine';
import { getArtifactSet, getCharacterActions } from '@leyline/game-data';
import { definitionKey, type Project } from '@leyline/schema';
import {
  addQuickAction,
  buildActionGroupInspection,
  buildTimelineDamageDiagnosis,
  buildTimelineStateCardView,
  isBuffBarPending,
  listActorStateVariables,
  projectTimelineView,
  stateValueQuickPresets,
} from '../../../../src/web/src/domain/timeline';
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
  it('derives Alhaitham dendro infusion segment and clears on expiry or switch without placeholder states', async () => {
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
    expect(run?.variables?.map(v => v.key)).toEqual(['alhaitham.chiselLightMirror']);
    expect(run?.variables?.[0]?.defaultDurationMs).toBe(11650);
    expect(run?.segments).toEqual([
      { stateKey: 'alhaitham.chiselLightMirror', startMs: 1000, endMs: 15650, value: { kind: 'boolean', value: true }, source: 'derived' },
    ]);

    // Normal attack hit gets Dendro infusion automatically from boolean chiselLightMirror state
    const hitPoint = evaluated.points[0];
    expect(hitPoint.value).toBeGreaterThan(0);
    const highDendroRes = structuredClone(project);
    highDendroRes.enemy!.resistances.dendro = 0.7;
    const resistedHit = evaluateTimeline(highDendroRes).points[0];
    expect(resistedHit.value!).toBeLessThan(hitPoint.value! * 0.5);

    // Switching out at 9000ms ends infusion cleanly at 9000ms
    addTestFieldSwitch(project, 'kaeya', 9000);
    const switchedEval = evaluateTimeline(project);
    const switchedRun = switchedEval.actionStateRuns?.find(entry => entry.actorId === 'alhaitham');
    expect(switchedRun?.segments).toEqual([
      { stateKey: 'alhaitham.chiselLightMirror', startMs: 1000, endMs: 9000, value: { kind: 'boolean', value: true }, source: 'derived' },
    ]);

    const view = projectTimelineView(project, switchedEval);
    const lane = view.byActor.get('alhaitham')!;
    expect(lane.stateRowCount).toBe(1);
    expect(lane.states.some(item => item.label === '草元素附魔' && item.startMs === 1000 && item.endMs === 9000)).toBe(true);
  });

  it('derives Arlecchino masque and Bond of Life without unused placeholder states and lets manual stateOverride boost normal hit damage', async () => {
    const project = createTestProject();
    const arlecchino = await loadTestBuild('arlecchino', 'favoniuslance');
    addTestActor(project, arlecchino, 'arlecchino');
    await attachOfficialActionState(project, 'arlecchino');

    addTestAction(project, 'arlecchino', 'arlecchino.skill', 500, { actionId: 'arlecchino.skill' });
    addTestAction(project, 'arlecchino', 'arlecchino.normal', 5000, { actionId: 'arlecchino.charged' });
    addTestHit(project, 'arlecchino', 'arlecchino.normal.param1', 6000);
    addTestAction(project, 'arlecchino', 'arlecchino.burst', 10000, { actionId: 'arlecchino.burst' });
    addTestHit(project, 'arlecchino', 'arlecchino.burst.param1', 11833);

    const baseEval = evaluateTimeline(project);
    expect(baseEval.status).toBe('complete');
    const baseHit = baseEval.points[0];
    expect(baseHit.value).toBeGreaterThan(0);
    const highPyroRes = structuredClone(project);
    highPyroRes.enemy!.resistances.pyro = 0.7;
    expect(evaluateTimeline(highPyroRes).points[0].value!).toBeLessThan(baseHit.value! * 0.5);

    const baseRun = baseEval.actionStateRuns?.find(entry => entry.actorId === 'arlecchino');
    expect(baseRun?.variables?.map(v => v.key)).toEqual([
      'arlecchino.masqueRedDeath',
      'arlecchino.bondOfLifeRatio',
    ]);
    expect(baseRun?.segments).toEqual(expect.arrayContaining([
      { stateKey: 'arlecchino.masqueRedDeath', startMs: 5000, endMs: 11833, value: { kind: 'boolean', value: true }, source: 'derived' },
      { stateKey: 'arlecchino.bondOfLifeRatio', startMs: 5000, endMs: 11833, value: { kind: 'quantity', unit: 'scalar', value: 1.3 }, source: 'derived' },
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
      ['derived', 8000, 11833, '130%'],
    ]);
  });

  it('feeds Raiden Shogun Resolve interval override directly into Musou no Hitotachi burst damage without placeholder states', async () => {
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
      endMs: 18000,
      value: { kind: 'quantity', unit: 'scalar', value: 0 },
    }];
    const zeroResolveEval = evaluateTimeline(project);
    expect(zeroResolveEval.status).toBe('complete');
    const zeroDmg = zeroResolveEval.points[0].value!;
    expect(zeroDmg).toBeGreaterThan(0);

    // 60 Resolve interval override
    project.stateOverrides = [{
      id: 'ovr-resolve-60',
      actor: 'raiden',
      stateKey: 'resolve',
      startMs: 8000,
      endMs: 18000,
      value: { kind: 'quantity', unit: 'scalar', value: 60 },
    }];
    const fullResolveEval = evaluateTimeline(project);
    expect(fullResolveEval.status).toBe('complete');
    const fullDmg = fullResolveEval.points[0].value!;
    expect(fullDmg).toBeGreaterThan(zeroDmg * 1.4);

    const view = projectTimelineView(project, fullResolveEval);
    const lane = view.byActor.get('raiden')!;
    // Only Resolve has calculation effect on Raiden; Eye is a Buff and Musou Isshin was a placeholder.
    expect(lane.stateRowCount).toBe(1);
    expect(lane.states.some(item => item.stateKey === 'raidenshogun.eyeActive')).toBe(false);
    expect(lane.states.some(item => item.stateKey === 'raidenshogun.musouIsshin')).toBe(false);
    expect(lane.states.some(item => item.stateKey === 'resolve' && item.kind === 'override' && item.valueText === '60/60')).toBe(true);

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

  it('builds unified state card views exposing bound infusions, scaling, and unlocked/locked buffs', async () => {
    const project = createTestProject();
    const alhaitham = await loadTestBuild('alhaitham');
    const raiden = await loadTestBuild('raidenshogun', 'favoniuslance');
    const xianglingC0 = await loadTestBuild('xiangling', 'favoniuslance', { constellation: 0 });
    const xianglingC6 = await loadTestBuild('xiangling', 'favoniuslance', { constellation: 6 });

    addTestActor(project, alhaitham, 'alhaitham');
    addTestActor(project, raiden, 'raiden');
    addTestActor(project, xianglingC0, 'xl0');
    addTestActor(project, xianglingC6, 'xl6');
    await attachOfficialActionState(project, 'alhaitham');
    await attachOfficialActionState(project, 'raiden');
    await attachOfficialActionState(project, 'xl0');
    await attachOfficialActionState(project, 'xl6');

    const alVar = listActorStateVariables(project, undefined, 'alhaitham')[0];
    const alCard = buildTimelineStateCardView(project, 'alhaitham', alVar);
    expect(alCard.originTag).toBe('附魔');
    expect(alCard.valueText).toContain('草元素伤害');
    expect(alCard.metaTag).toContain('11.65s');

    const raidenVar = listActorStateVariables(project, undefined, 'raiden')[0];
    const raidenCard = buildTimelineStateCardView(project, 'raiden', raidenVar, { currentValueText: '60/60' });
    expect(raidenCard.originTag).toBe('层数');
    expect(raidenCard.scopeTag).toBe('60/60');
    expect(raidenCard.valueText).toContain('倍率');

    const xl0Var = listActorStateVariables(project, undefined, 'xl0')[0];
    const xl0Card = buildTimelineStateCardView(project, 'xl0', xl0Var);
    expect(xl0Card.valueText).toContain('需6命解锁');
    expect(xl0Card.valueText).toContain('15%');

    const xl6Var = listActorStateVariables(project, undefined, 'xl6')[0];
    const xl6Card = buildTimelineStateCardView(project, 'xl6', xl6Var);
    expect(xl6Card.valueText).not.toContain('需6命解锁');
    expect(xl6Card.valueText).toContain('15%');
  });

  it('evaluates full Arlecchino E -> CA -> A1..A3 -> Dash -> A1 -> Jump -> Plunge -> Q rotation with zero pending/null results', async () => {
    for (const constellation of [0, 6] as const) {
      const project = createTestProject(`arlecchino-c${constellation}`);
      const arlecchino = await loadTestBuild('arlecchino', 'crimsonmoonssemblance', { constellation });
      arlecchino.sets = [await getArtifactSet('fragmentofharmonicwhimsy')];
      addTestActor(project, arlecchino, 'arlecchino');
      await attachOfficialActionState(project, 'arlecchino');

      const sequence: Parameters<typeof addQuickAction>[1]['kind'][] = [
        'skill',
        'charged',
        'normal',
        'normal',
        'normal',
        'dash',
        'normal',
        'jump',
        'plunge',
        'burst',
      ];
      let cursorMs = 0;
      let comboStep = 1;
      for (const kind of sequence) {
        const res = addQuickAction(project, {
          actorId: 'arlecchino',
          kind,
          timeMs: cursorMs,
          comboStep,
        });
        spawnActionChildren(project, [res.recordId]);
        cursorMs = res.nextCursorMs;
        comboStep = res.nextComboStep;
      }

      const evaluated = evaluateTimeline(project);
      expect(evaluated.status, `C${constellation} diagnostics: ${JSON.stringify(evaluated.diagnostics)}`).toBe('complete');
      expect(evaluated.totalValue).toBeGreaterThan(0);
      expect(evaluated.points.every(point => point.value !== null && Number.isFinite(point.value))).toBe(true);

      const view = projectTimelineView(project, evaluated);
      const lane = view.byActor.get('arlecchino')!;
      expect(lane.states.length).toBeGreaterThanOrEqual(2);
      expect(lane.states.some(item => item.stateKey === 'arlecchino.masqueRedDeath' && item.value?.kind === 'boolean' && item.value.value)).toBe(true);
      expect(lane.states.some(item => item.stateKey === 'arlecchino.bondOfLifeRatio' && item.value?.kind === 'quantity' && item.value.value === 1.3)).toBe(true);
      expect(lane.states.every(item => item.value !== null && !item.valueText.includes('待确认'))).toBe(true);
      expect(lane.buffs.every(bar => !isBuffBarPending(bar))).toBe(true);

      // Normal attack AFTER Dash must retain Pyro infusion and Masque bonus (sensitive to Pyro resistance).
      const dashRecord = project.timeline.find(record => record.actionVariant === 'dash')!;
      const postDashNormalHit = project.timeline.find(record =>
        record.kind === 'damage' && record.timeMs > dashRecord.timeMs && record.damage?.hit.hitId === 'arlecchino.normal.param1',
      )!;
      const postDashPoint = evaluated.points.find(point => point.id === postDashNormalHit.id)!;
      const highPyroRes = structuredClone(project);
      highPyroRes.enemy!.resistances.pyro = 0.7;
      const resistedPostDash = evaluateTimeline(highPyroRes).points.find(point => point.id === postDashNormalHit.id)!;
      expect(resistedPostDash.value!).toBeLessThan(postDashPoint.value! * 0.5);

      // Same-millisecond order collision must not poison the state machine to unknown.
      const collided = structuredClone(project);
      const firstHit = collided.timeline.find(record => record.kind === 'damage')!;
      const collidedHit = structuredClone(firstHit);
      delete collidedHit.derivedFrom;
      delete collidedHit.provenance;
      collidedHit.id = 'collided-same-ms-same-order';
      collidedHit.order = firstHit.order;
      collided.timeline.push(collidedHit);
      const collidedEval = evaluateTimeline(collided);
      expect(collidedEval.status, JSON.stringify(collidedEval.diagnostics)).toBe('complete');
      const collidedLane = projectTimelineView(collided, collidedEval).byActor.get('arlecchino')!;
      expect(collidedLane.states.every(item => item.value !== null)).toBe(true);

      // C6 Q hit must actually consume the active Bond of Life for C6 burst-bond bonus before clearing,
      // and C6 burst-bond appears as a permanent buff when showPermanentBuffs is enabled.
      if (constellation === 6) {
        const qHitRecord = project.timeline.find(record => record.damage?.hit.hitId === 'arlecchino.burst.param1')!;
        const qPoint = evaluated.points.find(point => point.id === qHitRecord.id)!;
        const zeroBol = structuredClone(project);
        zeroBol.stateOverrides = [{
          id: 'ovr-bol-zero',
          actor: 'arlecchino',
          stateKey: 'arlecchino.bondOfLifeRatio',
          startMs: 0,
          endMs: qHitRecord.timeMs + 1000,
          value: { kind: 'quantity', unit: 'scalar', value: 0 },
        }];
        const zeroBolQPoint = evaluateTimeline(zeroBol).points.find(point => point.id === qHitRecord.id)!;
        expect(qPoint.value!).toBeGreaterThan(zeroBolQPoint.value! * 1.5);

        const permView = projectTimelineView(project, evaluated, undefined, undefined, { showPermanentBuffs: true });
        expect(permView.byActor.get('arlecchino')!.buffs.some(bar => bar.effectRef?.id === 'arlecchino.c6.burst-bond')).toBe(true);
      }

      for (const record of project.timeline) {
        if (record.kind === 'damage') {
          const point = evaluated.points.find(p => p.id === record.id);
          const diag = buildTimelineDamageDiagnosis(project, evaluated, record, point);
          expect(diag.criticalDamage).toBeGreaterThan(0);
          expect(diag.expectedDamage).toBeGreaterThan(0);
        } else if (record.kind === 'action') {
          const group = buildActionGroupInspection(project, record, evaluated);
          expect(group.derivedHits.every(hit => hit.damageValue !== null && hit.damageValue > 0)).toBe(true);
        }
      }
    }
  });

  it('spawns Kazuha C2 Autumn Whirlwind as a team-aware Buff (not State) giving +200 EM to Kazuha and on-field teammates', async () => {
    const project = createTestProject('kazuha-c2-buff');
    const kazuha = await loadTestBuild('kaedeharakazuha', 'favoniussword', { constellation: 2 });
    const arlecchino = await loadTestBuild('arlecchino', 'favoniuslance', { constellation: 0 });
    const xiangling = await loadTestBuild('xiangling', 'favoniuslance', { constellation: 0 });
    addTestActor(project, kazuha, 'kazuha');
    addTestActor(project, arlecchino, 'arlecchino');
    addTestActor(project, xiangling, 'xiangling');
    await attachOfficialActionState(project, 'kazuha');

    // Kazuha E does NOT spawn C2 Autumn Whirlwind; only Kazuha Q spawns it as a specific-scope Buff
    const e = addQuickAction(project, { actorId: 'kazuha', kind: 'skill', timeMs: 0, comboStep: 1 });
    spawnActionChildren(project, [e.recordId]);
    expect(project.buffs?.some(b => b.buff.id === 'kaedeharakazuha.c2.autumn-em')).toBeFalsy();

    const q = addQuickAction(project, { actorId: 'kazuha', kind: 'burst', timeMs: 1000, comboStep: 1 });
    spawnActionChildren(project, [q.recordId]);
    expect(listActorStateVariables(project, undefined, 'kazuha')).toHaveLength(0);
    expect(project.buffs?.some(b => b.actorId === 'kazuha' && b.buff.id === 'kaedeharakazuha.c2.autumn-em' && b.recipientId === undefined)).toBe(true);

    // Switch to Arlecchino at 3000ms (on-field), while Kazuha and Xiangling are off-field
    addTestFieldSwitch(project, 'arlecchino', 3000);
    const arleHitId = addTestHit(project, 'arlecchino', 'arlecchino.skill.param2', 4000);
    const kazuhaOffHitId = addTestHit(project, 'kazuha', 'kaedeharakazuha.burst.param2', 4200);
    const xlOffHitId = addTestHit(project, 'xiangling', 'xiangling.burst.param4', 4400);

    const evaluated = evaluateTimeline(project);
    expect(evaluated.status).toBe('complete');

    const arleEm = evaluated.points.find(p => p.id === arleHitId)!.real!.panel.stats.elementalMastery!;
    const kazuhaEm = evaluated.points.find(p => p.id === kazuhaOffHitId)!.real!.panel.stats.elementalMastery!;
    const xlEm = evaluated.points.find(p => p.id === xlOffHitId)!.real!.panel.stats.elementalMastery!;

    // Compare against the same timeline with the C2 buff removed
    const withoutC2 = structuredClone(project);
    withoutC2.buffs = [];
    const baseEval = evaluateTimeline(withoutC2);
    const arleBaseEm = baseEval.points.find(p => p.id === arleHitId)!.real!.panel.stats.elementalMastery!;
    const kazuhaBaseEm = baseEval.points.find(p => p.id === kazuhaOffHitId)!.real!.panel.stats.elementalMastery!;
    const xlBaseEm = baseEval.points.find(p => p.id === xlOffHitId)!.real!.panel.stats.elementalMastery!;

    expect(arleEm - arleBaseEm).toBeCloseTo(200, 6); // On-field teammate gets +200 EM
    expect(kazuhaEm - kazuhaBaseEm).toBeCloseTo(200, 6); // Kazuha off-field still gets +200 EM
    expect(xlEm - xlBaseEm).toBeCloseTo(0, 6); // Off-field teammate does NOT get +200 EM

    // Projects as 1 clean specific-scope ("特定") bar on Kazuha's Buff lane
    const view = projectTimelineView(project, evaluated);
    const c2Bars = view.byActor.get('kazuha')!.buffs.filter(b => b.effectRef?.id === 'kaedeharakazuha.c2.autumn-em');
    expect(c2Bars).toHaveLength(1);
    expect(c2Bars[0].scope).toBe('specific');
    expect(c2Bars[0].snapshot).toBe(false);

    // Quick presets for Arlecchino Bond of Life include common breakpoints
    await attachOfficialActionState(project, 'arlecchino');
    const bolVar = listActorStateVariables(project, evaluated, 'arlecchino').find(v => v.key === 'arlecchino.bondOfLifeRatio')!;
    expect(stateValueQuickPresets(bolVar).map(p => p.label)).toEqual(['30%', '65%', '130%', '145%', '满 200%']);
  });
});
