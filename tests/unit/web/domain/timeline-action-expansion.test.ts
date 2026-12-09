import { describe, expect, it } from 'vitest';
import { evaluateTimeline } from '@leyline/engine';
import { DEFAULT_PRACTICAL_DELAYS_MS, DEFAULT_PROJECT_TIMING, OPTIMAL_ACTION_DELAYS_MS, projectSchema } from '@leyline/schema';
import { setDamageSelected } from '../../../../src/web/src/domain/workbench/axis-input';
import { hydrateProjectActionStates } from '../../../../src/web/src/domain/workbench/action-states-hydration';
import { addActorFromBuild, addParticlePickup, addSkillAction, addSkillHit, commitTeamDraftActors, defaultEnemy } from '../../../../src/web/src/domain/workbench/real-project';
import { addQuickAction } from '../../../../src/web/src/domain/workbench/timeline-actions';
import {
  copyTimelineRecords,
  expandProjectActions,
  moveTimelineRecord,
  pasteTimelineRecords,
  resetDerivedTimeOverride,
  runBatchDeleteSelection,
  runExpandProjectActions,
  runMoveRecord,
  runPasteClipboard,
  runQuickAddAction,
  runUpdateProjectTiming,
  shiftSelectionRecords,
  updateActionDurationOverride,
} from '../../../../src/web/src/domain/workbench/timeline-nle';
import { projectTimelineView } from '../../../../src/web/src/domain/workbench/timeline-projection';
import { createEmptyProject } from '../../../../src/web/src/domain/workbench/workbench-project';
import { firstHitId, loadTestBuild, makeCustomActionsDef } from '../../../helpers/timeline-action-fixture';

describe('Timeline workbench action expansion & free-anchor editing', () => {
  it('applies practical delays & N->N/N->C exemptions in quick-bar sequential entry while keeping explicit anchors', async () => {
    const kaeya = await loadTestBuild('kaeya', 'favoniussword');
    const project = createEmptyProject();
    project.enemy = defaultEnemy();
    project.timing = { ...DEFAULT_PROJECT_TIMING, delaysMs: { ...DEFAULT_PRACTICAL_DELAYS_MS, skill: 100 } };
    const kid = addActorFromBuild(project, kaeya, '凯亚');

    // N1 at 0ms -> N2 exempt (0 extra delay) -> C exempt (0 extra delay) -> E adds 100ms skill delay
    const n1 = addQuickAction(project, { actorId: kid, kind: 'normal', timeMs: 0, comboStep: 1, timing: project.timing });
    const n2 = addQuickAction(project, { actorId: kid, kind: 'normal', timeMs: n1.nextCursorMs, comboStep: n1.nextComboStep, timing: project.timing });
    const ca = addQuickAction(project, { actorId: kid, kind: 'charged', timeMs: n2.nextCursorMs, comboStep: n2.nextComboStep, timing: project.timing });
    const sk = addQuickAction(project, { actorId: kid, kind: 'skill', timeMs: ca.nextCursorMs, comboStep: ca.nextComboStep, timing: project.timing });
    const anchored = addQuickAction(project, { actorId: kid, kind: 'skill', timeMs: 5000, comboStep: 1, timing: project.timing, explicitAnchor: true });

    const times = [n1, n2, ca, sk, anchored].map(res => project.timeline.find(r => r.id === res.recordId)!.timeMs);
    expect(times[0]).toBe(0);
    expect(times[1]).toBe(260); // sword N1 cancel 260 + 0
    expect(times[2]).toBe(540); // 260 + sword N2 cancel 280 + 0
    expect(times[3]).toBe(1180); // 540 + sword charged cancel 540 + 100 skill delay
    expect(times[4]).toBe(5000);
  }, 15000);

  it('cascades derived hits on parent move while preserving edited group spacing, and resets cleanly', async () => {
    const kaeya = await loadTestBuild('kaeya', 'favoniussword');
    const project = createEmptyProject();
    project.enemy = defaultEnemy();
    project.timing = { mode: 'optimal', delaysMs: { ...OPTIMAL_ACTION_DELAYS_MS }, autoExpand: true };
    const kid = addActorFromBuild(project, kaeya, '凯亚');

    const e1 = addQuickAction(project, { actorId: kid, kind: 'skill', timeMs: 0, comboStep: 1 }).recordId;
    const e2 = addQuickAction(project, { actorId: kid, kind: 'skill', timeMs: 2000, comboStep: 1, explicitAnchor: true }).recordId;
    expandProjectActions(project);

    const h1 = project.timeline.find(r => r.derivedFrom?.actionRecordId === e1)!;
    const h2 = project.timeline.find(r => r.derivedFrom?.actionRecordId === e2)!;
    expect(h1.timeMs).toBe(280);
    expect(h2.timeMs).toBe(2280);

    // Move e1 to 500ms -> h1 follows to 780ms; independent e2 stays at 2000ms (free-anchor, no ripple!)
    moveTimelineRecord(project, { recordId: e1, nextTimeMs: 500 });
    expect(project.timeline.find(r => r.id === h1.id)!.timeMs).toBe(780);
    expect(project.timeline.find(r => r.id === e2)!.timeMs).toBe(2000);

    // Manually shift h1 to 900ms -> spacing +400ms from e1 (500ms); moving e1 to 1000ms shifts h1 together to 1400ms preserving spacing
    moveTimelineRecord(project, { recordId: h1.id, nextTimeMs: 900 });
    expect(project.timeline.find(r => r.id === h1.id)!.timeOverrideMs).toBe(900);
    moveTimelineRecord(project, { recordId: e1, nextTimeMs: 1000 });
    expect(project.timeline.find(r => r.id === h1.id)!.timeMs).toBe(1400);
    expect(project.timeline.find(r => r.id === h1.id)!.timeOverrideMs).toBe(1400);

    // Resetting timeOverrideMs restores automatic offset (1000 + 280 = 1280ms)
    expect(resetDerivedTimeOverride(project, h1.id)).toBe(true);
    expect(project.timeline.find(r => r.id === h1.id)!.timeMs).toBe(1280);
    expect(project.timeline.find(r => r.id === h1.id)!.timeOverrideMs).toBeUndefined();

    // Shifting parent + derived together preserves automatic following without setting timeOverrideMs
    shiftSelectionRecords(project, new Set([e1, h1.id]), 200);
    expect(project.timeline.find(r => r.id === e1)!.timeMs).toBe(1200);
    expect(project.timeline.find(r => r.id === h1.id)!.timeMs).toBe(1480);
    expect(project.timeline.find(r => r.id === h1.id)!.timeOverrideMs).toBeUndefined();

    // Updating duration override updates action timing without shifting sibling e2
    updateActionDurationOverride(project, e1, 900);
    expect(project.timeline.find(r => r.id === e1)!.durationOverrideMs).toBe(900);
    expect(project.timeline.find(r => r.id === e2)!.timeMs).toBe(2000);
  });

  it('preserves objective selection across copy/paste, respects layer locks, and drops stale extended ticks on delete', async () => {
    const kaeya = await loadTestBuild('kaeya', 'favoniussword');
    const project = createEmptyProject();
    project.enemy = defaultEnemy();
    const kid = addActorFromBuild(project, kaeya, '凯亚');

    // Objective selection preservation across copy/paste
    const h1 = addSkillHit(project, kid, 'kaeya.skill', 0, 100, { crit: 'expected', reaction: 'none' });
    const h2 = addSkillHit(project, kid, 'kaeya.skill', 0, 500, { crit: 'critical', reaction: 'none' });
    setDamageSelected(project, h2, false);
    const clip = copyTimelineRecords(project, new Set([h1, h2]))!;
    const pasted = pasteTimelineRecords(project, clip, 2000);
    expect(pasted).toHaveLength(2);
    expect(project.objective.damageIds).toContain(pasted[0]);
    expect(project.objective.damageIds).not.toContain(pasted[1]);

    // Deleting 2nd extend cast drops stale derived summon ticks in both plan and canvas projection while keeping manual hits
    const extProj = createEmptyProject();
    extProj.enemy = defaultEnemy();
    extProj.timing = { mode: 'optimal', delaysMs: { ...OPTIMAL_ACTION_DELAYS_MS }, autoExpand: true };
    const eid = addActorFromBuild(extProj, kaeya, '凯亚');
    const skillHitId = firstHitId(kaeya, 'skill');
    extProj.actionStates = [{
      actorId: eid,
      startMs: 0,
      initial: { ready: { value: { kind: 'boolean', value: false }, expiresAtMs: null } },
      actions: makeCustomActionsDef(kaeya, [{
        id: 'kaeya.ext',
        skillId: 'kaeya.skill',
        kind: 'skill',
        activation: {},
        durationMs: 400,
        cancelAfterMs: 300,
        hits: [],
        summonCadence: {
          id: 'turret',
          spawnOffsetMs: 0,
          firstTickOffsetMs: 500,
          intervalMs: 1000,
          durationMs: 1200,
          hitId: skillHitId,
          replayPolicy: 'extend',
        },
        sources: ['test.source'],
      }]),
    }];
    const c1 = addSkillAction(extProj, eid, 'kaeya.skill', 0);
    const c2 = addSkillAction(extProj, eid, 'kaeya.skill', 1000);
    extProj.timeline.find(r => r.id === c1)!.actionId = 'kaeya.ext';
    extProj.timeline.find(r => r.id === c2)!.actionId = 'kaeya.ext';
    const indepManual = addSkillHit(extProj, eid, 'kaeya.skill', 0, 3000, { crit: 'expected', reaction: 'none' });
    expandProjectActions(extProj);

    // Locked damage layer blocks moving parent action when autoExpand would move derived hit
    const lockedMove = runMoveRecord(
      { project: extProj, lockedLayers: { action: false, damage: true, energy: false, state: false }, command: edit => edit(extProj) },
      c1,
      200,
    );
    expect(lockedMove.status).toBe('locked');

    // Deleting c2 removes the extended tick cleanly from both evaluated plan and canvas projection
    const delOutcome = runBatchDeleteSelection({
      project: extProj,
      selectedIds: [c2],
      lockedLayers: { action: false, damage: false, energy: false, state: false },
      command: edit => edit(extProj),
      setSelection: () => {},
      setSelectedId: () => {},
    });
    expect(delOutcome.status).toBe('applied');
    const evalAfter = evaluateTimeline(extProj);
    const view = projectTimelineView(extProj, evalAfter);
    const lane = view.byActor.get(eid)!;
    const planDamageIds = evalAfter.plan!.timeline.filter(r => r.kind === 'damage').map(r => r.id).sort();
    expect(lane.damages.map(d => d.id).sort()).toEqual(planDamageIds);
    expect(planDamageIds).toContain(indepManual);
    expect(planDamageIds).toHaveLength(2); // 500ms tick + 3000ms independent manual hit
  });

  it('hydrates official character-actions and cleans mismatched actionStates when replacing a team member', async () => {
    const [vesna, kaeya] = await Promise.all([
      loadTestBuild('vesna', 'favoniussword'),
      loadTestBuild('kaeya', 'favoniussword'),
    ]);
    const project = createEmptyProject();
    project.enemy = defaultEnemy();
    const vid = addActorFromBuild(project, vesna, '薇斯纳');
    await hydrateProjectActionStates(project);
    expect(project.actionStates?.some(s => s.actorId === vid)).toBe(true);

    // Replace same actor ID's build with Kaeya (no official character-actions) -> stale Vesna actionState must be removed
    commitTeamDraftActors(project, [{ ...project.candidate.actors[0], name: '凯亚', build: kaeya }]);
    expect(project.actionStates?.some(s => s.actorId === vid)).toBe(false);
    expect(projectSchema.safeParse(project).success).toBe(true);
  });

  it('blocks destructive re-expansion conflicts before mutation, preserves stable references, and supports save/reopen & undo', async () => {
    const furina = await loadTestBuild('furina', 'splendoroftranquilwaters');
    const project = createEmptyProject();
    project.enemy = defaultEnemy();
    project.timing = { mode: 'optimal', delaysMs: { ...OPTIMAL_ACTION_DELAYS_MS }, autoExpand: true };
    const fid = addActorFromBuild(project, furina, '芙宁娜');
    await hydrateProjectActionStates(project);

    const history: string[] = [];
    const runCommand = (edit: (draft: typeof project) => void) => {
      history.push(JSON.stringify(project));
      edit(project);
    };
    const unlocked = { action: false, damage: false, energy: false, state: false };

    // 1. Cast Furina E at 0ms and expand
    const e1Res = runQuickAddAction(
      { project, lockedLayers: unlocked, timing: project.timing, command: runCommand },
      { actorId: fid, kind: 'skill', timeMs: 0, comboStep: 1, timing: project.timing, explicitAnchor: true },
    );
    expect(e1Res.status).toBe('applied');
    const summonHits = project.timeline
      .filter(r => r.provenance === 'derived' && r.derivedFrom?.slotKey.startsWith('summon:'))
      .sort((a, b) => a.timeMs - b.timeMs);
    expect(summonHits.length).toBeGreaterThan(2);

    const lastSummonHit = summonHits[summonHits.length - 1];
    const pickupId = addParticlePickup(project, fid, lastSummonHit.id, lastSummonHit.timeMs + 500);
    expect(projectSchema.safeParse(project).success).toBe(true);

    // 2. Inserting 2nd E at 2000ms would replace 1st summon and orphan the manual pickup -> must report conflict BEFORE mutation
    const beforeConflictJson = JSON.stringify(project);
    const conflictRes = runQuickAddAction(
      { project, lockedLayers: unlocked, timing: project.timing, command: runCommand },
      { actorId: fid, kind: 'skill', timeMs: 2000, comboStep: 1, timing: project.timing, explicitAnchor: true },
    );
    expect(conflictRes.status).toBe('conflict');
    expect(conflictRes.conflicts?.length).toBe(1);
    expect(conflictRes.conflicts![0].recordId).toBe(pickupId);
    expect(conflictRes.conflicts![0].fields).toEqual(expect.arrayContaining(['particleSource', 'sourceEventIds']));
    expect(conflictRes.conflicts![0].referencedIds).toContain(lastSummonHit.id);
    // Original project was NOT mutated; manual pickup was NOT dropped or reassigned
    expect(JSON.stringify(project)).toBe(beforeConflictJson);
    const preservedPickup = project.timeline.find(r => r.id === pickupId)!;
    expect(preservedPickup.particleSource).toBe(lastSummonHit.id);
    expect(projectSchema.safeParse(JSON.parse(JSON.stringify(project))).success).toBe(true);

    // 3. Move manual pickup to an early summon hit that survives 2nd E at 2000ms, plus override its time
    const earlyHit = summonHits.find(h => h.timeMs < 1900)!;
    expect(earlyHit).toBeDefined();
    moveTimelineRecord(project, { recordId: earlyHit.id, nextTimeMs: earlyHit.timeMs + 50 });
    const overriddenEarlyTime = project.timeline.find(r => r.id === earlyHit.id)!.timeMs;
    expect(project.timeline.find(r => r.id === earlyHit.id)!.timeOverrideMs).toBe(overriddenEarlyTime);
    const pickupRec = project.timeline.find(r => r.id === pickupId)!;
    pickupRec.particleSource = earlyHit.id;
    pickupRec.sourceEventIds = [earlyHit.id];
    pickupRec.timeMs = overriddenEarlyTime + 300;
    expect(projectSchema.safeParse(project).success).toBe(true);

    const beforeSecondEJson = JSON.stringify(project);
    const okRes = runQuickAddAction(
      { project, lockedLayers: unlocked, timing: project.timing, command: runCommand },
      { actorId: fid, kind: 'skill', timeMs: 2000, comboStep: 1, timing: project.timing, explicitAnchor: true },
    );
    expect(okRes.status).toBe('applied');
    // Surviving hit kept its exact ID, absolute timeMs, and manual timeOverrideMs
    const survivedEarly = project.timeline.find(r => r.id === earlyHit.id)!;
    expect(survivedEarly.timeMs).toBe(overriddenEarlyTime);
    expect(survivedEarly.timeOverrideMs).toBe(overriddenEarlyTime);
    expect(project.timeline.find(r => r.id === pickupId)!.particleSource).toBe(earlyHit.id);

    // Save/reopen round-trip passes schema and re-expansion cleanly
    const reopened = projectSchema.parse(JSON.parse(JSON.stringify(project)));
    const reexpand = expandProjectActions(reopened);
    expect(reexpand.conflicts).toEqual([]);
    expect(projectSchema.safeParse(reopened).success).toBe(true);

    // Undo restores exact pre-2nd-E state
    const undoState = projectSchema.parse(JSON.parse(history.pop()!));
    expect(undoState).toEqual(projectSchema.parse(JSON.parse(beforeSecondEJson)));
  }, 15000);

  it('blocks quick-add, paste, manual expand, and timing updates with zero partial writes when damage layer is locked', async () => {
    const kaeya = await loadTestBuild('kaeya', 'favoniussword');
    const project = createEmptyProject();
    project.enemy = defaultEnemy();
    project.timing = { mode: 'optimal', delaysMs: { ...OPTIMAL_ACTION_DELAYS_MS }, autoExpand: false };
    const kid = addActorFromBuild(project, kaeya, '凯亚');
    const e1 = addSkillAction(project, kid, 'kaeya.skill', 0);

    const damageLocked = { action: false, damage: true, energy: false, state: false };
    let commandCalls = 0;
    const ctx = {
      project,
      lockedLayers: damageLocked,
      timing: project.timing,
      command: (edit: (draft: typeof project) => void) => {
        commandCalls++;
        edit(project);
      },
      setSelection: () => {},
      setSelectedId: () => {},
    };

    // 1. Manual expand blocked (would add derived damage hit)
    const beforeExpand = JSON.stringify(project);
    const expRes = runExpandProjectActions(ctx);
    expect(expRes.status).toBe('locked');
    expect(expRes.blockedLayers).toContain('damage');
    expect(commandCalls).toBe(0);
    expect(JSON.stringify(project)).toBe(beforeExpand);

    // 2. Timing update enabling autoExpand blocked with zero partial writes (project.timing stays false)
    const timingRes = runUpdateProjectTiming(ctx, { ...project.timing, autoExpand: true });
    expect(timingRes.status).toBe('locked');
    expect(timingRes.blockedLayers).toContain('damage');
    expect(commandCalls).toBe(0);
    expect(project.timing.autoExpand).toBe(false);
    expect(JSON.stringify(project)).toBe(beforeExpand);

    // Unlock briefly to turn on autoExpand and expand once, then lock damage again
    expandProjectActions(project, { timing: { ...project.timing, autoExpand: true } });
    project.timing.autoExpand = true;
    ctx.timing = project.timing;

    // 3. Quick-add action blocked when autoExpand would add derived damage hit
    const beforeQuickAdd = JSON.stringify(project);
    const qaRes = runQuickAddAction(ctx, {
      actorId: kid,
      kind: 'skill',
      timeMs: 3000,
      comboStep: 1,
      timing: project.timing,
      explicitAnchor: true,
    });
    expect(qaRes.status).toBe('locked');
    expect(qaRes.blockedLayers).toContain('damage');
    expect(commandCalls).toBe(0);
    expect(JSON.stringify(project)).toBe(beforeQuickAdd);

    // 4. Paste action blocked when autoExpand would add derived damage hit
    const clip = copyTimelineRecords(project, new Set([e1]))!;
    const pasteRes = runPasteClipboard(ctx, clip, 4000);
    expect(pasteRes.status).toBe('locked');
    expect(pasteRes.blockedLayers).toContain('damage');
    expect(commandCalls).toBe(0);
    expect(JSON.stringify(project)).toBe(beforeQuickAdd);
  }, 15000);
});
