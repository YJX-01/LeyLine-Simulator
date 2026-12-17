import { describe, expect, it } from 'vitest';
import { createTimelinePanelReader, evaluateTimeline, readTimelinePanelAt } from '@leyline/engine';
import { getArtifactSet } from '@leyline/game-data';
import { putHitFact } from '@leyline/schema';
import { addTestActor, addTestFieldSwitch, addTestHit, createTestProject, loadTestBuild } from '../../../helpers/timeline-action-fixture';

describe('Timeline cursor character panel and offPanel filtering', () => {
  it('evaluates live on-panel buffs at cursorMs respecting [startMs, endMs) and onField switches', async () => {
    const [kaeya, bennett, xiangling, rosaria] = await Promise.all([
      loadTestBuild('kaeya', 'favoniussword'),
      loadTestBuild('bennett', 'favoniussword', { constellation: 1 }),
      loadTestBuild('xiangling', 'favoniuslance'),
      loadTestBuild('rosaria', 'favoniuslance'),
    ]);
    const project = createTestProject('cursor-panel-bennett');
    addTestActor(project, kaeya, 'kaeya');
    addTestActor(project, bennett, 'bennett');
    addTestActor(project, xiangling, 'xiangling');
    addTestActor(project, rosaria, 'rosaria');

    project.buffs = [{
      id: 'buff-bennett-q',
      actorId: 'bennett',
      buff: { namespace: 'builtin', id: 'bennett.inspiration' },
      startMs: 1000,
      endMs: 5000,
    }];
    // Switch from kaeya (default slot 0) to xiangling at 3000ms.
    addTestFieldSwitch(project, 'xiangling', 3000);

    const reader = createTimelinePanelReader(project);
    const before = reader.readAt('kaeya', 999);
    const atStart = reader.readAt('kaeya', 1000);
    const midOnField = reader.readAt('kaeya', 2500);
    const afterSwitchOffField = reader.readAt('kaeya', 3500);
    const atEnd = reader.readAt('kaeya', 5000);

    // Pyro resonance (bennett + xiangling) is active at all timestamps on panel.
    expect(before.stats.attack).toBeTypeOf('number');
    expect(atStart.stats.attack!).toBeGreaterThan(before.stats.attack! + 400);
    expect(midOnField.stats.attack!).toBeCloseTo(atStart.stats.attack!, 4);
    // Once switched to xiangling at 3000ms, kaeya is off-field so Bennett Q no longer adds to kaeya's panel.
    expect(afterSwitchOffField.stats.attack!).toBeCloseTo(before.stats.attack!, 4);
    expect(atEnd.stats.attack!).toBeCloseTo(before.stats.attack!, 4);

    // Meanwhile xiangling is on-field at 3500ms so she receives Bennett Q on her panel.
    const xlBefore = reader.readAt('xiangling', 2500);
    const xlOnField = reader.readAt('xiangling', 3500);
    expect(xlOnField.stats.attack!).toBeGreaterThan(xlBefore.stats.attack! + 400);
  }, 15000);

  it('excludes offPanel buffs (Mona C4) from cursor panel while still applying them to damage hits', async () => {
    const [kaeya, mona] = await Promise.all([
      loadTestBuild('kaeya', 'favoniussword'),
      loadTestBuild('mona', 'favoniuscodex', { constellation: 4 }),
    ]);
    const project = createTestProject('cursor-panel-mona-c4');
    addTestActor(project, kaeya, 'kaeya');
    addTestActor(project, mona, 'mona');
    addTestHit(project, 'kaeya', 'kaeya.skill.param1', 2000);

    const basePanel = readTimelinePanelAt(project, 'kaeya', 2000);
    const baseEval = evaluateTimeline(project);
    const baseDamage = baseEval.points[0]!.value!;

    // Activate Mona C4 omen crit interval covering 2000ms.
    project.buffs = [{
      id: 'buff-mona-c4',
      actorId: 'mona',
      buff: { namespace: 'builtin', id: 'mona.c4-omen-crit' },
      startMs: 1000,
      endMs: 5000,
    }];

    const panelWithOmen = readTimelinePanelAt(project, 'kaeya', 2000);
    // Mona C4 is marked offPanel: true, so kaeya's character panel critRate must NOT increase.
    expect(panelWithOmen.stats.critRate).toBeCloseTo(basePanel.stats.critRate!, 6);

    // However, actual hit evaluation MUST still receive Mona C4's +15% crit rate.
    const evalWithOmen = evaluateTimeline(project);
    expect(evalWithOmen.status).toBe('complete');
    expect(evalWithOmen.points[0]!.value!).toBeGreaterThan(baseDamage);
  });

  it('excludes hit-scoped appliesTo buffs (Kujou Sara C6) from cursor panel while keeping on-panel ATK buffs', async () => {
    const [fischl, sara] = await Promise.all([
      loadTestBuild('fischl', 'favoniuswarbow'),
      loadTestBuild('kujousara', 'favoniuswarbow', { constellation: 6 }),
    ]);
    const project = createTestProject('cursor-panel-sara-c6');
    addTestActor(project, fischl, 'fischl');
    addTestActor(project, sara, 'sara');

    const basePanel = readTimelinePanelAt(project, 'fischl', 2000);

    project.buffs = [
      {
        id: 'buff-sara-atk',
        actorId: 'sara',
        recipientId: 'fischl',
        buff: { namespace: 'builtin', id: 'kujousara.t1.tengu-attack' },
        startMs: 1000,
        endMs: 7000,
      },
      {
        id: 'buff-sara-c6',
        actorId: 'sara',
        recipientId: 'fischl',
        buff: { namespace: 'builtin', id: 'kujousara.c6.tengu-electro-crit' },
        startMs: 1000,
        endMs: 7000,
      },
    ];

    const boostedPanel = readTimelinePanelAt(project, 'fischl', 2000);
    // Sara E ATK buff IS on-panel.
    expect(boostedPanel.stats.attack!).toBeGreaterThan(basePanel.stats.attack! + 200);
    // Sara C6 electro critDamage has appliesTo: { elements: ['electro'] }, so it stays off the character panel.
    expect(boostedPanel.stats.critDamage).toBeCloseTo(basePanel.stats.critDamage!, 6);
  });

  it('excludes Blizzard Strayer 4pc and Cryo Resonance offPanel crit buffs even when aura.cryo is active', async () => {
    const [kaeya, rosaria, blizzardSet] = await Promise.all([
      loadTestBuild('kaeya', 'favoniussword'),
      loadTestBuild('rosaria', 'favoniuslance'),
      getArtifactSet('blizzardstrayer'),
    ]);
    kaeya.sets = [blizzardSet!];
    kaeya.artifacts = (['flower', 'plume', 'sands', 'goblet'] as const).map(slot => ({
      id: `bs-${slot}`,
      slot,
      setId: 'blizzardstrayer',
      rarity: 5 as const,
      level: 20,
      mainStat: slot === 'flower' ? 'hp' : slot === 'plume' ? 'attack' : 'attackPercent',
      substats: [],
      inventory: null,
      sourceRefs: [],
    }));
    const project = createTestProject('cursor-panel-cryo-offpanel');
    addTestActor(project, kaeya, 'kaeya');
    addTestActor(project, rosaria, 'rosaria');

    const basePanel = readTimelinePanelAt(project, 'kaeya', 1500);
    project.buffs = [
      {
        id: 'buff-bs-cryo',
        actorId: 'kaeya',
        buff: { namespace: 'builtin', id: 'blizzardstrayer.cryo' },
        startMs: 0,
        endMs: 5000,
      },
      {
        id: 'buff-res-cryo',
        actorId: 'kaeya',
        buff: { namespace: 'builtin', id: 'resonance.cryo' },
        startMs: 0,
        endMs: 5000,
      },
    ];
    const hitId = addTestHit(project, 'kaeya', 'kaeya.skill.param1', 1500);
    const record = project.timeline.find(entry => entry.id === hitId)!;
    record.damage!.facts ??= [];
    putHitFact(record.damage!.facts, { kind: 'target', id: 'target' }, 'aura.cryo', { kind: 'boolean', value: true });

    const panel = readTimelinePanelAt(project, 'kaeya', 1500);
    expect(panel.stats.critRate).toBeCloseTo(basePanel.stats.critRate!, 6);
  });
});
