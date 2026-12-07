import { describe, expect, it } from 'vitest';
import { evaluateTimeline, expandTimelineActions } from '@leyline/engine';
import { OPTIMAL_ACTION_DELAYS_MS, projectSchema } from '@leyline/schema';
import { hydrateProjectActionStates } from '../../../../src/web/src/domain/workbench/action-states-hydration';
import { addActorFromBuild, addFieldChange, addSkillAction, defaultEnemy } from '../../../../src/web/src/domain/workbench/real-project';
import { expandProjectActions, moveTimelineRecord, resetDerivedTimeOverride } from '../../../../src/web/src/domain/workbench/timeline-nle';
import { projectTimelineView } from '../../../../src/web/src/domain/workbench/timeline-projection';
import { createEmptyProject } from '../../../../src/web/src/domain/workbench/workbench-project';
import { loadTestBuild } from '../../../helpers/timeline-action-fixture';

describe('Timeline P2 Group 3: tick particles, non-uniform distributions, Furina Salon members, and editable derived pickups', () => {
  it('Item 6: binds sourceKind=tick particles to actual summon ticks (Ineffa 10 ticks -> 6.6 expected particles) with replacement, expiry, ICD, and unified combatChanges', async () => {
    const ineffa = await loadTestBuild('ineffa', 'favoniuslance');
    const project = createEmptyProject();
    project.enemy = defaultEnemy();
    project.timing = { mode: 'optimal', delaysMs: { ...OPTIMAL_ACTION_DELAYS_MS }, autoExpand: true };
    const iid = addActorFromBuild(project, ineffa, '伊涅芙');
    await hydrateProjectActionStates(project);

    const e1 = addSkillAction(project, iid, 'ineffa.skill', 0);
    project.timeline.find(r => r.id === e1)!.actionVariant = 'tap';

    const evaluated = evaluateTimeline(project, { expandActions: true });
    expect(projectSchema.safeParse(evaluated.plan).success).toBe(true);

    const birgittaHits = evaluated.plan!.timeline.filter(r => r.derivedFrom?.actionRecordId === e1 && r.derivedFrom.slotKey === 'summon:ineffa.birgitta');
    expect(birgittaHits).toHaveLength(10);

    // Independent expectation from source: 10 discharges * 0.66 probability * 1 Electro particle = 6.6
    const scheduleParticles = evaluated.schedule!.particles.filter(p => p.actionRecordId === e1);
    expect(scheduleParticles).toHaveLength(10);
    const scheduleTotal = scheduleParticles.reduce((sum, p) => sum + p.expectedCount, 0);
    expect(scheduleTotal).toBeCloseTo(10 * 0.66, 6);

    // combatChanges consumes the exact same 10 derived pickup events (no omission, no double-counting)
    const energyChanges = (evaluated.combatChanges ?? []).filter(c => c.kind === 'particle-energy' && c.recipient === iid && c.status === 'applied');
    expect(energyChanges).toHaveLength(10);
    const combatParticleTotal = energyChanges.reduce((sum, c) => sum + (c.particles ?? 0), 0);
    expect(combatParticleTotal).toBeCloseTo(10 * 0.66, 6);

    // Recasting E at 6000ms replaces Birgitta at 7133ms -> old Birgitta only fires 3 ticks (1833, 3816, 5799ms) = 1.98 expected particles
    const e2 = addSkillAction(project, iid, 'ineffa.skill', 6000);
    project.timeline.find(r => r.id === e2)!.actionVariant = 'tap';
    const replaced = evaluateTimeline(project, { expandActions: true });
    const e1ParticlesAfterReplace = replaced.schedule!.particles.filter(p => p.actionRecordId === e1);
    expect(e1ParticlesAfterReplace).toHaveLength(3);
    expect(e1ParticlesAfterReplace.reduce((sum, p) => sum + p.expectedCount, 0)).toBeCloseTo(3 * 0.66, 6);
  }, 20000);

  it('Item 7: computes exact non-uniform particle expectations (Bennett 2.25, Columbina 1.33, Lauma 1.30, Nefer 2.66, Illuga 4.50) from source distributions', async () => {
    const [bennett, columbina, lauma, nefer, illuga] = await Promise.all([
      loadTestBuild('bennett', 'favoniussword'),
      loadTestBuild('columbina', 'favoniuscodex'),
      loadTestBuild('lauma', 'favoniuscodex'),
      loadTestBuild('nefer', 'favoniuscodex'),
      loadTestBuild('illuga', 'favoniuslance'),
    ]);

    const cases = [
      { build: bennett, name: '班尼特', skill: 'bennett.skill', expectedPerEvent: 0.75 * 2 + 0.25 * 3 },
      { build: columbina, name: '哥伦比娅', skill: 'columbina.skill', expectedPerEvent: 0.67 * 1 + 0.33 * 2 },
      { build: lauma, name: '菈乌玛', skill: 'lauma.skill', expectedPerEvent: 0.7 * 1 + 0.3 * 2 },
      { build: nefer, name: '奈芙尔', skill: 'nefer.skill', expectedPerEvent: 0.34 * 2 + 0.66 * 3 },
      { build: illuga, name: '叶洛亚', skill: 'illuga.skill', expectedPerEvent: 0.5 * 4 + 0.5 * 5 },
    ];

    for (const tc of cases) {
      const project = createEmptyProject();
      project.enemy = defaultEnemy();
      project.timing = { mode: 'optimal', delaysMs: { ...OPTIMAL_ACTION_DELAYS_MS }, autoExpand: true };
      const aid = addActorFromBuild(project, tc.build, tc.name);
      await hydrateProjectActionStates(project);
      const actId = addSkillAction(project, aid, tc.skill, 0);
      project.timeline.find(r => r.id === actId)!.actionVariant = 'tap';

      const expanded = expandTimelineActions(project);
      expect(projectSchema.safeParse(expanded.project).success).toBe(true);
      const actionParticles = expanded.schedule.particles.filter(p => p.actionRecordId === actId);
      expect(actionParticles.length).toBeGreaterThanOrEqual(1);
      expect(actionParticles[0].expectedCount).toBeCloseTo(tc.expectedPerEvent, 6);
    }
  }, 25000);

  it('Item 8: Furina Ousia E expands all 3 Salon Solitaire members individually and replaces all 3 on recast', async () => {
    const furina = await loadTestBuild('furina', 'splendoroftranquilwaters');
    const project = createEmptyProject();
    project.enemy = defaultEnemy();
    project.timing = { mode: 'optimal', delaysMs: { ...OPTIMAL_ACTION_DELAYS_MS }, autoExpand: true };
    const fid = addActorFromBuild(project, furina, '芙宁娜');
    await hydrateProjectActionStates(project);

    const e1 = addSkillAction(project, fid, 'furina.skill', 0);
    project.timeline.find(r => r.id === e1)!.actionVariant = 'tap';
    const single = expandTimelineActions(project);
    expect(projectSchema.safeParse(single.project).success).toBe(true);

    const hitsOf = (timeline: typeof single.project.timeline, actionId: string, hitId: string) =>
      timeline.filter(r => r.derivedFrom?.actionRecordId === actionId && r.damage?.hit.hitId === hitId).map(r => r.timeMs).sort((a, b) => a - b);

    const bubble = hitsOf(single.project.timeline, e1, 'furina.skill.param1');
    const usher = hitsOf(single.project.timeline, e1, 'furina.skill.param3');
    const chevalmarin = hitsOf(single.project.timeline, e1, 'furina.skill.param4');
    const crabaletta = hitsOf(single.project.timeline, e1, 'furina.skill.param5');

    // Deterministic mean cadence (spawn 300ms, duration 28933ms):
    // Bubble at 300ms (1 hit); Chevalmarin 17 hits (first 1839ms, step 1626ms);
    // Usher 9 hits (first 2208ms, step 3369ms); Crabaletta 6 hits (first 2177ms, step 5231ms).
    expect(bubble).toEqual([300]);
    expect(chevalmarin).toHaveLength(17);
    expect(chevalmarin[0]).toBe(1839);
    expect(usher).toHaveLength(9);
    expect(usher[0]).toBe(2208);
    expect(crabaletta).toHaveLength(6);
    expect(crabaletta[0]).toBe(2177);

    // Shared 2.5s particle ICD across all 3 Salon members -> exact 9 Hydro particle events over 28.933s
    const hydroParticles = single.schedule.particles.filter(p => p.actionRecordId === e1);
    expect(hydroParticles).toHaveLength(9);
    for (let i = 1; i < hydroParticles.length; i++) {
      expect(hydroParticles[i].spawnMs - hydroParticles[i - 1].spawnMs).toBeGreaterThanOrEqual(2500);
    }

    // Recasting Ousia E at 10000ms replaces all 3 old members at spawn 10300ms
    const e2 = addSkillAction(project, fid, 'furina.skill', 10000);
    project.timeline.find(r => r.id === e2)!.actionVariant = 'tap';
    const recast = expandTimelineActions(project);
    expect(projectSchema.safeParse(recast.project).success).toBe(true);
    expect(hitsOf(recast.project.timeline, e1, 'furina.skill.param4').every(t => t < 10300)).toBe(true);
    expect(hitsOf(recast.project.timeline, e1, 'furina.skill.param3').every(t => t < 10300)).toBe(true);
    expect(hitsOf(recast.project.timeline, e1, 'furina.skill.param5').every(t => t < 10300)).toBe(true);
    expect(hitsOf(recast.project.timeline, e2, 'furina.skill.param4')).toHaveLength(17);
    expect(hitsOf(recast.project.timeline, e2, 'furina.skill.param3')).toHaveLength(9);
    expect(hitsOf(recast.project.timeline, e2, 'furina.skill.param5')).toHaveLength(6);
  }, 20000);

  it('Item 9: materializes editable derived pickup records, preserves override across parent move & save/reopen, and changes real energy attribution when dragged across a swap', async () => {
    const [bennett, xiangling] = await Promise.all([
      loadTestBuild('bennett', 'favoniussword'),
      loadTestBuild('xiangling', 'favoniuslance'),
    ]);
    const project = createEmptyProject();
    project.enemy = defaultEnemy();
    project.timing = { mode: 'optimal', delaysMs: { ...OPTIMAL_ACTION_DELAYS_MS }, autoExpand: true };
    const bid = addActorFromBuild(project, bennett, '班尼特');
    const xid = addActorFromBuild(project, xiangling, '香菱');
    await hydrateProjectActionStates(project);

    // Bennett casts E at 0ms -> auto pickup lands at 267 + 1333 = 1600ms; swap to Xiangling at 1800ms
    const beE = addSkillAction(project, bid, 'bennett.skill', 0);
    project.timeline.find(r => r.id === beE)!.actionVariant = 'tap';
    addFieldChange(project, xid, 1800, { mode: { crit: null, reaction: null } });

    expandProjectActions(project);
    const derivedPickup = project.timeline.find(r => r.derivedParticle && r.derivedFrom?.actionRecordId === beE)!;
    expect(derivedPickup).toBeDefined();
    expect(derivedPickup.timeMs).toBe(1600);
    expect(derivedPickup.derivedFrom?.slotKey).toBe('particle:0');

    // Before dragging: pickup at 1600ms is BEFORE swap (1800ms) -> Bennett catches on-field (100% share), Xiangling off-field (80% share in 2-actor party)
    const evalBefore = evaluateTimeline(project);
    const beforeBennettGain = evalBefore.combatChanges!.find(c => c.kind === 'particle-energy' && c.source === derivedPickup.id && c.recipient === bid)!.energyGain!;
    const beforeXianglingGain = evalBefore.combatChanges!.find(c => c.kind === 'particle-energy' && c.source === derivedPickup.id && c.recipient === xid)!.energyGain!;
    // Also verify Energy lane projection includes the editable derived pickup
    const viewBefore = projectTimelineView(project, evalBefore);
    expect(viewBefore.byActor.get(bid)!.energyItems.some(item => item.id === derivedPickup.id && item.isDerived)).toBe(true);

    // Drag derived pickup from 1600ms (before swap) to 2100ms (after swap at 1800ms)
    moveTimelineRecord(project, { recordId: derivedPickup.id, nextTimeMs: 2100 });
    expandProjectActions(project);
    const draggedPickup = project.timeline.find(r => r.id === derivedPickup.id)!;
    expect(draggedPickup.timeMs).toBe(2100);
    expect(draggedPickup.timeOverrideMs).toBe(2100);

    // Move parent Bennett E from 0ms -> 200ms: overridden pickup MUST stay fixed at 2100ms!
    moveTimelineRecord(project, { recordId: beE, nextTimeMs: 200 });
    expandProjectActions(project);
    expect(project.timeline.find(r => r.id === derivedPickup.id)!.timeMs).toBe(2100);
    expect(project.timeline.find(r => r.id === derivedPickup.id)!.timeOverrideMs).toBe(2100);

    // Save & reopen round-trip preserves override and genuine energy attribution shift
    const reopened = projectSchema.parse(JSON.parse(JSON.stringify(project)));
    expandProjectActions(reopened);
    const reopenedPickup = reopened.timeline.find(r => r.id === derivedPickup.id)!;
    expect(reopenedPickup.timeMs).toBe(2100);
    expect(reopenedPickup.timeOverrideMs).toBe(2100);

    const evalAfter = evaluateTimeline(reopened);
    const afterBennettGain = evalAfter.combatChanges!.find(c => c.kind === 'particle-energy' && c.source === derivedPickup.id && c.recipient === bid)!.energyGain!;
    const afterXianglingGain = evalAfter.combatChanges!.find(c => c.kind === 'particle-energy' && c.source === derivedPickup.id && c.recipient === xid)!.energyGain!;

    // Bennett dropped from 100% on-field to 80% off-field; Xiangling rose from 80% off-field to 100% on-field!
    expect(afterBennettGain).toBeLessThan(beforeBennettGain);
    expect(afterXianglingGain).toBeGreaterThan(beforeXianglingGain);
    expect(afterBennettGain / beforeBennettGain).toBeCloseTo(0.8, 5);
    expect(afterXianglingGain / beforeXianglingGain).toBeCloseTo(1 / 0.8, 5);

    // Resetting override restores automatic pickup time (parent 200ms + 267 + 1333 = 1800ms)
    expect(resetDerivedTimeOverride(reopened, derivedPickup.id)).toBe(true);
    const resetPickup = reopened.timeline.find(r => r.id === derivedPickup.id)!;
    expect(resetPickup.timeOverrideMs).toBeUndefined();
    expect(resetPickup.timeMs).toBe(1800);
  }, 20000);
});
