import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import { calculationEffectInstanceId, evaluateTimeline, grantedBuildEffects } from '@leyline/engine';
import { projectSchema, subjectFacts, type Build, type EvaluationResult, type Project } from '@leyline/schema';
import { getArtifactSet, getReactionCalculationBundle } from '@leyline/game-data';
import { pendingAxisResult } from '../../../../src/web/src/domain/workbench/axis-task';
import { hydrateProjectActionStates } from '../../../../src/web/src/domain/workbench/action-states-hydration';
import {
  addActorFromBuild,
  addSelectedHit,
  addSkillAction,
  addSkillHit,
  addTransformativeReaction,
} from '../../../../src/web/src/domain/workbench/real-project';
import {
  buildTimelineBuffInspection,
  buildTimelineDamageDiagnosis,
} from '../../../../src/web/src/domain/workbench/timeline-inspector';
import {
  copyTimelineRecords,
  deleteTimelineRecords,
  expandProjectActions,
  moveTimelineRecord,
  pasteTimelineRecords,
} from '../../../../src/web/src/domain/workbench/timeline-nle';
import { projectTimelineView } from '../../../../src/web/src/domain/workbench/timeline-projection';
import { buildTimelineBuffChoices } from '../../../../src/web/src/domain/workbench/timeline-quick-options';
import {
  addConfirmedBuffInterval,
  editProjectBuff,
  editTimelineRecord,
  removeConfirmedBuffsForActor,
} from '../../../../src/web/src/domain/workbench/timeline-record-edit';
import { newAxisTiming } from '../../../../src/web/src/domain/workbench/project-timing';
import { createEmptyProject } from '../../../../src/web/src/domain/workbench/workbench-project';
import { useAxisEditorStore } from '../../../../src/web/src/stores/axis-editor';
import { useAxisWorkspaceStore } from '../../../../src/web/src/stores/axis-workspace';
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

describe('Phase 2C confirmedBuffs CRUD, zero-write isolation, projection, and inspector', () => {
  it('writes manual buff CRUD strictly to project.confirmedBuffs with zero writes to damage records', () => {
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
    const stackChoiceOpt = choices.all.find(c => c.actorId === xiaoId && c.maxStacks !== undefined)!;
    const furinaChoice = choices.all.find(c => c.actorId === furinaId && c.counterCap !== undefined)!;
    const xilonenChoice = choices.all.find(c => c.actorId === xilonenId && c.ref.id === 'xilonen.t1.converted-samples-resistance')!;

    expect(ttdsChoice).toBeDefined();
    expect(stackChoiceOpt).toBeDefined();
    expect(furinaChoice).toBeDefined();
    expect(xilonenChoice).toBeDefined();

    // 1. Add manual buffs -> stored exclusively in project.confirmedBuffs, never in project.timeline
    const ttdsId = addConfirmedBuffInterval(project, {
      actorId: barbaraId,
      ref: ttdsChoice.ref,
      startMs: 1000,
      durationMs: 5000,
    });
    const stackId = addConfirmedBuffInterval(project, {
      actorId: xiaoId,
      ref: stackChoiceOpt.ref,
      startMs: 1000,
      durationMs: 6000,
      stacks: 2,
    });
    const counterId = addConfirmedBuffInterval(project, {
      actorId: furinaId,
      ref: furinaChoice.ref,
      startMs: 500,
      counterValue: 250,
    });
    const condId = addConfirmedBuffInterval(project, {
      actorId: xilonenId,
      ref: xilonenChoice.ref,
      startMs: 1000,
      durationMs: 5000,
    });

    expect(project.timeline.some(r => Boolean(r.confirmedBuff))).toBe(false);
    expect(project.confirmedBuffs).toHaveLength(4);
    expect(projectSchema.safeParse(project).success).toBe(true);

    // Default handoff recipient auto-filled to first teammate
    const ttdsInterval = project.confirmedBuffs!.find(b => b.id === ttdsId)!;
    expect(ttdsInterval.startMs).toBe(1000);
    expect(ttdsInterval.endMs).toBe(6000);
    expect(ttdsInterval.recipientId).toBe(kaeyaId);

    // Stacks & counter written cleanly as Value in interval.facts
    const stackInterval = project.confirmedBuffs!.find(b => b.id === stackId)!;
    expect(stackInterval.facts?.[stackChoiceOpt.stackKey!]).toEqual({ kind: 'quantity', unit: 'count', value: 2 });

    const counterInterval = project.confirmedBuffs!.find(b => b.id === counterId)!;
    const counterFactKey = grantedBuildEffects(furinaBuild).find(g => g.effect.counter)?.effect.counter!.fact!;
    expect(counterInterval.facts?.[counterFactKey]).toEqual({ kind: 'quantity', unit: 'scalar', value: 250 });

    // 2. Move (preserves duration)
    expect(moveTimelineRecord(project, { recordId: ttdsId, nextTimeMs: 3000 })).toBe(true);
    expect(ttdsInterval.startMs).toBe(3000);
    expect(ttdsInterval.endMs).toBe(8000);

    // 3. Shorten / change endMs / change duration
    editProjectBuff(project, { kind: 'set-range', id: condId, endMs: 4000 });
    const condInterval = project.confirmedBuffs!.find(b => b.id === condId)!;
    expect(condInterval.startMs).toBe(1000);
    expect(condInterval.endMs).toBe(4000);

    editTimelineRecord(project, condId, { field: 'buffDuration', durationMs: 9000 });
    expect(condInterval.endMs).toBe(10000);

    // 4. Edit stacks, counter, and clear counter fact
    editProjectBuff(project, {
      kind: 'set-fact',
      id: stackId,
      key: stackChoiceOpt.stackKey!,
      value: { kind: 'quantity', unit: 'count', value: 3 },
    });
    expect(stackInterval.facts?.[stackChoiceOpt.stackKey!]).toEqual({ kind: 'quantity', unit: 'count', value: 3 });

    editProjectBuff(project, { kind: 'set-fact', id: counterId, key: counterFactKey, value: undefined });
    expect(counterInterval.facts?.[counterFactKey]).toBeUndefined();

    // 5. Switch handoff recipient
    editProjectBuff(project, { kind: 'set-recipient', id: ttdsId, recipientId: xilonenId });
    expect(ttdsInterval.recipientId).toBe(xilonenId);

    // 6. Toggle disabled directly on ConfirmedBuffInterval
    editProjectBuff(project, { kind: 'toggle-revision', instanceIds: [], disabled: true, recordId: condId });
    expect(condInterval.disabled).toBe(true);
    editProjectBuff(project, { kind: 'toggle-revision', instanceIds: [], disabled: false, recordId: condId });
    expect(condInterval.disabled).toBeUndefined();

    // 7. Copy & paste confirmedBuffs
    const clipboard = copyTimelineRecords(project, new Set([ttdsId]));
    expect(clipboard?.confirmedBuffs).toHaveLength(1);
    const pastedIds = pasteTimelineRecords(project, clipboard!, 12000);
    expect(pastedIds).toHaveLength(1);
    const pastedBuff = project.confirmedBuffs!.find(b => b.id === pastedIds[0])!;
    expect(pastedBuff.startMs).toBe(12000);
    expect(pastedBuff.endMs).toBe(17000);
    expect(pastedBuff.recipientId).toBe(xilonenId);

    // 8. Delete manual buff via deleteTimelineRecords
    expect(deleteTimelineRecords(project, { recordIds: new Set([pastedIds[0], stackId]) })).toBe(2);
    expect(project.confirmedBuffs!.some(b => b.id === stackId)).toBe(false);

    // 9. Remove actor cleans owned confirmedBuffs and clears matching recipientId
    removeConfirmedBuffsForActor(project, xilonenId);
    expect(project.confirmedBuffs!.some(b => b.actorId === xilonenId)).toBe(false);
    expect(project.confirmedBuffs!.find(b => b.id === ttdsId)?.recipientId).toBeUndefined();

    // 10. Damage record remained 100% untouched (zero facts, zero effectApplications, zero record.facts)
    const hitRec = project.timeline.find(r => r.id === kaeyaHitId)!;
    expect(JSON.stringify(hitRec)).toBe(hitSnapshotBefore);
    expect(hitRec.facts).toBeUndefined();
    expect(hitRec.damage?.facts).toBeUndefined();
    expect(hitRec.damage?.effectApplications).toBeUndefined();
    expect(projectSchema.safeParse(project).success).toBe(true);
  });

  it('projects confirmedBuffs before and after evaluation and inspects stacks, counters, handoff, and disable state', () => {
    const project: Project = createEmptyProject(undefined, newAxisTiming());
    const bennettId = addActorFromBuild(project, bennettNoblesse, '班尼特');
    const kaeyaId = addActorFromBuild(project, kaeyaBuild, '凯亚');
    const kazuhaId = addActorFromBuild(project, kazuhaVv, '万叶');
    const barbaraId = addActorFromBuild(project, barbaraTtds, '芭芭拉');
    const furinaId = addActorFromBuild(project, furinaBuild, '芙宁娜');
    const xiaoId = addActorFromBuild(project, xiaoBuild, '魈');

    // Cast Bennett Q at 0ms -> triggers Noblesse 4pc (team ATK +20% for 12s)
    addSkillAction(project, bennettId, 'bennett.burst', 0);

    // Manual VV Cryo shred, TTDS targeting Kaeya, Xiao stacks, Furina counter
    const vvCryo = grantedBuildEffects(kazuhaVv).find(g =>
      g.effect.recipient.role === 'target'
      && g.effect.target.kind === 'attribute'
      && g.effect.target.attribute.id === 'target.resistance.cryo',
    )!;
    const vvId = addConfirmedBuffInterval(project, {
      actorId: kazuhaId,
      ref: vvCryo.effect.buff ?? vvCryo.effect.identity,
      startMs: 1000,
    });

    const choices = buildTimelineBuffChoices(project, xiaoId);
    const ttdsChoice = choices.all.find(c => c.actorId === barbaraId && c.isHandoff)!;
    const ttdsId = addConfirmedBuffInterval(project, {
      actorId: barbaraId,
      ref: ttdsChoice.ref,
      startMs: 1500,
      durationMs: 5000,
      recipientId: kaeyaId,
    });

    const stackChoiceOpt = choices.all.find(c => c.actorId === xiaoId && c.maxStacks !== undefined)!;
    const stackId = addConfirmedBuffInterval(project, {
      actorId: xiaoId,
      ref: stackChoiceOpt.ref,
      startMs: 1000,
      durationMs: 8000,
      stacks: 2,
    });

    const furinaChoice = choices.all.find(c => c.actorId === furinaId && c.counterCap !== undefined)!;
    const counterId = addConfirmedBuffInterval(project, {
      actorId: furinaId,
      ref: furinaChoice.ref,
      startMs: 0,
      counterValue: 180,
    });

    // Project BEFORE evaluation (empty effectInstances) -> manual confirmedBuffs must still project immediately
    const pendingResult: EvaluationResult = pendingAxisResult();
    const pendingView = projectTimelineView(project, pendingResult);
    const pendingVvOnKaeya = pendingView.byActor.get(kaeyaId)!.buffs.find(b => b.recordId === vvId);
    expect(pendingVvOnKaeya).toBeDefined();
    expect(pendingVvOnKaeya!.isConfirmedRecord).toBe(true);
    expect(pendingVvOnKaeya!.scope).toBe('target');
    expect(pendingVvOnKaeya!.startMs).toBe(1000);
    expect(pendingVvOnKaeya!.endMs).toBe(11000);

    // TTDS projects on Barbara (owner) and Kaeya (recipient), NOT on Kazuha or Bennett
    expect(pendingView.byActor.get(kaeyaId)!.buffs.some(b => b.recordId === ttdsId)).toBe(true);
    expect(pendingView.byActor.get(barbaraId)!.buffs.some(b => b.recordId === ttdsId)).toBe(true);
    expect(pendingView.byActor.get(kazuhaId)!.buffs.some(b => b.recordId === ttdsId)).toBe(false);

    // Stack bar exposes stacks & maxStacks directly from confirmedBuffs
    const stackBar = pendingView.byActor.get(xiaoId)!.buffs.find(b => b.recordId === stackId)!;
    expect(stackBar.stacks).toBe(2);
    expect(stackBar.maxStacks).toBe(stackChoiceOpt.maxStacks);

    // Inspect each confirmedBuff directly via buildTimelineBuffInspection
    const ttdsBar = pendingView.byActor.get(kaeyaId)!.buffs.find(b => b.recordId === ttdsId)!;
    const ttdsInfo = buildTimelineBuffInspection(project, pendingResult, ttdsBar);
    expect(ttdsInfo.isConfirmedRecord).toBe(true);
    expect(ttdsInfo.handoffSpec?.recipientId).toBe(kaeyaId);
    expect(ttdsInfo.recipientSummary).toBe('凯亚');
    expect(ttdsInfo.canToggleDisable).toBe(true);
    expect(ttdsInfo.triggerRecordId).toBeUndefined();

    const stackInfo = buildTimelineBuffInspection(project, pendingResult, stackBar);
    expect(stackInfo.stackSpec?.value).toBe(2);
    expect(stackInfo.stackSpec?.max).toBe(stackChoiceOpt.maxStacks);

    const counterBar = pendingView.byActor.get(kaeyaId)!.buffs.find(b => b.recordId === counterId)!;
    const counterInfo = buildTimelineBuffInspection(project, pendingResult, counterBar);
    expect(counterInfo.counterSpec?.value).toBe(180);
    expect(counterInfo.counterSpec?.cap).toBeGreaterThanOrEqual(300);

    // Merge with 2B-contract engine effectInstances (instance.action === interval.id) -> deduplicated & stable bar.id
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
    const mergedVvBars = mergedView.byActor.get(kaeyaId)!.buffs.filter(b => b.recordId === vvId);
    expect(mergedVvBars).toHaveLength(1);
    expect(mergedVvBars[0].id).toBe(pendingVvOnKaeya!.id);
    expect(mergedVvBars[0].instanceIds).toContain(vvInstanceId);

    // Noblesse 4pc (action-triggered) projects onto all teammates with scope === 'team'
    expect(mergedView.byActor.get(bennettId)!.buffs.some(b => b.category === 'artifact' && b.scope === 'team')).toBe(true);
    expect(mergedView.byActor.get(kaeyaId)!.buffs.some(b => b.category === 'artifact' && b.scope === 'team')).toBe(true);

    // Disabling VV keeps bar visible as disabled; re-enabling restores active
    editProjectBuff(project, { kind: 'toggle-revision', instanceIds: mergedVvBars[0].instanceIds, disabled: true, recordId: vvId });
    const viewDisabled = projectTimelineView(project, pendingResult);
    const disabledVv = viewDisabled.byActor.get(kaeyaId)!.buffs.find(b => b.recordId === vvId)!;
    expect(disabledVv.disabled).toBe(true);
    expect(disabledVv.active).toBe(false);

    editProjectBuff(project, { kind: 'toggle-revision', instanceIds: disabledVv.instanceIds, disabled: false, recordId: vvId });
    const viewEnabled = projectTimelineView(project, pendingResult);
    const enabledVv = viewEnabled.byActor.get(kaeyaId)!.buffs.find(b => b.recordId === vvId)!;
    expect(enabledVv.disabled).toBe(false);
    expect(enabledVv.active).toBe(true);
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

    addConfirmedBuffInterval(project, {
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

    addSkillAction(project, bennettId, 'bennett.skill', 1000);
    expandProjectActions(project);
    expect(projectSchema.safeParse(project).success).toBe(true);
    expect(evaluateTimeline(project).status).not.toBe('invalid');
  });

  it('produces real multiplier breakdown, active/inactive buff lists, and lock-safe inline edits for inspector', () => {
    const project: Project = createEmptyProject(undefined, newAxisTiming());
    const bennettId = addActorFromBuild(project, bennettNoblesse, '班尼特');
    const beidouId = addActorFromBuild(project, beidouBuild, '北斗');

    addSkillAction(project, bennettId, 'bennett.burst', 0);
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
    expect(diagAfter.activeBuffs.some(buff => buff.readouts.some(r => r.includes('20%')))).toBe(true);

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

  it('preserves independent recorded observations (targetsHit = 3) across confirmedBuffs edits and autoExpand load', async () => {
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

    // Adding, moving, and deleting a confirmedBuff covering this hit must never alter recorded observations
    const xilonenShred = buildTimelineBuffChoices(project, kaeyaId).all.find(c =>
      c.actorId === xilonenId && c.ref.id === 'xilonen.t1.converted-samples-resistance',
    )!;
    const shredId = addConfirmedBuffInterval(project, {
      actorId: xilonenId,
      ref: xilonenShred.ref,
      startMs: 0,
      durationMs: 5000,
    });
    moveTimelineRecord(project, { recordId: shredId, nextTimeMs: 200 });
    deleteTimelineRecords(project, { recordIds: new Set([shredId]) });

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

  it('exposes permanent conditional and combat-event non-damage buffs (Jean C2 speed) in picker and projects them on team lanes', () => {
    const project: Project = createEmptyProject(undefined, newAxisTiming());
    const jeanId = addActorFromBuild(project, jeanC2Build, '琴');
    const kaeyaId = addActorFromBuild(project, kaeyaBuild, '凯亚');
    addActorFromBuild(project, xilonenScroll, '希诺宁');

    const choices = buildTimelineBuffChoices(project, kaeyaId);
    expect(choices.all.some(c => c.triggerKind === 'conditional')).toBe(true);
    expect(choices.all.some(c => c.triggerKind === 'event')).toBe(true);
    expect(choices.all.every(c => !c.label.includes('·') && !c.summary.includes('·'))).toBe(true);

    const jeanC2 = choices.all.find(c =>
      c.actorId === jeanId && c.ref.id === 'jean.c2.peoples-aegis-speed',
    );
    expect(jeanC2).toBeDefined();
    expect(jeanC2!.triggerKind).toBe('event');
    expect(jeanC2!.recipientScope).toBe('team');
    expect(jeanC2!.durationMs).toBe(15000);

    const buffId = addConfirmedBuffInterval(project, {
      actorId: jeanId,
      ref: jeanC2!.ref,
      startMs: 1000,
    });
    expect(projectSchema.safeParse(project).success).toBe(true);
    const evaluated = evaluateTimeline(project);
    expect(evaluated.status).not.toBe('invalid');
    const view = projectTimelineView(project, evaluated);
    expect(view.byActor.get(jeanId)!.buffs.some(b => b.recordId === buffId && b.scope === 'team')).toBe(true);
    expect(view.byActor.get(kaeyaId)!.buffs.some(b => b.recordId === buffId && b.scope === 'team')).toBe(true);
  });

  it('marks snapshot ("已锁面板") ONLY when a capture actually reads that effect instance', () => {
    const project: Project = createEmptyProject(undefined, newAxisTiming());
    const bennettId = addActorFromBuild(project, bennettNoblesse, '班尼特');
    const kaeyaId = addActorFromBuild(project, kaeyaBuild, '凯亚');
    const jeanId = addActorFromBuild(project, jeanC2Build, '琴');

    addSkillAction(project, bennettId, 'bennett.burst', 0);
    const jeanC2Choice = buildTimelineBuffChoices(project, kaeyaId).all.find(c =>
      c.actorId === jeanId && c.ref.id === 'jean.c2.peoples-aegis-speed',
    )!;
    const jeanC2Id = addConfirmedBuffInterval(project, {
      actorId: jeanId,
      ref: jeanC2Choice.ref,
      startMs: 500,
    });

    const kaeyaQActionId = addSkillAction(project, kaeyaId, 'kaeya.burst', 1000);
    const kaeyaQHitId = addSkillHit(project, kaeyaId, 'kaeya.burst', 0, 2000);
    const kaeyaQHit = project.timeline.find(r => r.id === kaeyaQHitId)!;
    kaeyaQHit.damage!.capture = { recordId: kaeyaQActionId, phase: 'after' };

    const evaluated = evaluateTimeline(project);
    expect(evaluated.status).not.toBe('invalid');
    const view = projectTimelineView(project, evaluated);

    const kaeyaNoblesse = view.byActor.get(kaeyaId)!.buffs.find(b => b.category === 'artifact' && b.scope === 'team');
    const kaeyaJeanC2 = view.byActor.get(kaeyaId)!.buffs.find(b => b.recordId === jeanC2Id);
    const bennettNoblesseBar = view.byActor.get(bennettId)!.buffs.find(b => b.category === 'artifact' && b.scope === 'team');

    expect(kaeyaNoblesse).toBeDefined();
    expect(kaeyaJeanC2).toBeDefined();
    expect(bennettNoblesseBar).toBeDefined();

    expect(kaeyaNoblesse!.snapshot).toBe(true);
    expect(kaeyaJeanC2!.snapshot).toBe(false);
    expect(bennettNoblesseBar!.snapshot).toBe(false);
  });

  it('converges record and buff bar selection transitions cleanly and preserves confirmedBuff selection on undo/redo', () => {
    const editor = useAxisEditorStore();
    editor.selectBuffBar('actor-1::confirmed-buff-1', ['buff-1']);
    expect(editor.selectedBuffBarId).toBe('actor-1::confirmed-buff-1');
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

    // Verify axis-workspace preserves confirmedBuff selectedId across undo/redo of an interval edit
    const axis = useAxisWorkspaceStore();
    const project = createEmptyProject(undefined, newAxisTiming());
    const jeanId = addActorFromBuild(project, jeanC2Build, '琴');
    const kaeyaId = addActorFromBuild(project, kaeyaBuild, '凯亚');
    axis.replaceProject(project);

    const jeanC2 = buildTimelineBuffChoices(axis.project, kaeyaId).all.find(c =>
      c.actorId === jeanId && c.ref.id === 'jean.c2.peoples-aegis-speed',
    )!;
    let buffId = '';
    axis.command(draft => {
      buffId = addConfirmedBuffInterval(draft, { actorId: jeanId, ref: jeanC2.ref, startMs: 1000 });
    });
    axis.selectedId = buffId;

    axis.command(draft => {
      editProjectBuff(draft, { kind: 'set-range', id: buffId, endMs: 9000 });
    });
    expect(axis.project.confirmedBuffs?.[0].endMs).toBe(9000);

    axis.undo();
    expect(axis.selectedId).toBe(buffId);
    expect(axis.project.confirmedBuffs?.[0].endMs).toBe(16000);

    axis.redo();
    expect(axis.selectedId).toBe(buffId);
    expect(axis.project.confirmedBuffs?.[0].endMs).toBe(9000);
  });

  it('evaluates manual confirmedBuffs (VV shred, Xilonen shred, TTDS handoff) directly via engine without touching damage.facts', () => {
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

    const shredId = addConfirmedBuffInterval(project, {
      actorId: xilonenId,
      ref: xilonenShred.ref,
      startMs: 1000,
      durationMs: 5000,
    });
    const afterShred = evaluateTimeline(project);
    const dmgAfterShred = afterShred.points.find(p => p.id === insideHitId)!.value!;
    expect(dmgAfterShred).toBeGreaterThan(dmgBefore);
    expect(afterShred.points.find(p => p.id === outsideHitId)!.value!).toBeCloseTo(dmgOutsideBefore, 4);

    const ttdsId = addConfirmedBuffInterval(project, {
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
