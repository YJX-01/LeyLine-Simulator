import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import { evaluateTimeline, grantedBuildEffects } from '@leyline/engine';
import { projectSchema, putHitFact, subjectFacts, type Build, type Project } from '@leyline/schema';
import { getArtifactSet, getReactionCalculationBundle } from '@leyline/game-data';
import { hydrateProjectActionStates } from '../../../../src/web/src/domain/workbench/action-states-hydration';
import {
  addActorFromBuild,
  addSelectedHit,
  addSkillAction,
  addSkillHit,
  addTransformativeReaction,
} from '../../../../src/web/src/domain/workbench/real-project';
import {
  addTimelineBuffRecord,
  BUFF_RECIPIENT_FACT_KEY,
  buffFactMarkerKey,
  syncTimelineBuffEffects,
} from '../../../../src/web/src/domain/workbench/timeline-buff-sync';
import {
  buildTimelineBuffInspection,
  buildTimelineDamageDiagnosis,
} from '../../../../src/web/src/domain/workbench/timeline-inspector';
import {
  deleteTimelineRecords,
  expandProjectActions,
  moveTimelineRecord,
} from '../../../../src/web/src/domain/workbench/timeline-nle';
import { projectTimelineView } from '../../../../src/web/src/domain/workbench/timeline-projection';
import { buildTimelineBuffChoices } from '../../../../src/web/src/domain/workbench/timeline-quick-options';
import { editProjectBuff, editTimelineRecord } from '../../../../src/web/src/domain/workbench/timeline-record-edit';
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

beforeAll(async () => {
  const [rawBennett, rawKaeya, rawKazuha, rawBarbara, rawXilonen, rawBeidou, rawJean] = await Promise.all([
    loadTestBuild('bennett', 'favoniussword'),
    loadTestBuild('kaeya', 'favoniussword'),
    loadTestBuild('kaedeharakazuha', 'favoniussword'),
    loadTestBuild('barbara', 'thrillingtalesofdragonslayers'),
    loadTestBuild('xilonen', 'favoniussword'),
    loadTestBuild('beidou', 'favoniusgreatsword'),
    loadTestBuild('jean', 'favoniussword'),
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

describe('P3-B3 F3 buff projection, conditional buff sync, and inspector diagnosis', () => {
  it('projects team and target buffs onto eligible actors and keeps disabled bars visible for re-enabling', () => {
    const project: Project = createEmptyProject(undefined, newAxisTiming());
    const bennettId = addActorFromBuild(project, bennettNoblesse, '班尼特');
    const kaeyaId = addActorFromBuild(project, kaeyaBuild, '凯亚');
    const kazuhaId = addActorFromBuild(project, kazuhaVv, '万叶');

    // Cast Bennett Q at 0ms -> triggers Noblesse 4pc (team ATK +20% for 12s)
    addSkillAction(project, bennettId, 'bennett.burst', 0);
    // Add VV Cryo shred manually at 1000ms (target Cryo RES -40% for 10s)
    const vvCryo = grantedBuildEffects(kazuhaVv).find(g =>
      g.effect.recipient.role === 'target'
      && g.effect.target.kind === 'attribute'
      && g.effect.target.attribute.id === 'target.resistance.cryo',
    )!;
    expect(vvCryo).toBeDefined();
    addTimelineBuffRecord(project, {
      actorId: kazuhaId,
      ref: vvCryo.effect.buff ?? vvCryo.effect.identity,
      startMs: 1000,
    });
    const kaeyaHitId = addSkillHit(project, kaeyaId, 'kaeya.skill', 0, 2000);

    const evaluated = evaluateTimeline(project);
    expect(evaluated.status).not.toBe('invalid');
    const baseDmg = evaluated.points.find(p => p.id === kaeyaHitId)?.value;
    expect(baseDmg).toBeGreaterThan(0);

    const view = projectTimelineView(project, evaluated);
    const bennettBuffs = view.byActor.get(bennettId)!.buffs;
    const kaeyaBuffs = view.byActor.get(kaeyaId)!.buffs;
    const kazuhaBuffs = view.byActor.get(kazuhaId)!.buffs;

    // Team buff (Noblesse 4pc) MUST appear on Bennett, Kaeya, and Kazuha with scope === 'team'
    const noblesseOnKaeya = kaeyaBuffs.find(bar => bar.category === 'artifact' && bar.scope === 'team');
    expect(noblesseOnKaeya).toBeDefined();
    expect(bennettBuffs.some(bar => bar.category === 'artifact' && bar.scope === 'team')).toBe(true);
    expect(kazuhaBuffs.some(bar => bar.category === 'artifact' && bar.scope === 'team')).toBe(true);

    // Target debuff (VV Cryo shred) MUST appear on Kazuha (owner) AND Kaeya (Cryo beneficiary) with scope === 'target'
    expect(kazuhaBuffs.some(bar => bar.scope === 'target')).toBe(true);
    const vvOnKaeya = kaeyaBuffs.find(bar => bar.scope === 'target');
    expect(vvOnKaeya).toBeDefined();
    expect(vvOnKaeya!.active).toBe(true);
    expect(vvOnKaeya!.disabled).toBe(false);

    // Inspect VV buff bar: should report real numeric Cryo RES contribution and allow one-click disable
    const buffInfo = buildTimelineBuffInspection(project, evaluated, vvOnKaeya!);
    expect(buffInfo.recipientSummary).toContain('目标');
    expect(buffInfo.contributions.some(c => c.label.includes('冰') && c.value.includes('-40%'))).toBe(true);
    expect(buffInfo.canToggleDisable).toBe(true);

    // Disable VV buff -> bar remains visible as disabled, and Kaeya E damage drops cleanly
    editProjectBuff(project, {
      kind: 'toggle-revision',
      instanceIds: vvOnKaeya!.instanceIds,
      disabled: true,
      recordId: vvOnKaeya!.isConfirmedRecord ? vvOnKaeya!.recordId : undefined,
    });
    const afterDisable = evaluateTimeline(project);
    const reducedDmg = afterDisable.points.find(p => p.id === kaeyaHitId)?.value;
    expect(reducedDmg).toBeGreaterThan(0);
    expect(reducedDmg!).toBeLessThan(baseDmg!);

    const viewAfterDisable = projectTimelineView(project, afterDisable);
    const disabledBar = viewAfterDisable.byActor.get(kaeyaId)!.buffs.find(bar => bar.scope === 'target');
    expect(disabledBar).toBeDefined();
    expect(disabledBar!.disabled).toBe(true);

    // Re-enable VV buff -> damage recovers identically
    editProjectBuff(project, {
      kind: 'toggle-revision',
      instanceIds: disabledBar!.instanceIds,
      disabled: false,
      recordId: disabledBar!.isConfirmedRecord ? disabledBar!.recordId : undefined,
    });
    const afterEnable = evaluateTimeline(project);
    expect(afterEnable.points.find(p => p.id === kaeyaHitId)?.value).toBeCloseTo(baseDmg!, 4);
  });

  it('prevents owner-only explicit buffs from polluting teammate damage and syncs newly derived hits', async () => {
    const project: Project = createEmptyProject(undefined, newAxisTiming());
    const bennettId = addActorFromBuild(project, bennettNoblesse, '班尼特');
    const kaeyaId = addActorFromBuild(project, kaeyaBuild, '凯亚');
    await hydrateProjectActionStates(project);

    // Kaeya hits at 500ms
    const kaeyaHitId = addSkillHit(project, kaeyaId, 'kaeya.skill', 0, 500);

    // Find an owner-only explicit buff on Bennett (bennett.a4.passion-overload-cooldown)
    const explicitOwnerBuff = grantedBuildEffects(bennettNoblesse).find(g =>
      g.effect.application === 'explicit' && g.effect.recipient.role === 'owner',
    );
    expect(explicitOwnerBuff).toBeDefined();

    addTimelineBuffRecord(project, {
      actorId: bennettId,
      ref: explicitOwnerBuff!.effect.buff ?? explicitOwnerBuff!.effect.identity,
      startMs: 0,
      durationMs: 8000,
    });

    // Teammate Kaeya's hit MUST NOT receive owner-only effectApplications
    const kaeyaRecord = project.timeline.find(r => r.id === kaeyaHitId)!;
    expect(kaeyaRecord.damage?.effectApplications ?? []).toHaveLength(0);
    expect(evaluateTimeline(project).status).not.toBe('invalid');

    // Now add a Bennett skill action at 1000ms and expand -> derived hit on Bennett must stay valid and synced
    addSkillAction(project, bennettId, 'bennett.skill', 1000);
    expandProjectActions(project);
    expect(projectSchema.safeParse(project).success).toBe(true);
    expect(evaluateTimeline(project).status).not.toBe('invalid');
  });

  it('exposes permanent conditional buffs in picker and evaluates interval damage boost accurately', () => {
    const project: Project = createEmptyProject(undefined, newAxisTiming());
    const xilonenId = addActorFromBuild(project, xilonenScroll, '希诺宁');
    const kaeyaId = addActorFromBuild(project, kaeyaBuild, '凯亚');
    const barbaraId = addActorFromBuild(project, barbaraTtds, '芭芭拉');

    const choices = buildTimelineBuffChoices(project, kaeyaId);
    expect(choices.all.some(c => c.triggerKind === 'conditional')).toBe(true);
    expect(choices.all.some(c => c.triggerKind === 'event')).toBe(true);
    expect(choices.all.every(c => !c.label.includes('·') && !c.summary.includes('·'))).toBe(true);

    // Xilonen converted samples resistance shred is a permanent conditional target debuff (Pyro/Hydro/Cryo/Electro)
    const xilonenShred = choices.all.find(c =>
      c.actorId === xilonenId
      && c.triggerKind === 'conditional'
      && c.ref.id === 'xilonen.t1.converted-samples-resistance',
    );
    expect(xilonenShred).toBeDefined();

    // TTDS handoff buff from Barbara
    const ttdsChoice = choices.all.find(c => c.actorId === barbaraId && c.isHandoff);
    expect(ttdsChoice).toBeDefined();

    // Two Kaeya E hits: one inside [1000, 6000) and one outside at 9000ms
    const insideHitId = addSkillHit(project, kaeyaId, 'kaeya.skill', 0, 2000);
    const outsideHitId = addSkillHit(project, kaeyaId, 'kaeya.skill', 0, 9000);
    const beforeEval = evaluateTimeline(project);
    const dmgBefore = beforeEval.points.find(p => p.id === insideHitId)!.value!;
    const dmgOutsideBefore = beforeEval.points.find(p => p.id === outsideHitId)!.value!;
    expect(dmgBefore).toBeGreaterThan(0);

    // Add Xilonen conditional shred covering [1000, 6000)
    const shredRecordId = addTimelineBuffRecord(project, {
      actorId: xilonenId,
      ref: xilonenShred!.ref,
      startMs: 1000,
      durationMs: 5000,
    });
    const afterShred = evaluateTimeline(project);
    expect(afterShred.status).not.toBe('invalid');
    const dmgAfterShred = afterShred.points.find(p => p.id === insideHitId)!.value!;
    const dmgOutsideAfterShred = afterShred.points.find(p => p.id === outsideHitId)!.value!;
    expect(dmgAfterShred).toBeGreaterThan(dmgBefore);
    expect(dmgOutsideAfterShred).toBeCloseTo(dmgOutsideBefore, 4);

    // Add TTDS manual override from Barbara targeting Kaeya on [1000, 6000)
    const ttdsRecordId = addTimelineBuffRecord(project, {
      actorId: barbaraId,
      ref: ttdsChoice!.ref,
      startMs: 1000,
      durationMs: 5000,
      recipientId: kaeyaId,
    });
    const afterTtds = evaluateTimeline(project);
    expect(afterTtds.status).not.toBe('invalid');
    const dmgAfterTtds = afterTtds.points.find(p => p.id === insideHitId)!.value!;
    expect(dmgAfterTtds).toBeGreaterThan(dmgAfterShred);

    // Switching TTDS manual recipient to Xilonen removes TTDS bonus from Kaeya's hit
    editTimelineRecord(project, ttdsRecordId, {
      field: 'buffFact',
      key: BUFF_RECIPIENT_FACT_KEY,
      value: { kind: 'enum', value: xilonenId },
    });
    const afterReassign = evaluateTimeline(project);
    expect(afterReassign.points.find(p => p.id === insideHitId)!.value!).toBeCloseTo(dmgAfterShred, 4);

    // Extending Xilonen shred duration to 10000ms now covers the 9000ms hit too!
    editTimelineRecord(project, shredRecordId, { field: 'buffDuration', durationMs: 10000 });
    const afterExtend = evaluateTimeline(project);
    expect(afterExtend.points.find(p => p.id === outsideHitId)!.value!).toBeGreaterThan(dmgOutsideBefore);
  });

  it('produces real multiplier breakdown, active/inactive buff lists, and lock-safe inline edits for inspector', () => {
    const project: Project = createEmptyProject(undefined, newAxisTiming());
    const bennettId = addActorFromBuild(project, bennettNoblesse, '班尼特');
    const beidouId = addActorFromBuild(project, beidouBuild, '北斗');

    addSkillAction(project, bennettId, 'bennett.burst', 0);
    // Beidou Tidecaller (has counterCharge talent.input) with missing crit & reaction initially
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

    // Missing crit & reaction should be flagged in missingInputs
    expect(diagBefore.missingInputs.some(item => item.kind === 'crit')).toBe(true);
    expect(diagBefore.missingInputs.some(item => item.kind === 'reaction')).toBe(true);
    expect(diagBefore.talentInputs.some(input => input.id === 'counterCharge')).toBe(true);

    // Repair crit, reaction, and set counterCharge = 2 via axis.command()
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
    expect(repairedPoint.value).toBeGreaterThan(0);

    const repairedRecord = axis.project.timeline.find(r => r.id === hitId)!;
    const diagAfter = buildTimelineDamageDiagnosis(axis.project, axis.result, repairedRecord, repairedPoint);

    // Multiplier formula tree must be populated with real stages matching point.value
    expect(diagAfter.formulaTree).not.toBeNull();
    expect(diagAfter.formulaTree!.value).toBeCloseTo(repairedPoint.value!, 2);
    expect(diagAfter.formulaTree!.children?.length).toBeGreaterThanOrEqual(4);

    // Active buffs must include Noblesse 4pc with numeric readout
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

    // Unlock and sync sanity check
    editor.lockedLayers.damage = false;
    syncTimelineBuffEffects(axis.project);
    expect(projectSchema.safeParse(axis.project).success).toBe(true);
  });

  it('preserves independent recorded observations (targetsHit = 3) with no confirmedBuff and on autoExpand project load', async () => {
    const project: Project = createEmptyProject(undefined, { ...newAxisTiming(), autoExpand: true });
    const kaeyaId = addActorFromBuild(project, kaeyaBuild, '凯亚');
    await hydrateProjectActionStates(project);

    const validSourceRef = kaeyaBuild.character.calculation.bundle.sources[0]?.id;
    expect(validSourceRef).toBeTruthy();

    // Add Kaeya skill action + hit with recorded targetsHit = 3 and non-empty sourceRefs, with zero confirmedBuff records.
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

    // Direct sync with no confirmedBuff must preserve value, subject, provenance, and sourceRefs.
    syncTimelineBuffEffects(project);
    const afterDirectSync = subjectFacts(hitRec.damage!.facts, { kind: 'event' })?.targetsHit;
    expect(afterDirectSync).toEqual({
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

  it('tracks buff interval sources for full reversibility (delete, move, shorten, disable, re-expand) and overlapping intervals', async () => {
    const project: Project = createEmptyProject(undefined, newAxisTiming());
    const xilonenId = addActorFromBuild(project, xilonenScroll, '希诺宁');
    const kaeyaId = addActorFromBuild(project, kaeyaBuild, '凯亚');
    const barbaraId = addActorFromBuild(project, barbaraTtds, '芭芭拉');
    await hydrateProjectActionStates(project);

    const validSourceRef = kaeyaBuild.character.calculation.bundle.sources[0]?.id;
    const choices = buildTimelineBuffChoices(project, kaeyaId);
    const xilonenShred = choices.all.find(c =>
      c.actorId === xilonenId && c.ref.id === 'xilonen.t1.converted-samples-resistance',
    )!;
    const ttdsChoice = choices.all.find(c => c.actorId === barbaraId && c.isHandoff)!;
    expect(xilonenShred).toBeDefined();
    expect(ttdsChoice).toBeDefined();

    // Keep an unrelated TTDS interval [10000, 15000) that does NOT cover Kaeya E at 2000ms.
    addTimelineBuffRecord(project, {
      actorId: barbaraId,
      ref: ttdsChoice.ref,
      startMs: 10000,
      durationMs: 5000,
      recipientId: kaeyaId,
    });

    // Kaeya E action + derived/manual hit at 2000ms with an independent recorded targetsHit = 3 observation.
    addSkillAction(project, kaeyaId, 'kaeya.skill', 1700);
    const kaeyaHitId = addSkillHit(project, kaeyaId, 'kaeya.skill', 0, 2000);
    const hitRec = project.timeline.find(r => r.id === kaeyaHitId)!;
    hitRec.damage!.facts = [
      {
        subject: { kind: 'event' },
        values: {
          targetsHit: {
            value: { kind: 'quantity', unit: 'count', value: 3 },
            provenance: 'recorded',
            sourceRefs: validSourceRef ? [validSourceRef] : [],
          },
        },
      },
    ];

    const baselineDmg = evaluateTimeline(project).points.find(p => p.id === kaeyaHitId)!.value!;
    expect(baselineDmg).toBeGreaterThan(0);

    // Independent expectation: write Xilonen shred facts directly on a clean clone (no confirmedBuff sync).
    const expectedClone: Project = JSON.parse(JSON.stringify(project));
    const cloneHit = expectedClone.timeline.find(r => r.id === kaeyaHitId)!;
    putHitFact(cloneHit.damage!.facts ??= [], { kind: 'actor', id: xilonenId }, 'xilonen.sourceSamplesActive', { kind: 'boolean', value: true }, 'explicit');
    putHitFact(cloneHit.damage!.facts, { kind: 'target', id: 'target' }, 'xilonen.targetInSamplerRange', { kind: 'boolean', value: true }, 'explicit');
    const expectedShredDmg = evaluateTimeline(expectedClone).points.find(p => p.id === kaeyaHitId)!.value!;
    expect(expectedShredDmg).toBeGreaterThan(baselineDmg);

    // 1. Add Xilonen shred covering [1000, 6000) -> jumps to exact expectedShredDmg with traceable markers.
    const shredId = addTimelineBuffRecord(project, {
      actorId: xilonenId,
      ref: xilonenShred.ref,
      startMs: 1000,
      durationMs: 5000,
    });
    expect(evaluateTimeline(project).points.find(p => p.id === kaeyaHitId)!.value!).toBeCloseTo(expectedShredDmg, 10);
    const markerKey = buffFactMarkerKey({ kind: 'target', id: 'target' }, 'xilonen.targetInSamplerRange');
    expect(hitRec.facts?.[markerKey]?.value).toEqual({ kind: 'enum', value: shredId });

    // 2. Delete Xilonen shred while unrelated TTDS remains -> MUST revert to exact baselineDmg & preserve targetsHit = 3.
    deleteTimelineRecords(project, { recordIds: new Set([shredId]) });
    expect(evaluateTimeline(project).points.find(p => p.id === kaeyaHitId)!.value!).toBeCloseTo(baselineDmg, 10);
    expect(hitRec.facts).toBeUndefined();
    expect(subjectFacts(hitRec.damage!.facts, { kind: 'event' })?.targetsHit).toEqual({
      value: { kind: 'quantity', unit: 'count', value: 3 },
      provenance: 'recorded',
      sourceRefs: validSourceRef ? [validSourceRef] : [],
    });

    // 3. Move, shorten, disable, and re-expand reversibility.
    const shred2 = addTimelineBuffRecord(project, {
      actorId: xilonenId,
      ref: xilonenShred.ref,
      startMs: 1000,
      durationMs: 5000,
    });
    expect(evaluateTimeline(project).points.find(p => p.id === kaeyaHitId)!.value!).toBeCloseTo(expectedShredDmg, 10);

    // Move out of range [5000, 10000) -> reverts to baseline; move back -> restores shred.
    moveTimelineRecord(project, { recordId: shred2, nextTimeMs: 5000 });
    expect(evaluateTimeline(project).points.find(p => p.id === kaeyaHitId)!.value!).toBeCloseTo(baselineDmg, 10);
    moveTimelineRecord(project, { recordId: shred2, nextTimeMs: 1000 });
    expect(evaluateTimeline(project).points.find(p => p.id === kaeyaHitId)!.value!).toBeCloseTo(expectedShredDmg, 10);

    // Shorten to [1000, 1500) -> reverts to baseline; restore duration -> restores shred.
    editTimelineRecord(project, shred2, { field: 'buffDuration', durationMs: 500 });
    expect(evaluateTimeline(project).points.find(p => p.id === kaeyaHitId)!.value!).toBeCloseTo(baselineDmg, 10);
    editTimelineRecord(project, shred2, { field: 'buffDuration', durationMs: 5000 });
    expect(evaluateTimeline(project).points.find(p => p.id === kaeyaHitId)!.value!).toBeCloseTo(expectedShredDmg, 10);

    // Disable -> reverts to baseline; re-enable -> restores shred.
    editProjectBuff(project, { kind: 'toggle-revision', instanceIds: [], disabled: true, recordId: shred2 });
    expect(evaluateTimeline(project).points.find(p => p.id === kaeyaHitId)!.value!).toBeCloseTo(baselineDmg, 10);
    editProjectBuff(project, { kind: 'toggle-revision', instanceIds: [], disabled: false, recordId: shred2 });
    expect(evaluateTimeline(project).points.find(p => p.id === kaeyaHitId)!.value!).toBeCloseTo(expectedShredDmg, 10);

    // Re-expand while shred active -> stays at expectedShredDmg; delete + re-expand -> reverts to baseline.
    expandProjectActions(project);
    const expandedHitId = project.timeline.find(r => r.kind === 'damage' && r.actor === kaeyaId)!.id;
    expect(evaluateTimeline(project).points.find(p => p.id === expandedHitId)!.value!).toBeCloseTo(expectedShredDmg, 10);

    // 4. Two overlapping intervals writing the same fact: deleting one keeps the other effective!
    const shredOverlap = addTimelineBuffRecord(project, {
      actorId: xilonenId,
      ref: xilonenShred.ref,
      startMs: 1200,
      durationMs: 5000,
    });
    expect(evaluateTimeline(project).points.find(p => p.id === expandedHitId)!.value!).toBeCloseTo(expectedShredDmg, 10);
    deleteTimelineRecords(project, { recordIds: new Set([shred2]) });
    expect(evaluateTimeline(project).points.find(p => p.id === expandedHitId)!.value!).toBeCloseTo(expectedShredDmg, 10);

    // Deleting the second overlapping interval + re-expanding reverts cleanly to exact baseline.
    deleteTimelineRecords(project, { recordIds: new Set([shredOverlap]) });
    expandProjectActions(project);
    expect(evaluateTimeline(project).points.find(p => p.id === expandedHitId)!.value!).toBeCloseTo(baselineDmg, 10);

    // 5. Explicit manual override on a hit is preserved across buff sync, and clearing it restores active buff sync.
    const shred3 = addTimelineBuffRecord(project, {
      actorId: xilonenId,
      ref: xilonenShred.ref,
      startMs: 1000,
      durationMs: 5000,
    });
    editTimelineRecord(project, expandedHitId, {
      field: 'hitFact',
      subject: { kind: 'target', id: 'target' },
      key: 'xilonen.targetInSamplerRange',
      value: { kind: 'boolean', value: false },
    });
    syncTimelineBuffEffects(project);
    expect(evaluateTimeline(project).points.find(p => p.id === expandedHitId)!.value!).toBeCloseTo(baselineDmg, 10);
    // Clearing explicit override reverts to active interval shred3.
    editTimelineRecord(project, expandedHitId, {
      field: 'hitFact',
      subject: { kind: 'target', id: 'target' },
      key: 'xilonen.targetInSamplerRange',
      value: undefined,
    });
    expect(evaluateTimeline(project).points.find(p => p.id === expandedHitId)!.value!).toBeCloseTo(expectedShredDmg, 10);
    deleteTimelineRecords(project, { recordIds: new Set([shred3]) });
    expect(evaluateTimeline(project).points.find(p => p.id === expandedHitId)!.value!).toBeCloseTo(baselineDmg, 10);
  });

  it('syncs buffs and inspector edits on standalone reactionEvent hits (window inside vs outside)', async () => {
    const project: Project = createEmptyProject(undefined, newAxisTiming());
    const xilonenId = addActorFromBuild(project, xilonenScroll, '希诺宁');
    const kaeyaId = addActorFromBuild(project, kaeyaBuild, '凯亚');
    const jeanId = addActorFromBuild(project, jeanC2Build, '琴');
    addActorFromBuild(project, barbaraTtds, '芭芭拉');

    const rules = await getReactionCalculationBundle();
    const swirlInsideId = addTransformativeReaction(project, jeanId, 'swirl', 'cryo', 2000, rules);
    const swirlOutsideId = addTransformativeReaction(project, jeanId, 'swirl', 'cryo', 9000, rules);

    const beforeEval = evaluateTimeline(project);
    const baseInside = beforeEval.points.find(p => p.id === swirlInsideId)!.value!;
    const baseOutside = beforeEval.points.find(p => p.id === swirlOutsideId)!.value!;
    expect(baseInside).toBeGreaterThan(0);
    expect(baseOutside).toBeCloseTo(baseInside, 10);

    // Independent expectation by writing Xilonen facts directly to reactionEvent.facts on a clean clone.
    const expectedClone: Project = JSON.parse(JSON.stringify(project));
    const cloneInside = expectedClone.timeline.find(r => r.id === swirlInsideId)!;
    putHitFact(cloneInside.reactionEvent!.facts ??= [], { kind: 'actor', id: xilonenId }, 'xilonen.sourceSamplesActive', { kind: 'boolean', value: true }, 'explicit');
    putHitFact(cloneInside.reactionEvent!.facts, { kind: 'target', id: 'target' }, 'xilonen.targetInSamplerRange', { kind: 'boolean', value: true }, 'explicit');
    const expectedShredSwirl = evaluateTimeline(expectedClone).points.find(p => p.id === swirlInsideId)!.value!;
    expect(expectedShredSwirl).toBeGreaterThan(baseInside);

    const choices = buildTimelineBuffChoices(project, kaeyaId);
    const xilonenShred = choices.all.find(c =>
      c.actorId === xilonenId && c.ref.id === 'xilonen.t1.converted-samples-resistance',
    )!;
    const shredId = addTimelineBuffRecord(project, {
      actorId: xilonenId,
      ref: xilonenShred.ref,
      startMs: 1000,
      durationMs: 5000,
    });

    const afterEval = evaluateTimeline(project);
    expect(afterEval.status).not.toBe('invalid');
    const insideAfter = afterEval.points.find(p => p.id === swirlInsideId)!.value!;
    const outsideAfter = afterEval.points.find(p => p.id === swirlOutsideId)!.value!;
    expect(insideAfter).toBeCloseTo(expectedShredSwirl, 10);
    expect(outsideAfter).toBeCloseTo(baseOutside, 10);

    // Inspector diagnosis on standalone reactionEvent must produce multiplier tree + active buff readout + editable facts.
    const insideRec = project.timeline.find(r => r.id === swirlInsideId)!;
    const insidePoint = afterEval.points.find(p => p.id === swirlInsideId);
    const diag = buildTimelineDamageDiagnosis(project, afterEval, insideRec, insidePoint);
    expect(diag.formulaTree).not.toBeNull();
    expect(diag.formulaTree!.value).toBeCloseTo(expectedShredSwirl, 4);
    expect(diag.activeBuffs.length).toBeGreaterThan(0);

    // Inspector hitFact & effectApplication edits work directly on reactionEvent.
    editTimelineRecord(project, swirlInsideId, {
      field: 'hitFact',
      subject: { kind: 'target', id: 'target' },
      key: 'xilonen.targetInSamplerRange',
      value: { kind: 'boolean', value: false },
    });
    expect(evaluateTimeline(project).points.find(p => p.id === swirlInsideId)!.value!).toBeCloseTo(baseInside, 10);
    // Resetting explicit override restores the covering interval shred.
    editTimelineRecord(project, swirlInsideId, {
      field: 'hitFact',
      subject: { kind: 'target', id: 'target' },
      key: 'xilonen.targetInSamplerRange',
      value: undefined,
    });
    expect(evaluateTimeline(project).points.find(p => p.id === swirlInsideId)!.value!).toBeCloseTo(expectedShredSwirl, 10);

    const testAppId = JSON.stringify([xilonenId, 'builtin', 'test.explicit', null]);
    editTimelineRecord(project, swirlInsideId, {
      field: 'effectApplication',
      instanceId: testAppId,
      active: true,
    });
    expect(insideRec.reactionEvent?.effectApplications).toEqual([{ instanceId: testAppId, active: true }]);
    editTimelineRecord(project, swirlInsideId, {
      field: 'effectApplication',
      instanceId: testAppId,
      active: undefined,
    });
    expect(insideRec.reactionEvent?.effectApplications).toBeUndefined();

    // Deleting shred reverts standalone reaction inside window cleanly back to baseline.
    deleteTimelineRecords(project, { recordIds: new Set([shredId]) });
    expect(evaluateTimeline(project).points.find(p => p.id === swirlInsideId)!.value!).toBeCloseTo(baseInside, 10);
  });

  it('restores combat-event non-damage buffs (Jean C2 attack/move speed) in F3 picker and projects them on team lanes', () => {
    const project: Project = createEmptyProject(undefined, newAxisTiming());
    const jeanId = addActorFromBuild(project, jeanC2Build, '琴');
    const kaeyaId = addActorFromBuild(project, kaeyaBuild, '凯亚');

    const choices = buildTimelineBuffChoices(project, kaeyaId);
    const jeanC2 = choices.all.find(c =>
      c.actorId === jeanId && c.ref.id === 'jean.c2.peoples-aegis-speed',
    );
    expect(jeanC2).toBeDefined();
    expect(jeanC2!.triggerKind).toBe('event');
    expect(jeanC2!.recipientScope).toBe('team');
    expect(jeanC2!.durationMs).toBe(15000);

    const buffId = addTimelineBuffRecord(project, {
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

    // Bennett Q at 0ms -> Noblesse 4pc (+20% ATK team, 12s), which Kaeya Q WILL snapshot.
    addSkillAction(project, bennettId, 'bennett.burst', 0);
    // Jean C2 at 500ms -> attack/move speed team (15s), overlaps Kaeya Q capture at 1000ms but is NOT read by Kaeya Q capture!
    const jeanC2Choice = buildTimelineBuffChoices(project, kaeyaId).all.find(c =>
      c.actorId === jeanId && c.ref.id === 'jean.c2.peoples-aegis-speed',
    )!;
    const jeanC2Id = addTimelineBuffRecord(project, {
      actorId: jeanId,
      ref: jeanC2Choice.ref,
      startMs: 500,
    });

    // Kaeya Q cast at 1000ms + Kaeya Q icicle hit at 2000ms bound to Kaeya Q capture.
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

    // Noblesse ATK% was genuinely read by Kaeya Q's capture -> snapshot === true on Kaeya's lane.
    expect(kaeyaNoblesse!.snapshot).toBe(true);
    // Jean C2 overlapped the 1000ms capture timestamp but was NOT read by Kaeya Q's capture -> snapshot === false!
    expect(kaeyaJeanC2!.snapshot).toBe(false);
    // Bennett had no capture reading Noblesse -> snapshot === false on Bennett's lane!
    expect(bennettNoblesseBar!.snapshot).toBe(false);
  });

  it('converges record and buff bar selection transitions cleanly in axis-editor store', () => {
    const editor = useAxisEditorStore();
    editor.selectBuffBar('actor-1::buff-1', ['rec-buff-1']);
    expect(editor.selectedBuffBarId).toBe('actor-1::buff-1');
    expect(editor.selectedIds).toEqual(['rec-buff-1']);

    // Selecting a newly created action/record automatically clears selectedBuffBarId.
    editor.setSelection(['rec-action-2']);
    expect(editor.selectedBuffBarId).toBe('');
    expect(editor.selectedIds).toEqual(['rec-action-2']);

    // Selecting a derived (non-record) buff bar and then toggling a record also clears selectedBuffBarId.
    editor.selectBuffBar('actor-1::derived-buff', []);
    expect(editor.selectedBuffBarId).toBe('actor-1::derived-buff');
    expect(editor.selectedIds).toEqual([]);
    editor.toggleSelection('rec-action-2');
    expect(editor.selectedBuffBarId).toBe('');
    expect(editor.selectedIds).toEqual(['rec-action-2']);
  });
});
