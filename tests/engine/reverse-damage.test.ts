import { beforeAll, describe, expect, it } from 'vitest';
import { getArtifactSet } from '@leyline/game-data';
import {
  DEFAULT_COMBAT_BASELINE,
  characterHitRef,
  type ArtifactSetDefinition,
  type Build,
  type StatKey,
} from '@leyline/schema';
import {
  buildGroupedBuffVariables,
  enumerateActorCandidateHits,
  estimateReverseSearchSpacePure,
  evaluateTimeline,
  resolveLinkedAtomLocks,
  runReverseDamageWorkflow,
  runReverseSearch,
  type ReverseBuffAtom,
  type ReverseScenarioInput,
} from '@leyline/engine';
import { loadTestBuild } from '../helpers/test-fixtures';
import { addTimelineActor, createTimelineProject } from '../helpers/timeline-fixtures';

function makeArt(
  id: string,
  slot: Build['artifacts'][number]['slot'],
  setId: string,
  mainStat: StatKey,
  substats: { stat: StatKey; value: number }[] = [],
): Build['artifacts'][number] {
  return { id, slot, setId, rarity: 5, level: 20, mainStat, substats, inventory: null, sourceRefs: [] };
}

describe('reverse damage search engine solver', () => {
  let emblem: ArtifactSetDefinition;
  let noblesse: ArtifactSetDefinition;
  let xianglingBase: Build;
  let bennettBase: Build;

  beforeAll(async () => {
    [emblem, noblesse, xianglingBase, bennettBase] = await Promise.all([
      getArtifactSet('emblemofseveredfate'),
      getArtifactSet('noblesseoblige'),
      loadTestBuild('xiangling', 'thecatch', { constellation: 6, refinement: 5 }),
      loadTestBuild('bennett', 'aquilafavonia', { constellation: 5, refinement: 1 }),
    ]);
  });

  function buildTeamProject() {
    const xl: Build = {
      ...structuredClone(xianglingBase),
      sets: [emblem],
      artifacts: [
        makeArt('xl-f', 'flower', emblem.id, 'hp', [{ stat: 'critRate', value: 0.066 }, { stat: 'critDamage', value: 0.194 }, { stat: 'elementalMastery', value: 42 }]),
        makeArt('xl-p', 'plume', emblem.id, 'attack', [{ stat: 'critDamage', value: 0.14 }, { stat: 'energyRecharge', value: 0.162 }]),
        makeArt('xl-s', 'sands', emblem.id, 'energyRecharge', [{ stat: 'critRate', value: 0.097 }, { stat: 'critDamage', value: 0.132 }]),
        makeArt('xl-g', 'goblet', emblem.id, 'pyroBonus', [{ stat: 'critDamage', value: 0.21 }, { stat: 'attackPercent', value: 0.099 }]),
        makeArt('xl-c', 'circlet', emblem.id, 'critRate', [{ stat: 'critDamage', value: 0.202 }, { stat: 'elementalMastery', value: 37 }]),
      ],
    };
    const bn: Build = {
      ...structuredClone(bennettBase),
      sets: [noblesse],
      artifacts: [
        makeArt('bn-f', 'flower', noblesse.id, 'hp'),
        makeArt('bn-p', 'plume', noblesse.id, 'attack'),
        makeArt('bn-s', 'sands', noblesse.id, 'energyRecharge'),
        makeArt('bn-g', 'goblet', noblesse.id, 'hpPercent'),
        makeArt('bn-c', 'circlet', noblesse.id, 'healingBonus'),
      ],
    };
    const project = createTimelineProject('rev-engine');
    project.combatBaseline = { ...DEFAULT_COMBAT_BASELINE };
    project.enemy!.level = 100;
    const xlId = addTimelineActor(project, xl, 'xiangling');
    const bnId = addTimelineActor(project, bn, 'bennett');
    return { project, xl, xlId, bnId };
  }

  function makeAtoms(bnId: string): ReverseBuffAtom[] {
    const bennettChoice = {
      id: 'bn-q',
      ownerId: bnId,
      effect: { namespace: 'builtin', id: 'bennett.inspiration' },
      explicit: true,
      triggerKind: 'skill' as const,
      durationMs: 12000,
      requirements: [],
      fields: [],
      checked: false,
    };
    const noblesseChoice = {
      id: 'no-4pc',
      ownerId: bnId,
      effect: { namespace: 'builtin', id: 'noblesseoblige.burst-team-attack.team-attack' },
      explicit: true,
      triggerKind: 'skill' as const,
      durationMs: 12000,
      requirements: [],
      fields: [],
      checked: false,
    };
    return [
      { key: 'bennett.q', primary: bennettChoice, items: [bennettChoice], relevant: true, locked: false },
      { key: 'noblesse.4pc', primary: noblesseChoice, items: [noblesseChoice], relevant: true, locked: false },
    ];
  }

  it('recovers exact reaction, crit state, and teammate buff combination matching ground truth', () => {
    const { project, xl, xlId, bnId } = buildTeamProject();
    const pyronadoHit = xl.character.talents.find(t => t.category === 'burst')!.hits.at(-1)!;
    const hitRef = characterHitRef(xl.character, pyronadoHit.id);
    const atoms = makeAtoms(bnId);

    const groundProj = structuredClone(project);
    groundProj.timeline.push({
      id: 'gt',
      actor: xlId,
      kind: 'damage',
      timeMs: 0,
      order: 0,
      damage: { hit: hitRef, crit: 'critical', reaction: { type: 'vaporize', trigger: 'record-owner' } },
    });
    groundProj.buffs = [
      { id: 'b-q', actorId: bnId, buff: { namespace: 'builtin', id: 'bennett.inspiration' }, startMs: 0, endMs: 12000 },
      { id: 'b-no', actorId: bnId, buff: { namespace: 'builtin', id: 'noblesseoblige.burst-team-attack.team-attack' }, startMs: 0, endMs: 12000 },
    ];
    const gtVal = evaluateTimeline(groundProj).points[0].value!;
    const targetDamage = Math.round(gtVal);

    const scenarios: ReverseScenarioInput[] = (['noncritical', 'critical'] as const).flatMap(crit =>
      (['none', 'vaporize'] as const).map(rx => {
        const damage = { hit: hitRef, crit, reaction: rx === 'none' ? 'none' as const : { type: rx, trigger: 'record-owner' as const } };
        const p = structuredClone(project);
        p.timeline.push({ id: 'probe', actor: xlId, kind: 'damage', timeMs: 0, order: 0, damage });
        return {
          id: `${rx}-${crit}`,
          label: `${rx}/${crit}`,
          progressLabel: `${rx}/${crit}`,
          actorId: xlId,
          recordId: 'probe',
          crit,
          project: p,
          damage,
        };
      }),
    );

    const res = runReverseSearch(project, scenarios, atoms, {
      targetDamage,
      enableBinarySearchStacks: true,
      locks: {},
      maxResults: 4,
    });
    expect(res.status).toBe('completed');
    expect(res.matches.length).toBeGreaterThan(0);
    const best = res.matches[0];
    expect(best.scenarioId).toBe('vaporize-critical');
    expect(best.absDelta).toBeLessThanOrEqual(1);
    expect(best.assignments.get('bennett.q')?.kind).toBe('on');
    expect(best.assignments.get('noblesse.4pc')?.kind).toBe('on');
  });

  it('respects locked buff constraints, handles invalid targets gracefully, and supports progress/abort', () => {
    const { project, xl, xlId, bnId } = buildTeamProject();
    const pyronadoHit = xl.character.talents.find(t => t.category === 'burst')!.hits.at(-1)!;
    const hitRef = characterHitRef(xl.character, pyronadoHit.id);
    const atoms = makeAtoms(bnId);
    const grouped = buildGroupedBuffVariables(atoms);
    expect(grouped.length).toBe(2);
    expect(resolveLinkedAtomLocks(atoms, { 'bennett.q': { cardKey: 'bennett.q', state: 'off' } })).toMatchObject({
      'bennett.q': { state: 'off' },
    });

    const damage = { hit: hitRef, crit: 'critical' as const, reaction: 'none' as const };
    const scenarioProj = structuredClone(project);
    scenarioProj.timeline.push({ id: 'probe', actor: xlId, kind: 'damage', timeMs: 0, order: 0, damage });
    const scenarios: ReverseScenarioInput[] = [{
      id: 'none-critical',
      label: 'none/critical',
      progressLabel: 'none/critical',
      actorId: xlId,
      recordId: 'probe',
      crit: 'critical',
      project: scenarioProj,
      damage,
    }];

    // Zero/negative/NaN target returns empty cleanly.
    expect(runReverseSearch(project, scenarios, atoms, { targetDamage: 0, enableBinarySearchStacks: false, locks: {} }).matches).toEqual([]);
    expect(runReverseSearch(project, scenarios, atoms, { targetDamage: Number.NaN, enableBinarySearchStacks: false, locks: {} }).matches).toEqual([]);

    // Locked off prevents Bennett Q from turning on.
    const lockedRes = runReverseSearch(project, scenarios, atoms, {
      targetDamage: 50000,
      enableBinarySearchStacks: false,
      locks: { 'bennett.q': { cardKey: 'bennett.q', state: 'off' } },
      maxResults: 2,
    });
    expect(lockedRes.status).toBe('completed');
    expect(lockedRes.matches.every(m => m.assignments.get('bennett.q')?.kind !== 'on')).toBe(true);

    // Cooperative abort stops cleanly.
    let progressCount = 0;
    const aborted = runReverseSearch(
      project,
      scenarios,
      atoms,
      { targetDamage: 50000, enableBinarySearchStacks: false, locks: {}, maxResults: 2 },
      {
        onProgress: () => {
          progressCount++;
        },
        shouldAbort: () => progressCount >= 1,
      },
    );
    expect(aborted.status).toBe('aborted');
    expect(progressCount).toBeGreaterThanOrEqual(1);

    // Full pure workflow: candidate hit enumeration, search-space estimate, and exact hit recovery.
    const baselineDamage = evaluateTimeline(scenarioProj).points.find(p => p.id === 'probe')!.value!;
    const candidateHits = enumerateActorCandidateHits(xl, project.candidate.actors, xlId);
    expect(candidateHits.some(h => h.ref.hitId === pyronadoHit.id && h.available)).toBe(true);
    const est = estimateReverseSearchSpacePure({
      project,
      actorId: xlId,
      atoms: [],
      query: { critFilter: 'critical', includeStandaloneReactions: false, damageGroups: ['burst'], reactions: ['none'], locks: {} },
    });
    expect(est.scenarioCount).toBeGreaterThan(0);

    const wf = runReverseDamageWorkflow({
      project,
      actorId: xlId,
      atoms: [],
      teamChoiceIds: new Set(),
      maxResults: 3,
      query: {
        targetDamage: baselineDamage,
        critFilter: 'critical',
        includeStandaloneReactions: false,
        damageGroups: ['burst'],
        reactions: ['none'],
        locks: {},
        enableBinarySearchStacks: false,
      },
    });
    expect(wf.status).toBe('completed');
    expect(wf.matches.length).toBeGreaterThan(0);
    expect(wf.matches[0].absDelta).toBeLessThan(1);
  });
});
