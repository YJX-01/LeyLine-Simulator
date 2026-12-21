import { describe, expect, it } from 'vitest';
import type { DamageCalculatorDocument, Project } from '@leyline/schema';
import {
  buildTimelineTargetKey,
  resolveActiveDocumentActors,
  resolveAnalysisDisplayLabels,
  resolveAutoFallbackTimelineScope,
  resolveFavoriteLevelsMap,
  resolvePendingTimelineHandoff,
  resolveTimelineScopeCounts,
  resolveTimelineTargetDisplay,
} from '../../../../src/web/src/pages/analysis/analysis-target-resolution';

describe('analysis-target-resolution', () => {
  it('computes timeline scope counts and applies fallback priority cleanly', () => {
    const counts = resolveTimelineScopeCounts({
      selection: [],
      'time-range': ['d1'],
      objective: ['d1', 'd2'],
      all: ['d1', 'd2', 'd3'],
    });
    expect(counts).toEqual({ selection: 0, 'time-range': 1, objective: 2, all: 3 });

    expect(resolveAutoFallbackTimelineScope('selection', counts)).toBe('time-range');
    expect(resolveAutoFallbackTimelineScope('selection', { selection: 0, 'time-range': 0, objective: 2, all: 3 })).toBe('objective');
    expect(resolveAutoFallbackTimelineScope('selection', { selection: 0, 'time-range': 0, objective: 0, all: 3 })).toBe('all');
    expect(resolveAutoFallbackTimelineScope('selection', { selection: 1, 'time-range': 2, objective: 2, all: 3 })).toBe('selection');
    expect(resolveAutoFallbackTimelineScope('objective', { selection: 0, 'time-range': 1, objective: 0, all: 3 })).toBe('objective');
  });

  it('resolves active document record, actor, and hit owner accurately', () => {
    const doc = {
      actorId: 'a1',
      recordId: 'r1',
      project: {
        candidate: {
          actors: [{ id: 'a1', name: 'A1' }, { id: 'a2', name: 'A2' }],
        },
        timeline: [{ id: 'r1', actor: 'a2', kind: 'damage', timeMs: 100 }],
      },
    } as unknown as DamageCalculatorDocument;

    const resolved = resolveActiveDocumentActors(doc);
    expect(resolved.record?.id).toBe('r1');
    expect(resolved.actor?.id).toBe('a1');
    expect(resolved.hitOwner?.id).toBe('a2');

    const empty = resolveActiveDocumentActors(undefined);
    expect(empty).toEqual({ record: undefined, actor: undefined, hitOwner: undefined });
  });

  it('resolves timeline, saved, and live display labels', () => {
    const project = {
      id: 'p1',
      name: '蒸发队',
      candidate: { actors: [{ id: 'a1', name: '玛薇卡' }] },
      timeline: [],
    } as unknown as Project;

    const multi = resolveTimelineTargetDisplay({
      project,
      singleRecord: undefined,
      scope: 'time-range',
      recordIds: ['d1', 'd2'],
    });
    expect(multi).toEqual({ selectedLabel: '时间区间 2 段伤害', roleName: '蒸发队', teamName: undefined });

    const missing = resolveTimelineTargetDisplay({
      project: undefined,
      singleRecord: undefined,
      scope: 'all',
      recordIds: [],
    });
    expect(missing).toEqual({ selectedLabel: '', roleName: undefined, teamName: undefined });

    expect(resolveAnalysisDisplayLabels({
      isTimelineSource: true,
      timelineDisplay: multi,
      savedContext: { selectedLabel: 'saved', roleName: 'savedRole', teamName: 'savedTeam' },
      liveSummary: { selectedLabel: 'live', roleName: 'liveRole', teamName: 'liveTeam' },
      hasLoadedSaved: true,
    })).toEqual(multi);

    expect(resolveAnalysisDisplayLabels({
      isTimelineSource: false,
      timelineDisplay: multi,
      savedContext: { selectedLabel: 'saved', roleName: 'savedRole', teamName: 'savedTeam' },
      liveSummary: { selectedLabel: 'live', roleName: 'liveRole', teamName: 'liveTeam' },
      hasLoadedSaved: true,
    })).toEqual({ selectedLabel: 'saved', roleName: 'savedRole', teamName: 'savedTeam' });

    expect(resolveAnalysisDisplayLabels({
      isTimelineSource: false,
      timelineDisplay: multi,
      savedContext: undefined,
      liveSummary: { selectedLabel: 'live', roleName: 'liveRole', teamName: 'liveTeam' },
      hasLoadedSaved: false,
    })).toEqual({ selectedLabel: 'live', roleName: 'liveRole', teamName: 'liveTeam' });
  });

  it('builds deterministic timeline target keys and ignores time range outside time-range scope', () => {
    const allKey = buildTimelineTargetKey({
      projectId: 'p1',
      axisSig: 'sig-1',
      previewKey: '',
      scope: 'all',
      activeTimeRange: { startMs: 1000, endMs: 5000 },
      recordIds: ['d1', 'd2'],
    });
    expect(JSON.parse(allKey)).toEqual({
      projectId: 'p1',
      axisSig: 'sig-1',
      previewKey: '',
      scope: 'all',
      startMs: null,
      endMs: null,
      recordIds: ['d1', 'd2'],
    });

    const rangeKey = buildTimelineTargetKey({
      projectId: 'p1',
      axisSig: 'sig-1',
      previewKey: 'cand-1',
      scope: 'time-range',
      activeTimeRange: { startMs: 1000, endMs: 5000 },
      recordIds: ['d1'],
    });
    expect(JSON.parse(rangeKey)).toMatchObject({
      previewKey: 'cand-1',
      scope: 'time-range',
      startMs: 1000,
      endMs: 5000,
      recordIds: ['d1'],
    });
  });

  it('maps positive favorite levels and clones pending timeline handoff payloads', () => {
    const levels = resolveFavoriteLevelsMap(['a', 'b', 'c'], id => (id === 'a' ? 2 : id === 'c' ? 1 : 0));
    expect(levels).toEqual({ a: 2, c: 1 });

    const recordIds = ['r1', 'r2'];
    const timeRange = { startMs: 100, endMs: 900 };
    const handoff = resolvePendingTimelineHandoff({ scope: 'selection', recordIds, timeRange });
    expect(handoff).toEqual({ selection: ['r1', 'r2'], timeRange: { startMs: 100, endMs: 900 } });
    expect(handoff.selection).not.toBe(recordIds);
    expect(handoff.timeRange).not.toBe(timeRange);

    expect(resolvePendingTimelineHandoff({ scope: 'all', recordIds, timeRange })).toEqual({
      selection: null,
      timeRange: { startMs: 100, endMs: 900 },
    });
  });
});
