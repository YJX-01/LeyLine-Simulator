import { describe, expect, it } from 'vitest';
import { linkCharacterFile } from '@leyline/game-data/character-file';
import { DEFAULT_COMBAT_BASELINE, type Build, type Project } from '@leyline/schema';
import { collectCalculationRoots } from '@leyline/engine';
import { prepareProjectRuntime, readRuntimePanel } from '../../../../src/engine/src/calculation/project/project';
import { addTestAction, addTestActor, addTestFieldSwitch, addTestHit, createTestProject, loadTestBuild } from '../../../helpers/timeline-action-fixture';

function standard() {
  const project = createTestProject();
  project.combatBaseline = { ...DEFAULT_COMBAT_BASELINE };
  return project;
}

function runtime(project: Project) {
  const prepared = prepareProjectRuntime(project);
  if (!prepared.ok) throw new Error(JSON.stringify(prepared.issues));
  return prepared.runtime;
}

function customClone(build: Build): Build {
  const source = build.character;
  const id = 'custom-' + source.id;
  const metadata: typeof source.metadata = JSON.parse(JSON.stringify(source.metadata).replaceAll('"' + source.id + '.', '"' + id + '.'));
  metadata.id = id;
  metadata.namespace = 'custom:timeline-regression';
  metadata.derivedFrom = { id: source.id, name: source.identity.name };
  const character = linkCharacterFile(metadata, source.dataVersion, collectCalculationRoots);
  expect(character.origin).toBe('custom');
  return { ...build, character };
}

describe('custom character explicit buff intervals', () => {
  it.each([
    ['bennett', 6, 'inspiration', 12000, 'attack'],
    ['kaedeharakazuha', 2, 'c2.autumn-em', 8000, 'elementalMastery'],
  ] as const)('relinks explicit %s buff intervals cleanly on custom character clones', async (id, constellation, buffSuffix, duration, stat) => {
    const builtin = await loadTestBuild(id, 'favoniussword', { constellation });
    const dealer = await loadTestBuild('kaeya');
    function sample(build: Build) {
      const p = standard();
      const prefix = build.character.id + '.';
      addTestActor(p, build, 'support');
      addTestActor(p, dealer, 'dealer');
      const castId = addTestAction(p, 'support', prefix + 'burst', 0);
      p.buffs = [{
        id: 'buff-field',
        actorId: 'support',
        buff: { namespace: build.character.namespace, id: prefix + buffSuffix },
        startMs: 0,
        endMs: duration,
        parentId: castId,
      }];
      addTestFieldSwitch(p, 'dealer', 600);
      const probes = [duration - 1, duration].map(time => addTestHit(p, 'dealer', 'kaeya.normal.param1', time));
      const r = runtime(p);
      return probes.map(probe => {
        const row = p.timeline.find(e => e.id === probe)!;
        return readRuntimePanel(r, 'dealer', row).stats[stat]!;
      });
    }
    const expected = sample(builtin);
    expect(expected[0]).toBeGreaterThan(expected[1]);
    expect(sample(customClone(builtin))).toEqual(expected);
  });
});
