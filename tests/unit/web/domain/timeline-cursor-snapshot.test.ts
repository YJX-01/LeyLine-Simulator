import { describe, expect, it } from 'vitest';
import { evaluateTimeline } from '@leyline/engine';
import { collectActiveBuffSnapshotsAt } from '../../../../src/web/src/domain/timeline';
import { addTestActor, createTestProject, loadTestBuild } from '../../../helpers/timeline-action-fixture';

describe('Timeline cursor active buff snapshot', () => {
  it('lists active timed buffs at cursorMs with remainingMs and separates permanent buffs', async () => {
    const [kaeya, bennett, xiangling, rosaria] = await Promise.all([
      loadTestBuild('kaeya', 'favoniussword'),
      loadTestBuild('bennett', 'favoniussword', { constellation: 1 }),
      loadTestBuild('xiangling', 'favoniuslance'),
      loadTestBuild('rosaria', 'favoniuslance'),
    ]);
    const project = createTestProject('cursor-buffs-test');
    addTestActor(project, kaeya, 'kaeya');
    addTestActor(project, bennett, 'bennett');
    addTestActor(project, xiangling, 'xiangling');
    addTestActor(project, rosaria, 'rosaria');

    project.buffs = [
      {
        id: 'b-active',
        actorId: 'bennett',
        buff: { namespace: 'builtin', id: 'bennett.inspiration' },
        startMs: 1000,
        endMs: 13000,
      },
      {
        id: 'b-disabled',
        actorId: 'bennett',
        buff: { namespace: 'builtin', id: 'bennett.c6.inspiration-pyro' },
        startMs: 1000,
        endMs: 13000,
        disabled: true,
      },
      {
        id: 'b-future',
        actorId: 'xiangling',
        buff: { namespace: 'builtin', id: 'xiangling.chili-attack' },
        startMs: 5000,
        endMs: 15000,
      },
    ];

    const evaluated = evaluateTimeline(project);

    const before = collectActiveBuffSnapshotsAt(project, evaluated, 500, { actorId: 'kaeya' });
    expect(before.timed).toHaveLength(0);
    // Pyro resonance (bennett + xiangling) is present in permanent buffs.
    expect(before.permanent.some(entry => entry.bar.globalKind === 'resonance')).toBe(true);

    const during = collectActiveBuffSnapshotsAt(project, evaluated, 3500, { actorId: 'kaeya' });
    expect(during.timed).toHaveLength(1);
    expect(during.timed[0]!.bar.recordId).toBe('b-active');
    expect(during.timed[0]!.remainingMs).toBe(9500);
    expect(during.timed[0]!.affectsSelectedActor).toBe(true);

    // Half-open [startMs, endMs): expired at exact endMs.
    const atEnd = collectActiveBuffSnapshotsAt(project, evaluated, 13000, { actorId: 'kaeya' });
    expect(atEnd.timed.some(entry => entry.bar.recordId === 'b-active')).toBe(false);
    expect(atEnd.timed.some(entry => entry.bar.recordId === 'b-future')).toBe(true);
  });
});
