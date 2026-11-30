import { beforeAll, describe, expect, it } from 'vitest';
import { characterHitRef, putHitFact, type Build } from '@leyline/schema';
import { evaluateTimeline, resolveEquipmentPanel } from '@leyline/engine';
import {
  getArtifactMain,
  getArtifactSet,
  getBuildSources,
  getCharacter,
  getWeapon,
} from '@leyline/game-data';
import {
  applyCalculatorBuffs,
  calculatorBuffChoices,
  enableCalculatorBuff,
  resolveBuffSelection,
} from '../../../../src/web/src/domain/calculator/buffs';
import { calculatorIntervals } from '../../../../src/web/src/domain/calculator/conditions';
import {
  calculatorCritProject,
  createDamageCalculation,
  prepareCalculatorEvaluationProject,
} from '../../../../src/web/src/domain/calculator/damage-calculator';
import type { FormulaNode } from '../../../../src/web/src/domain/shared/formula-tree';
import { buildStatBreakdown } from '../../../../src/web/src/domain/calculator/panel-breakdown';
import { addActorFromBuild, defaultEnemy } from '../../../../src/web/src/domain/workbench/real-project';

function findNode(root: FormulaNode, id: string): FormulaNode | undefined {
  if (root.id === id) return root;
  for (const child of root.children ?? []) {
    const hit = findNode(child, id);
    if (hit) return hit;
  }
  return undefined;
}

describe('buildStatBreakdown hierarchical stat composition', () => {
  let artifactMain: Awaited<ReturnType<typeof getArtifactMain>>;
  let sources: Awaited<ReturnType<typeof getBuildSources>>;

  beforeAll(async () => {
    [artifactMain, sources] = await Promise.all([
      getArtifactMain(),
      getBuildSources(),
    ]);
  });

  async function buildWithArtifacts(): Promise<Build> {
    const [character, weapon, gladiator] = await Promise.all([
      getCharacter('diluc'),
      getWeapon('wolfsgravestone'),
      getArtifactSet('gladiatorsfinale'),
    ]);
    const artifacts: Build['artifacts'] = [
      {
        id: 'art-flower',
        setId: gladiator.id,
        slot: 'flower',
        rarity: 5,
        level: 20,
        mainStat: 'hp',
        substats: [
          { stat: 'attackPercent', value: 0.105 },
          { stat: 'critRate', value: 0.066 },
          { stat: 'elementalMastery', value: 42 },
        ],
        inventory: null,
        sourceRefs: [],
      },
      {
        id: 'art-plume',
        setId: gladiator.id,
        slot: 'plume',
        rarity: 5,
        level: 20,
        mainStat: 'attack',
        substats: [
          { stat: 'attackPercent', value: 0.058 },
          { stat: 'critDamage', value: 0.21 },
          { stat: 'hp', value: 508 },
        ],
        inventory: null,
        sourceRefs: [],
      },
      {
        id: 'art-sands',
        setId: gladiator.id,
        slot: 'sands',
        rarity: 5,
        level: 20,
        mainStat: 'attackPercent',
        substats: [
          { stat: 'attack', value: 33 },
          { stat: 'energyRecharge', value: 0.11 },
        ],
        inventory: null,
        sourceRefs: [],
      },
      {
        id: 'art-goblet',
        setId: gladiator.id,
        slot: 'goblet',
        rarity: 5,
        level: 20,
        mainStat: 'pyroBonus',
        substats: [
          { stat: 'defensePercent', value: 0.124 },
          { stat: 'critRate', value: 0.039 },
        ],
        inventory: null,
        sourceRefs: [],
      },
      {
        id: 'art-circlet',
        setId: gladiator.id,
        slot: 'circlet',
        rarity: 5,
        level: 20,
        mainStat: 'critDamage',
        substats: [
          { stat: 'hpPercent', value: 0.099 },
          { stat: 'defense', value: 39 },
        ],
        inventory: null,
        sourceRefs: [],
      },
    ];
    return {
      ...sources,
      schemaVersion: character.schemaVersion,
      dataVersion: character.dataVersion,
      kind: 'calculation-build',
      character,
      weapon,
      artifactMain,
      level: 90,
      ascension: 6,
      weaponLevel: 90,
      weaponAscension: 6,
      constellation: 0,
      refinement: 1,
      talents: { normal: 10, skill: 10, burst: 10 },
      artifacts,
      sets: [gladiator],
    };
  }

  it('decomposes white × (1 + %) + flat for hp/attack/defense and aggregates artifacts first before slot drill-down', async () => {
    const build = await buildWithArtifacts();
    const panel = resolveEquipmentPanel(build);

    // Attack: white * (1 + percent) + flat (no intermediate scaled wrapper)
    const atkNode = buildStatBreakdown({ stat: 'attack', panel, build });
    expect(atkNode.value).toBeCloseTo(panel.stats.attack!, 6);
    expect(atkNode.children!.map(c => c.id)).toEqual(['attack:white', 'attack:percent-factor', 'attack:flat']);
    const white = findNode(atkNode, 'attack:white')!;
    const percent = findNode(atkNode, 'attack:percent-factor')!;
    const flat = findNode(atkNode, 'attack:flat')!;
    expect(percent.label).toBe('百分比加成');
    expect(flat.label).toBe('固定值加成');
    expect(white.children!.map(c => c.label)).toEqual(['角色基础', '武器基础']);
    expect(white.children![0].children!.map(c => c.label)).toEqual(['角色等级基础', '角色突破']);
    expect(white.children![1].children!.map(c => c.label)).toEqual(['武器等级基础', '武器突破']);
    expect(white.value! * (percent.value ?? 1) + (flat.value ?? 0)).toBeCloseTo(panel.stats.attack!, 6);

    // Percent artifact contributions aggregated into a single 圣遗物 node
    const pctArt = findNode(atkNode, 'attack:percent:artifacts')!;
    expect(pctArt.label).toBe('圣遗物');
    expect(pctArt.source).toBe('3 个来源');
    expect(pctArt.children!.map(c => c.label)).toEqual(['生之花', '死之羽', '时之沙']);
    expect(pctArt.children!.reduce((s, c) => s + (c.value ?? 0), 0)).toBeCloseTo(pctArt.value!, 6);

    // Flat artifact contributions aggregated into a single 圣遗物 node
    const flatArt = findNode(atkNode, 'attack:flat:artifacts')!;
    expect(flatArt.label).toBe('圣遗物');
    expect(flatArt.source).toBe('2 个来源');
    expect(flatArt.children!.map(c => c.label)).toEqual(['死之羽', '时之沙']);
    expect(flatArt.children!.reduce((s, c) => s + (c.value ?? 0), 0)).toBeCloseTo(flatArt.value!, 6);

    // HP and Defense obey the same white × (1 + %) + flat invariant and unwrap character white base directly
    for (const stat of ['hp', 'defense'] as const) {
      const tree = buildStatBreakdown({ stat, panel, build });
      const wNode = findNode(tree, `${stat}:white`)!;
      expect(wNode.children!.map(c => c.label)).toEqual(['角色等级基础', '角色突破']);
      const w = wNode.value!;
      const p = findNode(tree, `${stat}:percent-factor`)!.value!;
      const f = findNode(tree, `${stat}:flat`)!.value!;
      expect(w * p + f).toBeCloseTo(panel.stats[stat]!, 6);
    }

    // Flat & secondary stats aggregate artifacts and sum to exact total
    for (const stat of ['elementalMastery', 'critRate', 'critDamage', 'energyRecharge', 'pyroBonus'] as const) {
      const tree = buildStatBreakdown({ stat, panel, build });
      expect(tree.value).toBeCloseTo(panel.stats[stat]!, 6);
      const childSum = tree.children!.reduce((s, c) => s + (c.value ?? 0), 0);
      expect(childSum).toBeCloseTo(panel.stats[stat]!, 6);
    }
  });

  it('captures direct attribute conversion buffs (Noelle Q) and percentage buffs (TTDS) with sub-formulas', async () => {
    const [noelle, lisa] = await Promise.all([
      buildWithArtifacts().then(async b => {
        const noelleChar = await getCharacter('noelle');
        return { ...b, character: noelleChar, artifacts: [], sets: [] };
      }),
      getCharacter('lisa').then(async character => ({
        ...sources,
        schemaVersion: character.schemaVersion,
        dataVersion: character.dataVersion,
        kind: 'calculation-build' as const,
        character,
        weapon: await getWeapon('thrillingtalesofdragonslayers'),
        artifactMain,
        level: 90,
        ascension: 6,
        weaponLevel: 70,
        weaponAscension: 4,
        constellation: 0,
        refinement: 5,
        talents: { normal: 10, skill: 10, burst: 10 },
        artifacts: [],
        sets: [],
      })),
    ]);

    const firstHit = noelle.character.talents[0].hits[0].id;
    const doc = createDamageCalculation(
      noelle,
      { hit: characterHitRef(noelle.character, firstHit), crit: 'expected', reaction: 'none' },
      defaultEnemy(),
    );
    const lisaId = addActorFromBuild(doc.project, lisa);
    let prepared = prepareCalculatorEvaluationProject(doc.project, doc.actorId, doc.recordId!);
    const record = prepared.timeline.find(entry => entry.id === doc.recordId)!;
    const damage = structuredClone(record.damage!);
    const intervals = calculatorIntervals(prepared, doc.actorId, record.timeMs, doc.recordId!);
    const choices = calculatorBuffChoices(prepared, doc.actorId, damage, record.timeMs, doc.recordId!, intervals);
    const noelleQ = choices.find(c => c.effect.id.includes('sweeping-time-attack'));
    const ttds = choices.find(c => c.effect.id === 'thrillingtalesofdragonslayers.handoff-attack');
    expect(noelleQ).toBeDefined();
    expect(ttds).toBeDefined();
    const changes = new Map<string, boolean>();
    if (noelleQ) {
      enableCalculatorBuff(noelleQ, damage, intervals, doc.actorId);
      putHitFact(
        damage.facts ??= [],
        { kind: 'actor', id: doc.actorId },
        'noelle.defenseAtSweeping',
        { kind: 'quantity', unit: 'defense', value: 1500 },
        'explicit',
      );
      changes.set(noelleQ.id, true);
    }
    if (ttds) {
      enableCalculatorBuff(ttds, damage, intervals, doc.actorId);
      changes.set(ttds.id, true);
    }
    const selected = resolveBuffSelection(choices, damage, intervals, doc.actorId, changes);
    const applied = applyCalculatorBuffs(prepared, damage, choices, selected, record.timeMs, doc.recordId!);
    prepared = applied.project;
    prepared.timeline.find(entry => entry.id === doc.recordId)!.damage = { ...damage, effectApplications: applied.applications };

    prepared = prepareCalculatorEvaluationProject(prepared, doc.actorId, doc.recordId!);
    const evaluated = evaluateTimeline(calculatorCritProject(prepared, doc.recordId!, 'expected'));
    const real = evaluated.points.find(p => p.id === doc.recordId)!.real!;
    const activeDamage = prepared.timeline.find(entry => entry.id === doc.recordId)!.damage!;
    const buffs = calculatorBuffChoices(prepared, doc.actorId, activeDamage, 0, doc.recordId!);
    const buildsByActorId = new Map(prepared.candidate.actors.map(a => [a.id, a.build!]));

    const atkTree = buildStatBreakdown({
      stat: 'attack',
      panel: real.panel,
      build: noelle,
      buffs,
      buildsByActorId,
    });
    const whiteVal = findNode(atkTree, 'attack:white')!.value!;
    const pctVal = findNode(atkTree, 'attack:percent-factor')!.value!;
    const flatNode = findNode(atkTree, 'attack:flat')!;
    expect(whiteVal * pctVal + (flatNode.value ?? 0)).toBeCloseTo(real.panel.stats.attack!, 5);

    const noelleEffect = flatNode.children!.find(c => c.source?.includes('诺艾尔') || c.label.includes('大扫除'));
    expect(noelleEffect).toBeDefined();
    expect(noelleEffect!.children?.length).toBeGreaterThan(0);

    const percentNode = findNode(atkTree, 'attack:percent-factor')!;
    const ttdsEffect = percentNode.children!.find(c => c.source?.includes('讨龙') || c.label.includes('讨龙'));
    expect(ttdsEffect).toBeDefined();
    expect(ttdsEffect!.value).toBeCloseTo(0.48, 6);
  });
});
