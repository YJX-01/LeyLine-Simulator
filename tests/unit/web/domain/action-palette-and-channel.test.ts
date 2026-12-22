import { describe, expect, it } from 'vitest';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import { OPTIMAL_ACTION_DELAYS_MS, projectSchema } from '@leyline/schema';
import { spawnActionChildren, summarizeTimelineSchedule } from '@leyline/engine';
import { addActorFromBuild, defaultEnemy } from '../../../../src/web/src/domain/workbench/project-mutations';
import { hydrateProjectActionStates } from '../../../../src/web/src/domain/workbench/action-states-hydration';
import { createEmptyProject } from '../../../../src/web/src/domain/workbench/project-mutations';
import {
  addQuickAction,
  buildActorActionPalette,
  editTimelineRecord,
} from '../../../../src/web/src/domain/timeline';
import { useAxisEditorStore } from '../../../../src/web/src/stores/axis/axis-editor';
import { loadTestBuild } from '../../../helpers/timeline-action-fixture';

async function createHydratedSingleActorProject(charId: string, weaponId: string, constellation = 6) {
  const build = await loadTestBuild(charId, weaponId);
  build.constellation = constellation;
  const project = createEmptyProject(undefined, {
    mode: 'optimal',
    delaysMs: { ...OPTIMAL_ACTION_DELAYS_MS },
    autoExpand: true,
  });
  project.enemy = defaultEnemy();
  const actorId = addActorFromBuild(project, build, charId);
  await hydrateProjectActionStates(project);
  return { project, actorId };
}

describe('Character action-set palette, stances, channel duration & inspector edits', () => {
  it('omits L4/L3/stance controls for standard characters and enforces exact L2/L1 order', async () => {
    const { project, actorId } = await createHydratedSingleActorProject('xingqiu', 'favoniussword', 6);
    const palette = buildActorActionPalette(project, actorId, null, 1);

    expect(palette.l4Entry).toBeNull();
    expect(palette.l3Specials).toHaveLength(0);
    expect(palette.stances).toHaveLength(0);
    expect(palette.l2Core.map(s => s.slotId)).toEqual(['normal', 'charged', 'skill', 'burst', 'plunge']);
    expect(palette.l2Core.map(s => s.label)).toEqual(['普攻', '重击', '战技', '爆发', '下落']);
    expect(palette.l1Utility.map(s => s.slotId)).toEqual(['switch', 'dash', 'jump']);
    // Constellation-only / passive coordinated actions are not exposed on action bar
    expect(palette.selectableActions.some(a => a.actionId.includes('wave'))).toBe(false);
  }, 15000);

  it('groups tap/hold skill under E popover (E/K) and exposes L3 特E / 特Q and L4 出场 only when present', async () => {
    const [bennett, cyno, skirk, candace] = await Promise.all([
      createHydratedSingleActorProject('bennett', 'favoniussword', 6),
      createHydratedSingleActorProject('cyno', 'staffofthescarletsands', 0),
      createHydratedSingleActorProject('skirk', 'mistsplitterreforged', 0),
      createHydratedSingleActorProject('candace', 'favoniuslance', 6),
    ]);

    const bennettPal = buildActorActionPalette(bennett.project, bennett.actorId, null, 1);
    const bennettE = bennettPal.l2Core.find(s => s.slotId === 'skill')!;
    expect(bennettE.options.map(o => o.shortLabel)).toEqual(['E1', 'E2', 'E3']);
    expect(bennettE.options.map(o => o.subKey)).toEqual(['E', 'K', 'L']);
    expect(bennettPal.l3Specials).toHaveLength(0);

    const cynoPal = buildActorActionPalette(cyno.project, cyno.actorId, null, 1);
    expect(cynoPal.l3Specials.map(s => s.label)).toEqual(['特E']);
    expect(cynoPal.stances.length).toBe(2);

    const skirkPal = buildActorActionPalette(skirk.project, skirk.actorId, null, 0);
    expect(skirkPal.l3Specials.map(s => s.label)).toEqual(['特Q']);
    expect(skirkPal.l2Core.find(s => s.slotId === 'skill')!.options.map(o => o.shortLabel)).toEqual(['短E', '长E']);

    const candacePal = buildActorActionPalette(candace.project, candace.actorId, null, 6);
    expect(candacePal.l4Entry?.label).toBe('出场');
  }, 20000);

  it('switches stance actions, marks stance-modified keys, and maps bow aim to 重击 slot', async () => {
    const [raiden, ganyu] = await Promise.all([
      createHydratedSingleActorProject('raidenshogun', 'engulfinglightning', 0),
      createHydratedSingleActorProject('ganyu', 'amosbow', 0),
    ]);

    const basePal = buildActorActionPalette(raiden.project, raiden.actorId, null, 1);
    expect(basePal.stances.map(s => s.id)).toEqual(['__base__', 'musou']);
    expect(basePal.l2Core.find(s => s.slotId === 'normal')!.isStanceModified).toBe(false);

    const musouPal = buildActorActionPalette(raiden.project, raiden.actorId, 'musou', 1);
    expect(musouPal.l2Core.find(s => s.slotId === 'normal')!.isStanceModified).toBe(true);
    expect(musouPal.l2Core.find(s => s.slotId === 'charged')!.isStanceModified).toBe(true);
    expect(musouPal.l2Core.find(s => s.slotId === 'skill')!.isStanceModified).toBe(false);
    expect(musouPal.normalMaxSteps).toBe(5);

    const ganyuPal = buildActorActionPalette(ganyu.project, ganyu.actorId, null, 0);
    const ganyuCharged = ganyuPal.l2Core.find(s => s.slotId === 'charged')!;
    expect(ganyuCharged.label).toBe('重击');
    expect(ganyuCharged.options[0].kind).toBe('aim');
    expect(ganyuCharged.options[0].actionId).toBe('ganyu.aim');
  }, 20000);

  it('expands channeled charged attacks by holdDurationMs and refreshes derived hits on inspector edits', async () => {
    const { project, actorId } = await createHydratedSingleActorProject('sandrone', 'favoniussword', 0);
    const pal = buildActorActionPalette(project, actorId, null, 1);
    const chargedChoice = pal.l2Core.find(s => s.slotId === 'charged')!.options[0];
    expect(chargedChoice.channel?.defaultDurationMs).toBe(1000);

    const added = addQuickAction(project, {
      actorId,
      kind: 'charged',
      actionId: chargedChoice.actionId,
      actionVariant: chargedChoice.variant,
      holdDurationMs: 1000,
      timeMs: 0,
      comboStep: 1,
      explicitAnchor: true,
    });
    spawnActionChildren(project, [added.recordId], { timing: project.timing });
    const hitsAt1s = project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === added.recordId);
    expect(hitsAt1s.map(h => h.timeMs)).toEqual([300, 600, 900]);

    // Mark first hit as manually edited (critical) and change holdDurationMs to 2000ms via inspector
    hitsAt1s[0].damage!.crit = 'critical';
    editTimelineRecord(project, added.recordId, { field: 'holdDurationMs', value: 2000 });
    expect(projectSchema.safeParse(project).success).toBe(true);

    const hitsAt2s = project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === added.recordId);
    expect(hitsAt2s.length).toBe(6);
    expect(hitsAt2s[0].damage?.crit).toBe('critical');
    const sched = summarizeTimelineSchedule(project);
    expect(sched.actions[0].windupMs).toBe(2000);
    expect(sched.actions[0].endMs).toBe(2300);

    // Switch action definition in-place to E -> refreshes unmodified derived hits cleanly
    editTimelineRecord(project, added.recordId, { field: 'actionDefinition', actionId: 'sandrone.skill' });
    const updatedAction = project.timeline.find(r => r.id === added.recordId)!;
    expect(updatedAction.actionId).toBe('sandrone.skill');
    expect(updatedAction.holdDurationMs).toBeUndefined();
    const skillHits = project.timeline.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === added.recordId);
    expect(skillHits.some(h => h.damage?.hit.hitId === 'sandrone.skill.param1')).toBe(true);
  }, 20000);

  it('clears skillId when switching to a null-skillId action and persists actorStances in editor session snapshots', async () => {
    const { project, actorId } = await createHydratedSingleActorProject('kamisatoayaka', 'mistsplitterreforged', 0);
    const added = addQuickAction(project, {
      actorId,
      kind: 'skill',
      timeMs: 0,
      comboStep: 1,
      explicitAnchor: true,
    });
    editTimelineRecord(project, added.recordId, { field: 'actionDefinition', actionId: 'kamisatoayaka.dash' });
    const rec = project.timeline.find(r => r.id === added.recordId)!;
    expect(rec.actionId).toBe('kamisatoayaka.dash');
    expect(rec.skillId).toBeUndefined();
    expect(projectSchema.safeParse(project).success).toBe(true);

    const pinia = createPinia();
    setActivePinia(pinia);
    try {
      const editor = useAxisEditorStore();
      editor.setActorStance(actorId, 'musou');
      const snap = editor.captureSessionState();
      editor.setActorStance(actorId, null);
      expect(editor.actorStances[actorId]).toBeUndefined();
      editor.restoreSessionState(snap, project.id);
      expect(editor.actorStances[actorId]).toBe('musou');
    } finally {
      disposePinia(pinia);
    }
  }, 20000);
});
