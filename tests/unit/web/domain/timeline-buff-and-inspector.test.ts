import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import { calculationEffectInstanceId, evaluateTimeline, grantedBuildEffects, spawnActionChildren, spawnBuffsForRecords } from '@leyline/engine';
import { projectSchema, subjectFacts, type Build, type EvaluationResult, type Project } from '@leyline/schema';
import { getArtifactSet, getReactionCalculationBundle } from '@leyline/game-data';
import { pendingAxisResult } from '../../../../src/web/src/domain/workbench/axis-task';
import { hydrateProjectActionStates } from '../../../../src/web/src/domain/workbench/action-states-hydration';
import { buildCalculatorBuffCards, withCurrentConditions } from '../../../../src/web/src/domain/calculator';
import {
  addActorFromBuild,
  addFieldChange,
  addSelectedHit,
  addSkillAction,
  addSkillHit,
  addTransformativeReaction,
} from '../../../../src/web/src/domain/workbench/project-mutations';
import {
  addTimelineBuff,
  appendActionDerivedHit,
  assertTimelineLayersUnlocked,
  buildActionGroupInspection,
  buildTimelineBuffChoices,
  buildTimelineBuffInspection,
  buildTimelineDamageDiagnosis,
  buildTimelineRecordFormulaTree,
  cloneTimelineSelection,
  copyTimelineRecords,
  createProjectFromTeam,
  deleteTimelineRecords,
  editProjectBuff,
  editTimelineRecord,
  moveTimelineRecord,
  newAxisTiming,
  pasteTimelineRecords,
  planDeleteRecordsImpact,
  planMoveOrShiftImpact,
  projectTimelineView,
  removeTimelineBuffsForActor,
  replaceActionDerivedHit,
  resolveDamageRecordIdsInRange,
  resolveSelectedDamageRecordIds,
  runBatchCloneSelection,
  runBatchDeleteSelection,
  runMoveRecord,
  runPasteClipboard,
  runQuickAddAction,
  shiftSelectionRecords,
  summarizeTimelineDamageSelection,
  ungroupTimelineBuff,
  ungroupTimelineRecord,
} from '../../../../src/web/src/domain/timeline';
import { createEmptyProject, removeProjectActor } from '../../../../src/web/src/domain/workbench/project-mutations';
import { useAxisEditorStore } from '../../../../src/web/src/stores/axis/axis-editor';
import { useAxisWorkspaceStore } from '../../../../src/web/src/stores/axis/axis-workspace';
import { loadTestBuild } from '../../../helpers/timeline-action-fixture';

async function attachFourPieceSet(build: Build, setId: string): Promise<Build> {
  const setDef = await getArtifactSet(setId);
  if (!setDef) throw new Error(`Missing artifact set ${setId}`);
  const slots = ['flower', 'plume', 'sands', 'goblet'] as const;
  return {
    ...build,
    sets: [setDef],
    artifacts: slots.map(slot => ({
      id: `${build.character.id}-${setId}-${slot}`,
      setId: setDef.id,
      slot,
      rarity: 5 as const,
      level: 20,
      mainStat: slot === 'flower' ? 'hp' as const : slot === 'plume' ? 'attack' as const : 'attackPercent' as const,
      substats: [{ stat: 'critRate' as const, value: 0.066 }, { stat: 'critDamage' as const, value: 0.132 }],
      inventory: null,
      sourceRefs: [],
    })),
  };
}

let bennettNoblesse: Build;
let kaeyaBuild: Build;
let kazuhaVv: Build;
let barbaraTtds: Build;
let xilonenScroll: Build;
let beidouBuild: Build;
let jeanC2Build: Build;
let furinaBuild: Build;
let xiaoBuild: Build;

beforeAll(async () => {
  const [rawBennett, rawKaeya, rawKazuha, rawBarbara, rawXilonen, rawBeidou, rawJean, rawFurina, rawXiao] = await Promise.all([
    loadTestBuild('bennett', 'favoniussword'),
    loadTestBuild('kaeya', 'favoniussword'),
    loadTestBuild('kaedeharakazuha', 'favoniussword'),
    loadTestBuild('barbara', 'thrillingtalesofdragonslayers'),
    loadTestBuild('xilonen', 'favoniussword'),
    loadTestBuild('beidou', 'favoniusgreatsword'),
    loadTestBuild('jean', 'favoniussword'),
    loadTestBuild('furina', 'favoniussword'),
    loadTestBuild('xiao', 'favoniuslance'),
  ]);
  [bennettNoblesse, kazuhaVv, xilonenScroll] = await Promise.all([
    attachFourPieceSet(rawBennett, 'noblesseoblige'),
    attachFourPieceSet(rawKazuha, 'viridescentvenerer'),
    attachFourPieceSet(rawXilonen, 'scrolloftheheroofcindercity'),
  ]);
  kaeyaBuild = rawKaeya;
  barbaraTtds = rawBarbara;
  beidouBuild = rawBeidou;
  jeanC2Build = { ...rawJean, constellation: 2 };
  furinaBuild = rawFurina;
  xiaoBuild = rawXiao;
}, 20000);

let pinia: ReturnType<typeof createPinia>;
beforeEach(() => {
  pinia = createPinia();
  setActivePinia(pinia);
  vi.stubGlobal('Worker', undefined);
});
afterEach(() => {
  disposePinia(pinia);
  vi.unstubAllGlobals();
});

describe('Unified project.buffs CRUD, zero-write isolation, projection, and inspector', () => {
  it('always initializes buffs: [] on empty and team projects', () => {
    const calculatorProject = createEmptyProject();
    expect(calculatorProject.buffs).toEqual([]);

    const axisProject = createEmptyProject(undefined, newAxisTiming());
    expect(axisProject.buffs).toEqual([]);

    const fromTeam = createProjectFromTeam('测试队', calculatorProject, newAxisTiming());
    expect(fromTeam.buffs).toEqual([]);
  });

  it('writes manual buff CRUD strictly to project.buffs with zero writes to damage records', () => {
    const project: Project = createEmptyProject(undefined, newAxisTiming());
    const kaeyaId = addActorFromBuild(project, kaeyaBuild, '凯亚');
    const barbaraId = addActorFromBuild(project, barbaraTtds, '芭芭拉');
    const furinaId = addActorFromBuild(project, furinaBuild, '芙宁娜');
    const xilonenId = addActorFromBuild(project, xilonenScroll, '希诺宁');
    const xiaoId = addActorFromBuild(project, xiaoBuild, '魈');

    const kaeyaHitId = addSkillHit(project, kaeyaId, 'kaeya.skill', 0, 2000);
    const hitSnapshotBefore = JSON.stringify(project.timeline.find(r => r.id === kaeyaHitId));

    const choices = buildTimelineBuffChoices(project, xiaoId);
    const ttdsChoice = choices.all.find(c => c.actorId === barbaraId && c.isHandoff)!;
    const stackChoiceOpt = choices.all.find(c => c.actorId === xiaoId && c.stacks !== undefined)!;
    const furinaChoice = choices.all.find(c => c.actorId === furinaId && c.ref.id === 'furina.fanfare')!;
    const xilonenChoice = choices.all.find(c => c.actorId === xilonenId && c.ref.id === 'xilonen.t1.converted-samples-resistance')!;

    expect(ttdsChoice).toBeDefined();
    expect(stackChoiceOpt).toBeDefined();
    expect(furinaChoice).toBeDefined();
    expect(xilonenChoice).toBeDefined();

    // 1. Add manual buffs -> stored exclusively in project.buffs, never in project.timeline
    const ttdsId = addTimelineBuff(project, {
      actorId: barbaraId,
      ref: ttdsChoice.ref,
      startMs: 1000,
      durationMs: 5000,
    });
    const stackId = addTimelineBuff(project, {
      actorId: xiaoId,
      ref: stackChoiceOpt.ref,
      startMs: 1000,
      durationMs: 6000,
      stacks: 2,
    });
    const counterId = addTimelineBuff(project, {
      actorId: furinaId,
      ref: furinaChoice.ref,
      startMs: 500,
      facts: { 'furina.fanfarePoints': { kind: 'quantity', unit: 'scalar', value: 250 } },
    });
    const condId = addTimelineBuff(project, {
      actorId: xilonenId,
      ref: xilonenChoice.ref,
      startMs: 1000,
      durationMs: 5000,
    });

    expect(project.buffs).toHaveLength(4);
    expect(projectSchema.safeParse(project).success).toBe(true);

    // Default handoff recipient auto-filled to first teammate
    const ttdsInterval = project.buffs!.find(b => b.id === ttdsId)!;
    expect(ttdsInterval.startMs).toBe(1000);
    expect(ttdsInterval.endMs).toBe(6000);
    expect(ttdsInterval.recipientId).toBe(kaeyaId);

    // Stacks & counter written cleanly as Value in interval.facts
    const stackInterval = project.buffs!.find(b => b.id === stackId)!;
    expect(stackInterval.facts?.[stackChoiceOpt.stacks!.key]).toEqual({ kind: 'quantity', unit: 'count', value: 2 });

    const counterInterval = project.buffs!.find(b => b.id === counterId)!;
    expect(counterInterval.facts?.['furina.fanfarePoints']).toEqual({ kind: 'quantity', unit: 'scalar', value: 250 });

    // 2. Move (preserves duration)
    expect(moveTimelineRecord(project, { recordId: ttdsId, nextTimeMs: 3000 })).toBe(true);
    expect(ttdsInterval.startMs).toBe(3000);
    expect(ttdsInterval.endMs).toBe(8000);

    // 3. Shorten / change endMs / change duration
    editProjectBuff(project, { kind: 'set-range', id: condId, endMs: 4000 });
    const condInterval = project.buffs!.find(b => b.id === condId)!;
    expect(condInterval.startMs).toBe(1000);
    expect(condInterval.endMs).toBe(4000);

    editTimelineRecord(project, condId, { field: 'buffDuration', durationMs: 9000 });
    expect(condInterval.endMs).toBe(10000);

    // 4. Edit stacks, counter, and clear counter fact
    editProjectBuff(project, {
      kind: 'set-fact',
      id: stackId,
      key: stackChoiceOpt.stacks!.key,
      value: { kind: 'quantity', unit: 'count', value: 3 },
    });
    expect(stackInterval.facts?.[stackChoiceOpt.stacks!.key]).toEqual({ kind: 'quantity', unit: 'count', value: 3 });

    editProjectBuff(project, { kind: 'set-fact', id: counterId, key: 'furina.fanfarePoints', value: undefined });
    expect(counterInterval.facts?.['furina.fanfarePoints']).toBeUndefined();

    // 5. Switch handoff recipient
    editProjectBuff(project, { kind: 'set-recipient', id: ttdsId, recipientId: xilonenId });
    expect(ttdsInterval.recipientId).toBe(xilonenId);

    // 6. Toggle disabled directly on TimelineBuff
    editProjectBuff(project, { kind: 'toggle-revision', instanceIds: [], disabled: true, recordId: condId });
    expect(condInterval.disabled).toBe(true);
    editProjectBuff(project, { kind: 'toggle-revision', instanceIds: [], disabled: false, recordId: condId });
    expect(condInterval.disabled).toBeUndefined();

    // 7. Copy & paste buffs
    const clipboard = copyTimelineRecords(project, new Set([ttdsId]));
    expect(clipboard?.buffs).toHaveLength(1);
    const pastedIds = pasteTimelineRecords(project, clipboard!, 12000);
    expect(pastedIds).toHaveLength(1);
    const pastedBuff = project.buffs!.find(b => b.id === pastedIds[0])!;
    expect(pastedBuff.startMs).toBe(12000);
    expect(pastedBuff.endMs).toBe(17000);
    expect(pastedBuff.recipientId).toBe(xilonenId);

    // 8. Delete manual buff via deleteTimelineRecords
    expect(deleteTimelineRecords(project, { recordIds: new Set([pastedIds[0], stackId]) })).toBe(2);
    expect(project.buffs!.some(b => b.id === stackId)).toBe(false);

    // 9. Remove actor cleans owned buffs and clears matching recipientId while preserving array
    removeTimelineBuffsForActor(project, xilonenId);
    expect(project.buffs!.some(b => b.actorId === xilonenId)).toBe(false);
    expect(project.buffs!.find(b => b.id === ttdsId)?.recipientId).toBeUndefined();

    // 10. Damage record remained 100% untouched (zero facts, zero effectApplications, zero record.facts)
    const hitRec = project.timeline.find(r => r.id === kaeyaHitId)!;
    expect(JSON.stringify(hitRec)).toBe(hitSnapshotBefore);
    expect(hitRec.facts).toBeUndefined();
    expect(hitRec.damage?.facts).toBeUndefined();
    expect(hitRec.damage?.effectApplications).toBeUndefined();
    expect(projectSchema.safeParse(project).success).toBe(true);
  });

  it('projects project.buffs before and after evaluation and inspects stacks, counters, handoff, and disable state', () => {
    const project: Project = createEmptyProject(undefined, newAxisTiming());
    const bennettId = addActorFromBuild(project, bennettNoblesse, '班尼特');
    const kaeyaId = addActorFromBuild(project, kaeyaBuild, '凯亚');
    const kazuhaId = addActorFromBuild(project, kazuhaVv, '万叶');
    const barbaraId = addActorFromBuild(project, barbaraTtds, '芭芭拉');
    const furinaId = addActorFromBuild(project, furinaBuild, '芙宁娜');
    const xiaoId = addActorFromBuild(project, xiaoBuild, '魈');

    // Cast Bennett Q at 0ms -> spawn Noblesse 4pc (team ATK +20% for 12s) into project.buffs
    const bennettQId = addSkillAction(project, bennettId, 'bennett.burst', 0);
    spawnBuffsForRecords(project, [bennettQId]);

    // Manual VV Cryo shred, TTDS targeting Kaeya, Xiao stacks, Furina counter
    const vvCryo = grantedBuildEffects(kazuhaVv).find(g =>
      g.effect.recipient.role === 'target'
      && g.effect.target.kind === 'attribute'
      && g.effect.target.attribute.id === 'target.resistance.cryo',
    )!;
    const vvId = addTimelineBuff(project, {
      actorId: kazuhaId,
      ref: vvCryo.effect.buff ?? vvCryo.effect.identity,
      startMs: 1000,
    });

    const choices = buildTimelineBuffChoices(project, xiaoId);
    const ttdsChoice = choices.all.find(c => c.actorId === barbaraId && c.isHandoff)!;
    const ttdsId = addTimelineBuff(project, {
      actorId: barbaraId,
      ref: ttdsChoice.ref,
      startMs: 1500,
      durationMs: 5000,
      recipientId: kaeyaId,
    });

    const stackChoiceOpt = choices.all.find(c => c.actorId === xiaoId && c.stacks !== undefined)!;
    const stackId = addTimelineBuff(project, {
      actorId: xiaoId,
      ref: stackChoiceOpt.ref,
      startMs: 1000,
      durationMs: 8000,
      stacks: 2,
    });

    const furinaChoice = choices.all.find(c => c.actorId === furinaId && c.ref.id === 'furina.fanfare')!;
    const counterId = addTimelineBuff(project, {
      actorId: furinaId,
      ref: furinaChoice.ref,
      startMs: 0,
      facts: { 'furina.fanfarePoints': { kind: 'quantity', unit: 'scalar', value: 180 } },
    });

    // Project BEFORE evaluation (empty effectInstances) -> project.buffs must still project immediately on owner's lane only
    const pendingResult: EvaluationResult = pendingAxisResult();
    const pendingView = projectTimelineView(project, pendingResult);
    const pendingVvOnKazuha = pendingView.byActor.get(kazuhaId)!.buffs.find(b => b.recordId === vvId);
    expect(pendingVvOnKazuha).toBeDefined();
    expect(pendingVvOnKazuha!.meta.isConfirmedRecord).toBe(true);
    expect(pendingVvOnKazuha!.scope).toBe('target');
    expect(pendingVvOnKazuha!.startMs).toBe(1000);
    expect(pendingVvOnKazuha!.endMs).toBe(11000);
    expect(pendingView.byActor.get(kaeyaId)!.buffs.some(b => b.recordId === vvId)).toBe(false);

    // TTDS (specific) projects directly onto recipient Kaeya's lane (not Barbara or Kazuha)
    expect(pendingView.byActor.get(kaeyaId)!.buffs.some(b => b.recordId === ttdsId)).toBe(true);
    expect(pendingView.byActor.get(barbaraId)!.buffs.some(b => b.recordId === ttdsId)).toBe(false);
    expect(pendingView.byActor.get(kazuhaId)!.buffs.some(b => b.recordId === ttdsId)).toBe(false);

    // Stack bar exposes stacks & maxStacks directly from project.buffs and has owner scope (no prefix displayed)
    const stackBar = pendingView.byActor.get(xiaoId)!.buffs.find(b => b.recordId === stackId)!;
    expect(stackBar.meta.stacks).toBe(2);
    expect(stackBar.meta.maxStacks).toBe(stackChoiceOpt.stacks?.max);
    expect(stackBar.scope).toBe('owner');

    // Inspect each buff directly via buildTimelineBuffInspection
    const ttdsBar = pendingView.byActor.get(kaeyaId)!.buffs.find(b => b.recordId === ttdsId)!;
    expect(ttdsBar.scope).toBe('specific');
    expect(ttdsBar.ownerId).toBe(barbaraId);
    expect(ttdsBar.recipientId).toBe(kaeyaId);
    expect(ttdsBar.meta.recipientName).toBe('凯亚');
    const ttdsInfo = buildTimelineBuffInspection(project, pendingResult, ttdsBar);
    expect(ttdsInfo.bar.meta.isConfirmedRecord).toBe(true);
    expect(ttdsInfo.recipientSpec?.recipientId).toBe(kaeyaId);
    expect(ttdsInfo.recipientSummary).toBe('凯亚');
    expect(ttdsInfo.canToggleDisable).toBe(true);
    expect(ttdsInfo.bar.meta.parentId).toBeUndefined();
    expect(ttdsInfo.triggerRecordId).toBeUndefined();
    expect(ttdsInfo.card.originTag).toBe('武器');
    expect(ttdsInfo.card.icon.kind).toBe('weapons');

    const stackInfo = buildTimelineBuffInspection(project, pendingResult, stackBar);
    expect(stackInfo.stackSpec?.value).toBe(2);
    expect(stackInfo.stackSpec?.max).toBe(stackChoiceOpt.stacks?.max);

    const counterBar = pendingView.byActor.get(furinaId)!.buffs.find(b => b.recordId === counterId)!;
    const counterInfo = buildTimelineBuffInspection(project, pendingResult, counterBar);
    expect(counterInfo.bar.meta.isConfirmedRecord).toBe(true);

    // Merge with engine effectInstances (instance.action === buff.id) -> deduplicated & stable bar.id
    const evaluated = evaluateTimeline(project);
    const vvInstanceId = calculationEffectInstanceId(kazuhaId, vvCryo.effect.buff ?? vvCryo.effect.identity, vvId);
    const mergedResult: EvaluationResult = {
      ...evaluated,
      effectInstances: [
        ...(evaluated.effectInstances ?? []).filter(inst => inst.action !== vvId),
        {
          id: vvInstanceId,
          owner: kazuhaId,
          recipient: 'target',
          definition: vvCryo.entity.id,
          version: '1',
          effect: vvCryo.effect.identity.id,
          slot: 'artifact',
          attribute: 'target.resistance.cryo',
          unit: 'scalar',
          startMs: 1000,
          endMs: 11000,
          action: vvId,
          disabled: false,
          content: { entity: vvCryo.entity.id, rule: (vvCryo.effect.buff ?? vvCryo.effect.identity).id },
        },
      ],
    };
    const mergedView = projectTimelineView(project, mergedResult);
    const mergedVvBars = mergedView.byActor.get(kazuhaId)!.buffs.filter(b => b.recordId === vvId);
    expect(mergedVvBars).toHaveLength(1);
    expect(mergedVvBars[0].id).toBe(pendingVvOnKazuha!.id);
    expect(mergedVvBars[0].instanceIds).toContain(vvInstanceId);

    // Noblesse 4pc -> scope === 'team', Bennett Q field -> scope === 'on-field', both ONLY on Bennett's track
    const bennettNoblesseBar = mergedView.byActor.get(bennettId)!.buffs.find(b => b.category === 'artifact' && b.scope === 'team');
    const bennettFieldBar = mergedView.byActor.get(bennettId)!.buffs.find(b => b.category === 'character' && b.scope === 'on-field');
    expect(bennettNoblesseBar).toBeDefined();
    expect(bennettNoblesseBar!.meta.parentId).toBe(bennettQId);
    expect(bennettFieldBar).toBeDefined();
    expect(mergedView.byActor.get(kaeyaId)!.buffs.some(b => b.category === 'artifact' && b.scope === 'team')).toBe(false);

    // Disabling VV keeps bar visible as disabled; re-enabling restores active
    editProjectBuff(project, { kind: 'toggle-revision', instanceIds: mergedVvBars[0].instanceIds, disabled: true, recordId: vvId });
    const viewDisabled = projectTimelineView(project, pendingResult);
    const disabledVv = viewDisabled.byActor.get(kazuhaId)!.buffs.find(b => b.recordId === vvId)!;
    expect(disabledVv.disabled).toBe(true);

    editProjectBuff(project, { kind: 'toggle-revision', instanceIds: disabledVv.instanceIds, disabled: false, recordId: vvId });
    const viewEnabled = projectTimelineView(project, pendingResult);
    const enabledVv = viewEnabled.byActor.get(kazuhaId)!.buffs.find(b => b.recordId === vvId)!;
    expect(enabledVv.disabled).toBe(false);
  });

  it('prevents owner-only explicit buffs from polluting teammate damage and preserves valid expansion', async () => {
    const project: Project = createEmptyProject(undefined, newAxisTiming());
    const bennettId = addActorFromBuild(project, bennettNoblesse, '班尼特');
    const kaeyaId = addActorFromBuild(project, kaeyaBuild, '凯亚');
    await hydrateProjectActionStates(project);

    const kaeyaHitId = addSkillHit(project, kaeyaId, 'kaeya.skill', 0, 500);
    const explicitOwnerBuff = grantedBuildEffects(bennettNoblesse).find(g =>
      g.effect.application === 'explicit' && g.effect.recipient.role === 'owner',
    );
    expect(explicitOwnerBuff).toBeDefined();

    addTimelineBuff(project, {
      actorId: bennettId,
      ref: explicitOwnerBuff!.effect.buff ?? explicitOwnerBuff!.effect.identity,
      startMs: 0,
      durationMs: 8000,
    });

    const kaeyaRecord = project.timeline.find(r => r.id === kaeyaHitId)!;
    expect(kaeyaRecord.damage?.effectApplications ?? []).toHaveLength(0);
    expect(kaeyaRecord.damage?.facts).toBeUndefined();
    expect(kaeyaRecord.facts).toBeUndefined();
    expect(evaluateTimeline(project).status).not.toBe('invalid');

    const bennettSkillId = addSkillAction(project, bennettId, 'bennett.skill', 1000);
    spawnActionChildren(project, [bennettSkillId], { timing: project.timing });
    expect(projectSchema.safeParse(project).success).toBe(true);
    expect(evaluateTimeline(project).status).not.toBe('invalid');
  });

  it('produces real multiplier breakdown, active/inactive buff lists, and lock-safe inline edits for inspector', () => {
    const project: Project = createEmptyProject(undefined, newAxisTiming());
    const bennettId = addActorFromBuild(project, bennettNoblesse, '班尼特');
    const beidouId = addActorFromBuild(project, beidouBuild, '北斗');

    const bennettQId = addSkillAction(project, bennettId, 'bennett.burst', 0);
    spawnBuffsForRecords(project, [bennettQId]);
    const beidouSkill = beidouBuild.character.talents.find(t => t.category === 'skill')!;
    const hitId = addSelectedHit(
      project,
      beidouId,
      { definition: { namespace: beidouBuild.character.namespace, id: beidouBuild.character.id, group: 'characters' }, hitId: beidouSkill.hits[0].id },
      1500,
      { crit: null, reaction: null },
    );

    const axis = useAxisWorkspaceStore();
    axis.replaceProject(project);

    const initialPoint = axis.result.points.find(p => p.id === hitId);
    const initialRecord = axis.project.timeline.find(r => r.id === hitId)!;
    const diagBefore = buildTimelineDamageDiagnosis(axis.project, axis.result, initialRecord, initialPoint);

    // Under L3 default resolution, unconfigured crit/reaction/counterCharge still evaluates via fallback
    expect(initialPoint?.value).toBeGreaterThan(0);
    expect(diagBefore.talentInputs.some(input => input.id === 'counterCharge')).toBe(true);

    axis.command(draft => {
      editTimelineRecord(draft, hitId, { field: 'crit', value: 'expected' });
      editTimelineRecord(draft, hitId, { field: 'reaction', value: 'none' });
      editTimelineRecord(draft, hitId, {
        field: 'hitFact',
        subject: { kind: 'event' },
        key: 'counterCharge',
        value: { kind: 'quantity', unit: 'count', value: 2 },
      });
    });

    const repairedPoint = axis.result.points.find(p => p.id === hitId)!;
    expect(repairedPoint.value).toBeGreaterThan(initialPoint!.value!);

    const repairedRecord = axis.project.timeline.find(r => r.id === hitId)!;
    const diagAfter = buildTimelineDamageDiagnosis(axis.project, axis.result, repairedRecord, repairedPoint);

    expect(diagAfter.formulaTree).not.toBeNull();
    expect(diagAfter.formulaTree!.value).toBeCloseTo(repairedPoint.value!, 2);
    expect(diagAfter.formulaTree!.children?.length).toBeGreaterThanOrEqual(4);
    expect(diagAfter.activeBuffIcons.some(buff => buff.rows.some(([, val]) => val.includes('20%')))).toBe(true);

    // Layer lock protection: locking damage layer rejects inline hitFact edits
    const editor = useAxisEditorStore();
    editor.lockedLayers.damage = true;
    expect(() => axis.command(draft => {
      editTimelineRecord(draft, hitId, {
        field: 'hitFact',
        subject: { kind: 'event' },
        key: 'counterCharge',
        value: { kind: 'quantity', unit: 'count', value: 0 },
      });
    })).toThrow('锁定');

    editor.lockedLayers.damage = false;
    expect(projectSchema.safeParse(axis.project).success).toBe(true);
  });

  it('preserves independent recorded observations (targetsHit = 3) across buffs edits and autoExpand load', async () => {
    const project: Project = createEmptyProject(undefined, { ...newAxisTiming(), autoExpand: true });
    const kaeyaId = addActorFromBuild(project, kaeyaBuild, '凯亚');
    const xilonenId = addActorFromBuild(project, xilonenScroll, '希诺宁');
    await hydrateProjectActionStates(project);

    const validSourceRef = kaeyaBuild.character.calculation.bundle.sources[0]?.id;
    expect(validSourceRef).toBeTruthy();

    addSkillAction(project, kaeyaId, 'kaeya.skill', 0);
    const hitId = addSkillHit(project, kaeyaId, 'kaeya.skill', 0, 500);
    const hitRec = project.timeline.find(r => r.id === hitId)!;
    hitRec.damage!.facts = [
      {
        subject: { kind: 'event' },
        values: {
          targetsHit: {
            value: { kind: 'quantity', unit: 'count', value: 3 },
            provenance: 'recorded',
            sourceRefs: [validSourceRef!],
          },
        },
      },
    ];
    expect(projectSchema.safeParse(project).success).toBe(true);
    expect(evaluateTimeline(project).status).not.toBe('invalid');

    // Adding, moving, and deleting a buff covering this hit must never alter recorded observations
    const xilonenShred = buildTimelineBuffChoices(project, kaeyaId).all.find(c =>
      c.actorId === xilonenId && c.ref.id === 'xilonen.t1.converted-samples-resistance',
    )!;
    const shredId = addTimelineBuff(project, {
      actorId: xilonenId,
      ref: xilonenShred.ref,
      startMs: 0,
      durationMs: 5000,
    });
    moveTimelineRecord(project, { recordId: shredId, nextTimeMs: 200 });
    deleteTimelineRecords(project, { recordIds: new Set([shredId]) });
    expect(Array.isArray(project.buffs)).toBe(true);

    expect(hitRec.facts).toBeUndefined();
    expect(subjectFacts(hitRec.damage!.facts, { kind: 'event' })?.targetsHit).toEqual({
      value: { kind: 'quantity', unit: 'count', value: 3 },
      provenance: 'recorded',
      sourceRefs: [validSourceRef!],
    });

    // Loading via replaceProject (installProject with autoExpand: true) must also preserve the observation intact.
    const axis = useAxisWorkspaceStore();
    axis.replaceProject(project);
    const loadedHit = axis.project.timeline.find(r => r.id === hitId)
      ?? axis.project.timeline.find(r => r.kind === 'damage' && r.actor === kaeyaId)!;
    expect(loadedHit).toBeDefined();
    const afterLoad = subjectFacts(loadedHit.damage?.facts, { kind: 'event' })?.targetsHit;
    expect(afterLoad).toEqual({
      value: { kind: 'quantity', unit: 'count', value: 3 },
      provenance: 'recorded',
      sourceRefs: [validSourceRef!],
    });
    expect(axis.result.status).not.toBe('invalid');
  });

  it('supports inspector edits on standalone reactionEvent hits without buff sync side effects', async () => {
    const project: Project = createEmptyProject(undefined, newAxisTiming());
    const xilonenId = addActorFromBuild(project, xilonenScroll, '希诺宁');
    const jeanId = addActorFromBuild(project, jeanC2Build, '琴');

    const rules = await getReactionCalculationBundle();
    const swirlId = addTransformativeReaction(project, jeanId, 'swirl', 'cryo', 2000, rules);

    const beforeEval = evaluateTimeline(project);
    const baseSwirl = beforeEval.points.find(p => p.id === swirlId)!.value!;
    expect(baseSwirl).toBeGreaterThan(0);

    const swirlRec = project.timeline.find(r => r.id === swirlId)!;
    const diag = buildTimelineDamageDiagnosis(project, beforeEval, swirlRec, beforeEval.points.find(p => p.id === swirlId));
    expect(diag.formulaTree).not.toBeNull();
    expect(diag.formulaTree!.value).toBeCloseTo(baseSwirl, 4);

    // Inspector hitFact & effectApplication edits work directly on reactionEvent
    editTimelineRecord(project, swirlId, {
      field: 'hitFact',
      subject: { kind: 'target', id: 'target' },
      key: 'xilonen.targetInSamplerRange',
      value: { kind: 'boolean', value: true },
    });
    expect(subjectFacts(swirlRec.reactionEvent?.facts, { kind: 'target', id: 'target' })?.['xilonen.targetInSamplerRange']?.value)
      .toEqual({ kind: 'boolean', value: true });

    editTimelineRecord(project, swirlId, {
      field: 'hitFact',
      subject: { kind: 'target', id: 'target' },
      key: 'xilonen.targetInSamplerRange',
      value: undefined,
    });
    expect(swirlRec.reactionEvent?.facts).toBeUndefined();

    const testAppId = JSON.stringify([xilonenId, 'builtin', 'test.explicit', null]);
    editTimelineRecord(project, swirlId, {
      field: 'effectApplication',
      instanceId: testAppId,
      active: true,
    });
    expect(swirlRec.reactionEvent?.effectApplications).toEqual([{ instanceId: testAppId, active: true }]);
    editTimelineRecord(project, swirlId, {
      field: 'effectApplication',
      instanceId: testAppId,
      active: undefined,
    });
    expect(swirlRec.reactionEvent?.effectApplications).toBeUndefined();
  });

  it('excludes non-damage combat-tempo buffs (Jean C2 speed) from default timeline-combat picker while allowing explicit all-combat profile and legacy team-lane projection', () => {
    const project: Project = createEmptyProject(undefined, newAxisTiming());
    const jeanId = addActorFromBuild(project, jeanC2Build, '琴');
    const kaeyaId = addActorFromBuild(project, kaeyaBuild, '凯亚');
    addActorFromBuild(project, xilonenScroll, '希诺宁');

    const choices = buildTimelineBuffChoices(project, kaeyaId);
    expect(choices.all.some(c => c.triggerKind === 'conditional')).toBe(true);
    expect(choices.all.every(c => !c.label.includes('·') && !c.display.summary.includes('·'))).toBe(true);
    expect(choices.all.some(c => c.actorId !== kaeyaId && c.recipientScope === 'owner')).toBe(false);
    const ownCount = choices.all.filter(c => c.actorId === kaeyaId).length;
    if (ownCount > 0) {
      expect(choices.quick.slice(0, Math.min(ownCount, choices.quick.length)).every(c => c.actorId === kaeyaId)).toBe(true);
    }

    // Default timeline-combat picker excludes non-damage speed buffs
    expect(choices.all.find(c => c.actorId === jeanId && c.ref.id === 'jean.c2.peoples-aegis-speed')).toBeUndefined();

    // Explicit all-combat profile keeps combat-tempo buffs available for future extensions
    const allCombatChoices = buildTimelineBuffChoices(project, kaeyaId, { profile: 'all-combat' });
    const jeanC2 = allCombatChoices.all.find(c =>
      c.actorId === jeanId && c.ref.id === 'jean.c2.peoples-aegis-speed',
    );
    expect(jeanC2).toBeDefined();
    expect(jeanC2!.triggerKind).toBe('event');
    expect(jeanC2!.recipientScope).toBe('team');
    expect(jeanC2!.durationMs).toBe(15000);

    // Existing/explicitly placed project.buffs entries still project cleanly on Jean's lane
    const buffId = addTimelineBuff(project, {
      actorId: jeanId,
      ref: jeanC2!.ref,
      startMs: 1000,
    });
    expect(projectSchema.safeParse(project).success).toBe(true);
    const evaluated = evaluateTimeline(project);
    expect(evaluated.status).not.toBe('invalid');
    const view = projectTimelineView(project, evaluated);
    // Team buff projects ONLY on Jean's (triggering owner) track while applying to the whole team in calculation
    expect(view.byActor.get(jeanId)!.buffs.some(b => b.recordId === buffId && b.scope === 'team')).toBe(true);
    expect(view.byActor.get(kaeyaId)!.buffs.some(b => b.recordId === buffId && b.scope === 'team')).toBe(false);
  });

  it('marks snapshot ("锁面板") on snapshotting damage clips rather than buff bars', () => {
    const project: Project = createEmptyProject(undefined, newAxisTiming());
    const bennettId = addActorFromBuild(project, bennettNoblesse, '班尼特');
    const kaeyaId = addActorFromBuild(project, kaeyaBuild, '凯亚');
    const jeanId = addActorFromBuild(project, jeanC2Build, '琴');

    const bennettQId = addSkillAction(project, bennettId, 'bennett.burst', 0);
    spawnBuffsForRecords(project, [bennettQId]);
    const jeanC2Choice = buildTimelineBuffChoices(project, kaeyaId, { profile: 'all-combat' }).all.find(c =>
      c.actorId === jeanId && c.ref.id === 'jean.c2.peoples-aegis-speed',
    )!;
    const jeanC2Id = addTimelineBuff(project, {
      actorId: jeanId,
      ref: jeanC2Choice.ref,
      startMs: 500,
    });

    const kaeyaQActionId = addSkillAction(project, kaeyaId, 'kaeya.burst', 1000);
    const kaeyaQHitId = addSkillHit(project, kaeyaId, 'kaeya.burst', 0, 2000);
    const kaeyaQHit = project.timeline.find(r => r.id === kaeyaQHitId)!;
    kaeyaQHit.damage!.capture = { recordId: kaeyaQActionId, phase: 'after' };
    const kaeyaNormalHitId = addSkillHit(project, kaeyaId, 'kaeya.normal', 0, 2500);

    const evaluated = evaluateTimeline(project);
    expect(evaluated.status).not.toBe('invalid');
    const view = projectTimelineView(project, evaluated);

    // Buff bars must never carry misleading snapshot badges (including Noblesse, Jean C2, or resonances).
    expect(view.byActor.get(kaeyaId)!.buffs).toHaveLength(0);
    const bennettNoblesseBar = view.byActor.get(bennettId)!.buffs.find(b => b.category === 'artifact' && b.scope === 'team');
    const jeanC2Bar = view.byActor.get(jeanId)!.buffs.find(b => b.recordId === jeanC2Id);
    expect(bennettNoblesseBar).toBeDefined();
    expect(jeanC2Bar).toBeDefined();

    // Snapshot belongs on the snapshotting damage clip itself, with source timestamp & label.
    const kaeyaDamages = view.byActor.get(kaeyaId)!.damages;
    const qClip = kaeyaDamages.find(d => d.id === kaeyaQHitId)!;
    const normalClip = kaeyaDamages.find(d => d.id === kaeyaNormalHitId)!;
    expect(qClip.snapshot).toBe(true);
    expect(qClip.snapshotSourceTimeMs).toBe(1000);
    expect(qClip.snapshotSourceLabel).toBeTruthy();
    expect(normalClip.snapshot).toBeUndefined();
  });

  it('converges record and buff bar selection transitions cleanly and preserves buff selection on undo/redo', () => {
    const editor = useAxisEditorStore();
    editor.selectBuffBar('actor-1::buff-buff-1', ['buff-1']);
    expect(editor.selectedBuffBarId).toBe('actor-1::buff-buff-1');
    expect(editor.selectedIds).toEqual(['buff-1']);

    editor.setSelection(['rec-action-2']);
    expect(editor.selectedBuffBarId).toBe('');
    expect(editor.selectedIds).toEqual(['rec-action-2']);

    editor.selectBuffBar('actor-1::derived-buff', []);
    expect(editor.selectedBuffBarId).toBe('actor-1::derived-buff');
    expect(editor.selectedIds).toEqual([]);
    editor.toggleSelection('rec-action-2');
    expect(editor.selectedBuffBarId).toBe('');
    expect(editor.selectedIds).toEqual(['rec-action-2']);

    // Verify axis-workspace preserves buff selectedId across undo/redo of an interval edit
    const axis = useAxisWorkspaceStore();
    const project = createEmptyProject(undefined, newAxisTiming());
    const jeanId = addActorFromBuild(project, jeanC2Build, '琴');
    const kaeyaId = addActorFromBuild(project, kaeyaBuild, '凯亚');
    axis.replaceProject(project);

    const jeanC2 = buildTimelineBuffChoices(axis.project, kaeyaId, { profile: 'all-combat' }).all.find(c =>
      c.actorId === jeanId && c.ref.id === 'jean.c2.peoples-aegis-speed',
    )!;
    let buffId = '';
    axis.command(draft => {
      buffId = addTimelineBuff(draft, { actorId: jeanId, ref: jeanC2.ref, startMs: 1000 });
    });
    axis.selectedId = buffId;

    axis.command(draft => {
      editProjectBuff(draft, { kind: 'set-range', id: buffId, endMs: 9000 });
    });
    expect(axis.project.buffs?.[0].endMs).toBe(9000);

    axis.undo();
    expect(axis.selectedId).toBe(buffId);
    expect(axis.project.buffs?.[0].endMs).toBe(16000);

    axis.redo();
    expect(axis.selectedId).toBe(buffId);
    expect(axis.project.buffs?.[0].endMs).toBe(9000);
  });

  it('evaluates manual project.buffs (VV shred, Xilonen shred, TTDS handoff) directly via engine without touching damage.facts', () => {
    const project: Project = createEmptyProject(undefined, newAxisTiming());
    const xilonenId = addActorFromBuild(project, xilonenScroll, '希诺宁');
    const kaeyaId = addActorFromBuild(project, kaeyaBuild, '凯亚');
    const barbaraId = addActorFromBuild(project, barbaraTtds, '芭芭拉');

    const insideHitId = addSkillHit(project, kaeyaId, 'kaeya.skill', 0, 2000);
    const outsideHitId = addSkillHit(project, kaeyaId, 'kaeya.skill', 0, 9000);
    const beforeEval = evaluateTimeline(project);
    const dmgBefore = beforeEval.points.find(p => p.id === insideHitId)!.value!;
    const dmgOutsideBefore = beforeEval.points.find(p => p.id === outsideHitId)!.value!;
    expect(dmgBefore).toBeGreaterThan(0);

    const choices = buildTimelineBuffChoices(project, kaeyaId);
    const xilonenShred = choices.all.find(c =>
      c.actorId === xilonenId && c.ref.id === 'xilonen.t1.converted-samples-resistance',
    )!;
    const ttdsChoice = choices.all.find(c => c.actorId === barbaraId && c.isHandoff)!;

    const shredId = addTimelineBuff(project, {
      actorId: xilonenId,
      ref: xilonenShred.ref,
      startMs: 1000,
      durationMs: 5000,
    });
    const afterShred = evaluateTimeline(project);
    const dmgAfterShred = afterShred.points.find(p => p.id === insideHitId)!.value!;
    expect(dmgAfterShred).toBeGreaterThan(dmgBefore);
    expect(afterShred.points.find(p => p.id === outsideHitId)!.value!).toBeCloseTo(dmgOutsideBefore, 4);

    const ttdsId = addTimelineBuff(project, {
      actorId: barbaraId,
      ref: ttdsChoice.ref,
      startMs: 1000,
      durationMs: 5000,
      recipientId: kaeyaId,
    });
    const dmgAfterTtds = evaluateTimeline(project).points.find(p => p.id === insideHitId)!.value!;
    expect(dmgAfterTtds).toBeGreaterThan(dmgAfterShred);

    // Reassigning TTDS recipient removes TTDS bonus from Kaeya
    editProjectBuff(project, { kind: 'set-recipient', id: ttdsId, recipientId: xilonenId });
    expect(evaluateTimeline(project).points.find(p => p.id === insideHitId)!.value!).toBeCloseTo(dmgAfterShred, 4);

    // Disabling Xilonen shred reverts to baseline
    editProjectBuff(project, { kind: 'toggle-revision', instanceIds: [], disabled: true, recordId: shredId });
    expect(evaluateTimeline(project).points.find(p => p.id === insideHitId)!.value!).toBeCloseTo(dmgBefore, 4);

    // Damage records never had any facts or effectApplications written
    for (const rec of project.timeline) {
      if (rec.kind === 'damage') {
        expect(rec.facts).toBeUndefined();
        expect(rec.damage?.facts).toBeUndefined();
        expect(rec.damage?.effectApplications).toBeUndefined();
      }
    }
  });
});

describe('NLE parent-child buff grouping lifecycle', () => {
  it('auto-spawns grouped buffs on action creation (Bennett Q & TTDS switch) and preserves spacing when moving parent or child', async () => {
    const project: Project = createEmptyProject(undefined, { ...newAxisTiming(), autoExpand: true });
    const bennettId = addActorFromBuild(project, bennettNoblesse, '班尼特');
    const barbaraId = addActorFromBuild(project, barbaraTtds, '芭芭拉');
    const kaeyaId = addActorFromBuild(project, kaeyaBuild, '凯亚');
    await hydrateProjectActionStates(project);

    const axis = useAxisWorkspaceStore();
    const editor = useAxisEditorStore();
    axis.replaceProject(project);

    // 1. Record Bennett Q via axis.command -> auto-spawns Noblesse 4pc linked to Bennett Q
    let bennettQId = '';
    axis.command(draft => {
      bennettQId = addSkillAction(draft, bennettId, 'bennett.burst', 1000);
    });
    const spawnedNoblesse = axis.project.buffs!.find(b => b.parentId === bennettQId && b.actorId === bennettId);
    expect(spawnedNoblesse).toBeDefined();
    expect(spawnedNoblesse!.startMs).toBe(1000);
    expect(spawnedNoblesse!.endMs).toBe(13000);

    // Field switch does NOT scan teammates to auto-spawn TTDS (added explicitly by user instead).
    let switchId = '';
    axis.command(draft => {
      addFieldChange(draft, barbaraId, 2000, { mode: { crit: null, reaction: null } });
      switchId = addFieldChange(draft, kaeyaId, 2500, { mode: { crit: null, reaction: null } });
    });
    const spawnedTtds = axis.project.buffs!.find(b => b.actorId === barbaraId && b.parentId === switchId);
    expect(spawnedTtds).toBeUndefined();

    // 2. Adjust spacing of child buff & derived hit, then move parent Bennett Q -> both keep adjusted spacing!
    const bennettDerivedHit = axis.project.timeline.find(r => r.derivedFrom?.actionRecordId === bennettQId && r.kind === 'damage')!;
    expect(bennettDerivedHit).toBeDefined();
    const origHitTime = bennettDerivedHit.timeMs;

    axis.command(draft => {
      // Shift child buff +400ms later (spacing +400ms from Q)
      expect(moveTimelineRecord(draft, { recordId: spawnedNoblesse!.id, nextTimeMs: 1400 })).toBe(true);
      // Shift derived hit +300ms later (sets timeOverrideMs)
      expect(moveTimelineRecord(draft, { recordId: bennettDerivedHit.id, nextTimeMs: origHitTime + 300 })).toBe(true);
    });
    const shiftedNoblesse = axis.project.buffs!.find(b => b.id === spawnedNoblesse!.id)!;
    const shiftedHit = axis.project.timeline.find(r => r.id === bennettDerivedHit.id)!;
    expect(shiftedNoblesse.parentId).toBe(bennettQId);
    expect(shiftedNoblesse.startMs).toBe(1400);
    expect(shiftedNoblesse.endMs).toBe(13400);
    expect(shiftedHit.timeOverrideMs).toBe(origHitTime + 300);

    // Attach a distinct buff to the derived hit to verify moving derived hit alone cascades its child buff
    let hitChildBuffId = '';
    axis.command(draft => {
      const anyBuff = buildTimelineBuffChoices(draft, bennettId).all.find(c =>
        c.actorId === bennettId && c.ref.id !== spawnedNoblesse!.buff.id,
      )!;
      hitChildBuffId = addTimelineBuff(draft, {
        actorId: bennettId,
        ref: anyBuff.ref,
        startMs: shiftedHit.timeMs,
        durationMs: 3000,
        parentId: bennettDerivedHit.id,
      });
    });

    // Move derived hit alone by +200ms -> its child buff moves by +200ms too
    axis.command(draft => {
      expect(moveTimelineRecord(draft, { recordId: bennettDerivedHit.id, nextTimeMs: origHitTime + 500 })).toBe(true);
    });
    expect(axis.project.buffs!.find(b => b.id === hitChildBuffId)!.startMs).toBe(origHitTime + 500);

    // Move parent Bennett Q from 1000ms -> 2000ms (+1000ms)
    // -> child buff moves 1400 -> 2400 (keeps +400ms spacing!)
    // -> derived hit moves origHitTime+500 -> origHitTime+1500 AND updates timeOverrideMs (keeps custom spacing even across autoExpand!)
    // -> derived hit's child buff ALSO moves by +1000ms!
    const impact = planMoveOrShiftImpact(axis.project, new Map([[bennettQId, 2000]]), editor.lockedLayers);
    expect(impact.movedIds.has(bennettQId)).toBe(true);
    expect(impact.movedIds.has(spawnedNoblesse!.id)).toBe(true);
    expect(impact.movedIds.has(bennettDerivedHit.id)).toBe(true);
    expect(impact.movedIds.has(hitChildBuffId)).toBe(true);

    axis.command(draft => {
      expect(moveTimelineRecord(draft, { recordId: bennettQId, nextTimeMs: 2000 })).toBe(true);
    });
    expect(axis.project.timeline.find(r => r.id === bennettQId)!.timeMs).toBe(2000);
    expect(axis.project.buffs!.find(b => b.id === spawnedNoblesse!.id)!.startMs).toBe(2400);
    expect(axis.project.buffs!.find(b => b.id === spawnedNoblesse!.id)!.endMs).toBe(14400);
    expect(axis.project.timeline.find(r => r.id === bennettDerivedHit.id)!.timeMs).toBe(origHitTime + 1500);
    expect(axis.project.timeline.find(r => r.id === bennettDerivedHit.id)!.timeOverrideMs).toBe(origHitTime + 1500);
    expect(axis.project.buffs!.find(b => b.id === hitChildBuffId)!.startMs).toBe(origHitTime + 1500);

    // Shifting a multi-selection containing BOTH parent Q and child buff must NOT double-shift the child buff
    axis.command(draft => {
      expect(shiftSelectionRecords(draft, new Set([bennettQId, spawnedNoblesse!.id, bennettDerivedHit.id]), 500)).toBe(true);
    });
    expect(axis.project.timeline.find(r => r.id === bennettQId)!.timeMs).toBe(2500);
    expect(axis.project.buffs!.find(b => b.id === spawnedNoblesse!.id)!.startMs).toBe(2900);
    expect(axis.project.timeline.find(r => r.id === bennettDerivedHit.id)!.timeMs).toBe(origHitTime + 2000);
    expect(axis.project.buffs!.find(b => b.id === hitChildBuffId)!.startMs).toBe(origHitTime + 2000);
  });

  it('supports individual child deletion without resurrection, parent cascade deletion, and ungrouping', async () => {
    const project: Project = createEmptyProject(undefined, { ...newAxisTiming(), autoExpand: true });
    const bennettId = addActorFromBuild(project, bennettNoblesse, '班尼特');
    const kaeyaId = addActorFromBuild(project, kaeyaBuild, '凯亚');
    await hydrateProjectActionStates(project);

    const axis = useAxisWorkspaceStore();
    const editor = useAxisEditorStore();
    axis.replaceProject(project);

    // Record Bennett Q (spawns Noblesse 4pc) + Kaeya E hit at 1500ms
    let bennettQId = '';
    let kaeyaHitId = '';
    axis.command(draft => {
      bennettQId = addSkillAction(draft, bennettId, 'bennett.burst', 0);
      kaeyaHitId = addSkillHit(draft, kaeyaId, 'kaeya.skill', 0, 1500, { crit: 'expected', reaction: 'none' });
    });

    const bennettQBuffs = axis.project.buffs!.filter(b => b.parentId === bennettQId);
    const noblesse = bennettQBuffs.find(b => b.buff.id.includes('noblesseoblige'))!;
    expect(noblesse).toBeDefined();
    const dmgWithNoblesse = axis.result.points.find(p => p.id === kaeyaHitId)!.value!;
    expect(dmgWithNoblesse).toBeGreaterThan(0);

    // Inspector shows parentRecordId & parentRecordLabel before ungroup (on owner Bennett's lane)
    const viewBefore = projectTimelineView(axis.project, axis.result);
    const barBefore = viewBefore.byActor.get(bennettId)!.buffs.find(b => b.recordId === noblesse.id)!;
    expect(barBefore.meta.parentId).toBe(bennettQId);
    const infoBefore = buildTimelineBuffInspection(axis.project, axis.result, barBefore);
    expect(infoBefore.bar.meta.parentId).toBe(bennettQId);
    expect(infoBefore.parentRecordLabel).toBeTruthy();

    // 1. Delete ONLY the Noblesse child buff -> parent Bennett Q survives, damage drops, and Noblesse never resurrects!
    axis.command(draft => {
      expect(deleteTimelineRecords(draft, { recordIds: new Set([noblesse.id]) })).toBe(1);
    });
    expect(axis.project.timeline.some(r => r.id === bennettQId)).toBe(true);
    expect(axis.project.buffs!.some(b => b.id === noblesse.id)).toBe(false);
    const dmgWithoutNoblesse = axis.result.points.find(p => p.id === kaeyaHitId)!.value!;
    expect(dmgWithoutNoblesse).toBeLessThan(dmgWithNoblesse);

    // Deleting all remaining child buffs keeps project.buffs as [] (never undefined)
    const remainingIds = axis.project.buffs!.map(b => b.id);
    if (remainingIds.length > 0) {
      axis.command(draft => {
        deleteTimelineRecords(draft, { recordIds: new Set(remainingIds) });
      });
    }
    expect(axis.project.buffs).toEqual([]);
    const dmgWithoutAnyBuff = axis.result.points.find(p => p.id === kaeyaHitId)!.value!;

    // Subsequent edits or moving parent Q must NOT resurrect any deleted child buffs
    axis.command(draft => {
      moveTimelineRecord(draft, { recordId: bennettQId, nextTimeMs: 200 });
    });
    expect(axis.project.buffs).toEqual([]);
    expect(axis.result.points.find(p => p.id === kaeyaHitId)!.value!).toBeCloseTo(dmgWithoutAnyBuff, 4);

    // 2. Record a second Bennett Q -> test cascade delete of parent action (removes derived hits + all child buffs)
    let bennettQ2Id = '';
    axis.command(draft => {
      bennettQ2Id = addSkillAction(draft, bennettId, 'bennett.burst', 5000);
    });
    const q2Buffs = axis.project.buffs!.filter(b => b.parentId === bennettQ2Id);
    expect(q2Buffs.length).toBeGreaterThan(0);
    const q2Derived = axis.project.timeline.filter(r => r.derivedFrom?.actionRecordId === bennettQ2Id);
    expect(q2Derived.length).toBeGreaterThan(0);

    const delImpact = planDeleteRecordsImpact(axis.project, new Set([bennettQ2Id]), editor.lockedLayers);
    expect(delImpact.deletedIds.has(bennettQ2Id)).toBe(true);
    for (const b of q2Buffs) expect(delImpact.deletedIds.has(b.id)).toBe(true);
    for (const child of q2Derived) expect(delImpact.deletedIds.has(child.id)).toBe(true);

    axis.command(draft => {
      deleteTimelineRecords(draft, { recordIds: new Set([bennettQ2Id]) });
    });
    expect(axis.project.timeline.some(r => r.id === bennettQ2Id)).toBe(false);
    expect(axis.project.timeline.some(r => r.derivedFrom?.actionRecordId === bennettQ2Id)).toBe(false);
    expect(axis.project.buffs).toEqual([]);

    // 3. Record a third Bennett Q -> ungroup its Noblesse child buff -> moving or deleting parent no longer affects it!
    let bennettQ3Id = '';
    axis.command(draft => {
      bennettQ3Id = addSkillAction(draft, bennettId, 'bennett.burst', 8000);
    });
    const noblesse3 = axis.project.buffs!.find(b => b.parentId === bennettQ3Id && b.buff.id.includes('noblesseoblige'))!;
    expect(noblesse3).toBeDefined();

    axis.command(draft => {
      editProjectBuff(draft, { kind: 'ungroup', id: noblesse3.id });
    });
    const ungrouped = axis.project.buffs!.find(b => b.id === noblesse3.id)!;
    expect(ungrouped.parentId).toBeUndefined();
    expect(ungroupTimelineBuff(axis.project, noblesse3.id)).toBe(false);

    // Inspector no longer shows parentRecordId after ungroup (on owner Bennett's lane)
    const viewUngrouped = projectTimelineView(axis.project, axis.result);
    const barUngrouped = viewUngrouped.byActor.get(bennettId)!.buffs.find(b => b.recordId === noblesse3.id)!;
    expect(barUngrouped.meta.parentId).toBeUndefined();
    expect(buildTimelineBuffInspection(axis.project, axis.result, barUngrouped).bar.meta.parentId).toBeUndefined();

    // Moving and deleting former parent Q3 does NOT move or delete the ungrouped buff
    axis.command(draft => {
      moveTimelineRecord(draft, { recordId: bennettQ3Id, nextTimeMs: 9000 });
    });
    expect(axis.project.buffs!.find(b => b.id === noblesse3.id)!.startMs).toBe(8000);

    axis.command(draft => {
      deleteTimelineRecords(draft, { recordIds: new Set([bennettQ3Id]) });
    });
    expect(axis.project.buffs!.some(b => b.id === noblesse3.id)).toBe(true);

    // Zero writes to damage.facts and effectApplications
    const kaeyaRec = axis.project.timeline.find(r => r.id === kaeyaHitId)!;
    expect(kaeyaRec.damage?.facts).toBeUndefined();
    expect(kaeyaRec.damage?.effectApplications).toBeUndefined();
  });

  it('copies and pastes grouped buffs with remapped parentId, detaches solo-copied child buffs, and skips duplicate spawning on paste/clone', async () => {
    const project: Project = createEmptyProject(undefined, { ...newAxisTiming(), autoExpand: true });
    const bennettId = addActorFromBuild(project, bennettNoblesse, '班尼特');
    const kaeyaId = addActorFromBuild(project, kaeyaBuild, '凯亚');
    await hydrateProjectActionStates(project);

    const axis = useAxisWorkspaceStore();
    const editor = useAxisEditorStore();
    axis.replaceProject(project);

    const makeCtx = () => ({
      project: axis.project,
      selectedIds: editor.selectedIds.length ? editor.selectedIds : axis.selectedId ? [axis.selectedId] : [],
      lockedLayers: editor.lockedLayers,
      customDurations: editor.customDurations,
      timing: axis.project.timing,
      command: (edit: (draft: Project) => void, options?: { skipBuffSpawn?: boolean }) =>
        axis.command(edit, { alreadyExpanded: true, ...options }),
      applySelection: (ids: string[], activeId?: string) => { editor.setSelection(ids); axis.selectedId = activeId ?? ids[0] ?? ''; },
    });

    // Quick-add Bennett Q at 1000ms -> spawns Noblesse 4pc child buff
    const qa = runQuickAddAction(makeCtx(), {
      actorId: bennettId,
      kind: 'burst',
      timeMs: 1000,
      comboStep: 1,
      timing: axis.project.timing,
      explicitAnchor: true,
    });
    expect(qa.status).toBe('applied');
    const q1Id = qa.result!.recordId;
    const q1Buffs = axis.project.buffs!.filter(b => b.parentId === q1Id);
    expect(q1Buffs.length).toBeGreaterThanOrEqual(1);
    const buff1 = q1Buffs.find(b => b.buff.id.includes('noblesseoblige')) ?? q1Buffs[0];
    const buff1Count = q1Buffs.length;

    // Shift child buff +300ms so group has custom spacing
    axis.command(draft => {
      moveTimelineRecord(draft, { recordId: buff1.id, nextTimeMs: 1300 });
    });

    // 1. Copy parent Q1 -> auto-carries its derived hits and child buffs; paste at 15000ms via runPasteClipboard (skipSpawn: true)
    const groupClip = copyTimelineRecords(axis.project, new Set([q1Id]))!;
    expect(groupClip.records.some(r => r.id === q1Id)).toBe(true);
    expect(groupClip.records.filter(r => r.derivedFrom?.actionRecordId === q1Id).length).toBeGreaterThanOrEqual(1);
    expect(groupClip.buffs).toHaveLength(buff1Count);
    expect(groupClip.buffs!.every(b => b.parentId === q1Id)).toBe(true);

    const pasteOutcome = runPasteClipboard(makeCtx(), groupClip, 15000);
    expect(pasteOutcome.status).toBe('applied');

    // Must have exactly 2 * buff1Count buffs total (NO duplicate spawn!)
    expect(axis.project.buffs).toHaveLength(buff1Count * 2);
    const q2Id = pasteOutcome.pastedIds.find(id => axis.project.timeline.some(r => r.id === id && r.kind === 'action'))!;
    const q2Buffs = axis.project.buffs!.filter(b => b.parentId === q2Id);
    expect(q2Buffs).toHaveLength(buff1Count);
    const buff2 = q2Buffs.find(b => b.buff.id === buff1.buff.id)!;
    expect(buff2.parentId).toBe(q2Id);
    expect(buff2.startMs).toBe(15300); // preserved +300ms custom spacing!
    expect(buff2.endMs).toBe(27300);

    // Moving the pasted parent q2 moves buff2 with it!
    axis.command(draft => {
      moveTimelineRecord(draft, { recordId: q2Id, nextTimeMs: 16000 });
    });
    expect(axis.project.buffs!.find(b => b.id === buff2.id)!.startMs).toBe(16300);

    // 2. Clone selection of q1 -> skipBuffSpawn prevents duplicates and links cloned buffs to cloned q3
    editor.setSelection([q1Id]);
    const cloneOutcome = runBatchCloneSelection(makeCtx());
    expect(cloneOutcome.status).toBe('applied');
    expect(axis.project.buffs).toHaveLength(buff1Count * 3);
    const clonedBuffs = axis.project.buffs!.filter(b => b.parentId !== q1Id && b.parentId !== q2Id);
    expect(clonedBuffs).toHaveLength(buff1Count);
    expect(clonedBuffs.every(b => Boolean(b.parentId))).toBe(true);

    // 3. Copy ONLY a child buff (without parent) -> pasted buff has parentId stripped (independent!)
    const soloBuffClip = copyTimelineRecords(axis.project, new Set([buff1.id]))!;
    expect(soloBuffClip.records).toHaveLength(0);
    expect(soloBuffClip.buffs).toHaveLength(1);
    const soloPasted = runPasteClipboard(makeCtx(), soloBuffClip, 30000);
    expect(soloPasted.status).toBe('applied');
    const detachedBuff = axis.project.buffs!.find(b => b.id === soloPasted.pastedIds[0])!;
    expect(detachedBuff.parentId).toBeUndefined();
    expect(detachedBuff.startMs).toBe(30000);

    // 4. Verify cloneTimelineSelection standalone helper also preserves group without leaving dangling refs
    const directClone = cloneTimelineSelection(axis.project, new Set([q1Id]));
    expect(directClone.length).toBeGreaterThanOrEqual(2);
    expect(projectSchema.safeParse(axis.project).success).toBe(true);

    // 5. Removing Bennett cleans up all Bennett buffs and parent-linked buffs while keeping project.buffs as []
    axis.command(draft => {
      removeProjectActor(draft, bennettId);
    });
    expect(axis.project.buffs).toEqual([]);
    expect(axis.project.candidate.actors.map(a => a.id)).toEqual([kaeyaId]);
    expect(projectSchema.safeParse(axis.project).success).toBe(true);
  });
});

describe('Inspector structural blockers and action group editing', () => {
  it('hides blocking/missing items on numeric hits, supports capture binding, and reports structural blockers on hard failures', () => {
    const project: Project = createEmptyProject(undefined, newAxisTiming());
    delete project.enemy;
    const beidouId = addActorFromBuild(project, beidouBuild, '北斗');
    const kaeyaId = addActorFromBuild(project, kaeyaBuild, '凯亚');

    const beidouSkill = beidouBuild.character.talents.find(t => t.category === 'skill')!;
    const beidouHitId = addSelectedHit(
      project,
      beidouId,
      { definition: { namespace: beidouBuild.character.namespace, id: beidouBuild.character.id, group: 'characters' }, hitId: beidouSkill.hits[0].id },
      1000,
      { crit: null, reaction: null },
    );
    const kaeyaBurstHitId = addSkillHit(project, kaeyaId, 'kaeya.burst', 0, 2000, { crit: 'expected', reaction: 'none' });

    const evaluated = evaluateTimeline(project);
    const beidouPoint = evaluated.points.find(p => p.id === beidouHitId)!;
    const beidouRecord = project.timeline.find(r => r.id === beidouHitId)!;
    expect(beidouPoint.value).toBeGreaterThan(0);

    const diag = buildTimelineDamageDiagnosis(project, evaluated, beidouRecord, beidouPoint);
    // Normal evaluated hit must never report structural blocking errors
    expect(diag.blockingErrors).toEqual([]);
    expect(diag.talentInputs.some(input => input.id === 'counterCharge')).toBe(true);

    // Snapshotting hit (Kaeya Q) surfaces captureSpec and supports creating & binding capture
    const kaeyaPoint = evaluated.points.find(p => p.id === kaeyaBurstHitId)!;
    const kaeyaRecord = project.timeline.find(r => r.id === kaeyaBurstHitId)!;
    expect(kaeyaPoint.value).toBeGreaterThan(0);
    const kaeyaDiag = buildTimelineDamageDiagnosis(project, evaluated, kaeyaRecord, kaeyaPoint);
    expect(kaeyaDiag.blockingErrors).toEqual([]);
    expect(kaeyaDiag.controls.captureSpec?.recordId).toBeUndefined();
    editTimelineRecord(project, kaeyaBurstHitId, { field: 'createAndBindCapture' });
    const afterCaptureEval = evaluateTimeline(project);
    const kaeyaDiagAfter = buildTimelineDamageDiagnosis(
      project,
      afterCaptureEval,
      project.timeline.find(r => r.id === kaeyaBurstHitId)!,
      afterCaptureEval.points.find(p => p.id === kaeyaBurstHitId),
    );
    expect(kaeyaDiagAfter.controls.captureSpec?.recordId).toBeTruthy();

    // Hard structural failure 1: missing actor build
    const missingBuildProject: Project = createEmptyProject(undefined, newAxisTiming());
    const missingActorId = addActorFromBuild(missingBuildProject, kaeyaBuild, '凯亚');
    const missingHitId = addSkillHit(missingBuildProject, missingActorId, 'kaeya.skill', 0, 1000);
    delete missingBuildProject.candidate.actors[0].build;
    const missingBuildEval = evaluateTimeline(missingBuildProject);
    const missingBuildPoint = missingBuildEval.points.find(p => p.id === missingHitId);
    expect(missingBuildPoint?.value ?? null).toBeNull();
    const missingBuildDiag = buildTimelineDamageDiagnosis(
      missingBuildProject,
      missingBuildEval,
      missingBuildProject.timeline.find(r => r.id === missingHitId)!,
      missingBuildPoint,
    );
    expect(missingBuildDiag.blockingErrors.some(msg => msg.includes('配装'))).toBe(true);

    // Hard structural failure 2: hit missing damage formula
    const noFormulaBuild: Build = structuredClone(kaeyaBuild);
    const skillTalent = noFormulaBuild.character.talents.find(t => t.id === 'kaeya.skill')!;
    skillTalent.hits[0].damage = {};
    const noFormulaProject: Project = createEmptyProject(undefined, newAxisTiming());
    const nfActorId = addActorFromBuild(noFormulaProject, noFormulaBuild, '凯亚');
    const nfHitId = addSkillHit(noFormulaProject, nfActorId, 'kaeya.skill', 0, 1000);
    const nfEval = evaluateTimeline(noFormulaProject);
    const nfPoint = nfEval.points.find(p => p.id === nfHitId);
    expect(nfPoint?.value ?? null).toBeNull();
    const nfDiag = buildTimelineDamageDiagnosis(
      noFormulaProject,
      nfEval,
      noFormulaProject.timeline.find(r => r.id === nfHitId)!,
      nfPoint,
    );
    expect(nfDiag.blockingErrors.some(msg => msg.includes('公式'))).toBe(true);
  });

  it('builds action group inspection with derived hits, derived particles, child buffs, and candidate hits', async () => {
    const project: Project = createEmptyProject(undefined, { ...newAxisTiming(), autoExpand: true });
    const bennettId = addActorFromBuild(project, bennettNoblesse, '班尼特');
    addActorFromBuild(project, kaeyaBuild, '凯亚');
    await hydrateProjectActionStates(project);

    const axis = useAxisWorkspaceStore();
    axis.replaceProject(project);

    let bennettEId = '';
    let bennettQId = '';
    axis.command(draft => {
      bennettEId = addSkillAction(draft, bennettId, 'bennett.skill', 500);
      bennettQId = addSkillAction(draft, bennettId, 'bennett.burst', 2000);
    });

    const bennettEAction = axis.project.timeline.find(r => r.id === bennettEId)!;
    const bennettQAction = axis.project.timeline.find(r => r.id === bennettQId)!;

    const eGroup = buildActionGroupInspection(axis.project, bennettEAction, axis.result);
    expect(eGroup.actionId).toBe(bennettEId);
    expect(eGroup.derivedHits.length).toBeGreaterThanOrEqual(1);
    expect(eGroup.derivedHits[0].damageValue).toBeGreaterThan(0);
    expect(eGroup.derivedHits[0].offsetMs).toBeGreaterThanOrEqual(0);
    expect(eGroup.derivedParticles.length).toBeGreaterThanOrEqual(1);
    expect(eGroup.derivedParticles.every(p => !p.label.includes('·'))).toBe(true);
    expect(eGroup.candidateHits.length).toBeGreaterThanOrEqual(2);
    expect(eGroup.candidateHits.some(cand => cand.isDefaultPrimary)).toBe(true);

    const qGroup = buildActionGroupInspection(axis.project, bennettQAction, axis.result);
    expect(qGroup.derivedHits.length).toBeGreaterThanOrEqual(1);
    expect(qGroup.childBuffs.length).toBeGreaterThanOrEqual(1);
    expect(qGroup.childBuffs.every(b => !b.label.includes('·'))).toBe(true);
    expect(qGroup.candidateHits.length).toBeGreaterThanOrEqual(1);
  });

  it('supports replaceActionDerivedHit, appendActionDerivedHit, and ungroupTimelineRecord without shell definitions or re-expanding other actions', async () => {
    const project: Project = createEmptyProject(undefined, { ...newAxisTiming(), autoExpand: true });
    const bennettId = addActorFromBuild(project, bennettNoblesse, '班尼特');
    const kaeyaId = addActorFromBuild(project, kaeyaBuild, '凯亚');
    await hydrateProjectActionStates(project);

    const axis = useAxisWorkspaceStore();
    axis.replaceProject(project);

    let bennettEId = '';
    let kaeyaEId = '';
    axis.command(draft => {
      bennettEId = addSkillAction(draft, bennettId, 'bennett.skill', 1000);
      kaeyaEId = addSkillAction(draft, kaeyaId, 'kaeya.skill', 3000);
    });

    const kaeyaDerivedBefore = axis.project.timeline
      .filter(r => r.derivedFrom?.actionRecordId === kaeyaEId)
      .map(r => ({ id: r.id, timeMs: r.timeMs, hitId: r.damage?.hit.hitId }));
    expect(kaeyaDerivedBefore.length).toBeGreaterThanOrEqual(1);

    const eAction = axis.project.timeline.find(r => r.id === bennettEId)!;
    const initialGroup = buildActionGroupInspection(axis.project, eAction, axis.result);
    const origChild = initialGroup.derivedHits[0]!;
    const altCandidate = initialGroup.candidateHits.find(cand => cand.hitId !== origChild.hitId)!;
    expect(altCandidate).toBeDefined();

    // 1. Replace derived hit in place via editTimelineRecord
    axis.command(draft => {
      editTimelineRecord(draft, bennettEId, {
        field: 'replace-derived-hit',
        hitRecordId: origChild.id,
        hitId: altCandidate.hitId,
      });
    });
    const replacedRecord = axis.project.timeline.find(r => r.id === origChild.id)!;
    expect(replacedRecord.damage?.hit.hitId).toBe(altCandidate.hitId);
    expect(replacedRecord.derivedFrom?.actionRecordId).toBe(bennettEId);
    expect(replacedRecord.definition).toBeUndefined();

    // Direct helper replaceActionDerivedHit back to original hitId
    axis.command(draft => {
      replaceActionDerivedHit(draft, bennettEId, origChild.id, origChild.hitId);
    });
    expect(axis.project.timeline.find(r => r.id === origChild.id)!.damage?.hit.hitId).toBe(origChild.hitId);

    // 2. Append a new derived hit -> native mode keeps definitions: [] and record.definition: undefined
    let appendedHitId = '';
    axis.command(draft => {
      appendedHitId = appendActionDerivedHit(draft, bennettEId, altCandidate.hitId, 450);
    });
    const appendedRecord = axis.project.timeline.find(r => r.id === appendedHitId)!;
    expect(appendedRecord).toBeDefined();
    expect(appendedRecord.derivedFrom?.actionRecordId).toBe(bennettEId);
    expect(appendedRecord.provenance).toBe('derived');
    expect(appendedRecord.timeMs).toBe(1450);
    expect(appendedRecord.damage?.hit.hitId).toBe(altCandidate.hitId);
    expect(appendedRecord.definition).toBeUndefined();
    expect(axis.result.points.find(p => p.id === appendedHitId)?.value).toBeGreaterThan(0);

    // Other action's derived hits were never re-expanded or mutated
    const kaeyaDerivedAfter = axis.project.timeline
      .filter(r => r.derivedFrom?.actionRecordId === kaeyaEId)
      .map(r => ({ id: r.id, timeMs: r.timeMs, hitId: r.damage?.hit.hitId }));
    expect(kaeyaDerivedAfter).toEqual(kaeyaDerivedBefore);

    // 3. Ungroup derived hit -> detaches from parent action so moving/deleting parent does not affect it
    axis.command(draft => {
      expect(ungroupTimelineRecord(draft, appendedHitId)).toBe(true);
      expect(ungroupTimelineRecord(draft, appendedHitId)).toBe(false);
    });
    const ungroupedHit = axis.project.timeline.find(r => r.id === appendedHitId)!;
    expect(ungroupedHit.derivedFrom).toBeUndefined();
    expect(ungroupedHit.provenance).toBeUndefined();
    expect(ungroupedHit.timeOverrideMs).toBeUndefined();

    const groupAfterUngroup = buildActionGroupInspection(
      axis.project,
      axis.project.timeline.find(r => r.id === bennettEId)!,
      axis.result,
    );
    expect(groupAfterUngroup.derivedHits.some(hit => hit.id === appendedHitId)).toBe(false);

    // Moving and deleting Bennett E leaves the ungrouped hit intact at 1450ms
    axis.command(draft => {
      moveTimelineRecord(draft, { recordId: bennettEId, nextTimeMs: 1800 });
    });
    expect(axis.project.timeline.find(r => r.id === appendedHitId)!.timeMs).toBe(1450);

    axis.command(draft => {
      deleteTimelineRecords(draft, { recordIds: new Set([bennettEId]) });
    });
    expect(axis.project.timeline.some(r => r.id === bennettEId)).toBe(false);
    expect(axis.project.timeline.some(r => r.id === appendedHitId)).toBe(true);
    expect(projectSchema.safeParse(axis.project).success).toBe(true);
  });

  it('truncates previous overlapping same-buff on refresh onto the same row, allows free range editing, and enforces buffs layer lock', () => {
    const project: Project = createEmptyProject(undefined, newAxisTiming());
    const bennettId = addActorFromBuild(project, bennettNoblesse, '班尼特');
    const kaeyaId = addActorFromBuild(project, kaeyaBuild, '凯亚');
    const hitId = addSkillHit(project, kaeyaId, 'kaeya.skill', 0, 22000, { crit: 'expected', reaction: 'none' });
    const baselineDmg = evaluateTimeline(project).points.find(p => p.id === hitId)!.value!;

    const noblesseChoice = buildTimelineBuffChoices(project, bennettId).all.find(c =>
      c.actorId === bennettId && c.ref.id.includes('noblesseoblige'),
    )!;
    expect(noblesseChoice).toBeDefined();

    // 1. Insert first Noblesse [0, 12000], then refresh same buff at 5000ms [5000, 17000]
    const firstId = addTimelineBuff(project, {
      actorId: bennettId,
      ref: noblesseChoice.ref,
      startMs: 0,
      durationMs: 12000,
    });
    const secondId = addTimelineBuff(project, {
      actorId: bennettId,
      ref: noblesseChoice.ref,
      startMs: 5000,
      durationMs: 12000,
    });

    const firstBuff = project.buffs!.find(b => b.id === firstId)!;
    const secondBuff = project.buffs!.find(b => b.id === secondId)!;
    expect(firstBuff.startMs).toBe(0);
    expect(firstBuff.endMs).toBe(5000);
    expect(secondBuff.startMs).toBe(5000);
    expect(secondBuff.endMs).toBe(17000);

    // Projected bars for refreshed same buff pack on the exact same row (row === 0, buffRowCount === 1)
    const view = projectTimelineView(project, evaluateTimeline(project));
    const bennettLane = view.byActor.get(bennettId)!;
    const noblesseBars = bennettLane.buffs.filter(b => b.recordId === firstId || b.recordId === secondId);
    expect(noblesseBars).toHaveLength(2);
    expect(noblesseBars.every(b => b.row === 0)).toBe(true);
    expect(bennettLane.buffRowCount).toBe(1);
    expect(view.byActor.get(kaeyaId)!.buffs).toHaveLength(0);

    // 2. Freely extend second buff's endMs beyond its default 12000ms maxDurationMs to cover Kaeya's hit at 22000ms
    editProjectBuff(project, { kind: 'set-range', id: secondId, endMs: 25000 });
    expect(project.buffs!.find(b => b.id === secondId)!.endMs).toBe(25000);
    const extendedDmg = evaluateTimeline(project).points.find(p => p.id === hitId)!.value!;
    expect(extendedDmg).toBeGreaterThan(baselineDmg);

    // 3. Locking the buffs layer blocks move, delete, and direct diff assertion without mutating project
    const buffsLocked = { action: false, damage: false, buffs: true, energy: false, state: false };
    let commandCalls = 0;
    const ctx = {
      project,
      selectedIds: [secondId],
      lockedLayers: buffsLocked,
      command: (edit: (draft: Project) => void) => {
        commandCalls++;
        edit(project);
      },
      applySelection: () => {},
    };

    const moveRes = runMoveRecord(ctx, secondId, 7000);
    expect(moveRes).toMatchObject({ status: 'locked', blockedLayers: ['buffs'] });
    const delRes = runBatchDeleteSelection(ctx);
    expect(delRes).toMatchObject({ status: 'locked', blockedLayers: ['buffs'] });
    expect(commandCalls).toBe(0);
    expect(project.buffs!.find(b => b.id === secondId)!.startMs).toBe(5000);

    const cloned = structuredClone(project);
    cloned.buffs!.find(b => b.id === secondId)!.endMs = 26000;
    expect(() => assertTimelineLayersUnlocked(project, cloned, buffsLocked)).toThrow('增益层');
  });

  it('splits on-field buffs across recipients, projects global resonances and permanent buffs on toggle, and partitions enemySegments', async () => {
    const [kaeyaRaw, bennett, xiangling, rosaria, goldenTroupe] = await Promise.all([
      loadTestBuild('kaeya', 'favoniussword'),
      loadTestBuild('bennett', 'favoniussword', { constellation: 1 }),
      loadTestBuild('xiangling', 'favoniuslance'),
      loadTestBuild('rosaria', 'favoniuslance'),
      getArtifactSet('goldentroupe'),
    ]);
    const kaeya: Build = {
      ...kaeyaRaw,
      sets: [goldenTroupe!],
      artifacts: (['flower', 'plume'] as const).map(slot => ({
        id: `kaeya-gt-${slot}`,
        setId: goldenTroupe!.id,
        slot,
        rarity: 5 as const,
        level: 20,
        mainStat: slot === 'flower' ? 'hp' as const : 'attack' as const,
        substats: [{ stat: 'critRate' as const, value: 0.066 }],
        inventory: null,
        sourceRefs: [],
      })),
    };

    // 2 Pyro (Bennett + Xiangling) + 2 Cryo (Kaeya + Rosaria) -> triggers Pyro & Cryo team resonances!
    const project = createEmptyProject();
    project.enemy = {
      level: 100,
      resistances: {
        pyro: 0.1, hydro: 0.1, electro: 0.1, cryo: 0.1,
        anemo: 0.1, geo: 0.1, dendro: 0.1, physical: 0.1,
      },
      defenseReduction: 0,
      defenseIgnore: 0,
    };
    const bennettId = addActorFromBuild(project, bennett, '班尼特');
    const xianglingId = addActorFromBuild(project, xiangling, '香菱');
    const kaeyaId = addActorFromBuild(project, kaeya, '凯亚');
    addActorFromBuild(project, rosaria, '罗莎莉亚');

    const bennettQId = addSkillAction(project, bennettId, 'bennett.burst', 0);
    spawnBuffsForRecords(project, [bennettQId]);
    const bennettField = project.buffs!.find(b => b.buff.id === 'bennett.inspiration')!;
    expect(bennettField.recipientId).toBe(bennettId);

    // Split Bennett Q at 3000ms -> [0, 3000) stays on Bennett, [3000, 12000) moves to Kaeya
    editProjectBuff(project, { kind: 'split', id: bennettField.id, splitMs: 3000, recipientId: kaeyaId });
    const splitTail = project.buffs!.find(b => b.id !== bennettField.id && b.buff.id === 'bennett.inspiration')!;
    expect(bennettField.endMs).toBe(3000);
    expect(splitTail.startMs).toBe(3000);
    expect(splitTail.endMs).toBe(12000);
    expect(splitTail.recipientId).toBe(kaeyaId);

    // Move tail onto Xiangling via move-recipient
    editProjectBuff(project, { kind: 'move-recipient', id: splitTail.id, startMs: 4000, recipientId: xianglingId });
    expect(splitTail.startMs).toBe(4000);
    expect(splitTail.recipientId).toBe(xianglingId);

    // Default projection (showPermanentBuffs: false):
    // - Bennett Q segments project directly onto their respective recipients (Bennett & Xiangling)
    // - Permanent buffs (2pc Golden Troupe, Pyro Resonance) are hidden by default
    // - Enemy track projects 1 full-span permanent base resistance segment
    const evaluated = evaluateTimeline(project);
    const defaultView = projectTimelineView(project, evaluated);
    expect(defaultView.byActor.get(bennettId)!.buffs.some(b => b.recordId === bennettField.id)).toBe(true);
    expect(defaultView.byActor.get(xianglingId)!.buffs.some(b => b.recordId === splitTail.id)).toBe(true);
    expect(defaultView.byActor.get(kaeyaId)!.buffs.some(b => b.meta.permanent)).toBe(false);
    expect(defaultView.globalBuffs.some(b => b.meta.permanent)).toBe(false);
    expect(defaultView.enemySegments).toHaveLength(1);
    expect(defaultView.enemySegments[0]).toMatchObject({ isBase: true, startMs: 0, endMs: defaultView.durationMs });

    // Enable showPermanentBuffs: true ->
    // - Kaeya's permanent 2pc Golden Troupe shows on Kaeya's lane as a full-span permanent bar
    // - Pyro Resonance shows ONLY in globalBuffs (never on Bennett's actor lane)
    const permView = projectTimelineView(project, evaluated, undefined, undefined, { showPermanentBuffs: true });
    expect(permView.byActor.get(kaeyaId)!.buffs.some(b => b.meta.permanent && b.category === 'artifact')).toBe(true);
    expect(permView.globalBuffs.some(b => b.meta.permanent && b.globalKind === 'resonance')).toBe(true);
    expect(permView.byActor.get(bennettId)!.buffs.some(b => b.globalKind === 'resonance')).toBe(false);

    // Configure mid-timeline enemySegments -> partitions [0, durationMs] into 3 segments
    project.enemySegments = [{
      id: 'seg-1',
      label: '瘫痪降抗',
      startMs: 5000,
      endMs: 9000,
      resistances: {
        pyro: -0.5, hydro: -0.5, electro: -0.5, cryo: -0.5,
        anemo: -0.5, geo: -0.5, dendro: -0.5, physical: -0.5,
      },
    }];
    const segView = projectTimelineView(project, evaluateTimeline(project));
    expect(segView.enemySegments).toHaveLength(3);
    expect(segView.enemySegments[0]).toMatchObject({ isBase: true, startMs: 0, endMs: 5000 });
    expect(segView.enemySegments[1]).toMatchObject({ isBase: false, label: '瘫痪降抗', startMs: 5000, endMs: 9000 });
    expect(segView.enemySegments[2]).toMatchObject({ isBase: true, startMs: 9000, endMs: segView.durationMs });
  });

  it('keeps critical/expected headline totals stable across stale crit-mode transitions, hides non-damage modifier IDs, filters 0-stack splendor, and spawns Odette E/Q splendor with 4/6 stacks', async () => {
    const rawOdette = await loadTestBuild('odette', 'favoniussword');
    const odetteC0Tenacity = await attachFourPieceSet({ ...rawOdette, constellation: 0 }, 'tenacityofthemillelith');
    const odetteC2Tenacity = await attachFourPieceSet({ ...rawOdette, constellation: 2 }, 'tenacityofthemillelith');

    // 1. Stale point snapshot during crit-mode switch (noncritical -> critical / expected) never flashes criticalDamage to non-crit damage
    const critProject = createEmptyProject(undefined, newAxisTiming());
    const kaeyaId = addActorFromBuild(critProject, kaeyaBuild, '凯亚');
    const hitId = addSkillHit(critProject, kaeyaId, 'kaeya.skill', 0, 1000);
    const hitRecord = critProject.timeline.find(entry => entry.id === hitId)!;
    hitRecord.damage!.crit = 'noncritical';
    const nonCritEval = evaluateTimeline(critProject);
    const nonCritPoint = nonCritEval.points.find(p => p.id === hitId)!;
    const diagBeforeSwitch = buildTimelineDamageDiagnosis(critProject, nonCritEval, hitRecord, nonCritPoint);
    expect(diagBeforeSwitch.criticalDamage).toBeGreaterThan(nonCritPoint.value!);
    expect(diagBeforeSwitch.expectedDamage).toBeGreaterThan(nonCritPoint.value!);

    // Mutate record.damage.crit immediately (simulating click before async worker finishes) while passing stale nonCritPoint
    hitRecord.damage!.crit = 'critical';
    const diagStaleCrit = buildTimelineDamageDiagnosis(critProject, nonCritEval, hitRecord, nonCritPoint);
    expect(diagStaleCrit.criticalDamage).toBeCloseTo(diagBeforeSwitch.criticalDamage!, 6);
    expect(diagStaleCrit.expectedDamage).toBeCloseTo(diagBeforeSwitch.expectedDamage!, 6);

    hitRecord.damage!.crit = 'expected';
    const diagStaleExpected = buildTimelineDamageDiagnosis(critProject, nonCritEval, hitRecord, nonCritPoint);
    expect(diagStaleExpected.criticalDamage).toBeCloseTo(diagBeforeSwitch.criticalDamage!, 6);
    expect(diagStaleExpected.expectedDamage).toBeCloseTo(diagBeforeSwitch.expectedDamage!, 6);

    // 2. Tenacity 4pc never leaks raw modifierId (`tenacityofthemillelith.skill.1`) and 0-stack splendor never shows as active
    const odetteNoBuffProject = createEmptyProject(undefined, newAxisTiming());
    const odetteC2Id = addActorFromBuild(odetteNoBuffProject, odetteC2Tenacity, '奥黛塔');
    addActorFromBuild(odetteNoBuffProject, kaeyaBuild, '凯亚');
    addTimelineBuff(odetteNoBuffProject, {
      actorId: odetteC2Id,
      ref: { namespace: 'builtin', id: 'tenacityofthemillelith.skill' },
      startMs: 0,
      durationMs: 3000,
    });
    const odetteHitId = addSkillHit(odetteNoBuffProject, odetteC2Id, 'odette.skill', 0, 500);
    const odetteHitRec = odetteNoBuffProject.timeline.find(entry => entry.id === odetteHitId)!;
    const odetteEval = evaluateTimeline(odetteNoBuffProject);
    const odettePoint = odetteEval.points.find(p => p.id === odetteHitId)!;
    const odetteDiag = buildTimelineDamageDiagnosis(odetteNoBuffProject, odetteEval, odetteHitRec, odettePoint);

    // Tenacity is active, and NO readout row ever contains raw modifier IDs like tenacityofthemillelith.skill.1
    const tenacityIcon = odetteDiag.activeBuffIcons.find(icon => icon.id.includes('tenacityofthemillelith.skill'));
    expect(tenacityIcon).toBeDefined();
    expect(JSON.stringify(odetteDiag.activeBuffIcons)).not.toContain('tenacityofthemillelith.skill.1');
    // Unspawned / 0-stack splendor (C2 attack or A1 reaction) must NOT appear as active
    expect(odetteDiag.activeBuffIcons.some(icon => icon.id.includes('splendor'))).toBe(false);
    expect(odetteDiag.buffs.some(buff => buff.id.includes('splendor') && buff.checked)).toBe(false);

    // 3. Odette E/Q action spawning: C0 spawns A1 splendor with 4 stacks on Odette only; C2 spawns A1 + C2 splendor with 6 stacks on Odette only
    const c0Project = createEmptyProject(undefined, newAxisTiming());
    const c0OdetteId = addActorFromBuild(c0Project, odetteC0Tenacity, '奥黛塔');
    addActorFromBuild(c0Project, kaeyaBuild, '凯亚');
    await hydrateProjectActionStates(c0Project);
    const c0SkillId = addSkillAction(c0Project, c0OdetteId, 'odette.skill', 0);
    spawnBuffsForRecords(c0Project, [c0SkillId]);
    const c0SplendorBuffs = (c0Project.buffs ?? []).filter(b => b.buff.id.includes('splendor'));
    expect(c0SplendorBuffs).toHaveLength(1);
    expect(c0SplendorBuffs[0].buff.id).toBe('odette.a1.splendor-reaction-damage');
    expect(c0SplendorBuffs[0].recipientId).toBe(c0OdetteId);
    expect(c0SplendorBuffs[0].facts?.['odette.splendorStacks']).toEqual({ kind: 'quantity', unit: 'count', value: 4 });

    const c2Project = createEmptyProject(undefined, newAxisTiming());
    const c2OdetteId = addActorFromBuild(c2Project, odetteC2Tenacity, '奥黛塔');
    addActorFromBuild(c2Project, kaeyaBuild, '凯亚');
    await hydrateProjectActionStates(c2Project);
    const c2SkillId = addSkillAction(c2Project, c2OdetteId, 'odette.skill', 0);
    spawnBuffsForRecords(c2Project, [c2SkillId]);
    const c2SplendorBuffs = (c2Project.buffs ?? []).filter(b => b.buff.id.includes('splendor'));
    expect(c2SplendorBuffs.map(b => b.buff.id).sort()).toEqual([
      'odette.a1.splendor-reaction-damage',
      'odette.c2.splendor-attack',
    ]);
    for (const entry of c2SplendorBuffs) {
      expect(entry.recipientId).toBe(c2OdetteId);
      expect(entry.facts?.['odette.splendorStacks']).toEqual({ kind: 'quantity', unit: 'count', value: 6 });
    }
    const c2HitId = addSkillHit(c2Project, c2OdetteId, 'odette.skill', 0, 383);
    const c2HitRec = c2Project.timeline.find(entry => entry.id === c2HitId)!;
    const c2Eval = evaluateTimeline(c2Project);
    const c2Point = c2Eval.points.find(p => p.id === c2HitId)!;
    const c2Diag = buildTimelineDamageDiagnosis(c2Project, c2Eval, c2HitRec, c2Point);
    const activeC2Splendor = c2Diag.buffs.find(buff => buff.effect.id === 'odette.c2.splendor-attack');
    expect(activeC2Splendor?.checked).toBe(true);
    expect(c2Diag.activeBuffIcons.some(icon => icon.id === activeC2Splendor?.id)).toBe(true);
  });

  it('spawns and applies Vodyanitsa A4 feather buff (领唱/重唱) and C2 crit buff to Cryo hits in both engine and inspector', async () => {
    const rawVody = await loadTestBuild('vodyanitsa', 'thrillingtalesofdragonslayers');
    const tenacitySet = (await getArtifactSet('tenacityofthemillelith'))!;
    const vodySlots = ['flower', 'plume', 'sands', 'goblet', 'circlet'] as const;
    const vodyBuild: Build = {
      ...rawVody,
      constellation: 2,
      sets: [tenacitySet],
      artifacts: vodySlots.map(slot => ({
        id: `vody-hp-${slot}`,
        setId: tenacitySet.id,
        slot,
        rarity: 5 as const,
        level: 20,
        mainStat: slot === 'flower' ? 'hp' as const : slot === 'plume' ? 'attack' as const : 'hpPercent' as const,
        substats: slot === 'flower'
          ? [{ stat: 'hpPercent' as const, value: 0.25 }, { stat: 'energyRecharge' as const, value: 0.11 }]
          : slot === 'plume'
            ? [{ stat: 'hpPercent' as const, value: 0.25 }, { stat: 'hp' as const, value: 800 }]
            : [{ stat: 'hp' as const, value: 800 }, { stat: 'energyRecharge' as const, value: 0.11 }],
        inventory: null,
        sourceRefs: [],
      })),
    };

    const project = createEmptyProject(undefined, newAxisTiming());
    const vodyId = addActorFromBuild(project, vodyBuild, '沃雅妮莎');
    const kaeyaId = addActorFromBuild(project, kaeyaBuild, '凯亚');
    await hydrateProjectActionStates(project);

    // Cast Vodyanitsa E at t=0 -> spawns A4 tearsong (30s), horn-shred (6s), c2-duet (t=3167..8167)
    const vodyEId = addSkillAction(project, vodyId, 'vodyanitsa.skill', 0);
    spawnBuffsForRecords(project, [vodyEId]);

    const tearsongBuff = (project.buffs ?? []).find(b => b.actorId === vodyId && b.buff.id === 'vodyanitsa.a4.tearsong');
    const c2DuetBuff = (project.buffs ?? []).find(b => b.actorId === vodyId && b.buff.id === 'vodyanitsa.c2-duet');
    expect(tearsongBuff).toBeDefined();
    expect(tearsongBuff!.startMs).toBe(567);
    expect(tearsongBuff!.endMs).toBe(30567);
    expect(tearsongBuff!.recipientId).toBeUndefined();
    expect(c2DuetBuff).toBeDefined();

    // Switch to Kaeya at t=1500, Kaeya on-field Cryo E hits at t=3500 (covered by both tearsong & c2-duet),
    // then switch back to Vodyanitsa at t=4000, Kaeya off-field Cryo Q hits at t=5000 (covered by tearsong 重唱)
    addFieldChange(project, kaeyaId, 1500, { mode: { crit: null, reaction: null } });
    const kaeyaOnFieldHitId = addSkillHit(project, kaeyaId, 'kaeya.skill', 0, 3500);
    addFieldChange(project, vodyId, 4000, { mode: { crit: null, reaction: null } });
    const kaeyaOffFieldHitId = addSkillHit(project, kaeyaId, 'kaeya.burst', 0, 5000);

    const evalWithTearsong = evaluateTimeline(project);
    const onFieldPoint = evalWithTearsong.points.find(p => p.id === kaeyaOnFieldHitId)!;
    const offFieldPoint = evalWithTearsong.points.find(p => p.id === kaeyaOffFieldHitId)!;
    expect(onFieldPoint.real?.baseDamageBonus ?? 0).toBeGreaterThan(0);
    expect(offFieldPoint.real?.baseDamageBonus ?? 0).toBeGreaterThan(0);

    // Inspector diagnosis marks A4 tearsong as active on both on-field (领唱) and off-field (重唱) Cryo hits
    const onFieldRec = project.timeline.find(r => r.id === kaeyaOnFieldHitId)!;
    const offFieldRec = project.timeline.find(r => r.id === kaeyaOffFieldHitId)!;
    const onFieldDiag = buildTimelineDamageDiagnosis(project, evalWithTearsong, onFieldRec, onFieldPoint);
    const offFieldDiag = buildTimelineDamageDiagnosis(project, evalWithTearsong, offFieldRec, offFieldPoint);
    const onFieldTearsongChoice = onFieldDiag.buffs.find(b => b.effect.id === 'vodyanitsa.a4.tearsong');
    const offFieldTearsongChoice = offFieldDiag.buffs.find(b => b.effect.id === 'vodyanitsa.a4.tearsong');
    expect(onFieldTearsongChoice?.checked).toBe(true);
    expect(offFieldTearsongChoice?.checked).toBe(true);
    expect(onFieldDiag.activeBuffIcons.some(i => i.id === onFieldTearsongChoice?.id)).toBe(true);
    expect(offFieldDiag.activeBuffIcons.some(i => i.id === offFieldTearsongChoice?.id)).toBe(true);

    // Readonly CalculatorBuffCards (used by activeOnly embedded buff popup) MUST also keep tearsong checked
    const onFieldCards = buildCalculatorBuffCards({
      choices: onFieldDiag.buffs,
      current: withCurrentConditions(onFieldDiag.damageRequest!, onFieldDiag.context.intervals, kaeyaId),
      changes: new Map(),
      fields: onFieldDiag.context.factFields,
      hitOwnerId: kaeyaId,
      actorNames: onFieldDiag.context.actorNames,
      realResult: onFieldPoint.real,
      actorPanels: onFieldDiag.context.actorPanels,
      readonly: true,
    }).flatMap(g => g.cards);
    const tearsongCard = onFieldCards.find(c => c.primary.effect.id === 'vodyanitsa.a4.tearsong');
    expect(tearsongCard?.checked).toBe(true);

    // Stale built-in actionStates from older saved projects MUST refresh on hydrateProjectActionStates
    const staleState = project.actionStates!.find(s => s.actorId === vodyId)!;
    staleState.actions = structuredClone(staleState.actions);
    const staleSkill = staleState.actions.actions.find(a => a.id === 'vodyanitsa.skill')!;
    staleSkill.spawnsBuffs = [];
    await hydrateProjectActionStates(project);
    const refreshedSkill = project.actionStates!.find(s => s.actorId === vodyId)!.actions.actions.find(a => a.id === 'vodyanitsa.skill')!;
    expect(refreshedSkill.spawnsBuffs?.some(s => s.buff.id === 'vodyanitsa.a4.tearsong')).toBe(true);

    // Disabling tearsong drops baseDamageBonus to 0 and reduces Cryo damage
    tearsongBuff!.disabled = true;
    const evalWithoutTearsong = evaluateTimeline(project);
    const onFieldWithout = evalWithoutTearsong.points.find(p => p.id === kaeyaOnFieldHitId)!;
    const offFieldWithout = evalWithoutTearsong.points.find(p => p.id === kaeyaOffFieldHitId)!;
    expect(onFieldWithout.real?.baseDamageBonus ?? 0).toBe(0);
    expect(offFieldWithout.real?.baseDamageBonus ?? 0).toBe(0);
    expect(onFieldPoint.value!).toBeGreaterThan(onFieldWithout.value!);
    expect(offFieldPoint.value!).toBeGreaterThan(offFieldWithout.value!);

    // C2 duet (+50% Crit DMG) also applies to Kaeya's on-field Cryo hit
    const critDmgWithC2 = onFieldWithout.real?.panel.attributes?.critDamage ?? 0;
    c2DuetBuff!.disabled = true;
    const evalWithoutC2 = evaluateTimeline(project);
    const critDmgWithoutC2 = evalWithoutC2.points.find(p => p.id === kaeyaOnFieldHitId)!.real?.panel.attributes?.critDamage ?? 0;
    expect(critDmgWithC2 - critDmgWithoutC2).toBeCloseTo(0.5, 5);
  });

  it('filters explicit damage records only and summarizes unified expected damage, DPS, and actor shares', () => {
    const project = createEmptyProject();
    const bennettId = addActorFromBuild(project, bennettNoblesse);
    const kaeyaId = addActorFromBuild(project, kaeyaBuild);

    const actionId = addSkillAction(project, bennettId, 'bennett.skill', 1000);
    const bennettHit = addSkillHit(project, bennettId, 'bennett.skill', 0, 1200, {
      crit: 'critical',
      reaction: 'none',
    });
    // Mark as derived from actionId to verify selecting actionId alone does NOT pull in derived damages.
    const bennettRec = project.timeline.find(entry => entry.id === bennettHit)!;
    bennettRec.derivedFrom = { actionRecordId: actionId, slotKey: 'hit:0', ordinal: 0 };

    const kaeyaHit = addSkillHit(project, kaeyaId, 'kaeya.skill', 0, 3200, {
      crit: 'noncritical',
      reaction: 'none',
    });
    const lateHit = addSkillHit(project, kaeyaId, 'kaeya.skill', 0, 9000, {
      crit: 'expected',
      reaction: 'none',
    });

    // Rule 4.1: selecting an action record must NOT include its derived damage record.
    expect(resolveSelectedDamageRecordIds(project, [actionId])).toEqual([]);
    expect(resolveSelectedDamageRecordIds(project, [actionId, kaeyaHit, bennettHit])).toEqual([bennettHit, kaeyaHit]);

    // Time range [1000, 5000] includes bennettHit (1200) and kaeyaHit (3200), excludes lateHit (9000).
    const range = { startMs: 1000, endMs: 5000 };
    const inRangeIds = resolveDamageRecordIdsInRange(project, range);
    expect(inRangeIds).toEqual([bennettHit, kaeyaHit]);

    const evalResult = evaluateTimeline(project);
    const expectedProject: Project = JSON.parse(JSON.stringify(project));
    for (const entry of expectedProject.timeline) {
      if (entry.damage) entry.damage.crit = 'expected';
    }
    const expectedEval = evaluateTimeline(expectedProject);
    const expBennett = expectedEval.points.find(p => p.id === bennettHit)!.value!;
    const expKaeya = expectedEval.points.find(p => p.id === kaeyaHit)!.value!;
    const expTotal = expBennett + expKaeya;

    const summary = summarizeTimelineDamageSelection(project, evalResult, inRangeIds, { timeRange: range });
    expect(summary.hitCount).toBe(2);
    expect(summary.knownCount).toBe(2);
    expect(summary.totalExpectedDamage).toBeCloseTo(expTotal, 6);
    expect(summary.durationMs).toBe(4000);
    expect(summary.dps).toBeCloseTo(expTotal / 4, 6);
    expect(summary.byActor).toHaveLength(2);
    const totalShare = summary.byActor.reduce((sum, row) => sum + row.share, 0);
    expect(totalShare).toBeCloseTo(1, 9);
    expect(summary.byActor.find(row => row.actorId === bennettId)!.expectedDamage).toBeCloseTo(expBennett, 6);
    expect(summary.byActor.find(row => row.actorId === kaeyaId)!.expectedDamage).toBeCloseTo(expKaeya, 6);
    expect(summary.byActor.find(row => row.actorId === bennettId)!.knownCount).toBe(1);
    expect(summary.byActor.find(row => row.actorId === kaeyaId)!.knownCount).toBe(1);
    expect(summary.bySkill).toHaveLength(2);
    expect(summary.bySkill.reduce((sum, row) => sum + row.share, 0)).toBeCloseTo(1, 9);
    expect(summary.bySkill.every(row => row.knownCount === 1)).toBe(true);
    expect(summary.hits.map(hit => hit.recordId)).toEqual([bennettHit, kaeyaHit]);
    expect(summary.hits[0].expectedDamage).toBeCloseTo(expBennett, 6);
    expect(summary.hits[1].expectedDamage).toBeCloseTo(expKaeya, 6);
    expect(summary.hits[0].evaluatedCritMode).toBe('critical');
    expect(summary.hits[1].evaluatedCritMode).toBe('noncritical');

    // Lightweight formula tree helper matches full diagnosis tree and handles missing point.real.
    const bennettPoint = evalResult.points.find(p => p.id === bennettHit);
    const fullTree = buildTimelineDamageDiagnosis(project, evalResult, bennettRec, bennettPoint).formulaTree;
    const quickTree = buildTimelineRecordFormulaTree(project, bennettRec, bennettPoint);
    expect(quickTree).not.toBeNull();
    expect(fullTree).not.toBeNull();
    expect(quickTree!.id).toBe(fullTree!.id);
    expect(quickTree!.value).not.toBeNull();
    expect(quickTree!.value!).toBeCloseTo(fullTree!.value!, 6);
    expect(buildTimelineRecordFormulaTree(project, bennettRec, undefined)).toBeNull();

    // Leading actor name prefix is stripped from hit labels when delimited, avoiding "角色 角色 ..." duplication.
    const prefixedProject: Project = JSON.parse(JSON.stringify(project));
    const bennettActor = prefixedProject.candidate.actors.find(a => a.id === bennettId)!;
    const bennettSkillTalent = bennettActor.build!.character.talents.find(t => t.id === 'bennett.skill')!;
    const origSkillName = bennettSkillTalent.name;
    bennettSkillTalent.name = `${bennettActor.name} ${origSkillName}`;
    const prefixedSummary = summarizeTimelineDamageSelection(prefixedProject, evalResult, [bennettHit]);
    expect(prefixedSummary.bySkill[0].label.startsWith(`${bennettActor.name} `)).toBe(false);
    expect(prefixedSummary.bySkill[0].label).toBe(origSkillName);
    expect(prefixedSummary.hits[0].label.startsWith(`${bennettActor.name} `)).toBe(false);
    expect(prefixedSummary.hits[0].label).toContain(origSkillName);

    // Reversed range normalizes and includes closed endpoints; zero-width returns empty.
    expect(resolveDamageRecordIdsInRange(project, { startMs: 3200, endMs: 1200 })).toEqual([bennettHit, kaeyaHit]);
    expect(resolveDamageRecordIdsInRange(project, { startMs: 1200, endMs: 1200 })).toEqual([]);

    // Partial unknown evaluation tracks per-actor and per-skill knownCount separately from hitCount.
    const partialResult = {
      ...evalResult,
      points: evalResult.points.map(point => (point.id === kaeyaHit ? { ...point, value: null, real: undefined } : point)),
    };
    const partialSummary = summarizeTimelineDamageSelection(project, partialResult, [bennettHit, kaeyaHit], { timeRange: range });
    expect(partialSummary.hitCount).toBe(2);
    expect(partialSummary.knownCount).toBe(1);
    expect(partialSummary.totalExpectedDamage).toBeCloseTo(expBennett, 6);
    const kaeyaPartial = partialSummary.byActor.find(row => row.actorId === kaeyaId)!;
    expect(kaeyaPartial.hitCount).toBe(1);
    expect(kaeyaPartial.knownCount).toBe(0);
    expect(kaeyaPartial.expectedDamage).toBe(0);
    expect(kaeyaPartial.share).toBe(0);
    const kaeyaSkillPartial = partialSummary.bySkill.find(row => row.actorId === kaeyaId)!;
    expect(kaeyaSkillPartial.hitCount).toBe(1);
    expect(kaeyaSkillPartial.knownCount).toBe(0);
    expect(kaeyaSkillPartial.expectedDamage).toBe(0);
    expect(kaeyaSkillPartial.share).toBe(0);
    const kaeyaHitPartial = partialSummary.hits.find(hit => hit.recordId === kaeyaHit)!;
    expect(kaeyaHitPartial.expectedDamage).toBeNull();
    expect(kaeyaHitPartial.share).toBe(0);
    expect(kaeyaHitPartial.evaluatedCritMode).toBeNull();

    // Mixed confirmed buff + damage selection resolves only the damage record for analysis summary while keeping both ids selectable.
    const ttdsChoices = buildTimelineBuffChoices(project, kaeyaId);
    const firstBuff = ttdsChoices.all.find(choice => !choice.globalKind);
    if (firstBuff) {
      const buffId = addTimelineBuff(project, {
        actorId: firstBuff.actorId,
        ref: firstBuff.ref,
        startMs: 800,
        durationMs: 4000,
      });
      const mixedIds = [buffId, kaeyaHit];
      expect(resolveSelectedDamageRecordIds(project, mixedIds)).toEqual([kaeyaHit]);
      const mixedSummary = summarizeTimelineDamageSelection(project, evaluateTimeline(project), resolveSelectedDamageRecordIds(project, mixedIds));
      expect(mixedSummary.hitCount).toBe(1);
      expect(mixedSummary.recordIds).toEqual([kaeyaHit]);
    }
  });
});
