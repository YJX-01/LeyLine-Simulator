import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { computed, ref } from 'vue';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import {
  clonePlain,
  createDefaultEnemy,
  evaluateTimeline,
  grantedBuildEffects,
  inferOnFieldActorAt,
  spawnActionChildren,
  spawnBuffsForRecords,
  spawnStatesForRecords,
  splitTimelineBuffInterval,
} from '@leyline/engine';
import { getCharacterActions, getReactionCalculationBundle } from '@leyline/game-data';
import {
  characterHitRef,
  projectSchema,
  subjectFacts,
  type Build,
  type CalculationBundle,
  type Project,
  type StateOverride,
} from '@leyline/schema';
import { storageKeyFor } from '@leyline/schema/version';
import {
  applyStateOverrideEdit,
  applyTimelineCutAtCursor,
  buildActorActionPalette,
  buildTimelineBuffChoices,
  buildTimelineBuffInspection,
  buildTimelineSnippetFromSelection,
  buildTimelineStateCardView,
  collectActiveBuffSnapshotsAt,
  copyTimelineRecords,
  createProjectFromTeam,
  deleteTimelineRecords,
  editTimelineRecord,
  listActorStateVariables,
  moveTimelineRecord,
  pasteTimelineRecords,
  pasteTimelineSnippet,
  projectTimelineBuffBars,
  projectTimelineView,
  resolveTimelineCutTargets,
  runBatchCloneSelection,
  runBatchDeleteSelection,
  runBatchShiftSelection,
  runMoveRecord,
  runPasteClipboard,
  runQuickAddAction,
  runRepeatTimelineSelection,
  shiftSelectionRecords,
  ungroupTimelineRecord,
} from '../../src/web/src/features/timeline/domain';
import {
  addQuickAction,
  addTimelineBuff,
  buildTimelineDamageDiagnosis,
  defaultTimelineShortcutBindings,
  editProjectBuff,
  eventToShortcutCombo,
  findShortcutConflicts,
  removeTimelineBuffsForActor,
  resolveClipVisualSpans,
  TIMELINE_MAX_MS,
  TIMELINE_SHORTCUT_DEFS,
} from '../../src/web/src/entities/project/timeline';
import { packDocument } from '../../src/web/src/shared/lib/content-document';
import { createTimelineContextMenuHandlers, type ActiveContextMenu } from '../../src/web/src/features/timeline/composables/context-menu-handlers';
import { createTimelineEditorRecordActions } from '../../src/web/src/features/timeline/composables/editor-record-actions';
import { createTimelineEditorStateBuffActions } from '../../src/web/src/features/timeline/composables/editor-state-buff-actions';
import { createTimelineKeydownHandler } from '../../src/web/src/features/timeline/composables/keyboard-shortcuts';
import { hydrateProjectActorActions } from '../../src/web/src/entities/combat/project/hydration';
import { setDamageSelected } from '../../src/web/src/entities/combat/project/mutations';
import type { AxisRequest, AxisResponse } from '../../src/web/src/entities/project/timeline/timeline-task';
import {
  addActorFromBuild,
  addParticlePickup,
  addSelectedHit,
  addSkillAction,
  addSkillHit,
  addSingleContributorReaction,
  commitTeamDraftActors,
  createEmptyProject,
  importProject,
  removeProjectActor,
} from '../../src/web/src/entities/combat/project/mutations';
import { getAxisRecovery, resetMemoryVaultForTests, setAxisRecovery } from '../../src/web/src/entities/account/storage/account-vault';
import type { DesktopBridge } from '../../src/web/src/shared/platform/desktop';
import { useAccountStore } from '../../src/web/src/entities/account/stores/account';
import { useTimelineEditorStore } from '../../src/web/src/entities/project/stores/timeline-editor';
import { useTimelineProjectStore } from '../../src/web/src/entities/project/stores/timeline-project';
import { useTimelinePreferencesStore } from '../../src/web/src/entities/project/stores/timeline-preferences';
import { useCalculatorSessionStore } from '../../src/web/src/entities/project/stores/calculator-session';
import { attachFourPieceSet, loadTestBuild } from '../helpers/timeline-fixtures';

const adapters = vi.hoisted(() => ({
  bridge: undefined as DesktopBridge | undefined,
  download: vi.fn(),
  failAxisWrite: false,
  axisWriteCount: 0,
}));

vi.mock('../../src/web/src/shared/platform/desktop', () => ({ getDesktopBridge: () => adapters.bridge }));
vi.mock('../../src/web/src/shared/lib/download', () => ({ downloadJson: adapters.download }));
vi.mock('../../src/web/src/entities/account/storage/account-vault', async importOriginal => {
  const actual = await importOriginal<typeof import('../../src/web/src/entities/account/storage/account-vault')>();
  return {
    ...actual,
    setAxisRecovery: (accountId: string, content: string) => {
      adapters.axisWriteCount++;
      if (adapters.failAxisWrite) throw new Error('QuotaExceededError');
      actual.setAxisRecovery(accountId, content);
    },
  };
});

let kaeya: Build;
let bennettNoblesse: Build;
let kazuhaVv: Build;
let barbaraTtds: Build;
let beidou: Build;
let jean: Build;
let vesna: Build;
let reactionRules: CalculationBundle;
let pinia: ReturnType<typeof createPinia>;

beforeAll(async () => {
  const [rawKaeya, rawBennett, rawKazuha, rawBarbara, rawBeidou, rawJean, rawVesna, rules] = await Promise.all([
    loadTestBuild('kaeya', 'favoniussword'),
    loadTestBuild('bennett', 'favoniussword', { constellation: 1 }),
    loadTestBuild('kaedeharakazuha', 'favoniussword'),
    loadTestBuild('barbara', 'thrillingtalesofdragonslayers'),
    loadTestBuild('beidou', 'favoniusgreatsword'),
    loadTestBuild('jean', 'favoniussword', { constellation: 2 }),
    loadTestBuild('vesna', 'favoniussword'),
    getReactionCalculationBundle(),
  ]);
  [bennettNoblesse, kazuhaVv] = await Promise.all([
    attachFourPieceSet(rawBennett, 'noblesseoblige'),
    attachFourPieceSet(rawKazuha, 'viridescentvenerer'),
  ]);
  kaeya = rawKaeya;
  barbaraTtds = rawBarbara;
  beidou = rawBeidou;
  jean = rawJean;
  vesna = rawVesna;
  reactionRules = rules;
});

beforeEach(() => {
  resetMemoryVaultForTests();
  adapters.bridge = undefined;
  adapters.download.mockReset();
  adapters.failAxisWrite = false;
  adapters.axisWriteCount = 0;
  pinia = createPinia();
  setActivePinia(pinia);
  vi.stubGlobal('Worker', undefined);
});

afterEach(() => {
  disposePinia(pinia);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function makeStoreCtx(store: ReturnType<typeof useTimelineProjectStore>, editor: ReturnType<typeof useTimelineEditorStore>) {
  return () => ({
    project: store.project,
    selectedIds: editor.selectedIds.length ? editor.selectedIds : store.selectedId ? [store.selectedId] : [],
    lockedLayers: editor.lockedLayers,
    customDurations: editor.customDurations,
    command: (edit: (draft: Project) => void, options?: { skipSpawn?: boolean; skipBuffSpawn?: boolean; skipStateSpawn?: boolean }) =>
      store.command(edit, options),
    applySelection: (ids: string[], activeId?: string) => {
      editor.setSelection(ids);
      store.selectedId = activeId ?? ids[0] ?? '';
    },
  });
}

describe('timeline creation, expansion, NLE grouping, and undo/redo', () => {
  it('steps quick actions at 0ms cadence with 100ms default switches, spawns one-shot children, and exports matching engine totals', async () => {
    const team = createEmptyProject('team-src');
    team.enemy = createDefaultEnemy(100);
    const axisProj = createProjectFromTeam('示例队', team);
    const kid = addActorFromBuild(axisProj, structuredClone(kaeya), '凯亚');
    const bid = addActorFromBuild(axisProj, structuredClone(bennettNoblesse), '班尼特');
    const n1 = addQuickAction(axisProj, { actorId: kid, kind: 'normal', timeMs: 0, comboStep: 1 });
    const n2 = addQuickAction(axisProj, { actorId: kid, kind: 'normal', timeMs: n1.nextCursorMs, comboStep: n1.nextComboStep });
    const ca = addQuickAction(axisProj, { actorId: kid, kind: 'charged', timeMs: n2.nextCursorMs, comboStep: n2.nextComboStep });
    const sk = addQuickAction(axisProj, { actorId: kid, kind: 'skill', timeMs: ca.nextCursorMs, comboStep: ca.nextComboStep });
    expect([n1, n2, ca, sk].map(res => axisProj.timeline.find(r => r.id === res.recordId)!.timeMs)).toEqual([0, 260, 540, 1080]);

    // Manual switch and cross-actor smart switch advance by the 100ms default swap duration without overlapping the next action.
    const manualSwitch = addQuickAction(axisProj, { actorId: bid, kind: 'switch', timeMs: sk.nextCursorMs, comboStep: 1 });
    const manualSwitchRec = axisProj.timeline.find(r => r.id === manualSwitch.recordId)!;
    expect(manualSwitchRec.timeMs).toBe(sk.nextCursorMs);
    expect(manualSwitch.nextCursorMs).toBe(manualSwitchRec.timeMs + 100);

    const smartSkill = addQuickAction(axisProj, { actorId: kid, kind: 'skill', timeMs: manualSwitch.nextCursorMs, comboStep: 1 });
    expect(smartSkill.switchRecordId).toBeDefined();
    const smartSwitchRec = axisProj.timeline.find(r => r.id === smartSkill.switchRecordId)!;
    const smartActionRec = axisProj.timeline.find(r => r.id === smartSkill.recordId)!;
    expect(smartSwitchRec.timeMs).toBe(manualSwitchRec.timeMs + 100);
    expect(smartActionRec.timeMs).toBe(smartSwitchRec.timeMs + 100);
    expect(smartSwitchRec.order).toBeLessThan(smartActionRec.order);

    // Compact clip span layout preserves a 1px seam between adjacent blocks without overshooting short clips.
    const spans = resolveClipVisualSpans(
      [
        { id: 'swap', row: 0, startPx: 14, endPx: 16 },
        { id: 'n1', row: 0, startPx: 16, endPx: 25 },
        { id: 'n2', row: 0, startPx: 25, endPx: 34 },
        { id: 'solo', row: 1, startPx: 16, endPx: 18 },
      ],
      { minUnconstrainedPx: 4, minCrowdedPx: 2, gapPx: 1 },
    );
    expect(spans.get('swap')).toBe(1);
    expect(spans.get('n1')).toBe(8);
    expect(spans.get('n2')).toBe(9);
    expect(spans.get('solo')).toBe(4);

    // Odette C2 E/Q auto-selects stellar-conduct (preferring conduct over swirl when Electro & Anemo coexist) and spawns matching C2 shred.
    const [odetteC2, danicaC0, vesnaC0] = await Promise.all([
      loadTestBuild('odette', 'favoniussword', { constellation: 2 }),
      loadTestBuild('danica', 'wastergreatsword', { constellation: 0 }),
      loadTestBuild('vesna', 'favoniussword', { constellation: 0 }),
    ]);
    const checkOdetteAutoShred = async (teammates: Build[], expectedVariant: string, expectedShred: string, forbiddenShred: string) => {
      const proj = createEmptyProject(`odette-${expectedVariant}`);
      proj.enemy = createDefaultEnemy(100);
      const oid = addActorFromBuild(proj, structuredClone(odetteC2), '奥黛塔');
      for (const mate of teammates) addActorFromBuild(proj, structuredClone(mate), mate.character.identity.name);
      await hydrateProjectActorActions(proj);
      const skillRes = addQuickAction(proj, { actorId: oid, kind: 'skill', timeMs: 0, comboStep: 1, explicitAnchor: true });
      const burstRes = addQuickAction(proj, { actorId: oid, kind: 'burst', timeMs: 2000, comboStep: 1, explicitAnchor: true });
      expect(proj.timeline.find(r => r.id === skillRes.recordId)!.actionVariant).toBe(expectedVariant);
      expect(proj.timeline.find(r => r.id === burstRes.recordId)!.actionVariant).toBe(expectedVariant);
      const skillBuffs = spawnBuffsForRecords(proj, [skillRes.recordId]).map(b => b.buff.id);
      const burstBuffs = spawnBuffsForRecords(proj, [burstRes.recordId]).map(b => b.buff.id);
      expect(skillBuffs).toContain(expectedShred);
      expect(skillBuffs).not.toContain(forbiddenShred);
      expect(burstBuffs).toContain(expectedShred);
      expect(burstBuffs).not.toContain(forbiddenShred);
    };
    await checkOdetteAutoShred([danicaC0], 'stellar-conduct', 'odette.c2.mirror-shred-electro', 'odette.c2.mirror-shred-anemo');
    await checkOdetteAutoShred([vesnaC0], 'stellar-swirl', 'odette.c2.mirror-shred-anemo', 'odette.c2.mirror-shred-electro');
    await checkOdetteAutoShred([danicaC0, vesnaC0], 'stellar-conduct', 'odette.c2.mirror-shred-electro', 'odette.c2.mirror-shred-anemo');

    // Declarative summon-duration shreds on Mitya C2, Linnea A1 (E/Q), and Lauma E auto-spawn without character-specific code.
    const [mityaC2, linneaC0, laumaC0] = await Promise.all([
      loadTestBuild('mitya', 'favoniuscodex', { constellation: 2 }),
      loadTestBuild('linnea', 'favoniuswarbow', { constellation: 0 }),
      loadTestBuild('lauma', 'favoniuscodex', { constellation: 0 }),
    ]);
    const shredProj = createEmptyProject('summon-shreds');
    shredProj.enemy = createDefaultEnemy(100);
    const mId = addActorFromBuild(shredProj, structuredClone(mityaC2), '米提亚');
    const liId = addActorFromBuild(shredProj, structuredClone(linneaC0), '莉奈娅');
    const laId = addActorFromBuild(shredProj, structuredClone(laumaC0), '菈乌玛');
    await hydrateProjectActorActions(shredProj);
    const mSkill = addQuickAction(shredProj, { actorId: mId, kind: 'skill', timeMs: 0, comboStep: 1, explicitAnchor: true });
    const liSkill = addQuickAction(shredProj, { actorId: liId, kind: 'skill', timeMs: 1000, comboStep: 1, explicitAnchor: true });
    const liBurst = addQuickAction(shredProj, { actorId: liId, kind: 'burst', timeMs: 2000, comboStep: 1, explicitAnchor: true });
    const laSkill = addQuickAction(shredProj, { actorId: laId, kind: 'skill', timeMs: 3000, comboStep: 1, explicitAnchor: true });
    expect(spawnBuffsForRecords(shredProj, [mSkill.recordId]).map(b => b.buff.id)).toContain('mitya.c2.polar-field-shred');
    expect(spawnBuffsForRecords(shredProj, [liSkill.recordId]).map(b => b.buff.id)).toEqual([
      'linnea.a0.lumi-geo-shred',
      'linnea.a0.lumi-full-moonsign-shred',
    ]);
    expect(spawnBuffsForRecords(shredProj, [liBurst.recordId]).map(b => b.buff.id)).toEqual([
      'linnea.a0.lumi-geo-shred',
      'linnea.a0.lumi-full-moonsign-shred',
    ]);
    expect(spawnBuffsForRecords(shredProj, [laSkill.recordId]).map(b => b.buff.id)).toContain('lauma.frostgrove-shred');

    // Manual durationOverrideMs on a fieldSwitch still snaps subsequent chained actions within the 1ms window to startMs + override.
    const overrideSwitch = addQuickAction(axisProj, { actorId: bid, kind: 'switch', timeMs: 4000, comboStep: 1, explicitAnchor: true });
    axisProj.timeline.find(r => r.id === overrideSwitch.recordId)!.durationOverrideMs = 250;
    const afterOverride = addQuickAction(axisProj, { actorId: bid, kind: 'skill', timeMs: 4251, comboStep: 1 });
    expect(axisProj.timeline.find(r => r.id === afterOverride.recordId)!.timeMs).toBe(4250);

    const store = useTimelineProjectStore();
    const editor = useTimelineEditorStore();
    const base = createEmptyProject('nle-axis');
    base.enemy = createDefaultEnemy();
    const actorId = addActorFromBuild(base, structuredClone(kaeya), '凯亚');
    store.replaceProject(base);

    const ctx = makeStoreCtx(store, editor);
    const qa = runQuickAddAction(ctx(), { actorId, kind: 'skill', timeMs: 0, comboStep: 1, explicitAnchor: true });
    expect(qa.status).toBe('applied');
    const actionId = qa.result!.recordId;
    const hit = store.project.timeline.find(r => r.derivedFrom?.actionRecordId === actionId && r.kind === 'damage')!;
    expect(hit).toBeDefined();

    store.command(draft => {
      draft.timeline.find(r => r.id === hit.id)!.damage!.crit = 'critical';
      moveTimelineRecord(draft, { recordId: hit.id, nextTimeMs: 360 });
      spawnActionChildren(draft, [actionId]);
    }, { skipSpawn: true, skipBuffSpawn: true });
    expect(store.project.timeline.find(r => r.id === hit.id)?.timeOverrideMs).toBe(360);

    // Export & reopen matches evaluated total damage exactly.
    const expectedTotal = evaluateTimeline(store.project).totalValue;
    expect(expectedTotal).not.toBeNull();
    const reopened = importProject(JSON.stringify(packDocument('axis', store.project)));
    expect(evaluateTimeline(reopened).totalValue).toBeCloseTo(expectedTotal!, 6);

    // Single delete of derived hit stays deleted across reopen and restores cleanly on undo.
    editor.setSelection([hit.id]);
    expect(runBatchDeleteSelection(ctx()).status).toBe('applied');
    expect(store.project.timeline.some(r => r.id === hit.id)).toBe(false);
    expect(importProject(JSON.stringify(packDocument('axis', store.project))).timeline.filter(r => r.kind === 'damage')).toHaveLength(0);
    store.undo();
    expect(store.project.timeline.find(r => r.id === hit.id)?.damage?.crit).toBe('critical');
  });

  it('enforces parent-child grouping, paste/clone remapping, ungroup, and locked-layer guards', () => {
    const project = createEmptyProject('group-axis');
    project.enemy = createDefaultEnemy();
    project.buffs = [];
    const kid = addActorFromBuild(project, structuredClone(kaeya), '凯亚');
    const actorDef = project.candidate.actors[0].character;
    const e1 = addSkillAction(project, kid, 'kaeya.skill', 1000);
    const h1 = addSkillHit(project, kid, 'kaeya.skill', 0, 1280, { crit: 'expected', reaction: 'none' });
    const h1Rec = project.timeline.find(r => r.id === h1)!;
    h1Rec.provenance = 'derived';
    h1Rec.derivedFrom = { actionRecordId: e1, slotKey: 'hit:0', ordinal: 0 };
    h1Rec.sourceEventIds = [e1];
    const p1 = 'particle-e1';
    project.timeline.push({
      id: p1,
      actor: kid,
      kind: 'state-change',
      definition: actorDef,
      timeMs: 2200,
      order: 50,
      provenance: 'derived',
      derivedFrom: { actionRecordId: e1, slotKey: 'particle:0', ordinal: 0 },
      sourceEventIds: [e1],
      derivedParticle: { element: 'cryo', countMin: 2, countMax: 3, expectedCount: 2.67, spawnMs: 1280, sourceKind: 'hit' },
    });
    const firstGrant = grantedBuildEffects(kaeya)[0];
    const b1 = addTimelineBuff(project, { actorId: kid, ref: firstGrant.effect.buff ?? firstGrant.effect.identity, startMs: 1000, durationMs: 12000, parentId: e1 });
    setDamageSelected(project, h1, true);

    const store = useTimelineProjectStore();
    const editor = useTimelineEditorStore();
    store.replaceProject(project);
    const ctx = makeStoreCtx(store, editor);

    // Move parent shifts hit, particle, and buff preserving spacing.
    expect(runMoveRecord(ctx(), e1, 2000).status).toBe('applied');
    expect(store.project.timeline.find(r => r.id === h1)!.timeMs).toBe(2280);
    expect(store.project.timeline.find(r => r.id === p1)!.derivedParticle!.spawnMs).toBe(2280);
    expect(store.project.buffs!.find(b => b.id === b1)!.startMs).toBe(2000);

    // Locked damage layer blocks moving parent group without mutating state.
    editor.lockedLayers.damage = true;
    expect(runMoveRecord(ctx(), e1, 2500)).toMatchObject({ status: 'locked', blockedLayers: ['damage'] });
    editor.lockedLayers.damage = false;

    // Copy & paste group preserves offsets and remaps parent IDs without duplicating children.
    const clip = copyTimelineRecords(store.project, new Set([e1]))!;
    const pasted = runPasteClipboard(ctx(), clip, 8000);
    expect(pasted.status).toBe('applied');
    expect(pasted.pastedIds).toHaveLength(4);
    const pastedAct = store.project.timeline.find(r => pasted.pastedIds.includes(r.id) && r.kind === 'action')!;
    const pastedHit = store.project.timeline.find(r => pasted.pastedIds.includes(r.id) && r.kind === 'damage')!;
    expect(pastedHit.derivedFrom?.actionRecordId).toBe(pastedAct.id);
    expect(store.project.objective.damageIds).toContain(pastedHit.id);

    editor.setSelection([pastedAct.id]);
    const cloned = runBatchCloneSelection(ctx());
    expect(cloned.clonedIds).toHaveLength(4);

    // Duration override and ungroup detach hit cleanly from former parent.
    store.command(draft => {
      editTimelineRecord(draft, e1, { field: 'durationOverrideMs', value: 900 });
      expect(draft.timeline.find(r => r.id === e1)?.durationOverrideMs).toBe(900);
      expect(ungroupTimelineRecord(draft, h1)).toBe(true);
      editTimelineRecord(draft, p1, { field: 'ungroup' });
    }, { skipSpawn: true, skipBuffSpawn: true });
    expect(runMoveRecord(ctx(), e1, 2600).status).toBe('applied');
    expect(store.project.timeline.find(r => r.id === h1)!.timeMs).toBe(2280);
    expect(store.project.buffs!.find(b => b.id === b1)!.startMs).toBe(2600);

    // Deleting former parent cascades buff but keeps ungrouped hit/particle.
    editor.setSelection([e1]);
    expect(runBatchDeleteSelection(ctx()).status).toBe('applied');
    expect(store.project.timeline.some(r => r.id === h1)).toBe(true);
    expect(store.project.buffs!.some(b => b.id === b1)).toBe(false);

    // Group shift keeps selection spacing clean.
    shiftSelectionRecords(store.project, new Set([h1, p1]), 200);
    expect(store.project.timeline.find(r => r.id === h1)!.timeMs).toBe(2480);

    // Pickup dependency order clamped cleanly at 3600000ms limit.
    const pickup = addParticlePickup(store.project, kid, h1, 2481);
    const pClip = copyTimelineRecords(store.project, new Set([h1, pickup]))!;
    pClip.records.reverse();
    const [picked, src] = pasteTimelineRecords(store.project, pClip, 3600000);
    const rows = store.project.timeline.filter(r => [picked, src].includes(r.id));
    expect(rows[0].order).toBeGreaterThan(rows[1].order);
    expect(projectSchema.safeParse(store.project).success).toBe(true);
  });

  it('enforces stateOverride parent-child grouping, layer locks, paste splitting, ungroup, and cascade delete', () => {
    const project = createEmptyProject('state-group-axis');
    project.enemy = createDefaultEnemy();
    project.buffs = [];
    const kid = addActorFromBuild(project, structuredClone(kaeya), '凯亚');
    const e1 = addSkillAction(project, kid, 'kaeya.skill', 1000);
    const eOther = addSkillAction(project, kid, 'kaeya.skill', 7000);
    const finiteState: StateOverride = {
      id: 'st-finite',
      actor: kid,
      stateKey: 'test.flag',
      startMs: 1000,
      endMs: 3000,
      parentId: e1,
      value: { kind: 'boolean', value: true },
    };
    const openState: StateOverride = {
      id: 'st-open',
      actor: kid,
      stateKey: 'test.open',
      startMs: 1000,
      parentId: e1,
      value: { kind: 'boolean', value: true },
    };
    const otherParentedState: StateOverride = {
      id: 'st-other',
      actor: kid,
      stateKey: 'test.flag',
      startMs: 7000,
      endMs: 12000,
      parentId: eOther,
      value: { kind: 'boolean', value: false },
    };
    project.stateOverrides = [finiteState, openState, otherParentedState];

    const store = useTimelineProjectStore();
    const editor = useTimelineEditorStore();
    store.replaceProject(project);
    const ctx = makeStoreCtx(store, editor);

    // Moving parent shifts both finite and open-ended child stateOverrides in lockstep.
    expect(runMoveRecord(ctx(), e1, 2000).status).toBe('applied');
    expect(store.project.stateOverrides!.find(s => s.id === 'st-finite')).toMatchObject({
      startMs: 2000,
      endMs: 4000,
      parentId: e1,
    });
    const movedOpen = store.project.stateOverrides!.find(s => s.id === 'st-open')!;
    expect(movedOpen.startMs).toBe(2000);
    expect(movedOpen.endMs).toBeUndefined();
    expect(movedOpen.parentId).toBe(e1);

    // Locking state layer blocks parent move and delete when parent owns child stateOverrides.
    editor.lockedLayers.state = true;
    expect(runMoveRecord(ctx(), e1, 2500)).toMatchObject({ status: 'locked', blockedLayers: ['state'] });
    editor.setSelection([e1]);
    expect(runBatchDeleteSelection(ctx())).toMatchObject({ status: 'locked', blockedLayers: ['state'] });
    editor.lockedLayers.state = false;

    // Copy & paste packs child stateOverrides, remaps parentId, and splits overlapping parented bar:
    // front segment keeps original parentId while split-off tail clears parentId.
    const clip = copyTimelineRecords(store.project, new Set([e1]))!;
    expect(clip.stateOverrides).toHaveLength(2);
    const pasted = runPasteClipboard(ctx(), clip, 8000);
    expect(pasted.status).toBe('applied');
    const pastedAct = store.project.timeline.find(r => pasted.pastedIds.includes(r.id) && r.kind === 'action')!;
    const pastedStates = store.project.stateOverrides!.filter(s => pasted.pastedIds.includes(s.id));
    expect(pastedStates).toHaveLength(2);
    expect(pastedStates.every(s => s.parentId === pastedAct.id)).toBe(true);
    const pastedFinite = pastedStates.find(s => s.stateKey === 'test.flag')!;
    expect(pastedFinite).toMatchObject({ startMs: 8000, endMs: 10000, value: { kind: 'boolean', value: true } });
    const pastedOpen = pastedStates.find(s => s.stateKey === 'test.open')!;
    expect(pastedOpen.startMs).toBe(8000);
    expect(pastedOpen.endMs).toBeUndefined();

    const frontSeg = store.project.stateOverrides!.find(s => s.id === 'st-other')!;
    expect(frontSeg).toMatchObject({ startMs: 7000, endMs: 8000, parentId: eOther, value: { kind: 'boolean', value: false } });
    const tailSeg = store.project.stateOverrides!.find(s => s.stateKey === 'test.flag' && s.startMs === 10000)!;
    expect(tailSeg).toMatchObject({ startMs: 10000, endMs: 12000, value: { kind: 'boolean', value: false } });
    expect(tailSeg.parentId).toBeUndefined();

    // Standalone ungroup clears parentId and detaches the state bar from subsequent parent moves.
    store.command(draft => {
      expect(applyStateOverrideEdit(draft, { kind: 'ungroup', id: 'st-open' })).toEqual({ changed: true });
    }, { skipSpawn: true, skipBuffSpawn: true, skipStateSpawn: true });
    expect(store.project.stateOverrides!.find(s => s.id === 'st-open')?.parentId).toBeUndefined();
    expect(runMoveRecord(ctx(), e1, 2600).status).toBe('applied');
    expect(store.project.stateOverrides!.find(s => s.id === 'st-open')?.startMs).toBe(2000);
    expect(store.project.stateOverrides!.find(s => s.id === 'st-finite')).toMatchObject({ startMs: 2600, endMs: 4600 });

    // Deleting parent cascade-deletes grouped children while keeping ungrouped state bars, with no resurrection on evaluateTimeline.
    editor.setSelection([e1]);
    expect(runBatchDeleteSelection(ctx()).status).toBe('applied');
    expect(store.project.stateOverrides!.some(s => s.id === 'st-finite')).toBe(false);
    expect(store.project.stateOverrides!.some(s => s.id === 'st-open')).toBe(true);
    const snapshotAfterDelete = clonePlain(store.project.stateOverrides);
    evaluateTimeline(store.project);
    expect(store.project.stateOverrides).toEqual(snapshotAfterDelete);
    expect(projectSchema.safeParse(store.project).success).toBe(true);
  });

  it('preserves comboStep progression and stance auto-transitions/resets during daily authoring', async () => {
    const [tartaglia, kaeyaActions, tartagliaActions] = await Promise.all([
      loadTestBuild('tartaglia', 'favoniuswarbow'),
      getCharacterActions({ namespace: 'builtin', id: 'kaeya' }),
      getCharacterActions({ namespace: 'builtin', id: 'tartaglia' }),
    ]);
    const project = createEmptyProject('daily-authoring-axis');
    project.enemy = createDefaultEnemy();
    const kid = addActorFromBuild(project, structuredClone(kaeya), '凯亚');
    const tid = addActorFromBuild(project, structuredClone(tartaglia), '达达利亚');
    project.actorActions = [
      { actorId: kid, actions: kaeyaActions! },
      { actorId: tid, actions: tartagliaActions! },
    ];

    const store = useTimelineProjectStore();
    const editor = useTimelineEditorStore();
    const preferences = useTimelinePreferencesStore();
    store.replaceProject(project);
    store.actorId = kid;

    const statusHint = ref('');
    const actions = createTimelineEditorRecordActions({
      session: {
        axis: store,
        editor,
        preferences,
        feedback: {
          error: ref(''),
          statusHint: computed({ get: () => statusHint.value, set: value => { statusHint.value = value; } }),
        },
      },
      selection: {
        onFieldActorId: computed(() => inferOnFieldActorAt(store.project, editor.cursorMs)),
        selectedSkillId: ref(''),
        hitIndex: ref(0),
      },
      batchContext: makeStoreCtx(store, editor),
    });

    // Repeated quick-add normal auto-progresses a1 -> a2 -> a3 -> ... and cycles back cleanly to a1.
    const expectedVariants = ['a1', 'a2', 'a3', 'a4', 'a5', 'a1'];
    const recordedVariants: (string | undefined)[] = [];
    for (let i = 0; i < expectedVariants.length; i++) {
      actions.handleQuickAction('normal');
      const created = store.project.timeline.find(r => r.id === store.selectedId)!;
      recordedVariants.push(created.actionVariant);
    }
    expect(recordedVariants).toEqual(expectedVariants);
    expect(editor.comboStep).toBe(2);

    // Direct addQuickAction also auto-progresses comboStep a1 -> a2 -> a3.
    const directProj = createEmptyProject('direct-combo');
    const directKid = addActorFromBuild(directProj, structuredClone(kaeya), '凯亚');
    directProj.actorActions = [{ actorId: directKid, actions: kaeyaActions! }];
    const d1 = addQuickAction(directProj, { actorId: directKid, kind: 'normal', timeMs: 0, comboStep: 1 });
    const d2 = addQuickAction(directProj, { actorId: directKid, kind: 'normal', timeMs: d1.nextCursorMs, comboStep: d1.nextComboStep });
    const d3 = addQuickAction(directProj, { actorId: directKid, kind: 'normal', timeMs: d2.nextCursorMs, comboStep: d2.nextComboStep });
    expect([d1, d2, d3].map(r => directProj.timeline.find(rec => rec.id === r.recordId)!.actionVariant)).toEqual(['a1', 'a2', 'a3']);

    // Stance enters on E (entersOnActionIds), switches palette normals to melee, and exits on recast (exitsOnActionIds).
    actions.selectActorSmart(tid);
    actions.handleQuickAction('skill');
    expect(editor.actorStances[tid]).toBe('melee');
    expect(editor.comboStep).toBe(1);
    const meleePalette = buildActorActionPalette(store.project, tid, editor.actorStances[tid] ?? null, editor.comboStep);
    expect(meleePalette.activeStanceId).toBe('melee');
    expect(meleePalette.l2Core.find(slot => slot.slotId === 'normal')?.options[0].shortLabel).toBe('特A1');

    actions.handleSelectPaletteAction({
      key: 'tartaglia.skill.recast',
      actionId: 'tartaglia.skill.recast',
      variant: 'recast',
      kind: 'skill',
      quickKind: 'skill',
      label: 'E2',
      shortLabel: 'E2',
      channel: null,
      isStanceModified: false,
    });
    expect(editor.actorStances[tid]).toBeUndefined();

    // Re-entering stance and switching to another character resets previous actor stance to default.
    actions.handleQuickAction('skill');
    expect(editor.actorStances[tid]).toBe('melee');
    actions.handleQuickAction('switch', undefined, kid);
    expect(editor.actorStances[tid]).toBeUndefined();
  });

  it('hydrates character-actions, cleans mismatched actorActions, and reports inventory occupancy conflicts', async () => {
    const project = createEmptyProject('states-axis');
    project.enemy = createDefaultEnemy();
    const vid = addActorFromBuild(project, structuredClone(vesna), '薇斯纳');
    await hydrateProjectActorActions(project);
    expect(project.actorActions?.some(s => s.actorId === vid)).toBe(true);

    commitTeamDraftActors(project, [{ ...project.candidate.actors[0], name: '凯亚', build: structuredClone(kaeya) }]);
    expect(project.actorActions?.some(s => s.actorId === vid)).toBe(false);

    // Duplicate inventory occupancy conflict detection across actors.
    const sharedBuild = structuredClone(kaeya);
    sharedBuild.sets = [...bennettNoblesse.sets];
    sharedBuild.artifacts = [{
      id: 'dup-fl',
      setId: 'noblesseoblige',
      slot: 'flower',
      rarity: 5,
      level: 20,
      mainStat: 'hp',
      substats: [{ stat: 'critRate', value: 0.05 }],
      inventory: { accountId: 'acc-1', itemId: 'dup-fl' },
      sourceRefs: [],
    }];
    const conflictProj = createEmptyProject('conflict-axis');
    addActorFromBuild(conflictProj, structuredClone(sharedBuild));
    addActorFromBuild(conflictProj, structuredClone(sharedBuild));
    expect(evaluateTimeline(conflictProj).feasibility?.[0].status).toBe('conflict');
    conflictProj.candidate.actors[1].build!.artifacts[0].inventory!.accountId = 'acc-2';
    expect(evaluateTimeline(conflictProj).feasibility?.[0].status).toBe('pass');
  });
});

describe('unified project.buffs, inspector diagnosis, and cursor snapshots', () => {
  it('supports buff CRUD without mutating damage records and exposes cursor snapshots & diagnosis', () => {
    const project = createEmptyProject('buff-axis');
    project.enemy = createDefaultEnemy();
    const bennettId = addActorFromBuild(project, structuredClone(bennettNoblesse), '班尼特');
    const kaeyaId = addActorFromBuild(project, structuredClone(kaeya), '凯亚');
    const kazuhaId = addActorFromBuild(project, structuredClone(kazuhaVv), '万叶');
    const barbaraId = addActorFromBuild(project, structuredClone(barbaraTtds), '芭芭拉');
    const beidouId = addActorFromBuild(project, structuredClone(beidou), '北斗');
    addActorFromBuild(project, structuredClone(jean), '琴');

    const benQ = addSkillAction(project, bennettId, 'bennett.burst', 0);
    spawnBuffsForRecords(project, [benQ]);
    const kaeyaHit = addSkillHit(project, kaeyaId, 'kaeya.skill', 0, 2000, { crit: 'expected', reaction: 'none' });
    const hitSnapshot = JSON.stringify(project.timeline.find(r => r.id === kaeyaHit));

    const choices = buildTimelineBuffChoices(project, kaeyaId);
    const ttdsChoice = choices.all.find(c => c.actorId === barbaraId && c.isHandoff)!;
    const ttdsId = addTimelineBuff(project, { actorId: barbaraId, ref: ttdsChoice.ref, startMs: 1000, durationMs: 5000, recipientId: kaeyaId });
    expect(moveTimelineRecord(project, { recordId: ttdsId, nextTimeMs: 1500 })).toBe(true);
    editProjectBuff(project, { kind: 'set-recipient', id: ttdsId, recipientId: kazuhaId });
    editProjectBuff(project, { kind: 'set-recipient', id: ttdsId, recipientId: kaeyaId });
    editProjectBuff(project, { kind: 'toggle-revision', instanceIds: [], disabled: true, recordId: ttdsId });
    expect(project.buffs!.find(b => b.id === ttdsId)?.disabled).toBe(true);
    editProjectBuff(project, { kind: 'toggle-revision', instanceIds: [], disabled: false, recordId: ttdsId });
    expect(JSON.stringify(project.timeline.find(r => r.id === kaeyaHit))).toBe(hitSnapshot);

    const evaluated = evaluateTimeline(project);
    const view = projectTimelineView(project, evaluated);
    const ttdsBar = view.byActor.get(kaeyaId)!.buffs.find(b => b.recordId === ttdsId)!;
    const ttdsInspect = buildTimelineBuffInspection(project, evaluated, ttdsBar);
    expect(ttdsInspect.recipientSpec?.recipientId).toBe(kaeyaId);
    expect(view.byActor.get(bennettId)!.buffs.some(b => b.category === 'artifact' && b.scope === 'team')).toBe(true);

    // Cursor active buff snapshot uses half-open interval [startMs, endMs).
    const active = collectActiveBuffSnapshotsAt(project, evaluated, 2500, { actorId: kaeyaId });
    expect(active.timed.some(item => item.bar.recordId === ttdsId)).toBe(true);
    expect(collectActiveBuffSnapshotsAt(project, evaluated, 6500, { actorId: kaeyaId }).timed.some(item => item.bar.recordId === ttdsId)).toBe(false);

    // Permanent buff endMs matches projectTimelineView when an action durationOverrideMs extends past 12000ms.
    const extendedProject = structuredClone(project);
    extendedProject.timeline.find(r => r.id === benQ)!.durationOverrideMs = 14500;
    const extendedEval = evaluateTimeline(extendedProject);
    const extendedView = projectTimelineView(extendedProject, extendedEval, undefined, undefined, { showPermanentBuffs: true });
    const extendedBuffView = projectTimelineBuffBars(extendedProject, extendedEval, { showPermanentBuffs: true });
    expect(extendedView.durationMs).toBe(17500);
    expect(extendedBuffView.durationMs).toBe(extendedView.durationMs);
    const viewPerm = [
      ...extendedView.globalBuffs,
      ...[...extendedView.byActor.values()].flatMap(lane => lane.buffs),
    ].filter(bar => bar.meta.permanent);
    const buffViewPerm = [
      ...extendedBuffView.globalBuffs,
      ...[...extendedBuffView.byActor.values()].flat(),
    ].filter(bar => bar.meta.permanent);
    expect(buffViewPerm.length).toBeGreaterThan(0);
    expect(buffViewPerm.map(bar => [bar.id, bar.endMs])).toEqual(viewPerm.map(bar => [bar.id, bar.endMs]));
    expect(buffViewPerm.every(bar => bar.endMs === extendedView.durationMs)).toBe(true);

    // On-field inference matches switch records.
    const switchActor = addActorFromBuild(project, structuredClone(kaeya), '替补');
    project.timeline.push({ id: 'sw-1', actor: switchActor, kind: 'state-change', timeMs: 3000, order: 99, fieldSwitch: { crit: null, reaction: null } });
    expect(inferOnFieldActorAt(project, 3500)).toBe(switchActor);

    // Inspector damage diagnosis + inline fact edit + layer lock protection.
    const beidouHit = addSkillHit(project, beidouId, beidou.character.talents.find(t => t.category === 'skill')!.id, 0, 1500, { crit: 'expected', reaction: 'none' });
    const axis = useTimelineProjectStore();
    const editor = useTimelineEditorStore();
    axis.replaceProject(project);
    const beforePt = axis.result.points.find(p => p.id === beidouHit)!;
    axis.command(draft => {
      editTimelineRecord(draft, beidouHit, { field: 'hitFact', subject: { kind: 'event' }, key: 'counterCharge', value: { kind: 'quantity', unit: 'count', value: 2 } });
    });
    const afterPt = axis.result.points.find(p => p.id === beidouHit)!;
    expect(afterPt.value).toBeGreaterThan(beforePt.value!);
    const diag = buildTimelineDamageDiagnosis(axis.project, axis.result, axis.project.timeline.find(r => r.id === beidouHit)!, afterPt);
    expect(diag.formulaTree?.value).toBeCloseTo(afterPt.value!, 2);

    editor.lockedLayers.damage = true;
    expect(() => axis.command(draft => editTimelineRecord(draft, beidouHit, { field: 'crit', value: 'critical' }))).toThrow('锁定');
    editor.lockedLayers.damage = false;

    // Removing actor cleans its owned buffs; standalone reactionEvent accepts inspector facts.
    const swirlId = addSingleContributorReaction(project, kaeyaId, 'swirl', 'cryo', 2000, reactionRules);
    editTimelineRecord(project, swirlId, { field: 'hitFact', subject: { kind: 'target', id: 'target' }, key: 'customFlag', value: { kind: 'boolean', value: true } });
    expect(subjectFacts(project.timeline.find(r => r.id === swirlId)?.reactionEvent?.facts, { kind: 'target', id: 'target' })?.customFlag?.value)
      .toEqual({ kind: 'boolean', value: true });
    removeTimelineBuffsForActor(project, barbaraId);
    expect(project.buffs!.some(b => b.actorId === barbaraId)).toBe(false);
    removeProjectActor(project, switchActor);
    expect(project.timeline.some(r => r.id === 'sw-1')).toBe(false);

    // Locked action stays intact while unlocked hit shifts.
    const lockedCheck = runBatchShiftSelection({
      project,
      selectedIds: [benQ, kaeyaHit],
      lockedLayers: { action: true, damage: false, buffs: false, energy: false, state: false },
      command: edit => edit(project),
      applySelection: () => {},
    }, 300);
    expect(lockedCheck).toMatchObject({ status: 'applied', count: 1 });
  });

  it('builds compact state cards with unlocked deduplicated linked buffs and removes all enum action states', async () => {
    const inspectStateCard = async (characterId: string, weaponId: string, stateKey: string, constellation = 0) => {
      const [build, actions] = await Promise.all([
        loadTestBuild(characterId, weaponId, { constellation }),
        getCharacterActions({ namespace: 'builtin', id: characterId }),
      ]);
      const project = createEmptyProject(`state-card-${characterId}-${constellation}`);
      const actorId = addActorFromBuild(project, build);
      if (actions) project.actorActions = [{ actorId, actions }];
      const variable = listActorStateVariables(project, actorId).find(v => v.key === stateKey)!;
      expect(variable, `missing state variable ${characterId}:${stateKey}`).toBeDefined();
      return buildTimelineStateCardView(project, actorId, variable);
    };

    // Anastasya C0 / C1 / C4 / C6: loveBlessing and honorBlessing stay isolated, deduplicated, and free of locked constellations or numbers.
    const anaExpected: Record<number, { love: string; honor: string }> = {
      0: {
        love: '关联增益：致新世界全队星烁、荣勋',
        honor: '关联增益：荣勋',
      },
      1: {
        love: '关联增益：致新世界全队星烁、一命荣勋',
        honor: '关联增益：一命荣勋',
      },
      4: {
        love: '关联增益：致新世界全队星烁、二命慈爱星烁暴伤、四命荣勋',
        honor: '关联增益：二命荣耀130%大权、四命荣勋',
      },
      6: {
        love: '关联增益：致新世界全队星烁、二命慈爱星烁暴伤、四命荣勋、六命慈爱全队擢升',
        honor: '关联增益：二命荣耀130%大权、四命荣勋、六命荣耀自身擢升',
      },
    };
    for (const c of [0, 1, 4, 6]) {
      const love = await inspectStateCard('anastasya', 'favoniuswarbow', 'anastasya.loveBlessing', c);
      const honor = await inspectStateCard('anastasya', 'favoniuswarbow', 'anastasya.honorBlessing', c);
      expect(love.valueText).toContain('影响');
      expect(honor.valueText).toContain('影响');
      expect(love.note).toBe(anaExpected[c].love);
      expect(honor.note).toBe(anaExpected[c].honor);
      expect(love.note).not.toContain('荣耀');
      expect(honor.note).not.toContain('慈爱');
      expect(love.note).not.toMatch(/[+\-×]\d/);
      expect(honor.note).not.toMatch(/[+\-×]\d/);
    }

    // Danica C0 / C2 / C6: falls back to factLabel, deduplicates priority combat buffs, and skips negated branches & non-damage buffs.
    const danicaExpected: Record<number, { guard: string; cleaner: string }> = {
      0: {
        guard: '关联增益：Q御前全队加攻、御前自身加攻',
        cleaner: '关联增益：Q清扫荡除大权',
      },
      2: {
        guard: '关联增益：御前自身加攻、一命Q御前加攻翻倍',
        cleaner: '关联增益：一命Q清扫大权强化、二命清扫祝歌加值',
      },
      6: {
        guard: '关联增益：御前自身加攻、一命Q御前加攻翻倍、六命御前前台星超导',
        cleaner: '关联增益：一命Q清扫大权强化、二命清扫祝歌加值、六命清扫荡除双暴',
      },
    };
    for (const c of [0, 2, 6]) {
      const guard = await inspectStateCard('danica', 'favoniusgreatsword', 'danica.guardForm', c);
      const cleaner = await inspectStateCard('danica', 'favoniusgreatsword', 'danica.cleanerForm', c);
      expect(guard.valueText).toBe('处于侍者形态「御前护卫」');
      expect(cleaner.valueText).toBe('处于侍者形态「清扫者」');
      expect(guard.note).toBe(danicaExpected[c].guard);
      expect(cleaner.note).toBe(danicaExpected[c].cleaner);
      expect(cleaner.note).not.toContain('二命祝歌自身加值');
    }

    // Arataki Itto oniKingActive: highlights Geo infusion and links burst without flattening 8 resistance rows.
    const ittoCard = await inspectStateCard('aratakiitto', 'wastergreatsword', 'aratakiitto.oniKingActive', 0);
    expect(ittoCard.valueText).toContain('岩元素伤害');
    expect(ittoCard.note).toBe('关联增益：Q防御转攻击');
    expect(ittoCard.note).not.toContain('抗性');

    // Diona tap/hold shield booleans expose their fact descriptions without leaking hidden non-damage shield-absorption buffs.
    const dionaTap = await inspectStateCard('diona', 'favoniuswarbow', 'diona.icyPawsTapShield', 0);
    const dionaHold = await inspectStateCard('diona', 'favoniuswarbow', 'diona.icyPawsHoldShield', 0);
    expect(dionaTap.valueText).toBe('猫爪冻冻点按护盾');
    expect(dionaHold.valueText).toBe('猫爪冻冻长按护盾');
    expect(dionaTap.note).toBeUndefined();
    expect(dionaHold.note).toBeUndefined();

    // Regression guard: no character action state machine in src/game-data/data/actions defines an enum state variable.
    const actionsDir = join(process.cwd(), 'src/game-data/data/actions');
    const actionFiles = readdirSync(actionsDir).filter(name => name.endsWith('.json'));
    expect(actionFiles.length).toBeGreaterThan(0);
    const enumStates: string[] = [];
    for (const file of actionFiles) {
      const actions = JSON.parse(readFileSync(join(actionsDir, file), 'utf8')) as {
        character?: { id: string };
        calculation?: { bundle?: { stateMachines?: { states?: { key: string; type?: { kind?: string } }[] }[] } };
      };
      for (const sm of actions.calculation?.bundle?.stateMachines ?? []) {
        for (const state of sm.states ?? []) {
          if (state.type?.kind === 'enum') enumStates.push(`${actions.character?.id ?? file}:${state.key}`);
        }
      }
    }
    expect(enumStates).toEqual([]);
  });

  it('deduplicates timeline buff choices, aggregates conditional tiers without dead switches, and edits numeric buff facts', async () => {
    const [anaC6, xianyun, furinaC2] = await Promise.all([
      loadTestBuild('anastasya', 'favoniuswarbow', { constellation: 6 }),
      loadTestBuild('xianyun', 'favoniuscodex'),
      loadTestBuild('furina', 'favoniussword', { constellation: 2 }),
    ]);

    const anaTeam = createEmptyProject('ana-timeline-choices');
    anaTeam.enemy = createDefaultEnemy();
    const anaId = addActorFromBuild(anaTeam, anaC6, '安娜丝塔夏');
    addActorFromBuild(anaTeam, structuredClone(kaeya), '凯亚');
    addActorFromBuild(anaTeam, structuredClone(jean), '琴');
    addActorFromBuild(anaTeam, structuredClone(vesna), '薇斯纳');

    const anaAccoladeIds = buildTimelineBuffChoices(anaTeam, anaId).all
      .filter(c => c.ref.id.includes('accolades'))
      .map(c => c.ref.id);
    expect(anaAccoladeIds).toEqual(expect.arrayContaining(['anastasya.c4.accolades-self', 'anastasya.c4.accolades-team']));
    expect(anaAccoladeIds.some(id => id.includes('.a1.') || id.includes('.c1.'))).toBe(false);

    const xianyunProj = createEmptyProject('xianyun-tiers');
    const xianyunId = addActorFromBuild(xianyunProj, xianyun);
    const pinion = buildTimelineBuffChoices(xianyunProj, xianyunId).all.find(c => c.ref.id === 'xianyun.a0.storm-pinion-crit');
    expect(pinion?.display.valueText).toContain('暴击率 +4%（满层 +10%）');

    // Overlapping honor accolades (unsealed -> atomic set-facts seal) + Grace prerequisite suppression.
    const setupAnastasyaSkill = async (proj: Project, actorId: string, actionId: string) => {
      await hydrateProjectActorActions(proj);
      const def = proj.actorActions!.find(s => s.actorId === actorId)!.actions.actions.find(a => a.id === actionId)!;
      proj.timeline.push({ id: actionId, actor: actorId, timeMs: 0, order: 0, kind: 'action', actionId: def.id, ...(def.skillId ? { skillId: def.skillId } : {}) });
      spawnBuffsForRecords(proj, [actionId]);
      spawnStatesForRecords(proj, [actionId]);
      addSelectedHit(proj, actorId, characterHitRef(anaC6.character, 'anastasya.burst.param14'), 2000, { crit: 'expected', reaction: 'none' });
      return proj.buffs!.find(b => b.buff.id === 'anastasya.c4.accolades-self')!;
    };

    const selfBuff = await setupAnastasyaSkill(anaTeam, anaId, 'anastasya.skill.hold');
    // Anastasya uses 2 stances (常态 / 强化态): hold enters honor, tap exits honor; L3 特E and Q follow the active stance.
    const anaBasePalette = buildActorActionPalette(anaTeam, anaId, null, 1);
    expect(anaBasePalette.stances.map(s => [s.id, s.label])).toEqual([['__base__', '常态'], ['honor', '强化态']]);
    expect(anaBasePalette.stances[1].entersOnActionIds).toEqual(['anastasya.skill.hold']);
    expect(anaBasePalette.stances[1].exitsOnActionIds).toEqual(['anastasya.skill.tap']);
    expect(anaBasePalette.l3Specials.find(s => s.slotId === 'special-skill')?.options.map(o => o.actionId)).toEqual(['anastasya.skill.triumph']);
    expect(anaBasePalette.l2Core.find(s => s.slotId === 'burst')?.options.map(o => o.actionId)).toEqual(['anastasya.burst.love']);
    const anaHonorPalette = buildActorActionPalette(anaTeam, anaId, 'honor', 1);
    expect(anaHonorPalette.l3Specials.find(s => s.slotId === 'special-skill')?.options.map(o => o.actionId)).toEqual([
      'anastasya.skill.doom',
      'anastasya.skill.doom.2',
      'anastasya.skill.doom.3',
    ]);
    expect(anaHonorPalette.l2Core.find(s => s.slotId === 'burst')?.options.map(o => o.actionId)).toEqual(['anastasya.burst.honor']);
    const unsealedEval = evaluateTimeline(anaTeam);
    const unsealedBar = projectTimelineBuffBars(anaTeam, unsealedEval).byActor.get(anaId)!.find(b => b.recordId === selfBuff.id)!;
    const unsealed = buildTimelineBuffInspection(anaTeam, unsealedEval, unsealedBar);
    expect(unsealed.activeTierLabel).toBe('常规（未封存）');
    expect(unsealed.card.metaTag).toBe('常规（未封存）');
    expect(unsealed.card.valueText).toContain('暴击伤害 +15.6%');
    expect(unsealed.card.valueText).toContain('攻击力 +19.5%');
    expect(unsealed.tierSpec?.tiers.every(t => t.facts.length === 1 && t.facts[0].key === 'anastasya.sealed')).toBe(true);

    const cursorSelf = collectActiveBuffSnapshotsAt(anaTeam, unsealedEval, 2000, { actorId: anaId })
      .timed.find(item => item.bar.recordId === selfBuff.id)!;
    expect(cursorSelf.inspection.card.source).toBe('安娜丝塔夏');
    expect(cursorSelf.inspection.activeTierLabel).toBe('常规（未封存）');

    editProjectBuff(anaTeam, { kind: 'set-facts', id: selfBuff.id, facts: [{ key: 'anastasya.sealed', value: { kind: 'boolean', value: true } }] });
    const sealedEval = evaluateTimeline(anaTeam);
    const sealed = buildTimelineBuffInspection(
      anaTeam,
      sealedEval,
      projectTimelineBuffBars(anaTeam, sealedEval).byActor.get(anaId)!.find(b => b.recordId === selfBuff.id)!,
    );
    expect(sealed.activeTierLabel).toBe('荣耀封存');
    expect(sealed.card.valueText).toContain('暴击伤害 +62.4%');
    expect(sealed.card.valueText).toContain('攻击力 +39%');
    expect(sealed.card.valueText).toContain('元素精通 +156');

    const loveProj = createEmptyProject('ana-love-accolades');
    loveProj.enemy = createDefaultEnemy();
    const loveAnaId = addActorFromBuild(loveProj, anaC6, '安娜丝塔夏');
    const loveSelfBuff = await setupAnastasyaSkill(loveProj, loveAnaId, 'anastasya.skill.tap');
    const loveEval = evaluateTimeline(loveProj);
    const loveInspect = buildTimelineBuffInspection(
      loveProj,
      loveEval,
      projectTimelineBuffBars(loveProj, loveEval).byActor.get(loveAnaId)!.find(b => b.recordId === loveSelfBuff.id)!,
    );
    expect(loveInspect.tierSpec).toBeUndefined();
    expect(loveInspect.factSpecs?.some(f => f.key === 'anastasya.sealed')).toBeFalsy();

    // Numeric Buff-local fact editing (Furina C2 fanfarePoints).
    const furinaProj = createEmptyProject('furina-fanfare-edit');
    furinaProj.enemy = createDefaultEnemy();
    const furinaId = addActorFromBuild(furinaProj, furinaC2, '芙宁娜');
    const fanfareId = addTimelineBuff(furinaProj, { actorId: furinaId, ref: { namespace: 'builtin', id: 'furina.fanfare' }, startMs: 0, durationMs: 18000 });
    const furinaHitId = addSkillHit(furinaProj, furinaId, 'furina.skill', 0, 2000, { crit: 'expected', reaction: 'none' });
    editProjectBuff(furinaProj, {
      kind: 'set-facts',
      id: fanfareId,
      facts: [
        { key: 'furina.fanfarePoints', value: { kind: 'quantity', unit: 'scalar', value: 0 } },
        { key: 'furina.excessFanfare', value: { kind: 'quantity', unit: 'scalar', value: 0 } },
      ],
    });
    const lowEval = evaluateTimeline(furinaProj);
    const fanfareInspect = buildTimelineBuffInspection(
      furinaProj,
      lowEval,
      projectTimelineBuffBars(furinaProj, lowEval).byActor.get(furinaId)!.find(b => b.recordId === fanfareId)!,
    );
    expect(fanfareInspect.factSpecs?.find(f => f.key === 'furina.fanfarePoints')?.max).toBe(400);
    const lowDmg = lowEval.points.find(p => p.id === furinaHitId)?.value ?? 0;

    editProjectBuff(furinaProj, { kind: 'set-fact', id: fanfareId, key: 'furina.fanfarePoints', value: { kind: 'quantity', unit: 'scalar', value: 400 } });
    const highDmg = evaluateTimeline(furinaProj).points.find(p => p.id === furinaHitId)?.value ?? 0;
    expect(lowDmg).toBeGreaterThan(0);
    expect(highDmg).toBeGreaterThan(lowDmg);
  });

  it('filters buff choices, inspects editable controls, deduplicates specific permanents, and snapshots real cursor facts', async () => {
    const [
      arlecchinoC6,
      clorindeC4,
      odetteC6,
      anaC6,
      barbaraDreams,
      furinaBuild,
      mavuikaBuild,
      mualaniBuild,
      heizouC6,
      skirkBuild,
      neferBuild,
      monaC6,
      shenheC4,
      kinichBuild,
      dehyaC6,
      naviaC2,
      sigewinneBuild,
      sayuC2,
      hutaoC2,
      zibaiC6,
    ] = await Promise.all([
      loadTestBuild('arlecchino', 'favoniuslance', { constellation: 6 }),
      loadTestBuild('clorinde', 'favoniussword', { constellation: 4 }),
      loadTestBuild('odette', 'splendoroftranquilwaters', { constellation: 6 }),
      loadTestBuild('anastasya', 'favoniuswarbow', { constellation: 6 }),
      loadTestBuild('barbara', 'athousandfloatingdreams'),
      loadTestBuild('furina', 'favoniussword'),
      loadTestBuild('mavuika', 'favoniusgreatsword'),
      loadTestBuild('mualani', 'favoniuscodex'),
      loadTestBuild('shikanoinheizou', 'favoniuscodex', { constellation: 6 }),
      loadTestBuild('skirk', 'favoniussword'),
      loadTestBuild('nefer', 'favoniuscodex'),
      loadTestBuild('mona', 'favoniuscodex', { constellation: 6 }),
      loadTestBuild('shenhe', 'favoniuslance', { constellation: 4 }),
      loadTestBuild('kinich', 'favoniusgreatsword'),
      loadTestBuild('dehya', 'favoniusgreatsword', { constellation: 6 }),
      loadTestBuild('navia', 'favoniusgreatsword', { constellation: 2 }),
      loadTestBuild('sigewinne', 'favoniuswarbow'),
      loadTestBuild('sayu', 'favoniusgreatsword', { constellation: 2 }),
      loadTestBuild('hutao', 'favoniuslance', { constellation: 2 }),
      loadTestBuild('zibai', 'favoniussword', { constellation: 6 }),
    ]);

    // 1. buildTimelineBuffChoices excludes state-track-owned and hit-input-owned buffs, while exposing migrated timed-stack, split, and query buffs.
    const choicesProj = createEmptyProject('hydrated-choice-filter');
    const arleId = addActorFromBuild(choicesProj, arlecchinoC6, '阿蕾奇诺');
    const cloId = addActorFromBuild(choicesProj, clorindeC4, '克洛琳德');
    const vesnaId = addActorFromBuild(choicesProj, structuredClone(vesna), '薇斯纳');
    const odetteId = addActorFromBuild(choicesProj, odetteC6, '奥黛特');
    const anaId = addActorFromBuild(choicesProj, anaC6, '安娜丝塔夏');
    const furinaId = addActorFromBuild(choicesProj, furinaBuild, '芙宁娜');
    const mavuikaId = addActorFromBuild(choicesProj, mavuikaBuild, '玛薇卡');
    const mualaniId = addActorFromBuild(choicesProj, mualaniBuild, '玛拉妮');
    const heizouId = addActorFromBuild(choicesProj, heizouC6, '鹿野院平藏');
    const skirkId = addActorFromBuild(choicesProj, skirkBuild, '丝柯克');
    const neferId = addActorFromBuild(choicesProj, neferBuild, '奈芙尔');
    const monaId = addActorFromBuild(choicesProj, monaC6, '莫娜');
    const shenheId = addActorFromBuild(choicesProj, shenheC4, '申鹤');
    const kinichId = addActorFromBuild(choicesProj, kinichBuild, '基尼奇');
    const dehyaId = addActorFromBuild(choicesProj, dehyaC6, '迪希雅');
    const naviaId = addActorFromBuild(choicesProj, naviaC2, '娜维娅');
    const sigeId = addActorFromBuild(choicesProj, sigewinneBuild, '希格雯');
    const sayuId = addActorFromBuild(choicesProj, sayuC2, '早柚');
    const hutaoId = addActorFromBuild(choicesProj, hutaoC2, '胡桃');
    const zibaiId = addActorFromBuild(choicesProj, zibaiC6, '兹白');
    await hydrateProjectActorActions(choicesProj);
    const choiceIds = (actorId: string) => new Set(buildTimelineBuffChoices(choicesProj, actorId).all.map(c => c.ref.id));

    expect(choiceIds(arleId).has('arlecchino.c6.burst-bond')).toBe(false);
    expect(choiceIds(arleId).has('arlecchino.t0.masque-red-death')).toBe(false);
    expect(choiceIds(cloId).has('clorinde.c4.last-light-pact')).toBe(false);
    expect(choiceIds(vesnaId).has('vesna.discipline.effect')).toBe(false);

    expect(choiceIds(furinaId).has('furina.salon-allies')).toBe(false);
    expect(choiceIds(mavuikaId).has('mavuika.fighting-spirit-slash')).toBe(false);
    expect(choiceIds(mualaniId).has('mualani.bite-target-decay')).toBe(false);
    expect(choiceIds(mualaniId).has('mualani.full-charge-base')).toBe(false);
    expect(choiceIds(heizouId).has('shikanoinheizou.c6.declension-crit')).toBe(false);
    expect(choiceIds(skirkId).has('skirk.serpent-guile-2')).toBe(false);
    expect(choiceIds(neferId).has('nefer.phantasm-veil')).toBe(false);

    expect(choiceIds(odetteId).has('odette.a1.splendor-reaction-damage')).toBe(true);
    expect(choiceIds(odetteId).has('odette.c2.splendor-attack')).toBe(true);
    expect(choiceIds(odetteId).has('splendoroftranquilwaters.teammate-hp-change')).toBe(true);
    expect(choiceIds(anaId).has('anastasya.c4.accolades-self')).toBe(true);
    expect(choiceIds(anaId).has('anastasya.c4.accolades-team')).toBe(true);

    expect(choiceIds(monaId).has('mona.c6-rhetoric')).toBe(true);
    expect(choiceIds(shenheId).has('shenhe.c4-frost')).toBe(true);
    expect(choiceIds(kinichId).has('kinich.a1.hunter-experience')).toBe(true);
    expect(choiceIds(mualaniId).has('mualani.a1.wavechaser-hp')).toBe(true);
    expect(choiceIds(dehyaId).has('dehya.c6.lioness-crit')).toBe(true);
    expect(choiceIds(dehyaId).has('dehya.c6.lioness-crit-rate')).toBe(false);
    expect(choiceIds(naviaId).has('navia.c2.shrapnel-crit')).toBe(true);
    expect(choiceIds(sigeId).has('sigewinne.skill.bubble-charge')).toBe(true);
    expect(choiceIds(sayuId).has('sayu.c2.hold-kick')).toBe(true);
    expect(choiceIds(hutaoId).has('hutao.c2.blood-blossom-hp')).toBe(true);
    expect(choiceIds(zibaiId).has('zibai.c6-stride-elevation')).toBe(true);

    // Adding migrated / query buffs exposes numeric stackSpec/factSpecs and edits real damage.
    const editProj = createEmptyProject('buff-control-edit');
    editProj.enemy = createDefaultEnemy();
    const eMonaId = addActorFromBuild(editProj, monaC6, '莫娜');
    const eSigeId = addActorFromBuild(editProj, sigewinneBuild, '希格雯');
    const eNaviaId = addActorFromBuild(editProj, naviaC2, '娜维娅');
    await hydrateProjectActorActions(editProj);
    const monaBuffId = addTimelineBuff(editProj, { actorId: eMonaId, ref: { namespace: 'builtin', id: 'mona.c6-rhetoric' }, startMs: 0, endMs: 8000 });
    const sigeBuffId = addTimelineBuff(editProj, { actorId: eSigeId, ref: { namespace: 'builtin', id: 'sigewinne.skill.bubble-charge' }, startMs: 0, endMs: 8000 });
    const naviaBuffId = addTimelineBuff(editProj, { actorId: eNaviaId, ref: { namespace: 'builtin', id: 'navia.c2.shrapnel-crit' }, startMs: 0, endMs: 8000 });
    const monaHitId = addSelectedHit(editProj, eMonaId, characterHitRef(monaC6.character, 'mona.normal.param5'), 1000, { crit: 'expected', reaction: 'none' });
    const sigeHitId = addSelectedHit(editProj, eSigeId, characterHitRef(sigewinneBuild.character, 'sigewinne.skill.param1'), 1000, { crit: 'expected', reaction: 'none' });
    const naviaHitId = addSelectedHit(editProj, eNaviaId, characterHitRef(naviaC2.character, 'navia.skill.param1'), 1000, { crit: 'expected', reaction: 'none' });

    const setAndRead = (buffId: string, actorId: string, hitId: string, key: string, value: number) => {
      editProjectBuff(editProj, { kind: 'set-fact', id: buffId, key, value: { kind: 'quantity', unit: 'count', value } });
      const evalRes = evaluateTimeline(editProj);
      const bar = projectTimelineBuffBars(editProj, evalRes).byActor.get(actorId)!.find(b => b.recordId === buffId)!;
      const inspect = buildTimelineBuffInspection(editProj, evalRes, bar);
      return { inspect, damage: evalRes.points.find(p => p.id === hitId)?.value ?? 0 };
    };
    const mona0 = setAndRead(monaBuffId, eMonaId, monaHitId, 'mona.c6SlideSeconds', 0);
    const mona3 = setAndRead(monaBuffId, eMonaId, monaHitId, 'mona.c6SlideSeconds', 3);
    expect(mona3.inspect.stackSpec?.key).toBe('mona.c6SlideSeconds');
    expect(mona3.damage).toBeGreaterThan(mona0.damage);

    const sige0 = setAndRead(sigeBuffId, eSigeId, sigeHitId, 'sigewinne.bubbleTier', 0);
    const sige2 = setAndRead(sigeBuffId, eSigeId, sigeHitId, 'sigewinne.bubbleTier', 2);
    expect(sige2.inspect.factSpecs?.some(f => f.key === 'sigewinne.bubbleTier')).toBe(true);
    expect(sige2.damage).toBeGreaterThan(sige0.damage);

    const navia0 = setAndRead(naviaBuffId, eNaviaId, naviaHitId, 'navia.crystalShrapnelSpent', 0);
    const navia3 = setAndRead(naviaBuffId, eNaviaId, naviaHitId, 'navia.crystalShrapnelSpent', 3);
    expect(navia3.inspect.factSpecs?.some(f => f.key === 'navia.crystalShrapnelSpent')).toBe(true);
    expect(navia3.damage).toBeGreaterThan(navia0.damage);

    // 2. collectActiveBuffSnapshotsAt deduplicates scope === 'specific' permanent buffs across teammate lanes.
    const dedupProj = createEmptyProject('specific-perm-dedup');
    dedupProj.enemy = createDefaultEnemy();
    const barbId = addActorFromBuild(dedupProj, barbaraDreams, '芭芭拉');
    const kaeyaId = addActorFromBuild(dedupProj, structuredClone(kaeya), '凯亚');
    addActorFromBuild(dedupProj, structuredClone(jean), '琴');
    const dedupEval = evaluateTimeline(dedupProj);
    const kaeyaDreams = collectActiveBuffSnapshotsAt(dedupProj, dedupEval, 0, { actorId: kaeyaId })
      .permanent.filter(item => item.bar.meta.effectRef?.id === 'athousandfloatingdreams.others');
    const barbDreams = collectActiveBuffSnapshotsAt(dedupProj, dedupEval, 0, { actorId: barbId })
      .permanent.filter(item => item.bar.meta.effectRef?.id === 'athousandfloatingdreams.others');
    expect(kaeyaDreams).toHaveLength(1);
    expect(kaeyaDreams[0].affectsSelectedActor).toBe(true);
    expect(barbDreams).toHaveLength(1);
    expect(barbDreams[0].affectsSelectedActor).toBe(false);

    // 3. Real Anastasya C6 evaluation: half-open [1000, 5000) hit sampling and cursorMs state facts.
    const sampleProj = createEmptyProject('cursor-sampling');
    sampleProj.enemy = createDefaultEnemy();
    const sAnaId = addActorFromBuild(sampleProj, anaC6, '安娜丝塔夏');
    addActorFromBuild(sampleProj, structuredClone(kaeya), '凯亚');
    const accoladesId = addTimelineBuff(sampleProj, {
      actorId: sAnaId,
      ref: { namespace: 'builtin', id: 'anastasya.c4.accolades-self' },
      startMs: 1000,
      endMs: 5000,
    });
    sampleProj.stateOverrides = [
      { id: 'st-honor', actor: sAnaId, stateKey: 'anastasya.honorBlessing', startMs: 0, endMs: 6000, value: { kind: 'boolean', value: true } },
      { id: 'st-seal-late', actor: sAnaId, stateKey: 'anastasya.sealed', startMs: 2500, endMs: 6000, value: { kind: 'boolean', value: true } },
    ];
    const hEarly = addSkillHit(sampleProj, sAnaId, 'anastasya.burst', 0, 1500, { crit: 'expected', reaction: 'none' });
    addSkillHit(sampleProj, sAnaId, 'anastasya.burst', 0, 3800, { crit: 'expected', reaction: 'none' });
    const hBoundary = addSkillHit(sampleProj, sAnaId, 'anastasya.burst', 0, 5000, { crit: 'expected', reaction: 'none' });

    const realEval = evaluateTimeline(sampleProj);
    const parsePct = (text: string | undefined) => Number(text?.match(/([+-]?\d+(?:\.\d+)?)%/)?.[1] ?? NaN);
    const at1600 = collectActiveBuffSnapshotsAt(sampleProj, realEval, 1600, { actorId: sAnaId })
      .timed.find(item => item.bar.recordId === accoladesId)!;
    expect(at1600.inspection.activeTierLabel).toBe('常规（未封存）');
    const unsealedPct = parsePct(at1600.inspection.card.valueText);
    expect(unsealedPct).toBeCloseTo(15.6, 1);

    const at3100 = collectActiveBuffSnapshotsAt(sampleProj, realEval, 3100, { actorId: sAnaId })
      .timed.find(item => item.bar.recordId === accoladesId)!;
    expect(at3100.inspection.activeTierLabel).toBe('荣耀封存');
    const sealedPct = parsePct(at3100.inspection.card.valueText);
    expect(sealedPct).toBeGreaterThan(unsealedPct);

    // Only the early 1500ms hit remains: cursorMs (3100ms) still governs activeTierLabel independently of sampled hit time.
    const earlyOnlyProj = clonePlain(sampleProj);
    earlyOnlyProj.timeline = earlyOnlyProj.timeline.filter(r => r.id === hEarly);
    const earlyOnlyEval = evaluateTimeline(earlyOnlyProj);
    const earlyOnlyAt3100 = collectActiveBuffSnapshotsAt(earlyOnlyProj, earlyOnlyEval, 3100, { actorId: sAnaId })
      .timed.find(item => item.bar.recordId === accoladesId)!;
    expect(earlyOnlyAt3100.inspection.activeTierLabel).toBe('荣耀封存');
    expect(parsePct(earlyOnlyAt3100.inspection.card.valueText)).toBeCloseTo(unsealedPct, 1);

    // Only the exact right-boundary 5000ms hit remains: half-open [1000, 5000) excludes it and falls back to rule summary.
    const boundaryOnlyProj = clonePlain(sampleProj);
    boundaryOnlyProj.timeline = boundaryOnlyProj.timeline.filter(r => r.id === hBoundary);
    const boundaryOnlyEval = evaluateTimeline(boundaryOnlyProj);
    const fullRuleEval = evaluateTimeline({ ...clonePlain(sampleProj), timeline: [] });
    const boundaryInspect = collectActiveBuffSnapshotsAt(boundaryOnlyProj, boundaryOnlyEval, 4900, { actorId: sAnaId })
      .timed.find(item => item.bar.recordId === accoladesId)!;
    const summaryInspect = collectActiveBuffSnapshotsAt({ ...clonePlain(sampleProj), timeline: [] }, fullRuleEval, 4900, { actorId: sAnaId })
      .timed.find(item => item.bar.recordId === accoladesId)!;
    expect(boundaryInspect.inspection.card.valueText).toBe(summaryInspect.inspection.card.valueText);
  });

  it('supports Shift-click range selection across state bars and buff bars with fallback', () => {
    const project = createEmptyProject('range-select-axis');
    project.enemy = createDefaultEnemy();
    const kid = addActorFromBuild(project, structuredClone(kaeya), '凯亚');
    const actId = addSkillAction(project, kid, 'kaeya.skill', 0);

    project.stateOverrides = [
      { id: 'st-open', actor: kid, stateKey: 'test.open', startMs: 1000, value: { kind: 'boolean', value: true } },
      { id: 'st-b', actor: kid, stateKey: 'test.b', startMs: 1000, endMs: 3000, value: { kind: 'boolean', value: true } },
      { id: 'st-a', actor: kid, stateKey: 'test.a', startMs: 1000, endMs: 3000, value: { kind: 'boolean', value: true } },
      { id: 'st-late', actor: kid, stateKey: 'test.late', startMs: 4000, endMs: 5000, value: { kind: 'boolean', value: true } },
    ];

    const buffRef = grantedBuildEffects(kaeya)[0].effect.buff ?? grantedBuildEffects(kaeya)[0].effect.identity;
    const bEarly = addTimelineBuff(project, { actorId: kid, ref: buffRef, startMs: 500, durationMs: 2000 });
    const bMid = addTimelineBuff(project, { actorId: kid, ref: buffRef, startMs: 1000, durationMs: 2000 });
    const bLate = addTimelineBuff(project, { actorId: kid, ref: buffRef, startMs: 2000, durationMs: 3000 });

    const store = useTimelineProjectStore();
    const editor = useTimelineEditorStore();
    const preferences = useTimelinePreferencesStore();
    store.replaceProject(project);

    const statusHint = ref('');
    const projection = computed(() => projectTimelineView(store.project, store.result));
    const actions = createTimelineEditorStateBuffActions({
      session: {
        axis: store,
        editor,
        preferences,
        feedback: {
          error: ref(''),
          statusHint: computed({ get: () => statusHint.value, set: value => { statusHint.value = value; } }),
        },
      },
      projection,
    });

    const states = projection.value.byActor.get(kid)!.states;
    const stA = states.find(item => item.overrideId === 'st-a')!;
    const stLate = states.find(item => item.overrideId === 'st-late')!;
    const stOpen = states.find(item => item.overrideId === 'st-open')!;

    // Forward Shift-range sorts by (startMs, endMs ?? Infinity, stateKey, id).
    actions.handleSelectStateItem(stA, false, false);
    expect(editor.selectedStateItemId).toBe('st-a');
    actions.handleSelectStateItem(stLate, false, true);
    expect(editor.selectedIds).toEqual(['st-a', 'st-b', 'st-open', 'st-late']);
    expect(editor.selectedStateItemId).toBe('');
    expect(store.selectedId).toBe('st-late');

    // Reverse Shift-range across open-ended bar works identically.
    actions.handleSelectStateItem(stOpen, false, true);
    expect(editor.selectedIds).toEqual(['st-open', 'st-late']);

    // Fallback to single select when anchor is a timeline record (not a state bar).
    store.selectedId = actId;
    actions.handleSelectStateItem(stA, false, true);
    expect(editor.selectedIds).toEqual(['st-a']);
    expect(editor.selectedStateItemId).toBe('st-a');

    const buffs = projection.value.byActor.get(kid)!.buffs;
    const barEarly = buffs.find(bar => bar.recordId === bEarly)!;
    const barMid = buffs.find(bar => bar.recordId === bMid)!;
    const barLate = buffs.find(bar => bar.recordId === bLate)!;

    // Forward and reverse Shift-range across buff bars ordered by (startMs, endMs, id).
    actions.handleSelectBuffBar(barEarly, false, false);
    expect(editor.selectedBuffBarId).toBe(barEarly.id);
    actions.handleSelectBuffBar(barLate, false, true);
    expect(editor.selectedIds).toEqual([bEarly, bMid, bLate]);
    expect(editor.selectedBuffBarId).toBe('');
    expect(store.selectedId).toBe(bLate);

    actions.handleSelectBuffBar(barMid, false, true);
    expect(editor.selectedIds).toEqual([bMid, bLate]);

    // Fallback to single select when anchor is a state bar (not a buff bar).
    store.selectedId = 'st-a';
    actions.handleSelectBuffBar(barEarly, false, true);
    expect(editor.selectedIds).toEqual([bEarly]);
    expect(editor.selectedBuffBarId).toBe(barEarly.id);
  });
});

describe('axis workspace persistence, autosave, worker preemption, and editor handoff', () => {
  it('protects untouched drafts, batches autosaves, retries failures, and handles save/open errors', async () => {
    vi.useFakeTimers();
    const accountId = useAccountStore().account.id;
    const oldDraft = createEmptyProject('old-draft');
    oldDraft.name = '旧草稿';
    setAxisRecovery(accountId, JSON.stringify(packDocument('axis-recovery', { accountId, project: oldDraft, savedProject: null })));
    adapters.axisWriteCount = 0;

    const prefs = useTimelinePreferencesStore();
    const store = useTimelineProjectStore();
    vi.advanceTimersByTime(300_000);
    expect(adapters.axisWriteCount).toBe(0);
    expect(store.recover()).toBe(true);
    expect(store.project.name).toBe('旧草稿');

    store.command(draft => {
      draft.name = '10';
    });
    store.command(draft => {
      draft.name = '11';
    });
    store.undo();
    store.redo();
    vi.advanceTimersByTime(300_000);
    expect(adapters.axisWriteCount).toBe(1);

    adapters.failAxisWrite = true;
    store.command(draft => {
      draft.name = '12';
    });
    vi.advanceTimersByTime(300_000);
    expect((JSON.parse(getAxisRecovery(accountId)!).document.project as Project).name).toBe('11');
    adapters.failAxisWrite = false;
    vi.advanceTimersByTime(300_000);
    expect((JSON.parse(getAxisRecovery(accountId)!).document.project as Project).name).toBe('12');

    prefs.timelineAutosave.enabled = false;
    const writesBeforeDisable = adapters.axisWriteCount;
    store.command(draft => {
      draft.name = '13';
    });
    vi.advanceTimersByTime(600_000);
    expect(adapters.axisWriteCount).toBe(writesBeforeDisable);

    adapters.bridge = { openProject: vi.fn(async () => '{broken'), saveProject: vi.fn(async () => false) };
    expect(await store.saveProject()).toBe(false);
    expect(store.dirty).toBe(true);
    await store.openNativeProject();
    expect(store.error).toContain('当前项目保持不变');

    // Time range & analysis intent handoff.
    const editor = useTimelineEditorStore();
    const session = useCalculatorSessionStore();
    editor.setTimeRange({ startMs: 8000, endMs: 2500 });
    expect(editor.timeRange).toEqual({ startMs: 2500, endMs: 8000 });
    session.requestTimelineAnalysis('acc-1', { scope: 'time-range', recordIds: ['d1', 'd1'], timeRange: { startMs: 1000, endMs: 6000 } });
    expect(session.consumePendingTimelineAnalysis('acc-2')).toBeUndefined();
    expect(session.consumePendingTimelineAnalysis('acc-1')?.recordIds).toEqual(['d1']);
  });

  it('reuses idle worker and cancels late replies on edit or cancel', () => {
    class FakeWorker {
      static instances: FakeWorker[] = [];
      onmessage: ((event: MessageEvent<AxisResponse>) => void) | null = null;
      onerror: (() => void) | null = null;
      requests: AxisRequest[] = [];
      terminated = false;
      constructor() {
        FakeWorker.instances.push(this);
      }
      postMessage(request: AxisRequest) {
        this.requests.push(request);
      }
      terminate() {
        this.terminated = true;
      }
      reply() {
        const req = this.requests.at(-1)!;
        this.onmessage?.({
          data: {
            taskId: req.taskId,
            session: req.session,
            revision: req.revision,
            result: evaluateTimeline(req.project),
          },
        } as MessageEvent<AxisResponse>);
      }
    }
    vi.useFakeTimers();
    vi.stubGlobal('Worker', FakeWorker);
    const store = useTimelineProjectStore();
    const proj = createEmptyProject('worker-axis');
    addActorFromBuild(proj, structuredClone(kaeya));
    store.replaceProject(proj);
    vi.runOnlyPendingTimers();
    const w1 = FakeWorker.instances[0];
    w1.reply();
    expect(store.runState).toBe('计算完成');
    store.runEvaluation();
    vi.runOnlyPendingTimers();
    expect(FakeWorker.instances).toHaveLength(1);
    store.project.name = 'edited';
    expect(w1.terminated).toBe(true);
    w1.reply();
    expect(store.runState).toBe('计算中');
    store.cancelRun();
    expect(store.runState).toBe('已取消');
  });
});

describe('timeline NLE v2 row locking, manual stacks, repeat rounds, and snippets', () => {
  it('defaults manual addTimelineBuff to full maxStacks, clamps inspector set-stacks, and locks same-buff segments to one row', async () => {
    const kaeyaMh = await attachFourPieceSet(kaeya, 'marechausseehunter');
    const project = createEmptyProject('same-row-and-stacks-axis');
    project.enemy = createDefaultEnemy();
    const kid = addActorFromBuild(project, kaeyaMh, '凯亚');
    const mhRef = { namespace: 'builtin' as const, id: 'marechausseehunter.hp-change' };
    const fillerRef = grantedBuildEffects(kaeya)[0].effect.buff ?? grantedBuildEffects(kaeya)[0].effect.identity;

    const firstId = addTimelineBuff(project, { actorId: kid, ref: mhRef, startMs: 0, durationMs: 3000 });
    expect(project.buffs!.find(entry => entry.id === firstId)?.stacks).toBe(3);

    const fullEval = evaluateTimeline(project);
    const fullBar = projectTimelineBuffBars(project, fullEval).byActor.get(kid)!.find(bar => bar.recordId === firstId)!;
    expect(buildTimelineBuffInspection(project, fullEval, fullBar).stackSpec).toMatchObject({
      mode: 'stacks',
      max: 3,
      value: 3,
      label: '层数',
    });

    editProjectBuff(project, { kind: 'set-stacks', id: firstId, stacks: 99 });
    expect(project.buffs!.find(entry => entry.id === firstId)?.stacks).toBe(3);
    editProjectBuff(project, { kind: 'set-stacks', id: firstId, stacks: 0 });
    expect(project.buffs!.find(entry => entry.id === firstId)?.stacks).toBe(1);

    const tail = splitTimelineBuffInterval(project, firstId, 1500)!;
    editProjectBuff(project, { kind: 'set-stacks', id: tail.id, stacks: 2 });
    editProjectBuff(project, { kind: 'toggle-revision', instanceIds: [], disabled: true, recordId: tail.id });
    const fillerId = addTimelineBuff(project, { actorId: kid, ref: fillerRef, startMs: 2500, endMs: 5500 });
    const recastId = addTimelineBuff(project, { actorId: kid, ref: mhRef, startMs: 5000, endMs: 8000, stacks: 3 });

    const evaluated = evaluateTimeline(project);
    const bars = projectTimelineBuffBars(project, evaluated).byActor.get(kid)!;
    const mhBars = bars.filter(bar => bar.recordId === firstId || bar.recordId === tail.id || bar.recordId === recastId);
    expect(buildTimelineBuffInspection(project, evaluated, mhBars.find(bar => bar.recordId === firstId)!).stackSpec).toMatchObject({ mode: 'stacks', max: 3, value: 1 });
    expect(mhBars).toHaveLength(3);
    expect(new Set(mhBars.map(bar => bar.row))).toEqual(new Set([1]));
    expect(bars.find(bar => bar.recordId === fillerId)!.row).toBe(0);
    expect(mhBars.some(bar => bar.disabled)).toBe(true);
    expect(mhBars.map(bar => bar.meta.stacks).sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual([1, 2, 3]);
  });

  it('repeats rounds in one undo with lock guards and builds/pastes relative snippets across teams by characterId', () => {
    const src = createEmptyProject('repeat-and-snippet-src');
    src.enemy = createDefaultEnemy();
    const srcKaeya = addActorFromBuild(src, structuredClone(kaeya), '凯亚');
    const srcBennett = addActorFromBuild(src, structuredClone(bennettNoblesse), '班尼特');
    const srcBarbara = addActorFromBuild(src, structuredClone(barbaraTtds), '芭芭拉');

    const benQ = addSkillAction(src, srcBennett, 'bennett.burst', 2000);
    const barbE = addSkillAction(src, srcBarbara, 'barbara.skill', 2500);
    const kaeyaE = addSkillAction(src, srcKaeya, 'kaeya.skill', 3000);
    const kaeyaHit = addSkillHit(src, srcKaeya, 'kaeya.skill', 0, 3300, { crit: 'expected', reaction: 'none' });
    const hitRec = src.timeline.find(entry => entry.id === kaeyaHit)!;
    hitRec.provenance = 'derived';
    hitRec.derivedFrom = { actionRecordId: kaeyaE, slotKey: 'hit:0', ordinal: 0 };
    setDamageSelected(src, kaeyaHit, true);

    const ttdsRef = { namespace: 'builtin' as const, id: 'thrillingtalesofdragonslayers.handoff-attack' };
    addTimelineBuff(src, { actorId: srcBarbara, recipientId: srcKaeya, ref: ttdsRef, startMs: 2500, endMs: 14500, parentId: barbE });
    addTimelineBuff(src, { actorId: srcBarbara, recipientId: srcBennett, ref: ttdsRef, startMs: 3000, endMs: 8000 });
    src.stateOverrides = [{ id: 'st-k', actor: srcKaeya, stateKey: 'test.flag', startMs: 3000, endMs: 15000, parentId: kaeyaE, value: { kind: 'boolean', value: true } }];

    const store = useTimelineProjectStore();
    const editor = useTimelineEditorStore();
    store.replaceProject(src);
    const ctx = makeStoreCtx(store, editor);

    editor.lockedLayers.buffs = true;
    const beforeLocked = clonePlain(store.project);
    expect(runRepeatTimelineSelection(ctx(), { ids: new Set([barbE, kaeyaE]), count: 2, cycleMs: 10000 })).toMatchObject({ status: 'locked', blockedLayers: ['buffs'] });
    expect(store.project.timeline).toEqual(beforeLocked.timeline);
    editor.lockedLayers.buffs = false;

    expect(runRepeatTimelineSelection(ctx(), { ids: new Set([barbE, kaeyaE]), count: 2, cycleMs: 10000 }).status).toBe('applied');
    expect(store.project.timeline.filter(entry => entry.actor === srcKaeya && entry.kind === 'action').map(entry => entry.timeMs)).toEqual([3000, 13000, 23000]);
    expect(store.project.timeline.filter(entry => entry.actor === srcKaeya && entry.kind === 'damage').map(entry => entry.timeMs)).toEqual([3300, 13300, 23300]);
    expect(store.project.buffs!.filter(entry => entry.recipientId === srcKaeya).map(entry => [entry.startMs, entry.endMs])).toEqual([[2500, 12500], [12500, 22500], [22500, 34500]]);
    expect(store.project.stateOverrides!.map(entry => [entry.startMs, entry.endMs])).toEqual([[3000, 13000], [13000, 23000], [23000, 35000]]);

    store.undo();
    expect(store.project.timeline).toHaveLength(4);
    expect(store.project.buffs).toHaveLength(2);
    expect(store.project.buffs!.find(entry => entry.recipientId === srcKaeya)).toMatchObject({ startMs: 2500, endMs: 14500 });
    expect(store.project.stateOverrides).toMatchObject([{ startMs: 3000, endMs: 15000 }]);

    const snippet = buildTimelineSnippetFromSelection(store.project, new Set([benQ, barbE, kaeyaE, ...store.project.buffs!.map(b => b.id)]), { id: 'snip-1', accountId: 'acc-1', name: '接力开轴', createdAt: 1000 })!;
    expect(snippet.actors.every(actor => !('build' in actor))).toBe(true);
    expect(snippet.actors.map(actor => actor.characterId).sort()).toEqual(['barbara', 'bennett', 'kaeya']);
    expect(snippet.records.map(entry => entry.timeMs)).toEqual([0, 500, 1000, 1300]);
    expect(snippet.objectiveSelectedIds).toEqual([kaeyaHit]);
    expect(snippet.stateOverrides![0]).toMatchObject({ startMs: 1000, endMs: 13000 });

    const dst = createEmptyProject('snippet-dst');
    dst.enemy = createDefaultEnemy();
    dst.objective.damageIds = [];
    dst.candidate.actors.push(
      { id: 'barbara-new', name: '新芭芭拉', character: 'c-b', weapon: 'w-b', element: barbaraTtds.character.identity.element, inputs: {}, build: structuredClone(barbaraTtds) },
      { id: 'kaeya-new', name: '新凯亚', character: 'c-k', weapon: 'w-k', element: kaeya.character.identity.element, inputs: {}, build: structuredClone(kaeya) },
    );
    expect(pasteTimelineSnippet(dst, snippet, 4000).length).toBeGreaterThan(0);
    expect(dst.timeline.some(entry => entry.actor === srcBennett)).toBe(false);
    const pastedBarb = dst.timeline.find(entry => entry.actor === 'barbara-new' && entry.kind === 'action')!;
    const pastedKaeyaAct = dst.timeline.find(entry => entry.actor === 'kaeya-new' && entry.kind === 'action')!;
    const pastedKaeyaHit = dst.timeline.find(entry => entry.actor === 'kaeya-new' && entry.kind === 'damage')!;
    expect([pastedBarb.timeMs, pastedKaeyaAct.timeMs, pastedKaeyaHit.timeMs]).toEqual([4500, 5000, 5300]);
    expect(pastedKaeyaHit.derivedFrom?.actionRecordId).toBe(pastedKaeyaAct.id);
    expect(dst.objective.damageIds).toContain(pastedKaeyaHit.id);
    expect(dst.buffs).toMatchObject([{ actorId: 'barbara-new', recipientId: 'kaeya-new', parentId: pastedBarb.id, startMs: 4500, endMs: 16500 }]);
    expect(dst.stateOverrides).toMatchObject([{ actor: 'kaeya-new', parentId: pastedKaeyaAct.id, startMs: 5000, endMs: 17000 }]);
  });
});

describe('timeline playhead trim-left, split, trim-right, and shortcut normalization', () => {
  let aetherDendro: Build;

  beforeAll(async () => {
    aetherDendro = await loadTestBuild('aether-dendro', 'favoniussword');
  });

  function createStateBuffHarness(
    store: ReturnType<typeof useTimelineProjectStore>,
    editor: ReturnType<typeof useTimelineEditorStore>,
    preferences: ReturnType<typeof useTimelinePreferencesStore>,
  ) {
    const statusHint = ref('');
    const error = ref('');
    const projection = computed(() => projectTimelineView(store.project, store.result, undefined, undefined, {
      showPermanentBuffs: editor.showPermanentBuffs,
    }));
    const session = {
      axis: store,
      editor,
      preferences,
      feedback: {
        error,
        statusHint: computed({
          get: () => statusHint.value,
          set: value => { statusHint.value = value; },
        }),
      },
    };
    const actions = createTimelineEditorStateBuffActions({ session, projection });
    return { session, statusHint, error, projection, actions };
  }

  function createMemoryStorage(seed: Record<string, string> = {}): Storage {
    const data = new Map<string, string>(Object.entries(seed));
    return {
      get length() { return data.size; },
      clear: () => { data.clear(); },
      getItem: (key: string) => data.get(key) ?? null,
      key: (index: number) => [...data.keys()][index] ?? null,
      removeItem: (key: string) => { data.delete(key); },
      setItem: (key: string, value: string) => { data.set(key, value); },
    };
  }

  function makeKeyEvent(init: Partial<Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'repeat'>>) {
    const preventDefault = vi.fn();
    const event = {
      key: '',
      code: '',
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      repeat: false,
      target: null,
      preventDefault,
      ...init,
    } as unknown as KeyboardEvent;
    return { event, preventDefault };
  }

  it('trims and splits single parented buff/state cards and protects open-ended state overrides and boundaries', () => {
    const project = createEmptyProject('single-cut-axis');
    project.enemy = createDefaultEnemy();
    const kid = addActorFromBuild(project, structuredClone(kaeya), '凯亚');
    const e1 = addSkillAction(project, kid, 'kaeya.skill', 1000);
    const buffRef = grantedBuildEffects(kaeya)[0].effect.buff ?? grantedBuildEffects(kaeya)[0].effect.identity;
    const b1 = addTimelineBuff(project, { actorId: kid, ref: buffRef, startMs: 1000, endMs: 5000, parentId: e1 });
    project.stateOverrides = [
      {
        id: 'st-finite',
        actor: kid,
        stateKey: 'test.finite',
        startMs: 1000,
        endMs: 5000,
        parentId: e1,
        value: { kind: 'boolean', value: true },
      },
      {
        id: 'st-open',
        actor: kid,
        stateKey: 'test.open',
        startMs: 1000,
        parentId: e1,
        value: { kind: 'boolean', value: true },
      },
      {
        id: 'st-next',
        actor: kid,
        stateKey: 'test.open',
        startMs: 6000,
        endMs: 9000,
        value: { kind: 'boolean', value: false },
      },
    ];

    // Buff card with parentId: trim-left/trim-right keep id & parentId; split keeps left id & parentId and clears tail parentId.
    const buffDraft = clonePlain(project);
    expect(applyTimelineCutAtCursor(buffDraft, [{ kind: 'buff', id: b1, laneId: kid }], 'trim-left', 2000).affectedCount).toBe(1);
    expect(buffDraft.buffs!.find(item => item.id === b1)).toMatchObject({ id: b1, startMs: 2000, endMs: 5000, parentId: e1 });

    expect(applyTimelineCutAtCursor(buffDraft, [{ kind: 'buff', id: b1, laneId: kid }], 'trim-right', 4000).affectedCount).toBe(1);
    expect(buffDraft.buffs!.find(item => item.id === b1)).toMatchObject({ id: b1, startMs: 2000, endMs: 4000, parentId: e1 });

    const buffSplit = applyTimelineCutAtCursor(buffDraft, [{ kind: 'buff', id: b1, laneId: kid }], 'split', 3000);
    expect(buffSplit.affectedCount).toBe(1);
    expect(buffSplit.createdBuffs).toHaveLength(1);
    const buffTailId = buffSplit.createdBuffs[0].id;
    expect(buffTailId).not.toBe(b1);
    expect(buffDraft.buffs!.find(item => item.id === b1)).toMatchObject({ id: b1, startMs: 2000, endMs: 3000, parentId: e1 });
    const buffTail = buffDraft.buffs!.find(item => item.id === buffTailId)!;
    expect(buffTail).toMatchObject({ startMs: 3000, endMs: 4000 });
    expect(buffTail.parentId).toBeUndefined();
    expect(projectSchema.safeParse(buffDraft).success).toBe(true);

    // Finite state card with parentId follows the same id/parentId retention rules.
    const stateDraft = clonePlain(project);
    expect(applyStateOverrideEdit(stateDraft, { kind: 'trim-start', id: 'st-finite', startMs: 2000 })).toEqual({ changed: true });
    expect(stateDraft.stateOverrides!.find(item => item.id === 'st-finite')).toMatchObject({ id: 'st-finite', startMs: 2000, endMs: 5000, parentId: e1 });

    expect(applyStateOverrideEdit(stateDraft, { kind: 'trim-end', id: 'st-finite', endMs: 4000 })).toEqual({ changed: true });
    expect(stateDraft.stateOverrides!.find(item => item.id === 'st-finite')).toMatchObject({ id: 'st-finite', startMs: 2000, endMs: 4000, parentId: e1 });

    const finiteSplit = applyStateOverrideEdit(stateDraft, { kind: 'split', id: 'st-finite', splitMs: 3000 });
    expect(finiteSplit.changed).toBe(true);
    expect(finiteSplit.createdId).toBeDefined();
    expect(finiteSplit.createdId).not.toBe('st-finite');
    expect(stateDraft.stateOverrides!.find(item => item.id === 'st-finite')).toMatchObject({ id: 'st-finite', startMs: 2000, endMs: 3000, parentId: e1 });
    const finiteTail = stateDraft.stateOverrides!.find(item => item.id === finiteSplit.createdId)!;
    expect(finiteTail).toMatchObject({ startMs: 3000, endMs: 4000 });
    expect(finiteTail.parentId).toBeUndefined();

    // Open-ended state bar followed by same-(actor, stateKey) entry at 6000ms.
    const openDraft = clonePlain(project);
    expect(applyStateOverrideEdit(openDraft, { kind: 'trim-start', id: 'st-open', startMs: 2500 })).toEqual({ changed: true });
    const trimmedOpen = openDraft.stateOverrides!.find(item => item.id === 'st-open')!;
    expect(trimmedOpen.startMs).toBe(2500);
    expect(trimmedOpen.endMs).toBeUndefined();
    expect(trimmedOpen.parentId).toBe(e1);
    expect(openDraft.stateOverrides!.find(item => item.id === 'st-next')).toMatchObject({
      id: 'st-next',
      actor: kid,
      stateKey: 'test.open',
      startMs: 6000,
      endMs: 9000,
      value: { kind: 'boolean', value: false },
    });

    // Right trim at or past nextStart is safely skipped without overwriting the later same-key override.
    expect(applyStateOverrideEdit(openDraft, { kind: 'trim-end', id: 'st-open', endMs: 6000 })).toEqual({ changed: false });
    expect(applyStateOverrideEdit(openDraft, { kind: 'trim-end', id: 'st-open', endMs: 7200 })).toEqual({ changed: false });
    expect(openDraft.stateOverrides!.find(item => item.id === 'st-open')?.endMs).toBeUndefined();
    expect(openDraft.stateOverrides!.find(item => item.id === 'st-next')).toMatchObject({ startMs: 6000, endMs: 9000 });

    // Right trim strictly before nextStart truncates open-ended override to [startMs, cutMs) without affecting st-next.
    expect(applyStateOverrideEdit(openDraft, { kind: 'trim-end', id: 'st-open', endMs: 4500 })).toEqual({ changed: true });
    expect(openDraft.stateOverrides!.find(item => item.id === 'st-open')).toMatchObject({ id: 'st-open', startMs: 2500, endMs: 4500, parentId: e1 });
    expect(openDraft.stateOverrides!.find(item => item.id === 'st-next')).toMatchObject({ startMs: 6000, endMs: 9000 });
    expect(projectSchema.safeParse(openDraft).success).toBe(true);

    // Splitting an open-ended override strictly before nextStart preserves parentId on the left,
    // leaves the new right tail open-ended without parentId, and keeps st-next intact.
    const openSplitDraft = clonePlain(project);
    const openSplit = applyStateOverrideEdit(openSplitDraft, { kind: 'split', id: 'st-open', splitMs: 3500 });
    expect(openSplit.changed).toBe(true);
    expect(openSplit.createdId).toBeDefined();
    expect(openSplit.createdId).not.toBe('st-open');
    expect(openSplitDraft.stateOverrides!.find(item => item.id === 'st-open')).toMatchObject({
      id: 'st-open',
      startMs: 1000,
      endMs: 3500,
      parentId: e1,
      value: { kind: 'boolean', value: true },
    });
    const openTail = openSplitDraft.stateOverrides!.find(item => item.id === openSplit.createdId)!;
    expect(openTail).toMatchObject({
      actor: kid,
      stateKey: 'test.open',
      startMs: 3500,
      value: { kind: 'boolean', value: true },
    });
    expect(openTail.endMs).toBeUndefined();
    expect(openTail.parentId).toBeUndefined();
    expect(openSplitDraft.stateOverrides!.find(item => item.id === 'st-next')).toMatchObject({
      id: 'st-next',
      actor: kid,
      stateKey: 'test.open',
      startMs: 6000,
      endMs: 9000,
      value: { kind: 'boolean', value: false },
    });
    expect(projectSchema.safeParse(openSplitDraft).success).toBe(true);

    // Boundary and out-of-range cuts are strict no-ops and never delete cards.
    const store = useTimelineProjectStore();
    const editor = useTimelineEditorStore();
    const preferences = useTimelinePreferencesStore();
    store.replaceProject(project);
    const { actions } = createStateBuffHarness(store, editor, preferences);
    const snapshot = clonePlain({ buffs: store.project.buffs, stateOverrides: store.project.stateOverrides });

    // Split through handleSplitAtCursor also preserves st-open parentId on left, open-ended tail, and st-next.
    editor.setSelection(['st-open']);
    store.selectedId = 'st-open';
    editor.setCursor(3500);
    expect(actions.handleSplitAtCursor()).toBe(true);
    expect(store.project.stateOverrides!.find(item => item.id === 'st-open')).toMatchObject({
      id: 'st-open',
      startMs: 1000,
      endMs: 3500,
      parentId: e1,
    });
    const createdOpenTail = store.project.stateOverrides!.find(item => !snapshot.stateOverrides!.some(orig => orig.id === item.id))!;
    expect(createdOpenTail.startMs).toBe(3500);
    expect(createdOpenTail.endMs).toBeUndefined();
    expect(createdOpenTail.parentId).toBeUndefined();
    expect(store.project.stateOverrides!.find(item => item.id === 'st-next')).toMatchObject({
      id: 'st-next',
      actor: kid,
      stateKey: 'test.open',
      startMs: 6000,
      endMs: 9000,
      value: { kind: 'boolean', value: false },
    });
    store.undo();
    expect(store.project.stateOverrides).toEqual(snapshot.stateOverrides);

    for (const [id, kind, cuts] of [
      [b1, 'buff', [500, 1000, 5000, 5500]],
      ['st-finite', 'state', [500, 1000, 5000, 5500]],
      ['st-open', 'state', [500, 1000, 6000, 7500]],
    ] as const) {
      editor.setSelection([id]);
      store.selectedId = id;
      for (const cutMs of cuts) {
        editor.setCursor(cutMs);
        expect(actions.handleTrimLeftAtCursor(), `${kind}:${id} trim-left@${cutMs}`).toBe(false);
        expect(actions.handleSplitAtCursor(), `${kind}:${id} split@${cutMs}`).toBe(false);
        expect(actions.handleTrimRightAtCursor(), `${kind}:${id} trim-right@${cutMs}`).toBe(false);
        expect(store.project.buffs).toEqual(snapshot.buffs);
        expect(store.project.stateOverrides).toEqual(snapshot.stateOverrides);
      }
    }

    // Open-ended state bar with no later same-key override is safe (no-op) at TIMELINE_MAX_MS.
    const unboundedProject = createEmptyProject('unbounded-open-state-axis');
    unboundedProject.enemy = createDefaultEnemy();
    const uKid = addActorFromBuild(unboundedProject, structuredClone(kaeya), '凯亚');
    unboundedProject.stateOverrides = [
      { id: 'st-unbounded', actor: uKid, stateKey: 'test.unbounded', startMs: 0, value: { kind: 'boolean', value: true } },
    ];
    store.replaceProject(unboundedProject);
    const unboundedSnapshot = clonePlain(store.project.stateOverrides);
    expect(TIMELINE_MAX_MS).toBe(3_600_000);
    editor.setSelection(['st-unbounded']);
    store.selectedId = 'st-unbounded';
    editor.setCursor(TIMELINE_MAX_MS);
    expect(actions.handleTrimLeftAtCursor()).toBe(false);
    expect(actions.handleSplitAtCursor()).toBe(false);
    expect(actions.handleTrimRightAtCursor()).toBe(false);
    expect(store.canUndo).toBe(false);
    expect(store.project.stateOverrides).toEqual(unboundedSnapshot);
  });

  it('handles multi-selection batches, empty-selection guard, single-undo rollback, selection updates, and layer locks', () => {
    const project = createEmptyProject('cut-scope-matrix');
    project.enemy = createDefaultEnemy();
    const d1 = addActorFromBuild(project, structuredClone(aetherDendro), '草主1');
    const d2 = addActorFromBuild(project, structuredClone(aetherDendro), '草主2');
    const kid = addActorFromBuild(project, structuredClone(kaeya), '凯亚');
    addActorFromBuild(project, structuredClone(jean), '琴');
    const actRec = addSkillAction(project, d1, aetherDendro.character.talents.find(t => t.category === 'skill')!.id, 1000);

    const dendroRef = grantedBuildEffects(aetherDendro)[0].effect.buff ?? grantedBuildEffects(aetherDendro)[0].effect.identity;
    const kaeyaRef = grantedBuildEffects(kaeya)[0].effect.buff ?? grantedBuildEffects(kaeya)[0].effect.identity;
    const globalChoice = buildTimelineBuffChoices(project, d1).all.find(choice => choice.globalKind === 'resonance' && choice.ref.id === 'resonance.dendro.first');
    expect(globalChoice).toBeDefined();

    const bVis = addTimelineBuff(project, { actorId: d1, ref: dendroRef, startMs: 1000, endMs: 5000 });
    const bGlobal = addTimelineBuff(project, { actorId: d1, ref: globalChoice!.ref, startMs: 1000, endMs: 5000 });
    const bDisabled = addTimelineBuff(project, { actorId: kid, ref: kaeyaRef, startMs: 1000, endMs: 5000 });
    project.buffs!.find(entry => entry.id === bDisabled)!.disabled = true;
    const bCollapsed = addTimelineBuff(project, { actorId: d2, ref: dendroRef, startMs: 1000, endMs: 5000 });

    project.stateOverrides = [
      { id: 'st-vis', actor: d1, stateKey: 'test.vis', startMs: 1000, endMs: 5000, value: { kind: 'boolean', value: true } },
      { id: 'st-disabled', actor: kid, stateKey: 'test.disabled', startMs: 1000, endMs: 5000, disabled: true, value: { kind: 'boolean', value: true } },
      { id: 'st-collapsed', actor: d2, stateKey: 'test.collapsed', startMs: 1000, endMs: 5000, value: { kind: 'boolean', value: true } },
    ];

    const store = useTimelineProjectStore();
    const editor = useTimelineEditorStore();
    const preferences = useTimelinePreferencesStore();
    store.replaceProject(project);
    editor.showPermanentBuffs = true;
    const { statusHint, projection, actions } = createStateBuffHarness(store, editor, preferences);

    // Preconditions: confirmed non-permanent global buff and read-only permanent buff are both projected.
    expect(projection.value.globalBuffs.some(bar => bar.recordId === bGlobal && bar.meta.isConfirmedRecord && !bar.meta.permanent && bar.globalKind === 'resonance')).toBe(true);
    const permanentBars = projection.value.globalBuffs.filter(bar => bar.meta.permanent);
    expect(permanentBars.length).toBeGreaterThan(0);
    const initialBuffs = clonePlain(store.project.buffs);
    const initialStates = clonePlain(store.project.stateOverrides);

    // Layer lock protection: locking target layers rejects edits with lock hint and leaves undo stack clean.
    editor.lockedLayers.buffs = true;
    editor.lockedLayers.state = true;
    editor.setSelection([bVis, 'st-vis']);
    editor.setCursor(3000);
    expect(actions.handleTrimLeftAtCursor()).toBe(false);
    expect(statusHint.value).toContain('锁定');
    expect(actions.handleSplitAtCursor()).toBe(false);
    expect(statusHint.value).toContain('锁定');
    expect(actions.handleTrimRightAtCursor()).toBe(false);
    expect(statusHint.value).toContain('锁定');
    expect(store.canUndo).toBe(false);
    expect(store.project.buffs).toEqual(initialBuffs);
    expect(store.project.stateOverrides).toEqual(initialStates);

    // Single-layer lock: locking only state still trims/splits unlocked buffs.
    editor.lockedLayers.buffs = false;
    expect(actions.handleSplitAtCursor()).toBe(true);
    expect(store.project.buffs!.filter(entry => entry.id === bVis || entry.startMs === 3000)).toHaveLength(2);
    expect(store.project.stateOverrides!.find(entry => entry.id === 'st-vis')).toMatchObject({ startMs: 1000, endMs: 5000 });
    expect(editor.selectedIds).toHaveLength(1);
    expect(editor.selectedIds[0]).not.toBe(bVis);
    store.undo();
    expect(store.project.buffs).toEqual(initialBuffs);
    expect(store.project.stateOverrides).toEqual(initialStates);
    editor.lockedLayers.state = false;

    // Multi-selection batch trim-left, trim-right, and split across buffs + state cards with single-undo rollback.
    const multiIds = [bVis, bDisabled, 'st-vis', 'st-disabled'];
    editor.setSelection(multiIds);
    editor.setCursor(2000);
    expect(actions.handleTrimLeftAtCursor()).toBe(true);
    expect(store.project.buffs!.find(entry => entry.id === bVis)).toMatchObject({ startMs: 2000, endMs: 5000 });
    expect(store.project.buffs!.find(entry => entry.id === bDisabled)).toMatchObject({ startMs: 2000, endMs: 5000, disabled: true });
    expect(store.project.stateOverrides!.find(entry => entry.id === 'st-vis')).toMatchObject({ startMs: 2000, endMs: 5000 });
    expect(store.project.stateOverrides!.find(entry => entry.id === 'st-disabled')).toMatchObject({ startMs: 2000, endMs: 5000, disabled: true });
    store.undo();
    expect(store.project.buffs).toEqual(initialBuffs);
    expect(store.project.stateOverrides).toEqual(initialStates);

    editor.setCursor(4000);
    expect(actions.handleTrimRightAtCursor()).toBe(true);
    expect(store.project.buffs!.find(entry => entry.id === bVis)).toMatchObject({ startMs: 1000, endMs: 4000 });
    expect(store.project.buffs!.find(entry => entry.id === bDisabled)).toMatchObject({ startMs: 1000, endMs: 4000, disabled: true });
    expect(store.project.stateOverrides!.find(entry => entry.id === 'st-vis')).toMatchObject({ startMs: 1000, endMs: 4000 });
    expect(store.project.stateOverrides!.find(entry => entry.id === 'st-disabled')).toMatchObject({ startMs: 1000, endMs: 4000, disabled: true });
    store.undo();
    expect(store.project.buffs).toEqual(initialBuffs);
    expect(store.project.stateOverrides).toEqual(initialStates);

    editor.setCursor(3000);
    expect(actions.handleSplitAtCursor()).toBe(true);
    const createdBuffTails = store.project.buffs!.filter(entry => !initialBuffs!.some(orig => orig.id === entry.id));
    const createdStateTails = store.project.stateOverrides!.filter(entry => !initialStates!.some(orig => orig.id === entry.id));
    expect(createdBuffTails).toHaveLength(2);
    expect(createdStateTails).toHaveLength(2);
    expect(createdBuffTails.filter(entry => entry.disabled)).toHaveLength(1);
    expect(createdStateTails.filter(entry => entry.disabled)).toHaveLength(1);
    expect(new Set(editor.selectedIds)).toEqual(new Set([...createdBuffTails, ...createdStateTails].map(entry => entry.id)));
    store.undo();
    expect(store.project.buffs).toEqual(initialBuffs);
    expect(store.project.stateOverrides).toEqual(initialStates);

    // Single selection split updates selectedBuffBarId / selectedStateItemId to the new right segment.
    const visBuffBar = projection.value.byActor.get(d1)!.buffs.find(bar => bar.recordId === bVis)!;
    actions.handleSelectBuffBar(visBuffBar, false, false);
    expect(actions.handleSplitAtCursor()).toBe(true);
    const newBuffTailId = store.project.buffs!.find(entry => !initialBuffs!.some(orig => orig.id === entry.id))!.id;
    expect(editor.selectedIds).toEqual([newBuffTailId]);
    expect(store.selectedId).toBe(newBuffTailId);
    expect(projection.value.byActor.get(d1)!.buffs.find(bar => bar.id === editor.selectedBuffBarId)?.recordId).toBe(newBuffTailId);
    store.undo();

    const visStateItem = projection.value.byActor.get(d1)!.states.find(item => item.overrideId === 'st-vis')!;
    actions.handleSelectStateItem(visStateItem, false, false);
    expect(actions.handleSplitAtCursor()).toBe(true);
    const newStateTailId = store.project.stateOverrides!.find(entry => !initialStates!.some(orig => orig.id === entry.id))!.id;
    expect(editor.selectedIds).toEqual([newStateTailId]);
    expect(store.selectedId).toBe(newStateTailId);
    expect(editor.selectedStateItemId).toBe(newStateTailId);
    store.undo();

    const globalBuffBar = projection.value.globalBuffs.find(bar => bar.recordId === bGlobal)!;
    expect(globalBuffBar.laneId).toBe('global');
    actions.handleSelectBuffBar(globalBuffBar, false, false);
    expect(actions.handleSplitAtCursor()).toBe(true);
    const newGlobalTailId = store.project.buffs!.find(entry => !initialBuffs!.some(orig => orig.id === entry.id))!.id;
    const newGlobalTailBar = projection.value.globalBuffs.find(bar => bar.recordId === newGlobalTailId)!;
    expect(editor.selectedIds).toEqual([newGlobalTailId]);
    expect(store.selectedId).toBe(newGlobalTailId);
    expect(editor.selectedBuffBarId).toBe(newGlobalTailBar.id);
    expect(newGlobalTailBar.laneId).toBe('global');
    store.undo();

    // Empty selection, permanent-buff-only selection, and non-cuttable action selection must not cut anything.
    editor.setSelection([]);
    store.selectedId = '';
    editor.setCursor(3000);
    const emptyResolution = resolveTimelineCutTargets({
      project: store.project,
      projection: projection.value,
      cursorMs: 3000,
      selectedIds: editor.selectedIds,
      selectedBuffBarId: editor.selectedBuffBarId,
      selectedStateItemId: editor.selectedStateItemId,
      lockedLayers: editor.lockedLayers,
    });
    expect(emptyResolution).toEqual({ hasSelection: false, targets: [], lockedLayers: [] });
    expect(actions.handleTrimLeftAtCursor()).toBe(false);
    expect(actions.handleSplitAtCursor()).toBe(false);
    expect(actions.handleTrimRightAtCursor()).toBe(false);
    expect(store.project.buffs).toEqual(initialBuffs);
    expect(store.project.stateOverrides).toEqual(initialStates);

    actions.handleSelectBuffBar(permanentBars[0], false, false);
    expect(actions.handleTrimLeftAtCursor()).toBe(false);
    expect(actions.handleSplitAtCursor()).toBe(false);
    expect(actions.handleTrimRightAtCursor()).toBe(false);
    expect(store.project.buffs).toEqual(initialBuffs);
    expect(store.project.stateOverrides).toEqual(initialStates);

    editor.setSelection([actRec]);
    store.selectedId = actRec;
    const actionOnlyResolution = resolveTimelineCutTargets({
      project: store.project,
      projection: projection.value,
      cursorMs: 3000,
      selectedIds: editor.selectedIds,
      selectedBuffBarId: editor.selectedBuffBarId,
      selectedStateItemId: editor.selectedStateItemId,
      lockedLayers: editor.lockedLayers,
    });
    expect(actionOnlyResolution).toEqual({ hasSelection: false, targets: [], lockedLayers: [] });
    expect(actions.handleTrimLeftAtCursor()).toBe(false);
    expect(actions.handleSplitAtCursor()).toBe(false);
    expect(actions.handleTrimRightAtCursor()).toBe(false);
    expect(store.project.buffs).toEqual(initialBuffs);
    expect(store.project.stateOverrides).toEqual(initialStates);
    expect(editor.selectedIds).toEqual([actRec]);
    expect(store.selectedId).toBe(actRec);

    // Non-selected buff/state cards stay untouched when only a subset is selected.
    editor.setSelection([bVis, bGlobal]);
    editor.setCursor(3000);
    expect(actions.handleSplitAtCursor()).toBe(true);
    expect(store.project.buffs!.filter(entry => !initialBuffs!.some(orig => orig.id === entry.id))).toHaveLength(2);
    expect(store.project.buffs!.find(entry => entry.id === bCollapsed)).toMatchObject({ startMs: 1000, endMs: 5000 });
    expect(store.project.buffs!.find(entry => entry.id === bDisabled)).toMatchObject({ startMs: 1000, endMs: 5000, disabled: true });
    expect(store.project.stateOverrides).toEqual(initialStates);
    store.undo();
    expect(store.project.buffs).toEqual(initialBuffs);
    expect(store.project.stateOverrides).toEqual(initialStates);
  });

  it('exposes symmetric trim/split context menu actions gated by playhead and layer locks', () => {
    const project = createEmptyProject('cut-context-menu-axis');
    project.enemy = createDefaultEnemy();
    const kid = addActorFromBuild(project, structuredClone(kaeya), '凯亚');
    const buffRef = grantedBuildEffects(kaeya)[0].effect.buff ?? grantedBuildEffects(kaeya)[0].effect.identity;
    const b1 = addTimelineBuff(project, { actorId: kid, ref: buffRef, startMs: 1000, endMs: 5000 });
    project.stateOverrides = [
      { id: 'st-1', actor: kid, stateKey: 'test.flag', startMs: 1000, endMs: 5000, value: { kind: 'boolean', value: true } },
    ];

    const store = useTimelineProjectStore();
    const editor = useTimelineEditorStore();
    const preferences = useTimelinePreferencesStore();
    store.replaceProject(project);
    const { session, projection, actions } = createStateBuffHarness(store, editor, preferences);
    const contextMenu = ref<ActiveContextMenu | null>(null);
    const buffChoices = computed(() => buildTimelineBuffChoices(store.project, store.actorId || kid));
    const menuHandlers = createTimelineContextMenuHandlers({
      session,
      choices: { projection, buffChoices },
      contextMenu,
      transport: { pause: vi.fn(), fitScale: vi.fn(), locateRecord: vi.fn() },
      actions: {
        records: {
          selectActorSmart: vi.fn(),
          handleQuickAction: vi.fn(),
          handleMoveRecord: vi.fn(),
          isRecordLocked: () => false,
          handleClearSelection: () => editor.setSelection([]),
        },
        inserts: {
          recordDamageChoice: vi.fn(),
          recordBuffChoice: vi.fn(),
          quickStateChoice: vi.fn(),
          selectBuffBar: actions.handleSelectBuffBar,
        },
        clipboard: {
          deleteSelection: () => false,
          cutSelection: () => false,
          copySelection: () => false,
          pasteClipboard: vi.fn(),
          cloneSelection: vi.fn(),
          trimLeftAtCursor: actions.handleTrimLeftAtCursor,
          splitAtCursor: actions.handleSplitAtCursor,
          trimRightAtCursor: actions.handleTrimRightAtCursor,
        },
      },
      nleActions: {
        onOpenRepeatDialog: vi.fn(),
        onOpenSaveSnippetDialog: vi.fn(),
        onOpenInsertSnippetDialog: vi.fn(),
        onSplitStateAtCursor: actions.handleSplitStateAtCursor,
        onSplitBuffAtCursor: actions.handleSplitBuffAtCursor,
        onTrimBuffAtCursor: actions.handleTrimBuffAtCursor,
        onTrimStateAtCursor: actions.handleTrimStateAtCursor,
      },
    });

    const mouseEvent = { clientX: 120, clientY: 80 } as MouseEvent;
    const cutIds = ['trim-start', 'split-at-cursor', 'trim-end'];
    const readCutOptions = () => cutIds.map(id => {
      const opt = contextMenu.value?.options.find(item => item.id === id);
      expect(opt, `missing context menu option ${id}`).toBeDefined();
      return opt!;
    });

    // Buff card menu: enabled inside playhead, applies all three actions, disabled outside/at boundary or when locked.
    const getBuffBar = () => projection.value.byActor.get(kid)!.buffs.find(bar => bar.recordId === b1)!;
    editor.setCursor(2500);
    menuHandlers.openBuffContextMenu(mouseEvent, getBuffBar());
    expect(readCutOptions().every(opt => !opt.disabled)).toBe(true);
    menuHandlers.handleContextMenuSelect('trim-start');
    expect(store.project.buffs!.find(entry => entry.id === b1)).toMatchObject({ startMs: 2500, endMs: 5000 });

    editor.setCursor(4000);
    menuHandlers.openBuffContextMenu(mouseEvent, getBuffBar());
    menuHandlers.handleContextMenuSelect('trim-end');
    expect(store.project.buffs!.find(entry => entry.id === b1)).toMatchObject({ startMs: 2500, endMs: 4000 });

    editor.setCursor(3200);
    menuHandlers.openBuffContextMenu(mouseEvent, getBuffBar());
    menuHandlers.handleContextMenuSelect('split-at-cursor');
    expect(store.project.buffs!.filter(entry => entry.startMs === 2500 || entry.startMs === 3200)).toMatchObject([
      { id: b1, startMs: 2500, endMs: 3200 },
      { startMs: 3200, endMs: 4000 },
    ]);

    editor.setCursor(500);
    menuHandlers.openBuffContextMenu(mouseEvent, getBuffBar());
    expect(readCutOptions().every(opt => opt.disabled === true)).toBe(true);
    editor.setCursor(2500);
    menuHandlers.openBuffContextMenu(mouseEvent, getBuffBar());
    expect(readCutOptions().every(opt => opt.disabled === true)).toBe(true);
    editor.setCursor(2800);
    editor.lockedLayers.buffs = true;
    menuHandlers.openBuffContextMenu(mouseEvent, getBuffBar());
    expect(readCutOptions().every(opt => opt.disabled === true)).toBe(true);
    editor.lockedLayers.buffs = false;

    // State card menu: symmetric items, playhead gating, lock gating, and working actions.
    const getStateItem = () => projection.value.byActor.get(kid)!.states.find(item => item.overrideId === 'st-1')!;
    editor.setCursor(2500);
    menuHandlers.openStateContextMenu(mouseEvent, getStateItem());
    expect(readCutOptions().every(opt => !opt.disabled)).toBe(true);
    menuHandlers.handleContextMenuSelect('trim-start');
    expect(store.project.stateOverrides!.find(entry => entry.id === 'st-1')).toMatchObject({ startMs: 2500, endMs: 5000 });

    editor.setCursor(4000);
    menuHandlers.openStateContextMenu(mouseEvent, getStateItem());
    menuHandlers.handleContextMenuSelect('trim-end');
    expect(store.project.stateOverrides!.find(entry => entry.id === 'st-1')).toMatchObject({ startMs: 2500, endMs: 4000 });

    editor.setCursor(3200);
    menuHandlers.openStateContextMenu(mouseEvent, getStateItem());
    menuHandlers.handleContextMenuSelect('split-at-cursor');
    expect(store.project.stateOverrides!.filter(entry => entry.startMs === 2500 || entry.startMs === 3200)).toMatchObject([
      { id: 'st-1', startMs: 2500, endMs: 3200 },
      { startMs: 3200, endMs: 4000 },
    ]);

    editor.setCursor(500);
    menuHandlers.openStateContextMenu(mouseEvent, getStateItem());
    expect(readCutOptions().every(opt => opt.disabled === true)).toBe(true);
    editor.setCursor(2500);
    menuHandlers.openStateContextMenu(mouseEvent, getStateItem());
    expect(readCutOptions().every(opt => opt.disabled === true)).toBe(true);
    editor.setCursor(2800);
    editor.lockedLayers.state = true;
    menuHandlers.openStateContextMenu(mouseEvent, getStateItem());
    expect(readCutOptions().every(opt => opt.disabled === true)).toBe(true);
  });

  it('normalizes bracket/backslash and IME shortcuts, preserves legacy S fallback rules, and migrates old preferences', () => {
    expect(eventToShortcutCombo({ key: '[', code: 'BracketLeft', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false })).toBe('[');
    expect(eventToShortcutCombo({ key: ']', code: 'BracketRight', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false })).toBe(']');
    expect(eventToShortcutCombo({ key: '\\', code: 'Backslash', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false })).toBe('\\');
    expect(eventToShortcutCombo({ key: '【', code: '', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false })).toBe('[');
    expect(eventToShortcutCombo({ key: '】', code: '', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false })).toBe(']');
    expect(eventToShortcutCombo({ key: '、', code: '', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false })).toBe('\\');
    expect(eventToShortcutCombo({ key: 'Process', code: 'BracketLeft', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false })).toBe('[');
    expect(eventToShortcutCombo({ key: 'Process', code: 'BracketRight', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false })).toBe(']');
    expect(eventToShortcutCombo({ key: 'Process', code: 'Backslash', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false })).toBe('\\');
    expect(eventToShortcutCombo({ key: '{', code: 'BracketLeft', ctrlKey: false, metaKey: false, altKey: false, shiftKey: true })).toBe('Shift+[');
    expect(eventToShortcutCombo({ key: '}', code: 'BracketRight', ctrlKey: false, metaKey: false, altKey: false, shiftKey: true })).toBe('Shift+]');
    expect(eventToShortcutCombo({ key: '|', code: 'Backslash', ctrlKey: false, metaKey: false, altKey: false, shiftKey: true })).toBe('Shift+\\');
    expect(eventToShortcutCombo({ key: 'Process', code: 'BracketLeft', ctrlKey: false, metaKey: false, altKey: false, shiftKey: true })).toBe('Shift+[');

    vi.stubGlobal('document', { querySelector: () => null });
    const store = useTimelineProjectStore();
    const editor = useTimelineEditorStore();
    const preferences = useTimelinePreferencesStore();
    const { session, projection } = createStateBuffHarness(store, editor, preferences);
    const trimLeftAtCursor = vi.fn(() => true);
    const splitAtCursor = vi.fn(() => true);
    const trimRightAtCursor = vi.fn(() => true);
    const openSnippets = vi.fn();
    const handleKeydown = createTimelineKeydownHandler({
      session,
      choices: {
        projection,
        damageChoices: computed(() => ({ quick: [] })),
        buffChoices: computed(() => ({ all: [], quick: [] })),
      },
      transport: { pause: vi.fn(), togglePlay: vi.fn(), fitScale: vi.fn() },
      actions: {
        records: {
          selectActorSmart: vi.fn(),
          handleQuickAction: vi.fn(),
          handleMoveRecord: vi.fn(),
          isRecordLocked: () => false,
          handleClearSelection: vi.fn(),
        },
        inserts: {
          recordDamageChoice: vi.fn(),
          recordBuffChoice: vi.fn(),
          quickStateChoice: vi.fn(),
          selectBuffBar: vi.fn(),
        },
        clipboard: {
          deleteSelection: () => false,
          cutSelection: () => false,
          copySelection: () => false,
          pasteClipboard: vi.fn(),
          cloneSelection: vi.fn(),
          trimLeftAtCursor,
          splitAtCursor,
          trimRightAtCursor,
          openSnippets,
        },
      },
      clearContextMenu: vi.fn(),
    });

    const leftEv = makeKeyEvent({ key: '[', code: 'BracketLeft' });
    handleKeydown(leftEv.event);
    expect(trimLeftAtCursor).toHaveBeenCalledTimes(1);
    expect(leftEv.preventDefault).toHaveBeenCalledTimes(1);

    const splitEv = makeKeyEvent({ key: '\\', code: 'Backslash' });
    handleKeydown(splitEv.event);
    expect(splitAtCursor).toHaveBeenCalledTimes(1);
    expect(splitEv.preventDefault).toHaveBeenCalledTimes(1);

    const rightEv = makeKeyEvent({ key: ']', code: 'BracketRight' });
    handleKeydown(rightEv.event);
    expect(trimRightAtCursor).toHaveBeenCalledTimes(1);
    expect(rightEv.preventDefault).toHaveBeenCalledTimes(1);

    // Shift-modified brackets/backslash do not trigger bare cut shortcuts.
    handleKeydown(makeKeyEvent({ key: '{', code: 'BracketLeft', shiftKey: true }).event);
    handleKeydown(makeKeyEvent({ key: '|', code: 'Backslash', shiftKey: true }).event);
    handleKeydown(makeKeyEvent({ key: '}', code: 'BracketRight', shiftKey: true }).event);
    expect(trimLeftAtCursor).toHaveBeenCalledTimes(1);
    expect(splitAtCursor).toHaveBeenCalledTimes(1);
    expect(trimRightAtCursor).toHaveBeenCalledTimes(1);

    // Legacy 'S' triggers split when splitAtCursor is default '\' and 'S' is unbound.
    handleKeydown(makeKeyEvent({ key: 's', code: 'KeyS' }).event);
    expect(splitAtCursor).toHaveBeenCalledTimes(2);

    // Rebinding splitAtCursor disables legacy 'S' fallback.
    preferences.setTimelineShortcut('splitAtCursor', 'K');
    handleKeydown(makeKeyEvent({ key: 's', code: 'KeyS' }).event);
    expect(splitAtCursor).toHaveBeenCalledTimes(2);
    handleKeydown(makeKeyEvent({ key: 'k', code: 'KeyK' }).event);
    expect(splitAtCursor).toHaveBeenCalledTimes(3);

    // Default shortcut definitions exclude addMarker, assign F8/I without conflicts, and dispatch F8/I cleanly.
    expect(TIMELINE_SHORTCUT_DEFS.some(def => (def.id as string) === 'addMarker')).toBe(false);
    expect(findShortcutConflicts(defaultTimelineShortcutBindings()).size).toBe(0);
    expect(defaultTimelineShortcutBindings().togglePermanentBuffs).toBe('F8');
    expect(defaultTimelineShortcutBindings().openSnippets).toBe('I');
    const snippetsEv = makeKeyEvent({ key: 'i', code: 'KeyI' });
    handleKeydown(snippetsEv.event);
    expect(openSnippets).toHaveBeenCalledTimes(1);
    expect(snippetsEv.preventDefault).toHaveBeenCalledTimes(1);

    const permanentBefore = editor.showPermanentBuffs;
    const f8Ev = makeKeyEvent({ key: 'F8', code: 'F8' });
    handleKeydown(f8Ev.event);
    expect(editor.showPermanentBuffs).toBe(!permanentBefore);
    expect(f8Ev.preventDefault).toHaveBeenCalledTimes(1);

    // Disabled global shortcuts suppress keydown dispatch and enabledShortcut* display helpers.
    preferences.timelineShortcuts.enabled = false;
    handleKeydown(makeKeyEvent({ key: 'i', code: 'KeyI' }).event);
    expect(openSnippets).toHaveBeenCalledTimes(1);
    expect(preferences.enabledShortcutKeycap('openSnippets')).toBe('');
    expect(preferences.enabledShortcutLabel('delete')).toBe('');
    expect(preferences.shortcutTitleSuffix('togglePermanentBuffs')).toBe('');
    preferences.timelineShortcuts.enabled = true;
    expect(preferences.enabledShortcutLabel('delete')).toBe('Del');
    expect(preferences.shortcutTitleSuffix('openSnippets')).toBe(' (I)');

    // Open modal dialogs suppress timeline shortcut dispatch.
    vi.stubGlobal('document', { querySelector: (sel: string) => (sel.includes('dialog[open]') ? {} : null) });
    handleKeydown(makeKeyEvent({ key: 'i', code: 'KeyI' }).event);
    expect(openSnippets).toHaveBeenCalledTimes(1);
    vi.stubGlobal('document', { querySelector: () => null });

    // Binding 'S' to another action also disables legacy 'S' fallback even when splitAtCursor is '\'.
    preferences.resetTimelineShortcut('splitAtCursor');
    preferences.setTimelineShortcut('openSnippets', 'S');
    handleKeydown(makeKeyEvent({ key: 's', code: 'KeyS' }).event);
    expect(splitAtCursor).toHaveBeenCalledTimes(3);
    preferences.resetTimelineShortcut('openSnippets');

    // Preferences migration for legacy localStorage payloads.
    const shortcutKey = storageKeyFor('timeline-shortcuts');
    const loadPrefsFromStorage = (savedBindings: Record<string, string>) => {
      vi.stubGlobal('localStorage', createMemoryStorage({
        [shortcutKey]: JSON.stringify({ enabled: true, showBadges: true, bindings: savedBindings }),
      }));
      const freshPinia = createPinia();
      setActivePinia(freshPinia);
      try {
        return { ...useTimelinePreferencesStore().timelineShortcuts.bindings };
      } finally {
        disposePinia(freshPinia);
        setActivePinia(pinia);
      }
    };

    const legacyBindings: Record<string, string> = { ...defaultTimelineShortcutBindings() };
    delete legacyBindings.trimLeftAtCursor;
    delete legacyBindings.trimRightAtCursor;
    legacyBindings.splitAtCursor = 'S';
    const migrated = loadPrefsFromStorage(legacyBindings);
    expect(migrated.splitAtCursor).toBe('\\');
    expect(migrated.trimLeftAtCursor).toBe('[');
    expect(migrated.trimRightAtCursor).toBe(']');

    const explicitWithNewKeys = loadPrefsFromStorage({
      ...defaultTimelineShortcutBindings(),
      trimLeftAtCursor: '[',
      trimRightAtCursor: ']',
      splitAtCursor: 'S',
    });
    expect(explicitWithNewKeys.splitAtCursor).toBe('S');

    const customLegacySplit: Record<string, string> = { ...defaultTimelineShortcutBindings() };
    delete customLegacySplit.trimLeftAtCursor;
    delete customLegacySplit.trimRightAtCursor;
    customLegacySplit.splitAtCursor = 'K';
    expect(loadPrefsFromStorage(customLegacySplit).splitAtCursor).toBe('K');

    const legacyPermanentBindings: Record<string, string> = { ...defaultTimelineShortcutBindings(), addMarker: 'M' };
    delete legacyPermanentBindings.openSnippets;
    legacyPermanentBindings.togglePermanentBuffs = 'B';
    const migratedPermanent = loadPrefsFromStorage(legacyPermanentBindings);
    expect(migratedPermanent.togglePermanentBuffs).toBe('F8');
    expect(migratedPermanent.openSnippets).toBe('I');
    expect('addMarker' in migratedPermanent).toBe(false);

    // Custom permanent buff binding is preserved; existing F8 or I bindings prevent silent migration conflicts.
    const customPermanentBindings: Record<string, string> = { ...defaultTimelineShortcutBindings() };
    delete customPermanentBindings.openSnippets;
    customPermanentBindings.togglePermanentBuffs = 'P';
    expect(loadPrefsFromStorage(customPermanentBindings).togglePermanentBuffs).toBe('P');

    const conflictLegacyBindings: Record<string, string> = { ...defaultTimelineShortcutBindings() };
    delete conflictLegacyBindings.openSnippets;
    conflictLegacyBindings.togglePermanentBuffs = 'B';
    conflictLegacyBindings.fitScale = 'F8';
    conflictLegacyBindings.clone = 'I';
    const migratedConflictSafe = loadPrefsFromStorage(conflictLegacyBindings);
    expect(migratedConflictSafe.togglePermanentBuffs).toBe('B');
    expect(migratedConflictSafe.openSnippets).toBe('');
    expect(findShortcutConflicts(migratedConflictSafe).size).toBe(0);
  });
});

describe('buff row isolation, variant filtering, and grouped child refresh', () => {
  it('isolates distinct non-overlapping buffs into stable semantic rows across actor and global lanes', async () => {
    const [kaeyaMh, aetherDendro] = await Promise.all([
      attachFourPieceSet(kaeya, 'marechausseehunter'),
      loadTestBuild('aether-dendro', 'favoniussword'),
    ]);

    const project = createEmptyProject('buff-row-isolation-1a');
    project.enemy = createDefaultEnemy();
    const kid = addActorFromBuild(project, kaeyaMh, '凯亚');
    const bid = addActorFromBuild(project, structuredClone(barbaraTtds), '芭芭拉');
    const ownRef = grantedBuildEffects(kaeya)[0].effect.buff ?? grantedBuildEffects(kaeya)[0].effect.identity;
    const mhRef = { namespace: 'builtin' as const, id: 'marechausseehunter.hp-change' };
    const ttdsRef = { namespace: 'builtin' as const, id: 'thrillingtalesofdragonslayers.handoff-attack' };

    const ownId = addTimelineBuff(project, { actorId: kid, ref: ownRef, startMs: 0, endMs: 4000 });
    const mhId = addTimelineBuff(project, { actorId: kid, ref: mhRef, startMs: 6000, endMs: 10000 });
    const ttdsId = addTimelineBuff(project, { actorId: bid, recipientId: kid, ref: ttdsRef, startMs: 11000, endMs: 14000 });
    const rowOf = (id: string) => projectTimelineBuffBars(project, evaluateTimeline(project)).byActor.get(kid)!.find(b => b.recordId === id)!.row;
    expect([rowOf(ownId), rowOf(mhId), rowOf(ttdsId)]).toEqual([0, 1, 2]);

    // Dragging the later artifact buff ahead of the earlier character buff must keep row order fixed.
    Object.assign(project.buffs!.find(e => e.id === ownId)!, { startMs: 5000, endMs: 9000 });
    Object.assign(project.buffs!.find(e => e.id === mhId)!, { startMs: 0, endMs: 3000 });
    expect([rowOf(ownId), rowOf(mhId), rowOf(ttdsId)]).toEqual([0, 1, 2]);

    // Global buffs lane also assigns distinct rows to non-overlapping resonances.
    const globalProj = createEmptyProject('global-buff-row-isolation-1a');
    globalProj.enemy = createDefaultEnemy();
    const d1 = addActorFromBuild(globalProj, structuredClone(aetherDendro), '草主1');
    addActorFromBuild(globalProj, structuredClone(aetherDendro), '草主2');
    addActorFromBuild(globalProj, structuredClone(kaeya), '凯亚');
    addActorFromBuild(globalProj, structuredClone(jean), '琴');
    const choices = buildTimelineBuffChoices(globalProj, d1).all;
    const g1 = addTimelineBuff(globalProj, { actorId: d1, ref: choices.find(c => c.ref.id === 'resonance.dendro.first')!.ref, startMs: 0, endMs: 4000 });
    const g2 = addTimelineBuff(globalProj, { actorId: d1, ref: choices.find(c => c.ref.id === 'resonance.dendro.second')!.ref, startMs: 6000, endMs: 10000 });
    const globalBars = projectTimelineBuffBars(globalProj, evaluateTimeline(globalProj)).globalBuffs;
    expect(globalBars.find(b => b.recordId === g1)!.row).not.toBe(globalBars.find(b => b.recordId === g2)!.row);
  });

  it('filters no-op variants, syncs channel hold duration, and auto-selects stellar variant on action switch', async () => {
    const [arlecchino, noelle, odetteC2, danicaC0, aetherCryo] = await Promise.all([
      loadTestBuild('arlecchino', 'favoniuslance'),
      loadTestBuild('noelle', 'whiteblind'),
      loadTestBuild('odette', 'favoniussword', { constellation: 2 }),
      loadTestBuild('danica', 'wastergreatsword', { constellation: 0 }),
      loadTestBuild('aether-cryo', 'favoniussword'),
    ]);

    const project = createEmptyProject('palette-and-channel-sync');
    project.enemy = createDefaultEnemy();
    project.buffs = [];
    const arleId = addActorFromBuild(project, arlecchino, '阿蕾奇诺');
    const nid = addActorFromBuild(project, noelle, '诺艾尔');
    const oid = addActorFromBuild(project, odetteC2, '奥黛塔');
    const bid = addActorFromBuild(project, structuredClone(bennettNoblesse), '班尼特');
    addActorFromBuild(project, danicaC0, '达妮卡');
    const tcId = addActorFromBuild(project, aetherCryo, '冰主');
    await hydrateProjectActorActions(project);

    const bennettPalette = buildActorActionPalette(project, bid);
    expect(bennettPalette.l2Core.find(s => s.slotId === 'skill')!.options.map(o => o.label)).toEqual(['点按', '一段蓄力', '二段蓄力']);
    expect(bennettPalette.l2Core.find(s => s.slotId === 'plunge')!.options.map(o => o.label)).toEqual(['高空下落', '低空下落']);
    expect(buildActorActionPalette(project, arleId).selectableActions.find(a => a.actionId === 'arlecchino.normal.1')!.variants).toEqual([]);
    expect(buildActorActionPalette(project, nid).selectableActions.find(a => a.actionId === 'noelle.charged')!.variants)
      .toContainEqual({ key: 'final', label: '重击终结', channel: null });
    expect(buildActorActionPalette(project, oid).selectableActions.find(a => a.actionId === 'odette.skill')!.variants.map(v => [v.key, v.label]))
      .toEqual([['stellar-conduct', '星超导'], ['stellar-swirl', '星扩散']]);

    // Noelle charged channel -> final (channel: null) clears holdDurationMs; switching back restores default 1000ms.
    const chargedId = addQuickAction(project, { actorId: nid, kind: 'charged', timeMs: 0, comboStep: 1, explicitAnchor: true }, 2500).recordId;
    spawnActionChildren(project, [chargedId], { spawnBuffs: true, spawnStates: true });
    const wbBuff = project.buffs!.find(b => b.parentId === chargedId && b.buff.id === 'whiteblind.normal-charged-stacks')!;
    wbBuff.disabled = true;
    editTimelineRecord(project, chargedId, { field: 'holdDurationMs', value: 1800 });
    expect(project.buffs!.find(b => b.id === wbBuff.id)?.disabled).toBe(true);
    editTimelineRecord(project, chargedId, { field: 'actionVariant', variant: 'final' });
    expect(project.timeline.find(e => e.id === chargedId)!.holdDurationMs).toBeUndefined();
    expect(project.timeline.filter(e => e.derivedFrom?.actionRecordId === chargedId).map(e => e.damage?.hit.hitId)).toEqual(['noelle.normal.param6']);
    editTimelineRecord(project, chargedId, { field: 'actionVariant', variant: 'charged' });
    expect(project.timeline.find(e => e.id === chargedId)!.holdDurationMs).toBe(1000);
    expect(project.timeline.some(e => e.derivedFrom?.actionRecordId === chargedId && e.damage?.hit.hitId === 'noelle.normal.param5')).toBe(true);

    // Switching Odette normal -> skill auto-selects stellar-conduct in Cryo+Electro team.
    const n1Id = addQuickAction(project, { actorId: oid, kind: 'normal', timeMs: 4000, comboStep: 1, explicitAnchor: true }).recordId;
    editTimelineRecord(project, n1Id, { field: 'actionDefinition', actionId: 'odette.skill' });
    expect(project.timeline.find(e => e.id === n1Id)!.actionVariant).toBe('stellar-conduct');

    // Aether-Cryo normal attack keeps default 'a1' rather than auto-selecting ineffective 'stellar-conduct'.
    const tcN1Id = addQuickAction(project, { actorId: tcId, kind: 'normal', timeMs: 5000, comboStep: 1, explicitAnchor: true }).recordId;
    expect(project.timeline.find(e => e.id === tcN1Id)!.actionVariant).toBe('a1');
    expect(buildActorActionPalette(project, tcId).selectableActions.find(a => a.actionId === 'aether-cryo.normal.1')!.variants).toEqual([]);
  });

  it('refreshes grouped children cleanly without clobbering later casts or split tails and migrates matching hit edits', async () => {
    const [odetteC2, danicaC0, arlecchino, eula, vesna] = await Promise.all([
      loadTestBuild('odette', 'favoniussword', { constellation: 2 }),
      loadTestBuild('danica', 'wastergreatsword', { constellation: 0 }),
      loadTestBuild('arlecchino', 'favoniuslance'),
      loadTestBuild('eula', 'favoniusgreatsword'),
      loadTestBuild('vesna', 'favoniussword'),
    ]);

    // 1. Odette C2 E1 + E2 + split right tail + 3A hit migration + objective preservation.
    const project = createEmptyProject('odette-refresh-integrity');
    project.enemy = createDefaultEnemy();
    project.buffs = [];
    const oid = addActorFromBuild(project, odetteC2, '奥黛塔');
    addActorFromBuild(project, danicaC0, '达妮卡');
    await hydrateProjectActorActions(project);

    const e1Id = addQuickAction(project, { actorId: oid, kind: 'skill', timeMs: 0, comboStep: 1, explicitAnchor: true }).recordId;
    spawnActionChildren(project, [e1Id], { spawnBuffs: true, spawnStates: true });
    const e2Id = addQuickAction(project, { actorId: oid, kind: 'skill', timeMs: 12000, comboStep: 1, explicitAnchor: true }).recordId;
    spawnActionChildren(project, [e2Id], { spawnBuffs: true, spawnStates: true });

    const e2Splendor = clonePlain(project.buffs!.find(b => b.parentId === e2Id && b.buff.id === 'odette.a1.splendor-reaction-damage')!);
    const e1Splendor = project.buffs!.find(b => b.parentId === e1Id && b.buff.id === 'odette.a1.splendor-reaction-damage')!;
    const splitTail = splitTimelineBuffInterval(project, e1Splendor.id, 8000)!;
    splitTail.disabled = true;
    const tailSnapshot = clonePlain(splitTail);

    const e1Hits = () => project.timeline.filter(e => e.kind === 'damage' && e.derivedFrom?.actionRecordId === e1Id);
    const sharedHits = () => e1Hits()
      .filter(e => e.damage?.hit.hitId === 'odette.skill.param5')
      .sort((a, b) => a.derivedFrom!.ordinal - b.derivedFrom!.ordinal);
    const sharedHit = sharedHits()[2]!;
    const conductOnlyHit = e1Hits().find(e => e.damage?.hit.hitId === 'odette.skill.param6')!;
    const overriddenMs = sharedHit.timeMs + 123;
    editTimelineRecord(project, sharedHit.id, { field: 'crit', value: 'critical' });
    sharedHit.timeOverrideMs = overriddenMs;
    sharedHit.timeMs = overriddenMs;
    editTimelineRecord(project, conductOnlyHit.id, { field: 'crit', value: 'critical' });
    editTimelineRecord(project, e1Id, { field: 'append-derived-hit', hitId: 'odette.normal.param1', offsetMs: 500 });
    const customHitId = e1Hits().find(e => e.derivedFrom?.slotKey.startsWith('custom:'))!.id;
    project.objective.damageIds = project.timeline.filter(e => e.kind === 'damage' && e.id !== sharedHit.id).map(e => e.id);

    editTimelineRecord(project, e1Id, { field: 'actionVariant', variant: 'stellar-swirl' });
    expect(project.buffs!.find(b => b.id === e2Splendor.id)).toEqual(e2Splendor);
    expect(project.buffs!.find(b => b.id === tailSnapshot.id)).toEqual(tailSnapshot);
    expect(project.buffs!.find(b => b.parentId === e1Id && b.buff.id === 'odette.a1.splendor-reaction-damage')).toMatchObject({ startMs: 383, endMs: 8000 });
    expect(project.buffs!.some(b => b.parentId === e1Id && b.buff.id === 'odette.c2.mirror-shred-electro')).toBe(false);
    expect(project.buffs!.some(b => b.parentId === e1Id && b.buff.id === 'odette.c2.mirror-shred-anemo')).toBe(true);

    const migrated = sharedHits();
    expect(migrated[0]!.damage).toMatchObject({ crit: 'expected' });
    expect(migrated[0]!.timeOverrideMs).toBeUndefined();
    expect(migrated[2]!.damage).toMatchObject({ crit: 'critical' });
    expect(migrated[2]!.timeOverrideMs).toBe(overriddenMs);
    expect(project.objective.damageIds).not.toContain(migrated[2]!.id);
    expect(e1Hits().some(e => e.id === customHitId)).toBe(true);
    expect(e1Hits().some(e => e.damage?.hit.hitId === 'odette.skill.param6')).toBe(false);
    expect(e1Hits().some(e => e.damage?.hit.hitId === 'odette.skill.param7')).toBe(true);

    // 2. Bennett Q -> E cleans child recipientId buff; Arlecchino CA1/CA2 preserves CA2 open state and CA -> N1 cleans child states.
    const cleanProj = createEmptyProject('bennett-and-arle-cleanup');
    cleanProj.enemy = createDefaultEnemy();
    cleanProj.buffs = [];
    const bid = addActorFromBuild(cleanProj, structuredClone(bennettNoblesse), '班尼特');
    const arleId = addActorFromBuild(cleanProj, arlecchino, '阿蕾奇诺');
    const eulaId = addActorFromBuild(cleanProj, eula, '优菈');
    const vid = addActorFromBuild(cleanProj, vesna, '薇斯娜');
    await hydrateProjectActorActions(cleanProj);

    const qId = addQuickAction(cleanProj, { actorId: bid, kind: 'burst', timeMs: 0, comboStep: 1, explicitAnchor: true }).recordId;
    spawnActionChildren(cleanProj, [qId], { spawnBuffs: true, spawnStates: true });
    expect(cleanProj.buffs!.some(b => b.parentId === qId && b.buff.id === 'bennett.inspiration' && b.recipientId === bid)).toBe(true);
    editTimelineRecord(cleanProj, qId, { field: 'actionDefinition', actionId: 'bennett.skill' });
    expect(cleanProj.buffs!.some(b => b.parentId === qId && b.buff.id === 'bennett.inspiration')).toBe(false);

    const ca1Id = addQuickAction(cleanProj, { actorId: arleId, kind: 'charged', timeMs: 1000, comboStep: 1, explicitAnchor: true }).recordId;
    spawnActionChildren(cleanProj, [ca1Id], { spawnBuffs: true, spawnStates: true });
    const ca1TimeMs = cleanProj.timeline.find(e => e.id === ca1Id)!.timeMs;
    const ca2Id = addQuickAction(cleanProj, { actorId: arleId, kind: 'charged', timeMs: 3000, comboStep: 1, explicitAnchor: true }).recordId;
    spawnActionChildren(cleanProj, [ca2Id], { spawnBuffs: true, spawnStates: true });
    const ca2Masque = clonePlain(cleanProj.stateOverrides!.find(s => s.parentId === ca2Id && s.stateKey === 'arlecchino.masqueRedDeath')!);

    editTimelineRecord(cleanProj, ca1Id, { field: 'actionDefinition', actionId: 'arlecchino.charged' });
    expect(cleanProj.stateOverrides!.find(s => s.id === ca2Masque.id)).toEqual(ca2Masque);
    expect(cleanProj.stateOverrides!.find(s => s.parentId === ca1Id && s.stateKey === 'arlecchino.masqueRedDeath')).toMatchObject({ startMs: ca1TimeMs, endMs: ca2Masque.startMs });

    editTimelineRecord(cleanProj, ca1Id, { field: 'actionDefinition', actionId: 'arlecchino.normal.1' });
    expect((cleanProj.stateOverrides ?? []).filter(s => s.parentId === ca1Id)).toEqual([]);
    expect(cleanProj.stateOverrides!.find(s => s.id === ca2Masque.id)).toEqual(ca2Masque);

    const eulaEId = addQuickAction(cleanProj, { actorId: eulaId, kind: 'skill', timeMs: 0, comboStep: 1, explicitAnchor: true }).recordId;
    spawnActionChildren(cleanProj, [eulaEId], { spawnBuffs: true, spawnStates: true });
    const eulaN1Id = addQuickAction(cleanProj, { actorId: eulaId, kind: 'normal', timeMs: 2000, comboStep: 1, explicitAnchor: true }).recordId;
    const eulaN1TimeMs = cleanProj.timeline.find(e => e.id === eulaN1Id)!.timeMs;
    spawnActionChildren(cleanProj, [eulaN1Id], { spawnBuffs: true, spawnStates: true });
    editTimelineRecord(cleanProj, eulaN1Id, { field: 'actionDefinition', actionId: 'eula.skill.hold' });
    expect(cleanProj.stateOverrides!.find(s => s.parentId === eulaEId && s.stateKey === 'eula.grimheartStacks')).toMatchObject({ endMs: eulaN1TimeMs });

    const vesnaE1Id = addQuickAction(cleanProj, { actorId: vid, kind: 'skill', timeMs: 0, comboStep: 1, explicitAnchor: true }).recordId;
    spawnActionChildren(cleanProj, [vesnaE1Id], { spawnBuffs: true, spawnStates: true });
    const vesnaE2Id = addQuickAction(cleanProj, { actorId: vid, kind: 'skill', timeMs: 8000, comboStep: 1, explicitAnchor: true }).recordId;
    spawnActionChildren(cleanProj, [vesnaE2Id], { spawnBuffs: true, spawnStates: true });
    const vesnaE2SwordQi = clonePlain(cleanProj.stateOverrides!.find(s => s.parentId === vesnaE2Id && s.stateKey === 'vesna.swordQiSixths')!);
    editTimelineRecord(cleanProj, vesnaE1Id, { field: 'actionDefinition', actionId: 'vesna.skill-enter' });
    expect(cleanProj.stateOverrides!.find(s => s.id === vesnaE2SwordQi.id)).toEqual(vesnaE2SwordQi);
  });
});
