import { performance } from 'node:perf_hooks';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { expandTimelineActions } from '@leyline/engine';
import { OPTIMAL_ACTION_DELAYS_MS, projectSchema } from '@leyline/schema';
import { hydrateProjectActionStates } from '../../../../src/web/src/domain/workbench/action-states-hydration';
import { addActorFromBuild, addSkillAction, addSkillHit, defaultEnemy } from '../../../../src/web/src/domain/workbench/real-project';
import { moveTimelineRecord } from '../../../../src/web/src/domain/workbench/timeline-nle';
import { createEmptyProject } from '../../../../src/web/src/domain/workbench/workbench-project';
import { loadTestBuild } from '../../../helpers/timeline-action-fixture';

async function buildScaleProject(actionCount: number, withSpeedBuff: boolean) {
  const [bennett, furina, ineffa] = await Promise.all([
    loadTestBuild('bennett', withSpeedBuff ? 'skywardblade' : 'favoniussword'),
    loadTestBuild('furina', 'splendoroftranquilwaters'),
    loadTestBuild('ineffa', 'favoniuslance'),
  ]);
  const project = createEmptyProject();
  project.enemy = defaultEnemy();
  project.timing = {
    mode: 'optimal',
    delaysMs: { ...OPTIMAL_ACTION_DELAYS_MS },
    enableHitlag: true,
    autoExpand: true,
  };
  const bid = addActorFromBuild(project, bennett, '班尼特');
  const fid = addActorFromBuild(project, furina, '芙宁娜');
  const iid = addActorFromBuild(project, ineffa, '伊涅芙');
  await hydrateProjectActionStates(project);

  let t = 0;
  for (let i = 0; i < actionCount; i++) {
    const mod = i % 6;
    if (mod === 0) {
      const id = addSkillAction(project, bid, 'bennett.burst', t);
      const rec = project.timeline.find(r => r.id === id)!;
      rec.actionKind = 'burst';
      rec.actionVariant = 'burst';
      t += 900;
    } else if (mod === 1) {
      const id = addSkillAction(project, fid, 'furina.skill', t);
      const rec = project.timeline.find(r => r.id === id)!;
      rec.actionKind = 'skill';
      rec.actionVariant = 'tap';
      t += 900;
    } else if (mod === 2) {
      const id = addSkillAction(project, iid, 'ineffa.skill', t);
      const rec = project.timeline.find(r => r.id === id)!;
      rec.actionKind = 'skill';
      rec.actionVariant = 'tap';
      t += 600;
    } else {
      const step = ((mod - 3) % 4) + 1;
      const id = addSkillAction(project, bid, 'bennett.normal', t);
      const rec = project.timeline.find(r => r.id === id)!;
      rec.actionKind = 'normal';
      rec.actionVariant = `a${step}`;
      const hitId = addSkillHit(project, bid, 'bennett.normal', step - 1, t + 217, { crit: 'expected', reaction: 'none' });
      project.timeline.find(r => r.id === hitId)!.sourceEventIds = [id];
      t += 400;
    }
  }
  return project;
}

function timelineFingerprint(result: ReturnType<typeof expandTimelineActions>): string {
  const payload = {
    timeline: result.project.timeline.map(r => ({
      id: r.id,
      timeMs: r.timeMs,
      order: r.order,
      kind: r.kind,
      actor: r.actor,
      hitId: r.damage?.hit.hitId,
      slot: r.derivedFrom,
      override: r.timeOverrideMs,
      particle: r.derivedParticle,
    })),
    actions: result.schedule.actions.map(a => ({
      id: a.actionRecordId,
      cancelReadyMs: a.cancelReadyMs,
      endMs: a.endMs,
      attackSpeed: a.attackSpeed,
    })),
    particles: result.schedule.particles,
  };
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 16);
}

describe('Timeline P2 Item 10: expansion scale performance & deterministic equivalence', () => {
  it('measures repeatable scale growth (10/30/60/120 actions) and preserves exact same-ms order, derived hits, and overrides', async () => {
    for (const withSpeedBuff of [false, true]) {
      const rows: string[] = [];
      for (const n of [10, 30, 60, 120]) {
        const proj = await buildScaleProject(n, withSpeedBuff);
        const first = expandTimelineActions(proj, { settleResources: false });
        expect(projectSchema.safeParse(first.project).success).toBe(true);
        const fp = timelineFingerprint(first);

        // Set an explicit timeOverrideMs on a derived hit and re-expand to verify override preservation
        const sampleDerived = first.project.timeline.find(r => r.provenance === 'derived' && r.kind === 'damage')!;
        const overriddenTime = sampleDerived.timeMs + 37;
        moveTimelineRecord(first.project, { recordId: sampleDerived.id, nextTimeMs: overriddenTime });
        const reexpanded = expandTimelineActions(first.project, { settleResources: false });
        expect(reexpanded.project.timeline.find(r => r.id === sampleDerived.id)!.timeOverrideMs).toBe(overriddenTime);
        const runs = n <= 30 ? 5 : 3;
        const t0 = performance.now();
        for (let r = 0; r < runs; r++) {
          const runRes = expandTimelineActions(proj, { settleResources: false });
          expect(timelineFingerprint(runRes)).toBe(fp);
        }
        const avgMs = (performance.now() - t0) / runs;
        rows.push(`N=${String(n).padStart(3)} rec=${String(first.project.timeline.length).padStart(4)} avg=${avgMs.toFixed(2)}ms fp=${fp}`);

        // Verify attack-speed reader equivalence on speedBuff=true (Skyward Blade burst grants +10% Normal Attack Speed)
        if (withSpeedBuff && n === 30) {
          const bennettNormals = first.schedule.actions.filter(a => a.kind === 'normal');
          expect(bennettNormals.length).toBeGreaterThan(0);
          expect(bennettNormals.some(a => Math.abs(a.attackSpeed - 1.1) < 1e-6)).toBe(true);
          // Compare against explicit readAttackSpeed returning exact 1.1 for normals after burst
          const manualSpeedRes = expandTimelineActions(proj, {
            settleResources: false,
            readAttackSpeed: (_actorId, timeMs, kind) => (kind === 'normal' && timeMs >= 0 ? 1.1 : 1),
          });
          expect(timelineFingerprint(manualSpeedRes)).toBe(fp);
        }
      }
      console.log(`[bench speedBuff=${withSpeedBuff}]\n  ${rows.join('\n  ')}`);
    }
  }, 60000);
});
