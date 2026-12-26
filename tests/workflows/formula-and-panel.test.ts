import { beforeAll, describe, expect, it } from 'vitest';
import {
  calculatorCritProject,
  calculatorIntervals,
  createDefaultEnemy,
  enableCalculatorBuff,
  evaluateTimeline,
  prepareCalculatorEvaluationProject,
  resolveBuffSelection,
  resolveEquipmentPanel,
} from '@leyline/engine';
import {
  DATA_VERSION,
  getArtifactMain,
  getArtifactSet,
  getBuildSources,
  getCharacter,
  getReactionCalculationBundle,
  getWeapon,
  loadBattleScenes,
  stellarSwirlCoefficients,
} from '@leyline/game-data';
import {
  characterHitRef,
  projectSchema,
  putHitFact,
  sceneDefinitionSchema,
  type Build,
  type CalculationBundle,
  type DamageCalculatorDocument,
  type DamageRequest,
  type Project,
  type StatKey,
} from '@leyline/schema';
import {
  applyCalculatorBuffs,
  buildDamageFormulaTree,
  calculatorBuffChoices,
  calculatorBuffReadouts,
  calculatorRequest,
  createDamageCalculation,
  parseDamageCalculator,
} from '../../src/web/src/entities/combat';
import { buildStatBreakdown } from '../../src/web/src/entities/combat/panel';
import { packDocument } from '../../src/web/src/shared/lib/content-document';
import {
  damageNumber,
  formatCompactValue,
  formatExactValue,
  type FormulaNode,
} from '../../src/web/src/shared/lib/formula-tree';
import {
  addActorFromBuild,
  addSingleContributorReaction,
  addTransformativeReaction,
} from '../../src/web/src/entities/combat/project/mutations';
import { selectCatalogHit } from '../helpers/timeline-fixtures';

const RANGE_ATTR = 'attribute.reaction.electro-charged.rangeBonus';
const ENDURANCE_ATTR = 'attribute.actorEndureDelta';

let artifactMain: Awaited<ReturnType<typeof getArtifactMain>>;
let sources: Awaited<ReturnType<typeof getBuildSources>>;
let reactionRules: CalculationBundle;

function findNode(root: FormulaNode | null | undefined, id: string): FormulaNode | undefined {
  if (!root) return undefined;
  if (root.id === id) return root;
  for (const group of [root.children, root.numerator, root.denominator]) {
    for (const child of group ?? []) {
      const hit = findNode(child, id);
      if (hit) return hit;
    }
  }
  for (const state of root.states ?? []) {
    for (const entry of state.ranking) {
      const hit = findNode(entry, id);
      if (hit) return hit;
    }
  }
  return undefined;
}

function collectLabels(node: FormulaNode | null | undefined, out: string[] = []): string[] {
  if (!node) return out;
  out.push(node.label);
  for (const group of [node.children, node.numerator, node.denominator]) {
    for (const child of group ?? []) collectLabels(child, out);
  }
  for (const state of node.states ?? []) {
    for (const entry of state.ranking) collectLabels(entry, out);
  }
  return out;
}

async function makeBuild(
  characterId: string,
  weaponId: string,
  opts: { constellation?: number; refinement?: number; setId?: string; setPieces?: number; gobletStat?: StatKey } = {},
): Promise<Build> {
  const resolvedSetId = opts.setId ?? (opts.gobletStat ? 'gladiatorsfinale' : undefined);
  const [character, weapon, set] = await Promise.all([
    getCharacter(characterId),
    getWeapon(weaponId),
    resolvedSetId ? getArtifactSet(resolvedSetId) : Promise.resolve(undefined),
  ]);
  const artifacts: Build['artifacts'] = opts.gobletStat
    ? [
        {
          id: `${characterId}-goblet`,
          setId: set?.id ?? 'gladiatorsfinale',
          slot: 'goblet',
          rarity: 5,
          level: 20,
          mainStat: opts.gobletStat,
          substats: [{ stat: 'critDamage', value: 0.21 }],
          inventory: null,
          sourceRefs: [],
        },
      ]
    : [];
  const pieces = opts.setPieces ?? (set ? 4 : 0);
  return {
    ...sources,
    dataVersion: character.dataVersion,
    kind: 'calculation-build',
    character,
    weapon,
    artifactMain,
    level: 90,
    ascension: 6,
    weaponLevel: weapon.rarity >= 3 ? 90 : 70,
    weaponAscension: weapon.rarity >= 3 ? 6 : 4,
    constellation: opts.constellation ?? 0,
    refinement: opts.refinement ?? 1,
    talents: { normal: 10, skill: 10, burst: 10 },
    artifacts,
    sets: set ? [set] : [],
    ...(set && pieces && !artifacts.length
      ? { theoreticalSetSlots: set.slots.slice(0, pieces).map(slot => ({ slot, setId: set.id })) }
      : {}),
  };
}

function recordDamageRequest(entry: Project['timeline'][number], ownerBuild: Build): DamageRequest {
  if (entry.damage) return entry.damage;
  return {
    hit: { definition: { group: 'characters', namespace: ownerBuild.character.namespace, id: ownerBuild.character.id }, hitId: '' },
    crit: null,
    reaction: null,
    facts: entry.reactionEvent?.facts,
    effectApplications: entry.reactionEvent?.effectApplications,
  };
}

function evaluateDoc(doc: DamageCalculatorDocument, crit: 'expected' | 'critical' = 'expected') {
  const recordId = doc.recordId!;
  const prepared = prepareCalculatorEvaluationProject(doc.project, doc.actorId, recordId);
  const evalCrit = evaluateTimeline(calculatorCritProject(prepared, recordId, 'critical'));
  const evalExp = evaluateTimeline(calculatorCritProject(prepared, recordId, 'expected'));
  const critPoint = evalCrit.points.find(p => p.id === recordId)!;
  const expPoint = evalExp.points.find(p => p.id === recordId)!;
  const point = crit === 'expected' ? expPoint : critPoint;
  const entry = prepared.timeline.find(item => item.id === recordId)!;
  const ownerActor = doc.project.candidate.actors.find(a => a.id === entry.actor)!;
  const damageReq = recordDamageRequest(entry, ownerActor.build!);
  const buffs = calculatorBuffChoices(prepared, entry.actor, damageReq, entry.timeMs, recordId);
  const tree = buildDamageFormulaTree({
    real: point.real!,
    expected: expPoint.real,
    damage: damageReq,
    buffs,
    build: ownerActor.build,
    actors: doc.project.candidate.actors,
  });
  return { tree, real: point.real!, expectedReal: expPoint.real!, buffs };
}

function enableMatching(
  prepared: Project,
  actorId: string,
  recordId: string,
  predicate: (choice: ReturnType<typeof calculatorBuffChoices>[number]) => boolean,
): Project {
  const record = prepared.timeline.find(entry => entry.id === recordId)!;
  const damage = structuredClone(record.damage!);
  const intervals = calculatorIntervals(prepared, actorId, record.timeMs, recordId);
  const choices = calculatorBuffChoices(prepared, actorId, damage, record.timeMs, recordId, intervals);
  const changes = new Map<string, boolean>();
  for (const choice of choices) {
    if (!predicate(choice)) continue;
    enableCalculatorBuff(choice, damage, intervals, actorId);
    changes.set(choice.id, true);
  }
  const selected = resolveBuffSelection(choices, damage, intervals, actorId, changes);
  const applied = applyCalculatorBuffs(prepared, damage, choices, selected, record.timeMs, recordId);
  applied.project.timeline.find(entry => entry.id === recordId)!.damage = { ...damage, effectApplications: applied.applications };
  return applied.project;
}

beforeAll(async () => {
  [artifactMain, sources, reactionRules] = await Promise.all([
    getArtifactMain(),
    getBuildSources(),
    getReactionCalculationBundle(),
  ]);
});

describe('formula tree decomposition', () => {
  it('decomposes ordinary, amplifying, additive, Shenhe quill, transformative, defense cap, and resistance piecewise', async () => {
    const [diluc, kaeya, shenhe, fischl, lisa] = await Promise.all([
      makeBuild('diluc', 'wolfsgravestone', { gobletStat: 'pyroBonus' }),
      makeBuild('kaeya', 'favoniussword', { gobletStat: 'cryoBonus' }),
      makeBuild('shenhe', 'beginnersprotector'),
      makeBuild('fischl', 'thestringless'),
      makeBuild('lisa', 'thewidsith'),
    ]);

    const vapDoc = createDamageCalculation(
      diluc,
      { hit: characterHitRef(diluc.character, 'diluc.skill.param1'), crit: 'expected', reaction: { type: 'vaporize', trigger: 'record-owner' } },
      createDefaultEnemy(),
    );
    vapDoc.project.reactionRules = reactionRules;
    const vapEval = evaluateDoc(vapDoc);
    expect(vapEval.tree!.children!.map(c => c.id)).toEqual(['base', 'bonus', 'crit', 'defense', 'resistance', 'amplification']);
    expect(vapEval.tree!.children!.reduce((acc, node) => acc * (node.value ?? 1), 1)).toBeCloseTo(vapEval.real.value!, 5);
    expect(findNode(vapEval.tree, 'amp:em')?.numerator?.some(c => c.statKey === 'elementalMastery')).toBe(true);
    expect(findNode(vapEval.tree, 'amp:coeff')?.value).toBeCloseTo(1.5, 6);

    const quillDoc = createDamageCalculation(
      kaeya,
      { hit: characterHitRef(kaeya.character, 'kaeya.skill.param1'), crit: 'expected', reaction: 'none' },
      createDefaultEnemy(),
    );
    const shenheId = addActorFromBuild(quillDoc.project, shenhe);
    putHitFact(quillDoc.project.timeline[0].damage!.facts ??= [], { kind: 'actor', id: shenheId }, 'shenhe.quillTap', { kind: 'boolean', value: true }, 'explicit');
    quillDoc.project = enableMatching(
      prepareCalculatorEvaluationProject(quillDoc.project, quillDoc.actorId, quillDoc.recordId!),
      quillDoc.actorId,
      quillDoc.recordId!,
      choice => choice.ownerId !== quillDoc.actorId && choice.effect.id.includes('shenhe'),
    );
    const quillEval = evaluateDoc(quillDoc);
    expect(findNode(quillEval.tree, 'base-flat')?.value).toBeGreaterThan(0);

    const aggDoc = createDamageCalculation(
      fischl,
      { hit: characterHitRef(fischl.character, 'fischl.skill.param1'), crit: 'expected', reaction: { type: 'aggravate', trigger: 'record-owner' } },
      createDefaultEnemy(),
    );
    aggDoc.project.reactionRules = reactionRules;
    expect(findNode(evaluateDoc(aggDoc).tree, 'reaction-base')).toBeDefined();

    for (const [resVal, expectedFactor] of [[-0.2, 1.1], [0.1, 0.9], [0.8, 1 / (1 + 4 * 0.8)]] as const) {
      const enemy = createDefaultEnemy();
      enemy.defenseReduction = 0.95;
      enemy.resistances.pyro = resVal;
      const edge = evaluateDoc(createDamageCalculation(diluc, { hit: characterHitRef(diluc.character, 'diluc.skill.param1'), crit: 'expected', reaction: 'none' }, enemy));
      expect(findNode(edge.tree, 'defense')!.badge).toContain('90%');
      expect(findNode(edge.tree, 'defense')!.value).toBeCloseTo(1 / 1.1, 6);
      expect(findNode(edge.tree, 'resistance')!.value).toBeCloseTo(expectedFactor, 6);
    }

    const transDoc = createDamageCalculation(lisa, { hit: characterHitRef(lisa.character, 'lisa.skill.param1'), crit: 'expected', reaction: 'none' }, createDefaultEnemy());
    transDoc.recordId = addSingleContributorReaction(transDoc.project, transDoc.actorId, 'overloaded', 'pyro', 0, reactionRules, transDoc.recordId);
    const transEval = evaluateDoc(transDoc);
    expect(findNode(transEval.tree, 'trans:factor')).toBeDefined();
    expect(transEval.tree!.children!.reduce((acc, n) => acc * (n.value ?? 1), 1)).toBeCloseTo(transEval.real.value!, 5);
  });

  it('decomposes direct stellar/lunar hits, polar-field layers, and multi-contributor weighted sums', async () => {
    const [odette, sandrone, vesna, kaeya] = await Promise.all([
      makeBuild('odette', 'summitshaper', { constellation: 2 }),
      makeBuild('sandrone', 'wolfsgravestone'),
      makeBuild('vesna', 'favoniussword', { constellation: 6 }),
      makeBuild('kaeya', 'ironsting'),
    ]);

    for (const layers of [0, 6, 12]) {
      const doc = createDamageCalculation(odette, { hit: characterHitRef(odette.character, 'odette.skill.param6'), crit: 'expected', reaction: 'none' }, createDefaultEnemy());
      doc.project.buffs = [{
        id: 'pf',
        actorId: doc.actorId,
        buff: { namespace: 'builtin', id: 'reaction.stellar-conduct.polar-field' },
        startMs: 0,
        endMs: 7000,
        facts: { stellarAttachments: { kind: 'quantity', unit: 'count', value: layers } },
      }];
      putHitFact(doc.project.timeline[0].damage!.facts ??= [], { kind: 'actor', id: doc.actorId }, 'radiance', { kind: 'enum', value: 'stellar-conduct' }, 'explicit');
      const { tree, real } = evaluateDoc(doc);
      expect(findNode(tree, 'direct:coeff')?.value).toBeCloseTo(layers === 0 ? 1 : Math.min(1.4 + 0.05 * layers, 2), 6);
      expect(findNode(tree, 'direct:base-factor')?.value).toBeGreaterThan(1);
      expect(findNode(tree, 'direct:authority')?.value).toBeGreaterThan(1);
      expect(tree!.children!.reduce((acc, n) => acc * (n.value ?? 1), 1)).toBeCloseTo(real.value!, 4);
      expect(collectLabels(tree).filter(label => /^[A-Za-z0-9_$.:-]+$/.test(label))).toEqual([]);
    }

    // Sandrone direct stellar-conduct separates base factor and ×4 authority multiplier.
    const sDoc = createDamageCalculation(sandrone, { hit: characterHitRef(sandrone.character, 'sandrone.skill.param2'), crit: 'expected', reaction: 'none' }, createDefaultEnemy());
    putHitFact(sDoc.project.timeline[0].damage!.facts ??= [], { kind: 'actor', id: sDoc.actorId }, 'radiance', { kind: 'enum', value: 'stellar-conduct' }, 'explicit');
    putHitFact(sDoc.project.timeline[0].damage!.facts!, { kind: 'actor', id: sDoc.actorId }, 'sandrone.powerAbove50', { kind: 'boolean', value: true }, 'explicit');
    const sEval = evaluateDoc(sDoc);
    expect(findNode(sEval.tree, 'direct:authority')?.value).toBeCloseTo(4, 6);
    const secondRay = sEval.buffs.find(b => b.effect.id === 'sandrone.second-ray')!;
    expect(calculatorBuffReadouts(sEval.real, sEval.buffs).get(secondRay.id)?.some(([name, val]) => name.includes('大权区倍率') && val === '× 4')).toBe(true);

    // Multi-contributor standalone stellar-swirl builds weighted-sum states.
    const multiDoc = createDamageCalculation(vesna, { hit: characterHitRef(vesna.character, 'vesna.normal.param1'), crit: 'expected', reaction: 'none' }, createDefaultEnemy());
    const kaeyaId = addActorFromBuild(multiDoc.project, kaeya);
    multiDoc.project = projectSchema.parse({
      ...multiDoc.project,
      reactionRules,
      timeline: [{
        id: multiDoc.recordId!,
        actor: multiDoc.actorId,
        timeMs: 0,
        order: 0,
        kind: 'damage',
        reactionEvent: {
          family: 'stellar-swirl',
          element: 'anemo',
          triggerActorId: multiDoc.actorId,
          coefficient: stellarSwirlCoefficients.initialAnemo,
          contributors: [
            { actorId: multiDoc.actorId, qualified: true, crit: 'expected' },
            { actorId: kaeyaId, qualified: true, crit: 'expected' },
          ],
        },
      }],
    });
    const multiEval = evaluateDoc(multiDoc);
    expect(multiEval.tree!.kind).toBe('weighted-sum');
    expect(multiEval.tree!.states!.length).toBeGreaterThan(1);
    for (const state of multiEval.tree!.states!) {
      expect(state.ranking.reduce((sum, entry) => sum + (entry.weight ?? 0) * (entry.value ?? 0), 0)).toBeCloseTo(state.value!, 5);
    }

    // Conversion buff drill-down + no comma formatting.
    const kaeyaPjc = await makeBuild('kaeya', 'primordialjadecutter', { refinement: 1 });
    const pjcEval = evaluateDoc(createDamageCalculation(kaeyaPjc, { hit: characterHitRef(kaeyaPjc.character, 'kaeya.normal.param1'), crit: 'expected', reaction: 'none' }, createDefaultEnemy()));
    const flatNode = findNode(findNode(pjcEval.tree, 'scaling:attr:0'), 'attack:flat')!;
    const pjcNode = flatNode.children!.find(c => c.source === '磐岩结绿' || c.label.includes('生命值转攻击力') || c.label.includes('绿剑生命转攻'))!;
    expect(pjcNode.children).toHaveLength(2);
    expect(damageNumber(12345.678)).toBe('12345.678');
    expect(formatCompactValue(12345.678, 'number')).toBe('12345.7');
    expect(formatExactValue(987654.32, 'number')).toBe('987654.32');
  });
});

describe('panel stat breakdown', () => {
  it('decomposes white × (1 + %) + flat, aggregates artifacts, and captures Noelle Q + TTDS conversions', async () => {
    const [diluc, gladiator] = await Promise.all([makeBuild('diluc', 'wolfsgravestone'), getArtifactSet('gladiatorsfinale')]);
    const build: Build = {
      ...diluc,
      sets: [gladiator],
      artifacts: [
        {
          id: 'f', setId: gladiator.id, slot: 'flower', rarity: 5, level: 20, mainStat: 'hp',
          substats: [{ stat: 'attackPercent', value: 0.105 }, { stat: 'critRate', value: 0.066 }, { stat: 'elementalMastery', value: 42 }],
          inventory: null, sourceRefs: [],
        },
        {
          id: 'p', setId: gladiator.id, slot: 'plume', rarity: 5, level: 20, mainStat: 'attack',
          substats: [{ stat: 'attackPercent', value: 0.058 }, { stat: 'critDamage', value: 0.21 }, { stat: 'hp', value: 508 }],
          inventory: null, sourceRefs: [],
        },
        {
          id: 's', setId: gladiator.id, slot: 'sands', rarity: 5, level: 20, mainStat: 'attackPercent',
          substats: [{ stat: 'attack', value: 33 }, { stat: 'energyRecharge', value: 0.11 }],
          inventory: null, sourceRefs: [],
        },
        {
          id: 'g', setId: gladiator.id, slot: 'goblet', rarity: 5, level: 20, mainStat: 'pyroBonus',
          substats: [{ stat: 'defensePercent', value: 0.124 }],
          inventory: null, sourceRefs: [],
        },
        {
          id: 'c', setId: gladiator.id, slot: 'circlet', rarity: 5, level: 20, mainStat: 'critDamage',
          substats: [{ stat: 'hpPercent', value: 0.099 }, { stat: 'defense', value: 39 }],
          inventory: null, sourceRefs: [],
        },
      ],
    };
    const panel = resolveEquipmentPanel(build);
    const atkNode = buildStatBreakdown({ stat: 'attack', panel, build });
    expect(atkNode.value).toBeCloseTo(panel.stats.attack!, 6);
    expect(atkNode.children!.map(c => c.id)).toEqual(['attack:white', 'attack:percent-factor', 'attack:flat']);
    expect(findNode(atkNode, 'attack:percent:artifacts')?.children).toHaveLength(3);
    expect(findNode(atkNode, 'attack:flat:artifacts')?.children).toHaveLength(2);

    for (const stat of ['hp', 'defense'] as const) {
      const tree = buildStatBreakdown({ stat, panel, build });
      expect(findNode(tree, `${stat}:white`)!.value! * findNode(tree, `${stat}:percent-factor`)!.value! + findNode(tree, `${stat}:flat`)!.value!).toBeCloseTo(panel.stats[stat]!, 6);
    }

    // Conversion buff (Noelle Q) + percentage buff (TTDS).
    const [noelle, lisa] = await Promise.all([
      makeBuild('noelle', 'wolfsgravestone'),
      makeBuild('lisa', 'thrillingtalesofdragonslayers', { refinement: 5 }),
    ]);
    const doc = createDamageCalculation(noelle, { hit: characterHitRef(noelle.character, noelle.character.talents[0].hits[0].id), crit: 'expected', reaction: 'none' }, createDefaultEnemy());
    addActorFromBuild(doc.project, lisa);
    let prepared = prepareCalculatorEvaluationProject(doc.project, doc.actorId, doc.recordId!);
    const record = prepared.timeline[0];
    const damage = structuredClone(record.damage!);
    const intervals = calculatorIntervals(prepared, doc.actorId, record.timeMs, doc.recordId!);
    const choices = calculatorBuffChoices(prepared, doc.actorId, damage, record.timeMs, doc.recordId!, intervals);
    const noelleQ = choices.find(c => c.effect.id.includes('sweeping-time-attack'))!;
    const ttds = choices.find(c => c.effect.id === 'thrillingtalesofdragonslayers.handoff-attack')!;
    const changes = new Map<string, boolean>();
    enableCalculatorBuff(noelleQ, damage, intervals, doc.actorId);
    putHitFact(damage.facts ??= [], { kind: 'actor', id: doc.actorId }, 'noelle.defenseAtSweeping', { kind: 'quantity', unit: 'defense', value: 1500 }, 'explicit');
    changes.set(noelleQ.id, true);
    enableCalculatorBuff(ttds, damage, intervals, doc.actorId);
    changes.set(ttds.id, true);
    const applied = applyCalculatorBuffs(prepared, damage, choices, resolveBuffSelection(choices, damage, intervals, doc.actorId, changes), record.timeMs, doc.recordId!);
    prepared = applied.project;
    prepared.timeline[0].damage = { ...damage, effectApplications: applied.applications };
    prepared = prepareCalculatorEvaluationProject(prepared, doc.actorId, doc.recordId!);
    const real = evaluateTimeline(calculatorCritProject(prepared, doc.recordId!, 'expected')).points[0].real!;
    const buffs = calculatorBuffChoices(prepared, doc.actorId, prepared.timeline[0].damage!, 0, doc.recordId!);
    const atkTree = buildStatBreakdown({ stat: 'attack', panel: real.panel, build: noelle, buffs, buildsByActorId: new Map(prepared.candidate.actors.map(a => [a.id, a.build!])) });
    expect(findNode(atkTree, 'attack:flat')!.children!.some(c => c.source?.includes('诺艾尔') || c.label.includes('大扫除'))).toBe(true);
    expect(findNode(atkTree, 'attack:percent-factor')!.children!.find(c => c.source?.includes('讨龙') || c.label.includes('讨龙'))?.value).toBeCloseTo(0.48, 6);
  });
});

describe('scene snapshot dependencies', () => {
  const stripSceneAttrs = (bundle: CalculationBundle): CalculationBundle => ({
    ...bundle,
    attributes: bundle.attributes.filter(attribute => ![RANGE_ATTR, ENDURANCE_ATTR].includes(attribute.identity.id)),
    sources: bundle.sources.filter(source => source.id !== 'content.battle-scenes'),
  });

  it('evaluates range/endurance scenes on earlier loadouts, roundtrips cleanly, and rejects conflicting revisions', async () => {
    const [kaeya, scenes] = await Promise.all([makeBuild('kaeya', 'dullblade'), loadBattleScenes()]);
    const earlierBuild: Build = {
      ...kaeya,
      dataVersion: DATA_VERSION,
      level: 1,
      ascension: 0,
      weaponLevel: 1,
      weaponAscension: 0,
      talents: { normal: 1, skill: 1, burst: 1 },
      character: { ...kaeya.character, calculation: { ...kaeya.character.calculation, bundle: stripSceneAttrs(kaeya.character.calculation.bundle) } },
    };
    const baseDoc = createDamageCalculation(earlierBuild, { ...selectCatalogHit(earlierBuild, 'kaeya.skill', 0), crit: 'noncritical', reaction: 'none' }, createDefaultEnemy());
    const rulesWithout = stripSceneAttrs(reactionRules);
    const rangeScene = scenes.find(scene => scene.dependencies?.attributes[0].identity.id === RANGE_ATTR)!;
    const enduranceScene = scenes.find(scene => scene.dependencies?.attributes[0].identity.id === ENDURANCE_ATTR)!;

    for (const definition of [rangeScene, enduranceScene]) {
      const doc = structuredClone(baseDoc);
      const attrId = definition.dependencies!.attributes[0].identity.id;
      doc.project.sceneEffects = [{ definition, startMs: 0, endMs: 1000 }];
      if (attrId === RANGE_ATTR) {
        addTransformativeReaction(doc.project, doc.actorId, 'electro-charged', 'electro', 100, rulesWithout, doc.recordId);
      } else {
        doc.project.timeline[0].damage!.facts = [{
          subject: { kind: 'team' },
          values: {
            [`${definition.id}.activeLayers`]: {
              value: { kind: 'quantity', unit: 'count', value: 5 },
              provenance: 'explicit',
              sourceRefs: [],
            },
          },
        }];
      }
      const panelKey = attrId.slice('attribute.'.length);
      const result = evaluateTimeline(calculatorRequest(doc, 1).project);
      expect(result.points[0].real?.panel.attributes?.[panelKey]).toBe(attrId === RANGE_ATTR ? 1 : 0.3);
      const reopened = parseDamageCalculator(JSON.stringify(packDocument('damage-calculator', doc)));
      expect(evaluateTimeline(calculatorRequest(reopened, 2).project).points[0].value).toBe(result.points[0].value);
    }

    const { dependencies, ...earlierScene } = rangeScene;
    baseDoc.project.sceneEffects = [{ definition: earlierScene, startMs: 0, endMs: 1000 }];
    expect(() => calculatorRequest(baseDoc, 1)).toThrow('效果缺少属性定义');
    baseDoc.project.reactionRules = reactionRules;
    expect(calculatorRequest(baseDoc, 2).project.sceneEffects).toEqual(baseDoc.project.sceneEffects);

    const [attr] = dependencies!.attributes;
    const renamedAttr = { ...attr, identity: { ...attr.identity, id: 'attribute.other' } };
    expect(sceneDefinitionSchema.safeParse({
      ...earlierScene,
      dependencies: { ...dependencies!, attributes: [renamedAttr] },
    }).success).toBe(false);
    const alteredAttr = { ...attr, base: { kind: 'constant' as const, value: { kind: 'quantity' as const, unit: 'scalar' as const, value: 1 } } };
    baseDoc.project.sceneEffects = [{
      definition: { ...earlierScene, dependencies: { ...dependencies!, attributes: [alteredAttr] } },
      startMs: 0,
      endMs: 1000,
    }];
    expect(() => calculatorRequest(baseDoc, 3)).toThrow('相同完整身份对应不同定义');
  });
});
