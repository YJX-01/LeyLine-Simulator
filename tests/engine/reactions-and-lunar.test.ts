import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { getArtifactMain, getArtifactSet, getBuildSources, getCharacter, getCharacterActions, getReactionCalculationBundle, getWeapon } from '@leyline/game-data';
import {
  damageRequestSchema,
  definitionKey,
  elements,
  projectSchema,
  type AggregateRequest,
  type ArtifactMainTable,
  type Build,
  type BoundAggregateRequest,
  type CalculationBundle,
  type CharacterDefinition,
  type CombatActor,
  type CombatContext,
  type CombatFrame,
  type DamageOccurrence,
  type DamageQuery,
  type DamageRequest,
  type DefinitionRef,
  type Element,
  type Enemy,
  type EvaluatedValue,
  type StatKey,
  type Value,
  type WeaponDefinition,
} from '@leyline/schema';
import {
  calculationEffectInstanceId,
  compileCalculation,
  createStructuredCombatContext,
  describeCalculationTemplate,
  evaluateAggregate,
  evaluateBoundAggregate,
  evaluateCombatBindings,
  evaluateDamage,
  evaluateDamageQuery,
  evaluateStructuredHit,
  evaluateTimeline,
  prepareStructuredBuilds,
  selectCalculationValue,
  spawnBuffsForRecords,
  evaluateFormula,
  type CompiledCalculation,
} from '@leyline/engine';
import { createLegalArtifact } from '../helpers/test-fixtures';
import { buildPreNormalizedBaseBundle } from '../../tools/lib/catalog/calculation-library.mjs';
import {
  addTimelineAction,
  addTimelineActor,
  addTimelineHit,
  catalogBaseValue,
  createTimelineProject,
  evaluateCatalogBase,
  selectCatalogHit,
} from '../helpers/timeline-fixtures';

const ref = (id: string): DefinitionRef => ({ namespace: 'builtin', id });
const quantity = (unit: Extract<Value, { kind: 'quantity' }>['unit'], value: number): Value => ({
  kind: 'quantity',
  unit,
  value,
});
const constant = (unit: Extract<Value, { kind: 'quantity' }>['unit'], value: number) => ({
  kind: 'constant' as const,
  value: quantity(unit, value),
});
const fact = (value: Value | null) => ({
  value,
  provenance: 'explicit' as const,
  sourceRefs: [],
});
const numeric = (value: EvaluatedValue): number => {
  expect(value.state).toBe('known');
  return value.state === 'known' && value.value.kind === 'quantity' ? value.value.value : NaN;
};
const enemy: Enemy = {
  level: 90,
  resistances: Object.fromEntries(elements.map(element => [element, 0.1])) as Enemy['resistances'],
  defenseReduction: 0,
  defenseIgnore: 0,
};

function makeBareActor(id: string): CombatActor {
  return {
    id,
    inputs: {},
    facts: {},
    actorFacts: {},
    ascension: 6,
    constellation: 0,
    refinement: 1,
    setCounts: {},
    effects: [],
    talents: [],
  };
}

function makeFrame(actorId: string, eventId: string): CombatFrame {
  return {
    ownerId: actorId,
    recipientId: actorId,
    contributorId: null,
    targetId: 'target',
    eventId,
    sourceEventId: null,
    phase: 'before',
    facts: {},
    actorFacts: {},
    captures: {},
    applications: [],
    factOverrides: [],
    hit: null,
  };
}

function readDataJson<T>(relativePath: string): T {
  return JSON.parse(
    readFileSync(new URL(`../../src/game-data/data/${relativePath}`, import.meta.url), 'utf8'),
  ) as T;
}

const reactionLevels = readDataJson<{ rules: { levelMultipliers: Record<string, number> } }>('calculation/reactions.json').rules.levelMultipliers;
const charCurves = readDataJson<Record<string, number[]>>('tables/character-curves.json');

describe('amplifying, transformative, lunar, and stellar reactions', () => {
  let library: CalculationBundle;
  let program: CompiledCalculation;
  let main: ArtifactMainTable;
  let buildSources: Pick<Build, 'sources' | 'artifactMainSourceRefs'>;
  const chars = new Map<string, CharacterDefinition>();
  const weapons = new Map<string, WeaponDefinition>();

  async function ensureCharacter(id: string): Promise<CharacterDefinition> {
    const cached = chars.get(id);
    if (cached && cached.progression?.curves) return cached;
    const loaded = await getCharacter(id);
    chars.set(id, loaded);
    return loaded;
  }

  async function ensureWeapon(id: string): Promise<WeaponDefinition> {
    const cached = weapons.get(id);
    if (cached && cached.statCurve) return cached;
    const loaded = await getWeapon(id);
    weapons.set(id, loaded);
    return loaded;
  }

  beforeAll(async () => {
    library = structuredClone(buildPreNormalizedBaseBundle()) as CalculationBundle;
    const compiled = compileCalculation(library);
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics));
    program = compiled.program;
    [main, buildSources] = await Promise.all([getArtifactMain(), getBuildSources()]);
    for (const rawId of ['zibai', 'kukishinobu', 'ineffa', 'aino', 'flins', 'columbina']) {
      chars.set(rawId, readDataJson<CharacterDefinition>(`characters/${rawId}.json`));
    }
    weapons.set('dragonsbane', readDataJson<WeaponDefinition>('weapons/dragonsbane.json'));
  });

  // Pre-warm the catalog linker once so individual tests run in milliseconds.
  beforeAll(async () => {
    await ensureWeapon('favoniussword');
  });

  beforeAll(async () => {
    await ensureCharacter('kaeya');
  });

  async function buildFrom(charId: string, weaponId: string): Promise<Build> {
    const [character, weapon] = await Promise.all([ensureCharacter(charId), ensureWeapon(weaponId)]);
    return {
      kind: 'calculation-build',
      dataVersion: character.dataVersion,
      character,
      weapon,
      sets: [],
      artifacts: [],
      artifactMain: main,
      ...structuredClone(buildSources),
      level: 90,
      ascension: 6,
      constellation: 0,
      talents: { normal: 9, skill: 9, burst: 9 },
      weaponLevel: 90,
      weaponAscension: 6,
      refinement: 1,
    };
  }

  function calcReaction(element: Element, mode: string, em: number | null, level: number, bonus = 0) {
    const table = evaluateFormula(program, ref('reaction-level-multiplier'), { level: quantity('count', level) }).outputs.value;
    return evaluateFormula(program, ref(`${element}-ordinary-reaction`), {
      mode: { kind: 'enum', value: mode },
      em: em === null ? null : quantity('elementalMastery', em),
      levelMultiplier: table.state === 'known' ? table.value : null,
      amplifyingBonus: quantity('scalar', bonus),
      additiveBonus: quantity('scalar', 0),
    });
  }

  it.each([
    ['kaeya', 'melt', 3.2504, 18.6984 * 8.349 + 66.90411 + 41.0671 * 7.275 + 155.6, 1, 1.5],
    ['xingqiu', 'vaporize', 2.856, (16.9176 * 8.349 + 60.53229 + 41.0671 * 7.275 + 155.6) * 1.24, 1.2, 2],
  ] as const)('computes %s %s identically in direct and timeline paths', async (id, type, coeff, attack, elemBonus, rxMult) => {
    const build = await buildFrom(id, 'favoniussword');
    const hit: DamageRequest = {
      ...selectCatalogHit(build, `${id}.skill`, 0),
      crit: 'noncritical',
      reaction: { type, trigger: 'record-owner' },
    };
    const expected = attack * coeff * elemBonus * 0.45 * rxMult;
    const direct = evaluateDamage(build, hit, enemy);
    expect(direct.status).toBe('complete');
    expect(direct.value).toBeCloseTo(expected, 7);
    expect(direct.reaction).toMatchObject({ type, family: 'amplifying', trigger: 'record-owner', multiplier: rxMult });

    const project = createTimelineProject(`rx-${id}`);
    project.enemy = structuredClone(enemy);
    const actorId = addTimelineActor(project, build, id);
    addTimelineHit(project, actorId, hit.hit.hitId, 0, { crit: 'noncritical', reaction: hit.reaction });
    const res = evaluateTimeline(project);
    expect(res.status).toBe('complete');
    expect(res.totalValue).toBeCloseTo(expected, 7);
    expect(res.reads?.some(read => read.key === 'elementalMastery')).toBe(true);
    expect(projectSchema.safeParse(structuredClone(project)).success).toBe(true);
  });

  it('recalculates amplifying EM bonus from synthetic legal artifacts and enforces guards', async () => {
    const artifacts = (['flower', 'plume', 'sands', 'goblet', 'circlet'] as const).map((slot, idx) =>
      createLegalArtifact({
        id: `rx-em-${slot}`,
        setId: 'gladiatorsfinale',
        slot,
        rarity: 5,
        level: 20,
        mainStat: slot === 'flower' ? 'hp' : slot === 'plume' ? 'attack' : 'elementalMastery',
        substats: ['elementalMastery', 'attackPercent', 'attack', 'critRate'],
        seed: 901 + idx * 23,
      }),
    );
    const gladiator = await getArtifactSet('gladiatorsfinale');
    const build: Build = {
      ...(await buildFrom('kaeya', 'favoniussword')),
      sets: [gladiator],
      artifacts: artifacts.map(piece => ({ ...piece, inventory: null, sourceRefs: [] })),
    };
    const stats: Partial<Record<StatKey, number>> = {};
    for (const item of artifacts) {
      stats[item.mainStat] = (stats[item.mainStat] ?? 0) + main[item.rarity][item.mainStat]![item.level];
      for (const sub of item.substats) {
        stats[sub.stat] = (stats[sub.stat] ?? 0) + sub.value;
      }
    }
    const em = stats.elementalMastery ?? 0;
    const attack = (18.6984 * 8.349 + 66.90411 + 41.0671 * 7.275 + 155.6) * (1.18 + (stats.attackPercent ?? 0)) + (stats.attack ?? 0);
    const expected = attack * 3.2504 * 0.45 * 1.5 * (1 + (2.78 * em) / (1400 + em));
    const hit: DamageRequest = {
      ...selectCatalogHit(build, 'kaeya.skill', 0),
      crit: 'noncritical',
      reaction: { type: 'melt', trigger: 'record-owner' },
    };
    const res = evaluateDamage(build, hit, enemy);
    expect(res.status).toBe('complete');
    expect(res.value).toBeCloseTo(expected, 7);

    // Guard rails: missing trigger ownership, incompatible element, invalid transformative reaction on ordinary hit.
    expect(evaluateDamage(build, { ...hit, reaction: { type: 'melt', trigger: null } }, enemy).status).toBe('partial');
    expect(evaluateDamage(build, { ...hit, reaction: { type: 'vaporize', trigger: 'record-owner' } }, enemy).status).toBe('invalid');
    expect(damageRequestSchema.safeParse({ ...hit, reaction: { type: 'overloaded', trigger: 'record-owner' } }).success).toBe(false);
    const phys = await buildFrom('aether', 'favoniussword');
    expect(evaluateDamage(phys, { ...selectCatalogHit(phys, 'aether.normal', 0), crit: 'noncritical', reaction: { type: 'melt', trigger: 'record-owner' } }, enemy).status).toBe('invalid');
  });

  it('validates amplifying/additive directions, level multipliers, Crimson Witch bracket, and Spread', async () => {
    expect(numeric(calcReaction('hydro', 'vaporize', 0, 90).outputs.multiplier)).toBe(2);
    expect(numeric(calcReaction('pyro', 'vaporize', 0, 90).outputs.multiplier)).toBe(1.5);
    expect(numeric(calcReaction('pyro', 'melt', 0, 90).outputs.multiplier)).toBe(2);
    expect(numeric(calcReaction('cryo', 'melt', 0, 90, 0.15).outputs.multiplier)).toBeCloseTo(1.725, 12);
    expect(calcReaction('cryo', 'melt', null, 90).outputs.multiplier.state).toBe('unknown');
    expect(calcReaction('cryo', 'melt', -1, 90).outputs.multiplier.state).toBe('invalid');

    const nahida = await ensureCharacter('nahida');
    const appNotes = await ensureWeapon('apprenticesnotes');
    const attack = 23.275 * 8.739 + 95.57275 + appNotes.baseAttack * appNotes.attackCurve[70] + appNotes.promotion[4];
    const em = 115.2;
    const base = catalogBaseValue(
      evaluateCatalogBase(nahida, 'nahida.skill', 2, 9, stat => (stat === 'attack' ? attack : stat === 'elementalMastery' ? em : null)),
    );
    const spreadAdd = (1446.8535 * 1.25 * 197) / 137;
    const addedOut = calcReaction('dendro', 'spread', em, 90).outputs.added;
    expect(numeric(addedOut)).toBeCloseTo(spreadAdd, 8);
    const final = evaluateFormula(program, ref('ordinary-hit'), {
      skillBase: quantity('damage', base!),
      additiveReactionBase: addedOut.state === 'known' ? addedOut.value : null,
      ordinaryBonusMinusReduction: quantity('scalar', 0),
      critFactor: quantity('scalar', 1.5),
      defenseFactor: quantity('scalar', 0.5),
      resistanceFactor: quantity('scalar', 0.9),
    });
    expect(numeric(final.outputs.value)).toBeCloseTo((base! + spreadAdd) * 1.5 * 0.5 * 0.9, 7);
  });

  it('evaluates event outputs, Hyperbloom transformative damage, and inventory conflict reporting', async () => {
    const kuki = chars.get('kukishinobu')!;
    const ironSting = await ensureWeapon('ironsting');
    const em = ironSting.baseStat * ironSting.statCurve[90];
    const lvl90 = reactionLevels[90];
    const owner = makeBareActor(kuki.id);
    owner.inputs.level = fact(quantity('count', 90));
    owner.inputs.elementalMastery = fact(quantity('elementalMastery', em));
    const hbContext: CombatContext = {
      actors: [owner],
      targets: [{ id: 'target', inputs: {}, facts: {} }],
      team: { inputs: {}, facts: {}, actorFacts: {} },
      sources: [],
      factIntervals: [],
      events: [
        { id: 'hb', kind: 'reaction', actorId: owner.id, targetIds: ['target'], timeMs: 0, order: 0, reactionId: 'hyperbloom', sourceEventIds: [], facts: {} },
      ],
    };
    const hbFrame = makeFrame(owner.id, 'hb');
    hbFrame.hit = { skillId: null, hitId: null, category: null, family: 'transformative', element: 'dendro', origin: 'reaction', reactionId: 'hyperbloom' };
    const hbQuery: DamageQuery = {
      kind: 'event',
      eventId: 'hb',
      outputs: [{
        eventId: 'hb',
        outputId: 'projectile',
        actorId: owner.id,
        contributorIds: [owner.id],
        family: 'transformative',
        computation: {
          kind: 'formula',
          frame: hbFrame,
          invocation: {
            formula: ref('transformative'),
            output: 'value',
            captures: [],
            bindings: {
              levelMultiplier: {
                kind: 'formula',
                formula: ref('reaction-level-multiplier'),
                output: 'value',
                inputs: { level: { kind: 'attribute', actor: { role: 'owner' }, key: ref('attribute.level'), at: { kind: 'current', phase: 'same' } } },
              },
              em: { kind: 'attribute', actor: { role: 'owner' }, key: ref('attribute.elementalMastery'), at: { kind: 'current', phase: 'same' } },
              reactionCoefficient: constant('scalar', 3),
              reactionBonus: constant('scalar', 0),
              resistanceFactor: constant('scalar', 0.9),
            },
          },
        },
      }],
    };
    const hbRes = evaluateDamageQuery(program, hbContext, hbQuery);
    expect(hbRes.execution).toBe('complete');
    expect(numeric(hbRes.totals.all)).toBeCloseTo(3 * lvl90 * (1 + (16 * em) / (em + 2000)) * 0.9, 8);
    expect(hbRes.trace.some(node => ['defenseFactor', 'critRate', 'ordinaryBonusMinusReduction'].includes(node.nodeId))).toBe(false);

    // Charged event separates outputs and flags conflicting inventory allocations independently of math.
    const kaeya = await ensureCharacter('kaeya');
    const fav = await ensureWeapon('favoniussword');
    const atk = kaeya.attributes.base.attack * kaeya.progression.curves.attack[90]
      + kaeya.progression.promotion[6].attack
      + fav.baseAttack * fav.attackCurve[90]
      + fav.promotion[6];
    const rates = ['param6', 'param7'].map(
      id => kaeya.talents.find(t => t.id === 'kaeya.normal')!.parameters.find(p => p.id === id)!.values[0],
    );
    const evCtx: CombatContext = {
      actors: [makeBareActor('kaeya'), makeBareActor('xingqiu')],
      targets: [{ id: 'target', inputs: {}, facts: {} }],
      team: { inputs: {}, facts: {}, actorFacts: {} },
      sources: [],
      factIntervals: [],
      events: [{ id: 'charged', kind: 'action', actorId: 'kaeya', targetIds: ['target'], timeMs: 0, order: 0, skillId: 'kaeya.normal', category: 'charged', sourceEventIds: [], facts: {} }],
    };
    const outputs: DamageOccurrence[] = rates.map((ratio, idx) => {
      const f = makeFrame('kaeya', 'charged');
      f.hit = { skillId: 'kaeya.normal', hitId: `kaeya.normal.param${idx + 6}`, element: 'physical', category: 'charged', family: 'ordinary', origin: 'talent', reactionId: null };
      return {
        eventId: 'charged',
        outputId: `param${idx + 6}`,
        actorId: 'kaeya',
        contributorIds: [],
        family: 'ordinary',
        computation: {
          kind: 'formula',
          frame: f,
          invocation: {
            formula: ref('ordinary-hit'),
            output: 'value',
            captures: [],
            bindings: {
              skillBase: { kind: 'formula', formula: ref('attack-damage-base'), output: 'base', inputs: { attribute: constant('attack', atk), ratio: constant('scalar', ratio) } },
              baseMultiplier: constant('scalar', 1),
              preReactionFlat: constant('damage', 0),
              additiveReactionBase: constant('damage', 0),
              ordinaryBonusMinusReduction: constant('scalar', 0),
              critFactor: constant('scalar', 1),
              defenseFactor: constant('scalar', 0.5),
              resistanceFactor: constant('scalar', 0.9),
              amplificationFactor: constant('scalar', 1),
            },
          },
        },
      };
    });
    const sharedPiece = createLegalArtifact({ id: 'shared-1', slot: 'flower', setId: 'gladiatorsfinale', seed: 42 });
    const claim = { slot: sharedPiece.slot, inventoryAccountId: 'acct-1', inventoryItemId: sharedPiece.id };
    const evRes = evaluateDamageQuery(program, evCtx, {
      kind: 'event',
      eventId: 'charged',
      outputs,
      inventoryAllocations: [
        { actorId: 'kaeya', artifacts: [{ ...claim }] },
        { actorId: 'xingqiu', artifacts: [{ ...claim }] },
      ],
    });
    expect(evRes.execution).toBe('complete');
    expect(numeric(evRes.totals.all)).toBeCloseTo(atk * (rates[0] + rates[1]) * 0.45, 8);
    expect(evRes.feasibility[0].status).toBe('conflict');
    expect(numeric(selectCalculationValue(evRes, { kind: 'output', eventId: 'charged', outputId: 'param7' }).value!)).toBeCloseTo(atk * rates[1] * 0.45, 8);
    expect(selectCalculationValue(evRes, { kind: 'output', eventId: 'charged', outputId: 'deleted' }).execution).toBe('invalid');
  });

  it.each([
    ['lunar-charged-individual', 3, 'levelMultiplier'],
    ['lunar-crystallize-individual', 1.6, 'levelMultiplier'],
    ['lunar-bloom-direct', 1, 'scaledBase'],
    ['lunar-crystallize-direct', 1.6, 'scaledBase'],
    ['stellar-conduct-direct', 1.45, 'scaledBase'],
    ['stellar-swirl-individual', 0.75, 'levelMultiplier'],
  ] as const)('evaluates pure lunar/stellar formula %s without defense or ordinary bonus reads', async (id, coeff, baseInput) => {
    const zibai = chars.get('zibai')!;
    const ironSting = await ensureWeapon('ironsting');
    const curveId = (zibai.progression as unknown as { curveIds: { defense: string } }).curveIds.defense;
    const def = zibai.attributes.base.defense * charCurves[curveId][90] + zibai.progression.promotion[6].defense;
    const em = ironSting.baseStat * ironSting.statCurve[90];
    const rate = zibai.talents.find(t => t.id === 'zibai.skill')!.parameters.find(p => p.id === 'param2')!.values[0];
    const base = baseInput === 'scaledBase' ? def * rate : reactionLevels[90];
    const baseBonus = Math.min((def / 100) * 0.007, 0.14);
    const crit = 1 + zibai.attributes.base.critDamage + zibai.progression.promotion[6].specialized;
    const flat = id === 'lunar-crystallize-direct' ? def * 0.6 : 0;
    const defn = library.formulas.find(f => f.identity.id === id)!;
    const inputs: Record<string, Value> = {
      [baseInput]: quantity('damage', base),
      reactionBaseBonus: quantity('scalar', baseBonus),
      em: quantity('elementalMastery', em),
      reactionBonus: quantity('scalar', 0),
      flatBaseBonus: quantity('damage', flat),
      critFactor: quantity('scalar', crit),
      resistanceFactor: quantity('scalar', 0.9),
      elevationFactor: quantity('scalar', 1),
    };
    if (Object.hasOwn(describeCalculationTemplate(defn).inputs, 'reactionCoefficient')) {
      inputs.reactionCoefficient = quantity('scalar', coeff);
    }
    const res = evaluateFormula(program, defn.identity, inputs);
    const expected = (coeff * base * (1 + baseBonus) * (1 + (6 * em) / (em + 2000)) + flat) * crit * 0.9;
    expect(res.execution).toBe('complete');
    expect(numeric(res.outputs.value)).toBeCloseTo(expected, 8);
    expect(res.trace.some(node => ['defenseFactor', 'ordinaryBonusMinusReduction'].includes(node.nodeId))).toBe(false);
  });

  it('ranks multi-contributor lunar-charged states accurately under independent and joint crit models', () => {
    const ids = ['ineffa', 'aino', 'flins', 'columbina'];
    const actors = ids.map(id => {
      const ch = chars.get(id)!;
      const spec = ch.progression.promotion[6].specialized;
      return {
        id,
        em: ch.attributes.specialized === 'elementalMastery' ? spec : 0,
        critRate: ch.attributes.base.critRate + (ch.attributes.specialized === 'critRate' ? spec : 0),
        critDamage: ch.attributes.base.critDamage + (ch.attributes.specialized === 'critDamage' ? spec : 0),
      };
    });
    const weighted = (vals: number[]) => {
      const d = [...vals].sort((a, b) => b - a);
      return d[0] * 0.6 + d[1] * 0.3 + d[2] * 0.05 + d[3] * 0.05;
    };
    const req: AggregateRequest = {
      definition: ref('lunar-charged'),
      contributors: actors.map(actor => ({
        id: actor.id,
        inputs: {
          levelMultiplier: quantity('damage', reactionLevels[90]),
          em: quantity('elementalMastery', actor.em),
          reactionBaseBonus: quantity('scalar', 0),
          reactionBonus: quantity('scalar', 0),
          flatBaseBonus: quantity('damage', 0),
          critFactor: null,
          resistanceFactor: quantity('scalar', 0.9),
          elevationFactor: quantity('scalar', 1),
        },
      })),
      probability: {
        kind: 'independent',
        variables: actors.map(actor => ({
          id: `${actor.id}:crit`,
          probability: actor.critRate,
          bindings: [{ contributorId: actor.id, input: 'critFactor', no: quantity('scalar', 1), yes: quantity('scalar', 1 + actor.critDamage) }],
        })),
      },
    };
    const res = evaluateAggregate(program, req);
    const bases = actors.map(a => 3 * reactionLevels[90] * (1 + (6 * a.em) / (2000 + a.em)) * 0.9);
    let expected = 0;
    for (let mask = 0; mask < 16; mask++) {
      let prob = 1;
      const vals = actors.map((a, idx) => {
        const crit = (mask & (1 << idx)) !== 0;
        prob *= crit ? a.critRate : 1 - a.critRate;
        return bases[idx] * (crit ? 1 + a.critDamage : 1);
      });
      expected += prob * weighted(vals);
    }
    expect(res.execution).toBe('complete');
    expect(res.states).toHaveLength(16);
    expect(numeric(res.value)).toBeCloseTo(expected, 8);

    // Weapon EM change shifts rank #1 from aino to ineffa.
    const dragonBane = weapons.get('dragonsbane')!;
    req.contributors[0].inputs.em = quantity('elementalMastery', dragonBane.baseStat * dragonBane.statCurve[90]);
    const shifted = evaluateAggregate(program, req);
    expect(shifted.states[0].ranking[0].contributorId).toBe('ineffa');
    expect(res.states[0].ranking[0].contributorId).toBe('aino');
    expect(evaluateAggregate(program, req, { limits: { probabilityStates: 8 } }).execution).toBe('invalid');
  });

  it('evaluates build-bound stellar-swirl aggregation and Vesna stance/radiance states', async () => {
    const builds = await Promise.all([
      buildFrom('vesna', 'favoniussword'),
      buildFrom('aether-cryo', 'ironsting'),
    ]);
    const prepared = prepareStructuredBuilds(
      [{ id: 'vesna', build: builds[0] }, { id: 'aether-cryo', build: builds[1] }],
      library,
    );
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;

    const attr = (key: string) => ({
      kind: 'attribute' as const,
      actor: { role: 'contributor' as const },
      key: ref(`attribute.${key}`),
      at: { kind: 'current' as const, phase: 'same' as const },
    });
    const setup = {
      targets: [{ id: 'enemy', inputs: { 'resistance.anemo': fact(quantity('scalar', 0.1)) }, facts: {} }],
      team: { inputs: {}, facts: {}, actorFacts: {} },
      sources: [],
      factIntervals: [
        {
          id: 'vesna-none',
          subject: { kind: 'actor' as const, id: 'vesna' },
          startMs: 0,
          endMs: 3000,
          facts: { radiance: fact({ kind: 'enum', value: 'none' }) },
        },
        {
          id: 'traveler-none',
          subject: { kind: 'actor' as const, id: 'aether-cryo' },
          startMs: 0,
          endMs: 3000,
          facts: Object.fromEntries(
            [
              'traveler.enhancedResonance.anemo',
              'traveler.enhancedResonance.geo',
              'traveler.enhancedResonance.electro',
              'traveler.enhancedResonance.dendro',
              'traveler.enhancedResonance.hydro',
              'traveler.enhancedResonance.pyro',
              'traveler.enhancedResonance.cryo',
              'traveler.enhancedAttribute.first',
              'traveler.enhancedAttribute.second',
            ].map(key => [key, fact({ kind: 'boolean', value: false })]),
          ),
        },
      ],
      events: [{ id: 'reaction', kind: 'reaction' as const, actorId: null, targetIds: ['enemy'], timeMs: 1000, order: 1, reactionId: 'stellar-swirl', sourceEventIds: [], facts: {} }],
    };
    const request: BoundAggregateRequest = {
      definition: ref('stellar-swirl'),
      probability: { kind: 'fixed' },
      contributors: ['vesna', 'aether-cryo'].map(id => ({
        id,
        qualified: true,
        invocation: {
          formula: ref('stellar-swirl-individual'),
          output: 'value',
          captures: [],
          bindings: {
            levelMultiplier: { kind: 'formula', formula: ref('reaction-level-multiplier'), output: 'value', inputs: { level: attr('level') } },
            reactionCoefficient: constant('scalar', 0.75),
            reactionBaseBonus: constant('scalar', 0),
            em: attr('elementalMastery'),
            reactionBonus: constant('scalar', 0),
            flatBaseBonus: constant('damage', 0),
            elevationFactor: constant('scalar', 1),
            critFactor: {
              kind: 'formula',
              formula: ref('crit-selected'),
              output: 'value',
              inputs: {
                mode: { kind: 'fact', scope: 'query', key: 'critMode', type: { kind: 'enum', values: ['noncritical', 'critical', 'expected'] } },
                critRate: attr('critRate'),
                critDamage: attr('critDamage'),
              },
            },
            resistanceFactor: {
              kind: 'formula',
              formula: ref('resistance'),
              output: 'value',
              inputs: { resistance: { kind: 'enemy', key: ref('target.resistance.anemo'), at: { kind: 'current', phase: 'same' } } },
            },
          },
        },
        frame: {
          ownerId: id,
          recipientId: id,
          contributorId: id,
          targetId: 'enemy',
          eventId: 'reaction',
          sourceEventId: null,
          phase: 'before',
          facts: { critMode: fact({ kind: 'enum', value: 'noncritical' }) },
          actorFacts: {},
          captures: {},
          applications: [],
          factOverrides: [],
          hit: { skillId: null, hitId: null, element: 'anemo', category: null, family: 'stellar-swirl', origin: 'reaction', reactionId: 'stellar-swirl' },
        },
      })),
    };
    const context = createStructuredCombatContext(prepared.team, setup);
    const bound = evaluateBoundAggregate(prepared.team.program, context, request);
    expect(bound.execution).toBe('complete');
    expect(numeric(bound.value)).toBeGreaterThan(0);
    expect(bound.trace.some(node => node.nodeId === 'defenseFactor')).toBe(false);

    // Vesna C0 stellar-swirl burst branch activates only under stellar-swirl radiance.
    const vesna = builds[0];
    const vesnaTeam = prepareStructuredBuilds([{ id: 'vesna', build: { ...vesna, constellation: 0, talents: { normal: 10, skill: 10, burst: 10 } } }]);
    expect(vesnaTeam.ok).toBe(true);
    if (!vesnaTeam.ok) return;
    const hitId = 'vesna.skill.param5';
    const hit = vesna.character.talents.find(t => t.id === 'vesna.skill')!.hits.find(h => h.id === hitId)!;
    const vesnaSetup = {
      targets: [{
        id: 'enemy',
        inputs: {
          level: fact(quantity('count', 90)),
          defenseReduction: fact(quantity('scalar', 0)),
          ordinaryDamageReduction: fact(quantity('scalar', 0)),
          'resistance.anemo': fact(quantity('scalar', 0.1)),
        },
        facts: {},
      }],
      team: { inputs: {}, facts: {}, actorFacts: {} },
      sources: [],
      factIntervals: [{
        id: 'v-state',
        subject: { kind: 'actor' as const, id: 'vesna' },
        startMs: 0,
        endMs: 2000,
        facts: {
          radiance: fact({ kind: 'enum', value: 'stellar-swirl' }),
          'vesna.stance': fact({ kind: 'boolean', value: true }),
          'vesna.disciplineStacks': fact(quantity('count', 6)),
        },
      }],
      events: [{ id: 'hit', kind: 'hit' as const, actorId: 'vesna', targetIds: ['enemy'], timeMs: 1000, order: 0, skillId: 'vesna.skill', hitId, category: hit.category, sourceEventIds: [], facts: {} }],
    };
    const vesnaRes = evaluateStructuredHit(vesnaTeam.team, vesnaSetup, {
      actorId: 'vesna',
      hit: { definition: { group: 'characters', namespace: 'builtin', id: 'vesna' }, hitId },
      critMode: 'noncritical',
      reactionMode: 'none',
      frame: { targetId: 'enemy', eventId: 'hit', sourceEventId: null, phase: 'before', facts: {}, actorFacts: {}, captures: {}, applications: [], factOverrides: [] },
    });
    expect(vesnaRes.execution).toBe('complete');
    expect(numeric(vesnaRes.totals.all)).toBeGreaterThan(0);
    expect(vesnaRes.trace.some(node => node.nodeId === 'defenseFactor')).toBe(false);
  });

  it('evaluates Danica 7.3 shield, Guard ATK transfer, Cleaner Purge baseMultiplier, C2 Chorus, and C6', async () => {
    const [danicaBase, kaeyaBase] = await Promise.all([
      buildFrom('danica', 'torrentsofspring'),
      buildFrom('kaeya', 'favoniussword'),
    ]);
    const danicaChar = danicaBase.character;
    const springWeapon = danicaBase.weapon!;
    const danicaWhite = danicaChar.attributes.base.attack * danicaChar.progression.curves.attack[90]
      + danicaChar.progression.promotion[6].attack
      + springWeapon.baseAttack * springWeapon.attackCurve[90]
      + springWeapon.promotion[6];
    const kaeyaChar = kaeyaBase.character;
    const dullBlade = kaeyaBase.weapon!;
    const kaeyaWhite = kaeyaChar.attributes.base.attack * kaeyaChar.progression.curves.attack[90]
      + kaeyaChar.progression.promotion[6].attack
      + dullBlade.baseAttack * dullBlade.attackCurve[90]
      + dullBlade.promotion[6];
    const springSubAtkPct = springWeapon.baseStat * springWeapon.statCurve[90];
    const danicaAscAtkPct = danicaChar.progression.promotion[6].specialized;
    const skill = danicaChar.talents.find(t => t.id === 'danica.skill')!;
    const burst = danicaChar.talents.find(t => t.id === 'danica.burst')!;
    const paramAt = (talent: typeof skill, id: string, level: number) =>
      talent.parameters.find(p => p.id === id)!.values[level - 1];

    const makeDanicaTeam = (constellation: number) => {
      const build: Build = {
        ...danicaBase,
        constellation,
        talents: { normal: 10, skill: 10, burst: 10 },
      };
      const prepared = prepareStructuredBuilds([
        { id: 'danica', build },
        { id: 'kaeya', build: kaeyaBase },
      ]);
      expect(prepared.ok).toBe(true);
      if (!prepared.ok) throw new Error('failed to prepare danica team');
      return prepared.team;
    };

    const danicaFacts = (overrides: Record<string, Value> = {}) => ({
      onField: fact({ kind: 'boolean', value: true }),
      radiance: fact({ kind: 'enum', value: 'stellar-conduct' }),
      'danica.shieldActive': fact({ kind: 'boolean', value: false }),
      'danica.guardForm': fact({ kind: 'boolean', value: false }),
      'danica.cleanerForm': fact({ kind: 'boolean', value: false }),
      'danica.purgeStacks': fact(quantity('count', 0)),
      'danica.directEnergy.c1': fact({ kind: 'boolean', value: false }),
      'danica.c2CleansingEdict': fact({ kind: 'boolean', value: false }),
      'danica.c2ChorusActive': fact({ kind: 'boolean', value: false }),
      'danica.directEnergy.c4': fact({ kind: 'boolean', value: false }),
      'torrentsofspring.measure': fact({ kind: 'boolean', value: false }),
      'torrentsofspring.enhanced': fact({ kind: 'boolean', value: false }),
      ...Object.fromEntries(Object.entries(overrides).map(([key, value]) => [key, fact(value)])),
    });

    const danicaBuffIntervals = (ids: readonly string[]) => ids.map((id, index) => ({
      id: `d-buff-${index}`,
      actorId: 'danica',
      buff: ref(id),
      startMs: 0,
      endMs: 25000,
    }));

    const evalAttr = (
      team: ReturnType<typeof makeDanicaTeam>,
      actorId: 'danica' | 'kaeya',
      attrId: string,
      overrides: Record<string, Value>,
      eventFacts: Record<string, Value> = {},
      buffIds: readonly string[] = [],
    ) => {
      const setup = {
        targets: [{
          id: 'enemy',
          inputs: {
            level: fact(quantity('count', 90)),
            defenseReduction: fact(quantity('scalar', 0)),
            ordinaryDamageReduction: fact(quantity('scalar', 0)),
            'resistance.electro': fact(quantity('scalar', 0.1)),
            'resistance.cryo': fact(quantity('scalar', 0.1)),
          },
          facts: {},
        }],
        team: { inputs: {}, facts: { polarFieldActive: fact({ kind: 'boolean', value: false }) }, actorFacts: {} },
        sources: [],
        buffs: danicaBuffIntervals(buffIds),
        factIntervals: [
          { id: 'd-facts', subject: { kind: 'actor' as const, id: 'danica' }, startMs: 0, endMs: 5000, facts: danicaFacts(overrides) },
          { id: 'k-facts', subject: { kind: 'actor' as const, id: 'kaeya' }, startMs: 0, endMs: 5000, facts: { onField: fact({ kind: 'boolean', value: false }) } },
        ],
        events: [{ id: 'ev', kind: 'capture' as const, actorId, targetIds: ['enemy'], timeMs: 1000, order: 0, sourceEventIds: [], facts: {} }],
      };
      const context = createStructuredCombatContext(team, setup);
      const res = evaluateCombatBindings(
        team.program,
        context,
        {
          value: {
            kind: 'attribute',
            actor: { role: 'owner' },
            key: ref(`attribute.${attrId}`),
            at: { kind: 'current', phase: 'same' },
          },
        },
        {
          ownerId: actorId,
          recipientId: actorId,
          contributorId: null,
          targetId: 'enemy',
          eventId: 'ev',
          sourceEventId: null,
          phase: 'before',
          facts: Object.fromEntries(Object.entries(eventFacts).map(([key, value]) => [key, fact(value)])),
          actorFacts: {},
          captures: {},
          applications: [],
          factOverrides: [],
          hit: null,
        },
      );
      return numeric(res.outputs.value);
    };

    // Guard ATK transfer: C0 (param6=10%, cap 400) vs C1 (2x rate & cap), no self-loop via extraAttack.
    const teamC0 = makeDanicaTeam(0);
    const teamC1 = makeDanicaTeam(1);
    const guardPreAtk = danicaWhite * (1 + danicaAscAtkPct + springSubAtkPct + 0.16 + 0.2);
    const c0Transfer = Math.min(paramAt(burst, 'param7', 10), guardPreAtk * paramAt(burst, 'param6', 10));
    const c1Transfer = Math.min(2 * paramAt(burst, 'param7', 10), guardPreAtk * 2 * paramAt(burst, 'param6', 10));
    const guardOverrides: Record<string, Value> = {
      'danica.guardForm': { kind: 'boolean', value: true },
      'danica.cleanerForm': { kind: 'boolean', value: false },
    };
    const guardBuffs = ['danica.burst.guard-attack', 'danica.c1.guard-attack'];
    expect(evalAttr(teamC0, 'danica', 'attack', guardOverrides, {}, guardBuffs)).toBeCloseTo(guardPreAtk + c0Transfer, 6);
    expect(evalAttr(teamC0, 'kaeya', 'attack', guardOverrides, {}, guardBuffs)).toBeCloseTo(kaeyaWhite + c0Transfer, 6);
    expect(evalAttr(teamC1, 'danica', 'attack', guardOverrides, {}, guardBuffs)).toBeCloseTo(guardPreAtk + c1Transfer, 6);
    expect(evalAttr(teamC1, 'kaeya', 'attack', guardOverrides, {}, guardBuffs)).toBeCloseTo(kaeyaWhite + c1Transfer, 6);

    // Skill shield absorption: normal vs 2.5x Electro absorption.
    const shieldBaseAtk = danicaWhite * (1 + danicaAscAtkPct + springSubAtkPct + 0.16);
    const expectedShield = shieldBaseAtk * paramAt(skill, 'param5', 10) + paramAt(skill, 'param6', 10);
    const shieldOn: Record<string, Value> = { 'danica.shieldActive': { kind: 'boolean', value: true } };
    expect(evalAttr(teamC0, 'danica', 'effectiveShieldAbsorption', shieldOn, { incomingShieldElement: { kind: 'enum', value: 'physical' } }))
      .toBeCloseTo(expectedShield, 6);
    expect(evalAttr(teamC0, 'danica', 'effectiveShieldAbsorption', shieldOn, { incomingShieldElement: { kind: 'enum', value: 'electro' } }))
      .toBeCloseTo(expectedShield * 2.5, 6);

    // Direct stellar-conduct Purge (danica.skill.param3): Cleaner Q baseMultiplier, C1 2.2x, C2 Chorus 500% ATK & Edict 1.5x, C6 elevation + crit.
    const evalPurge = (
      team: ReturnType<typeof makeDanicaTeam>,
      overrides: Record<string, Value>,
      critMode: 'noncritical' | 'critical' | 'expected' = 'noncritical',
      buffIds: readonly string[] = [],
    ) => {
      const setup = {
        targets: [{
          id: 'enemy',
          inputs: {
            level: fact(quantity('count', 90)),
            defenseReduction: fact(quantity('scalar', 0)),
            ordinaryDamageReduction: fact(quantity('scalar', 0)),
            'resistance.electro': fact(quantity('scalar', 0.1)),
          },
          facts: {},
        }],
        team: { inputs: {}, facts: { polarFieldActive: fact({ kind: 'boolean', value: false }) }, actorFacts: {} },
        sources: [],
        buffs: danicaBuffIntervals(buffIds),
        factIntervals: [
          { id: 'd-facts', subject: { kind: 'actor' as const, id: 'danica' }, startMs: 0, endMs: 5000, facts: danicaFacts(overrides) },
          { id: 'k-facts', subject: { kind: 'actor' as const, id: 'kaeya' }, startMs: 0, endMs: 5000, facts: { onField: fact({ kind: 'boolean', value: false }) } },
        ],
        events: [{
          id: 'hit',
          kind: 'hit' as const,
          actorId: 'danica',
          targetIds: ['enemy'],
          timeMs: 1000,
          order: 0,
          skillId: 'danica.skill',
          hitId: 'danica.skill.param3',
          category: 'skill' as const,
          sourceEventIds: [],
          facts: {},
        }],
      };
      const res = evaluateStructuredHit(team, setup, {
        actorId: 'danica',
        hit: { definition: { group: 'characters', namespace: 'builtin', id: 'danica' }, hitId: 'danica.skill.param3' },
        critMode,
        reactionMode: 'none',
        frame: { targetId: 'enemy', eventId: 'hit', sourceEventId: null, phase: 'before', facts: {}, actorFacts: {}, captures: {}, applications: [], factOverrides: [] },
      });
      expect(res.execution).toBe('complete');
      return numeric(res.totals.all);
    };

    const cleanerAtk = danicaWhite * (1 + danicaAscAtkPct + springSubAtkPct + 0.16);
    const blessingBonus = Math.min(0.14, cleanerAtk * 0.00007);
    const purgeCoeffL10 = paramAt(skill, 'param3', 10);
    const qBoostL10 = paramAt(burst, 'param8', 10);
    const cleanerOn: Record<string, Value> = {
      'danica.guardForm': { kind: 'boolean', value: false },
      'danica.cleanerForm': { kind: 'boolean', value: true },
    };
    const cleanerBuffs = ['danica.burst.cleaner-purge', 'danica.c1.cleaner-purge'];
    const expectedC0Purge = cleanerAtk * purgeCoeffL10 * (1 + qBoostL10) * (1 + blessingBonus) * 0.9;
    expect(evalPurge(teamC0, cleanerOn, 'noncritical', cleanerBuffs)).toBeCloseTo(expectedC0Purge, 6);

    const expectedC1Purge = cleanerAtk * purgeCoeffL10 * (1 + 2.2 * qBoostL10) * (1 + blessingBonus) * 0.9;
    expect(evalPurge(teamC1, cleanerOn, 'noncritical', cleanerBuffs)).toBeCloseTo(expectedC1Purge, 6);

    const teamC2 = makeDanicaTeam(2);
    const expectedC2Purge = (cleanerAtk * purgeCoeffL10 * (1 + 2.2 * qBoostL10) * 1.5 * (1 + blessingBonus) + 5 * cleanerAtk) * 0.9;
    expect(evalPurge(teamC2, {
      ...cleanerOn,
      'danica.c2CleansingEdict': { kind: 'boolean', value: true },
      'danica.c2ChorusActive': { kind: 'boolean', value: true },
    }, 'noncritical', cleanerBuffs)).toBeCloseTo(expectedC2Purge, 6);

    // C6: C3 (+3 burst -> L13) & C5 (+3 skill -> L13) + anchor shred (-30% electro res -> -0.2 -> 1.1x) + 15% elevation + C6 Cleaner crit.
    const teamC6 = makeDanicaTeam(6);
    const purgeCoeffL13 = paramAt(skill, 'param3', 13);
    const qBoostL13 = paramAt(burst, 'param8', 13);
    const c6Cr = 0.05 + Math.min(0.1, (cleanerAtk / 500) * 0.025);
    const c6Cd = 0.5 + Math.min(1, (cleanerAtk / 500) * 0.25);
    const expectedC6Expected = cleanerAtk * purgeCoeffL13 * (1 + 2.2 * qBoostL13) * (1 + blessingBonus) * (1 + c6Cr * c6Cd) * 1.1 * 1.15;
    expect(evalPurge(teamC6, cleanerOn, 'expected', [
      ...cleanerBuffs,
      'danica.a1.electro-shred',
      'danica.a1.radiance-shred',
      'danica.c6.anchor-elevation',
    ])).toBeCloseTo(expectedC6Expected, 6);
  });

  it('evaluates Anastasya 7.3 A4 stellar-swirl coefficient bonus, Accolades shares (C0/C1/C4), C2 Honor, and C6', async () => {
    const [anastasyaBase, kaeyaBase, vesnaBase, danicaBase] = await Promise.all([
      buildFrom('anastasya', 'favoniuswarbow'),
      buildFrom('kaeya', 'favoniussword'),
      buildFrom('vesna', 'favoniussword'),
      buildFrom('danica', 'favoniusgreatsword'),
    ]);
    const anaChar = anastasyaBase.character;
    const bow = anastasyaBase.weapon!;
    const anaWhite = anaChar.attributes.base.attack * anaChar.progression.curves.attack[90]
      + anaChar.progression.promotion[6].attack
      + bow.baseAttack * bow.attackCurve[90]
      + bow.promotion[6];
    const anaBaseCd = anaChar.attributes.base.critDamage + anaChar.progression.promotion[6].specialized;

    // 1. A4 +10% stellar-swirl base reaction coefficient through timeline evaluation (with vs without Anastasya)
    //    for standalone coefficients 0.75 / 2.0 / 3.0 AND direct stellar-swirl vs stellar-conduct talent hits.
    const reactionRules = await getReactionCalculationBundle();
    const makeSwirlTimeline = (includeAnastasya: boolean, coefficient = 0.75) => {
      const project = createTimelineProject(`swirl-a4-${includeAnastasya}-${coefficient}`);
      project.enemy = structuredClone(enemy);
      project.reactionRules = reactionRules;
      const vesnaId = addTimelineActor(project, { ...vesnaBase, constellation: 0 }, 'vesna');
      const partnerId = includeAnastasya
        ? addTimelineActor(project, { ...anastasyaBase, constellation: 0 }, 'anastasya')
        : addTimelineActor(project, { ...kaeyaBase, constellation: 0 }, 'kaeya');
      project.timeline.push({
        id: 'swirl-rx',
        actor: vesnaId,
        timeMs: 1000,
        order: 0,
        kind: 'damage',
        reactionEvent: {
          family: 'stellar-swirl',
          element: 'anemo',
          coefficient,
          contributors: [{ actorId: vesnaId, qualified: true, crit: 'noncritical' }],
          facts: [
            {
              subject: { kind: 'actor', id: vesnaId },
              values: {
                radiance: fact({ kind: 'enum', value: 'none' }),
                'vesna.stance': fact({ kind: 'boolean', value: false }),
                'vesna.c6Window': fact({ kind: 'boolean', value: false }),
                'vesna.disciplineStacks': fact(quantity('count', 0)),
              },
            },
            ...(includeAnastasya ? [{
              subject: { kind: 'actor' as const, id: partnerId },
              values: {
                radiance: fact({ kind: 'enum', value: 'none' }),
                'anastasya.loveBlessing': fact({ kind: 'boolean', value: false }),
                'anastasya.honorBlessing': fact({ kind: 'boolean', value: false }),
                'anastasya.sealed': fact({ kind: 'boolean', value: false }),
              },
            }] : []),
          ],
        },
      });
      const res = evaluateTimeline(project);
      expect(res.status).toBe('complete');
      expect(projectSchema.safeParse(structuredClone(project)).success).toBe(true);
      const effNode = res.points[0].real?.structured?.trace.find(node => node.nodeId === 'effectiveCoefficient');
      return {
        value: res.totalValue!,
        effectiveCoefficient: effNode?.state === 'known' && effNode.value?.kind === 'quantity' ? effNode.value.value : NaN,
      };
    };
    const anaP3Bonus = Math.min(0.14, anaWhite * 0.00007);
    const vesnaChar = vesnaBase.character;
    const vesnaDull = vesnaBase.weapon!;
    const vesnaWhite = vesnaChar.attributes.base.attack * vesnaChar.progression.curves.attack[90]
      + vesnaChar.progression.promotion[6].attack
      + vesnaDull.baseAttack * vesnaDull.attackCurve[90]
      + vesnaDull.promotion[6];
    const vesnaP3Bonus = Math.min(0.14, vesnaWhite * 0.00007);
    const expectedRatio = 1.1 * ((1 + vesnaP3Bonus + anaP3Bonus) / (1 + vesnaP3Bonus));
    for (const [coeff, expectedEffective] of [[0.75, 0.825], [2.0, 2.2], [3.0, 3.3]] as const) {
      const swirlWithoutAna = makeSwirlTimeline(false, coeff);
      const swirlWithAna = makeSwirlTimeline(true, coeff);
      expect(swirlWithoutAna.effectiveCoefficient).toBeCloseTo(coeff, 7);
      expect(swirlWithAna.effectiveCoefficient).toBeCloseTo(expectedEffective, 7);
      expect(swirlWithAna.value / swirlWithoutAna.value).toBeCloseTo(expectedRatio, 7);
    }

    // 2. P1 / C1 / C4 Accolades & Love/Honor sealing shares on a 4-member team (2 Cryo + 2 non-Cryo).
    const makeAnaTeam = (constellation: number, ascension = 6, level = 90, talentLevel = 10) => {
      const prepared = prepareStructuredBuilds([
        { id: 'anastasya', build: { ...anastasyaBase, level, ascension, constellation, talents: { normal: talentLevel, skill: talentLevel, burst: talentLevel } } },
        { id: 'kaeya', build: kaeyaBase },
        { id: 'vesna', build: vesnaBase },
        { id: 'danica', build: danicaBase },
      ]);
      expect(prepared.ok).toBe(true);
      if (!prepared.ok) throw new Error('failed to prepare anastasya team');
      return prepared.team;
    };

    const anaFacts = (overrides: Record<string, Value> = {}) => ({
      onField: fact({ kind: 'boolean', value: true }),
      radiance: fact({ kind: 'enum', value: 'stellar-conduct' }),
      'anastasya.loveBlessing': fact({ kind: 'boolean', value: false }),
      'anastasya.honorBlessing': fact({ kind: 'boolean', value: false }),
      'anastasya.sealed': fact({ kind: 'boolean', value: false }),
      ...Object.fromEntries(Object.entries(overrides).map(([key, value]) => [key, fact(value)])),
    });

    const anaBuffIntervals = (ids: readonly string[]) => ids.map((id, index) => ({
      id: `a-buff-${index}`,
      actorId: 'anastasya',
      buff: ref(id),
      startMs: 0,
      endMs: 30000,
    }));

    const readMemberAttr = (
      team: ReturnType<typeof makeAnaTeam>,
      actorId: 'anastasya' | 'kaeya' | 'vesna',
      attrId: string,
      overrides: Record<string, Value>,
      buffIds: readonly string[],
    ) => {
      const setup = {
        targets: [{ id: 'enemy', inputs: { level: fact(quantity('count', 90)), 'resistance.cryo': fact(quantity('scalar', 0.1)) }, facts: {} }],
        team: { inputs: {}, facts: { polarFieldActive: fact({ kind: 'boolean', value: false }) }, actorFacts: {} },
        sources: [],
        buffs: anaBuffIntervals(buffIds),
        factIntervals: [
          { id: 'a-facts', subject: { kind: 'actor' as const, id: 'anastasya' }, startMs: 0, endMs: 5000, facts: anaFacts(overrides) },
        ],
        events: [{ id: 'ev', kind: 'capture' as const, actorId, targetIds: ['enemy'], timeMs: 1000, order: 0, sourceEventIds: [], facts: {} }],
      };
      const context = createStructuredCombatContext(team, setup);
      const res = evaluateCombatBindings(
        team.program,
        context,
        {
          value: {
            kind: 'attribute',
            actor: { role: 'owner' },
            key: ref(`attribute.${attrId}`),
            at: { kind: 'current', phase: 'same' },
          },
        },
        {
          ownerId: actorId,
          recipientId: actorId,
          contributorId: null,
          targetId: 'enemy',
          eventId: 'ev',
          sourceEventId: null,
          phase: 'before',
          facts: {},
          actorFacts: {},
          captures: {},
          applications: [],
          factOverrides: [],
          hit: null,
        },
      );
      return numeric(res.outputs.value);
    };

    const teamC0 = makeAnaTeam(0);
    const teamC1 = makeAnaTeam(1);
    const teamC4 = makeAnaTeam(4);
    const accoladesBuffs = [
      'anastasya.a1.accolades-self',
      'anastasya.a1.accolades-team',
      'anastasya.c1.accolades-self',
      'anastasya.c1.accolades-team',
      'anastasya.c4.accolades-self',
      'anastasya.c4.accolades-team',
    ];
    const loveSealed: Record<string, Value> = {
      'anastasya.loveBlessing': { kind: 'boolean', value: true },
      'anastasya.honorBlessing': { kind: 'boolean', value: false },
      'anastasya.sealed': { kind: 'boolean', value: true },
    };
    const honorSealed: Record<string, Value> = {
      'anastasya.loveBlessing': { kind: 'boolean', value: false },
      'anastasya.honorBlessing': { kind: 'boolean', value: true },
      'anastasya.sealed': { kind: 'boolean', value: true },
    };

    // C0 Love sealed (3 others): Anastasya loses own 12% CD; teammates get 12% + 4% = 16% CD.
    // C0 Honor sealed (3 others): teammates lose own 12% CD; Anastasya gets 12% + 36% = 48% CD.
    expect(readMemberAttr(teamC0, 'anastasya', 'critDamage', loveSealed, accoladesBuffs)).toBeCloseTo(anaBaseCd, 8);
    expect(readMemberAttr(teamC0, 'kaeya', 'critDamage', loveSealed, accoladesBuffs)).toBeCloseTo(0.5 + 0.16, 8);
    expect(readMemberAttr(teamC0, 'vesna', 'critDamage', loveSealed, accoladesBuffs)).toBeCloseTo(0.5 + 0.16, 8);
    expect(readMemberAttr(teamC0, 'anastasya', 'critDamage', honorSealed, accoladesBuffs)).toBeCloseTo(anaBaseCd + 0.48, 8);
    expect(readMemberAttr(teamC0, 'kaeya', 'critDamage', honorSealed, accoladesBuffs)).toBeCloseTo(0.5, 8);

    // C1 Love sealed: Anastasya keeps own +12% CD & +15% ATK; Cryo teammate +24% CD & +30% ATK; non-Cryo +24% CD, +60 EM, +15% ATK (donor-element retained).
    expect(readMemberAttr(teamC1, 'anastasya', 'critDamage', loveSealed, accoladesBuffs)).toBeCloseTo(anaBaseCd + 0.12, 8);
    expect(readMemberAttr(teamC1, 'anastasya', 'attackPercent', loveSealed, accoladesBuffs)).toBeCloseTo(0.15, 8);
    expect(readMemberAttr(teamC1, 'kaeya', 'critDamage', loveSealed, accoladesBuffs)).toBeCloseTo(0.5 + 0.24, 8);
    expect(readMemberAttr(teamC1, 'kaeya', 'attackPercent', loveSealed, accoladesBuffs)).toBeCloseTo(0.3, 8);
    expect(readMemberAttr(teamC1, 'vesna', 'critDamage', loveSealed, accoladesBuffs)).toBeCloseTo(0.5 + 0.24, 8);
    expect(readMemberAttr(teamC1, 'vesna', 'attackPercent', loveSealed, accoladesBuffs)).toBeCloseTo(0.15, 8);
    expect(readMemberAttr(teamC1, 'vesna', 'elementalMastery', loveSealed, accoladesBuffs)).toBeCloseTo(60, 8);

    // C4 Honor sealed (1 Cryo + 2 non-Cryo teammates): 1.3x all Accolades -> Anastasya gets 4*15.6% CD, 2*19.5% ATK, 2*78 EM.
    expect(readMemberAttr(teamC4, 'anastasya', 'critDamage', honorSealed, accoladesBuffs)).toBeCloseTo(anaBaseCd + 0.624, 8);
    expect(readMemberAttr(teamC4, 'anastasya', 'attackPercent', honorSealed, accoladesBuffs)).toBeCloseTo(0.39, 8);
    expect(readMemberAttr(teamC4, 'anastasya', 'elementalMastery', honorSealed, accoladesBuffs)).toBeCloseTo(156, 8);

    // 3. C2 Honor 1.3x baseMultiplier (no double-multiply on stellar-conduct-direct) + 5% elevation; C6 Doom III 250% + 20% elevation.
    const teamC2 = makeAnaTeam(2);
    const teamC6 = makeAnaTeam(6);
    const evalAnaHit = (
      team: ReturnType<typeof makeAnaTeam>,
      hitId: string,
      overrides: Record<string, Value>,
      buffIds: readonly string[],
    ) => {
      const setup = {
        targets: [{
          id: 'enemy',
          inputs: {
            level: fact(quantity('count', 90)),
            defenseReduction: fact(quantity('scalar', 0)),
            ordinaryDamageReduction: fact(quantity('scalar', 0)),
            'resistance.cryo': fact(quantity('scalar', 0.1)),
          },
          facts: {},
        }],
        team: { inputs: {}, facts: { polarFieldActive: fact({ kind: 'boolean', value: false }) }, actorFacts: {} },
        sources: [],
        buffs: anaBuffIntervals(buffIds),
        factIntervals: [
          { id: 'a-facts', subject: { kind: 'actor' as const, id: 'anastasya' }, startMs: 0, endMs: 5000, facts: anaFacts(overrides) },
          {
            id: 'd-facts',
            subject: { kind: 'actor' as const, id: 'danica' },
            startMs: 0,
            endMs: 5000,
            facts: {
              'danica.guardForm': fact({ kind: 'boolean', value: false }),
              'danica.cleanerForm': fact({ kind: 'boolean', value: false }),
              'danica.c2ChorusActive': fact({ kind: 'boolean', value: false }),
              'danica.c2CleansingEdict': fact({ kind: 'boolean', value: false }),
            },
          },
        ],
        events: [{
          id: 'hit',
          kind: 'hit' as const,
          actorId: 'anastasya',
          targetIds: ['enemy'],
          timeMs: 1000,
          order: 0,
          skillId: 'anastasya.burst',
          hitId,
          category: 'skill' as const,
          sourceEventIds: [],
          facts: {},
        }],
      };
      const res = evaluateStructuredHit(team, setup, {
        actorId: 'anastasya',
        hit: { definition: { group: 'characters', namespace: 'builtin', id: 'anastasya' }, hitId },
        critMode: 'noncritical',
        reactionMode: 'none',
        frame: { targetId: 'enemy', eventId: 'hit', sourceEventId: null, phase: 'before', facts: {}, actorFacts: {}, captures: {}, applications: [], factOverrides: [] },
      });
      expect(res.execution).toBe('complete');
      return numeric(res.totals.all);
    };

    const honorState: Record<string, Value> = {
      'anastasya.loveBlessing': { kind: 'boolean', value: false },
      'anastasya.honorBlessing': { kind: 'boolean', value: true },
    };
    const honorBuffs = ['anastasya.c2.honor-multiplier', 'anastasya.c6.honor-elevation'];
    const doomC0 = evalAnaHit(teamC0, 'anastasya.burst.param14', honorState, honorBuffs);
    const doomC2 = evalAnaHit(teamC2, 'anastasya.burst.param14', honorState, honorBuffs);
    expect(doomC2 / doomC0).toBeCloseTo(1.3 * 1.05, 7);

    const doomC6Regular = evalAnaHit(teamC6, 'anastasya.burst.param14', honorState, honorBuffs);
    const doomC6Special = evalAnaHit(teamC6, 'anastasya.c6.doom-conduct', honorState, honorBuffs);
    // C6 Doom III is 250% of Doom III base ratio; C6 Honor gives 1.25x elevation vs C2's 1.05x (and C3 +3 burst levels).
    expect(doomC6Special / doomC6Regular).toBeCloseTo(2.5, 7);
    const burstTalent = anaChar.talents.find(t => t.id === 'anastasya.burst')!;
    const p14L10 = burstTalent.parameters.find(p => p.id === 'param14')!.values[9];
    const p14L13 = burstTalent.parameters.find(p => p.id === 'param14')!.values[12];
    expect(doomC6Regular / doomC2).toBeCloseTo((p14L13 / p14L10) * (1.25 / 1.05), 7);

    // 4. A4 +10% stellar-swirl base reaction coefficient also applies uniformly to direct stellar-swirl talent hits
    //    (independently multiplying (1 + reactionBaseBonus)) while leaving direct stellar-conduct hits unaffected (1.0x).
    const teamA6L1 = makeAnaTeam(0, 6, 90, 1);
    const teamA1 = makeAnaTeam(0, 1, 40, 1);
    const swirlHonorState: Record<string, Value> = {
      radiance: { kind: 'enum', value: 'stellar-swirl' },
      'anastasya.loveBlessing': { kind: 'boolean', value: false },
      'anastasya.honorBlessing': { kind: 'boolean', value: true },
    };
    const anaWhiteA1 = anaChar.attributes.base.attack * anaChar.progression.curves.attack[40]
      + anaChar.progression.promotion[1].attack
      + bow.baseAttack * bow.attackCurve[90]
      + bow.promotion[6];
    const anaP3A1 = Math.min(0.14, anaWhiteA1 * 0.00007);
    const directSwirlA6 = evalAnaHit(teamA6L1, 'anastasya.burst.param15', swirlHonorState, []);
    const directSwirlA1 = evalAnaHit(teamA1, 'anastasya.burst.param15', swirlHonorState, []);
    expect(directSwirlA6 / directSwirlA1).toBeCloseTo(
      (anaWhite / anaWhiteA1) * 1.1 * ((1 + vesnaP3Bonus + anaP3Bonus) / (1 + vesnaP3Bonus + anaP3A1)),
      7,
    );
    const danicaChar = danicaBase.character;
    const danicaWeapon = danicaBase.weapon!;
    const danicaWhite = danicaChar.attributes.base.attack * danicaChar.progression.curves.attack[90]
      + danicaChar.progression.promotion[6].attack
      + danicaWeapon.baseAttack * danicaWeapon.attackCurve[90]
      + danicaWeapon.promotion[6];
    const danicaP3Bonus = Math.min(0.14, danicaWhite * (1 + danicaChar.progression.promotion[6].specialized) * 0.00007);
    const directConductA6 = evalAnaHit(teamA6L1, 'anastasya.burst.param14', honorState, []);
    const directConductA1 = evalAnaHit(teamA1, 'anastasya.burst.param14', honorState, []);
    expect(directConductA6 / directConductA1).toBeCloseTo(
      (anaWhite / anaWhiteA1) * ((1 + danicaP3Bonus + anaP3Bonus) / (1 + danicaP3Bonus + anaP3A1)),
      7,
    );

    // Exact 1.1x vs 1.0x isolation at identical ascension (A6) by disabling only anastasya.a4.stellar-swirl-coeff.
    const evalDirectTimeline = (
      hitId: string,
      radiance: 'stellar-swirl' | 'stellar-conduct',
      disableA4: boolean,
    ) => {
      const project = createTimelineProject(`ana-direct-a4-${hitId}-${disableA4}`);
      project.enemy = structuredClone(enemy);
      project.reactionRules = reactionRules;
      const anaActorId = addTimelineActor(project, { ...anastasyaBase, ascension: 6, constellation: 0, talents: { normal: 10, skill: 10, burst: 10 } }, 'anastasya');
      if (disableA4) {
        project.effectRevisions = [{
          instanceId: calculationEffectInstanceId(anaActorId, ref('anastasya.a4.stellar-swirl-coeff'), null),
          disabled: true,
        }];
      }
      project.timeline.push({
        id: 'direct-hit',
        actor: anaActorId,
        timeMs: 1000,
        order: 0,
        kind: 'damage',
        damage: {
          hit: { definition: { group: 'characters', namespace: 'builtin', id: 'anastasya' }, hitId },
          crit: 'noncritical',
          reaction: 'none',
          facts: [{
            subject: { kind: 'actor', id: anaActorId },
            values: {
              onField: fact({ kind: 'boolean', value: true }),
              radiance: fact({ kind: 'enum', value: radiance }),
              'anastasya.loveBlessing': fact({ kind: 'boolean', value: false }),
              'anastasya.honorBlessing': fact({ kind: 'boolean', value: true }),
              'anastasya.sealed': fact({ kind: 'boolean', value: false }),
            },
          }],
        },
      });
      const res = evaluateTimeline(project);
      expect(res.status).toBe('complete');
      const trace = res.points[0].real?.structured?.trace ?? [];
      const effNode = trace.find(node => node.nodeId === 'effectiveCoefficient');
      return {
        value: res.totalValue!,
        effectiveCoefficient: effNode?.state === 'known' && effNode.value?.kind === 'quantity' ? effNode.value.value : NaN,
      };
    };
    const directSwirlOn = evalDirectTimeline('anastasya.burst.param15', 'stellar-swirl', false);
    const directSwirlOff = evalDirectTimeline('anastasya.burst.param15', 'stellar-swirl', true);
    expect(directSwirlOn.effectiveCoefficient).toBeCloseTo(1.1, 7);
    expect(directSwirlOff.effectiveCoefficient).toBeCloseTo(1.0, 7);
    expect(directSwirlOn.value / directSwirlOff.value).toBeCloseTo(1.1, 7);
    const directConductOn = evalDirectTimeline('anastasya.burst.param14', 'stellar-conduct', false);
    const directConductOff = evalDirectTimeline('anastasya.burst.param14', 'stellar-conduct', true);
    expect(directConductOn.value / directConductOff.value).toBeCloseTo(1.0, 7);

    // 5. C0 Anastasya timeline Accolades via skill action + spawned buffs:
    //    - unset `anastasya.sealed` defaults to false -> tap E grants self +12% CD; hold E grants teammate +12% CD.
    //    - explicit `anastasya.sealed = true` -> tap E drops self (0%) and gives team +24%; hold E gives self +24% and drops team (0%).
    const anaActions = await getCharacterActions(anaChar);
    expect(anaActions).toBeDefined();
    const anaCalc = anaActions?.calculation;
    if (!anaCalc) throw new Error('Missing Anastasya calculation');
    const anaSmKey = definitionKey(anaCalc.stateMachine);
    const anaSm = anaCalc.bundle.stateMachines.find(entry => definitionKey(entry.identity) === anaSmKey)!;
    const evalC0Accolades = (actionId: 'anastasya.skill.tap' | 'anastasya.skill.hold', sealed?: boolean) => {
      const project = createTimelineProject(`ana-c0-${actionId}-${sealed ?? 'unset'}`);
      project.enemy = structuredClone(enemy);
      project.reactionRules = reactionRules;
      const anaActorId = addTimelineActor(project, { ...anastasyaBase, ascension: 6, constellation: 0, talents: { normal: 10, skill: 10, burst: 10 } }, 'anastasya');
      const kaeyaActorId = addTimelineActor(project, kaeyaBase, 'kaeya');
      project.actionStates = [{
        actorId: anaActorId,
        startMs: 0,
        actions: anaActions!,
        initial: Object.fromEntries(anaSm.states.map(state => [state.key, { value: state.inactiveValue, expiresAtMs: null }])),
      }];
      const skillActId = addTimelineAction(project, anaActorId, 'anastasya.skill', 0, { actionId });
      spawnBuffsForRecords(project, [skillActId]);
      if (sealed !== undefined) {
        project.stateOverrides = [{
          id: 'ana-sealed',
          actor: anaActorId,
          stateKey: 'anastasya.sealed',
          startMs: 0,
          endMs: 10000,
          value: { kind: 'boolean', value: sealed },
        }];
      }
      const selfHitId = addTimelineHit(project, anaActorId, 'anastasya.normal.param1', 1000, { crit: 'critical', reaction: 'none' });
      const mateHitId = addTimelineHit(project, kaeyaActorId, 'kaeya.skill.param1', 1000, { crit: 'critical', reaction: 'none' });
      const res = evaluateTimeline(project);
      expect(res.status).toBe('complete');
      return {
        selfCd: res.points.find(p => p.id === selfHitId)!.real!.panel.stats.critDamage!,
        mateCd: res.points.find(p => p.id === mateHitId)!.real!.panel.stats.critDamage!,
      };
    };
    const tapUnset = evalC0Accolades('anastasya.skill.tap');
    expect(tapUnset.selfCd).toBeCloseTo(anaBaseCd + 0.12, 8);
    expect(tapUnset.mateCd).toBeCloseTo(0.5 + 0.12, 8);
    const holdUnset = evalC0Accolades('anastasya.skill.hold');
    expect(holdUnset.selfCd).toBeCloseTo(anaBaseCd + 0.12, 8);
    expect(holdUnset.mateCd).toBeCloseTo(0.5 + 0.12, 8);
    const tapSealed = evalC0Accolades('anastasya.skill.tap', true);
    expect(tapSealed.selfCd).toBeCloseTo(anaBaseCd, 8);
    expect(tapSealed.mateCd).toBeCloseTo(0.5 + 0.24, 8);
    const holdSealed = evalC0Accolades('anastasya.skill.hold', true);
    expect(holdSealed.selfCd).toBeCloseTo(anaBaseCd + 0.24, 8);
    expect(holdSealed.mateCd).toBeCloseTo(0.5, 8);
  });

  it('evaluates 7.3 weapons (silverdawn, torrentsofspring, blazinglionfang) and artifact sets (epochaladvent, empyreansojourn)', async () => {
    const [epochal, empyrean] = await Promise.all([
      getArtifactSet('epochaladvent'),
      getArtifactSet('empyreansojourn'),
    ]);

    // 1. Silverdawn R1 (+40% ATK, +40% stellar CD only on stellar hits) + Epochal Advent 4pc (+18% ATK, +20% Cryo CR, +40% Cryo Stellar CR).
    const anaSilver = await buildFrom('anastasya', 'silverdawn');
    const anaEquipped: Build = {
      ...anaSilver,
      talents: { normal: 10, skill: 10, burst: 10 },
      sets: [epochal],
      theoreticalSetSlots: epochal.slots.slice(0, 4).map(slot => ({ slot, setId: epochal.id })),
    };
    const anaPrepared = prepareStructuredBuilds([{ id: 'anastasya', build: anaEquipped }]);
    expect(anaPrepared.ok).toBe(true);
    if (!anaPrepared.ok) return;

    const evalAnaGear = (
      hitId: string,
      skillId: string,
      category: 'skill' | 'burst',
      critMode: 'noncritical' | 'critical' | 'expected',
    ) => {
      const setup = {
        targets: [{
          id: 'enemy',
          inputs: {
            level: fact(quantity('count', 90)),
            defenseReduction: fact(quantity('scalar', 0)),
            ordinaryDamageReduction: fact(quantity('scalar', 0)),
            'resistance.cryo': fact(quantity('scalar', 0.1)),
          },
          facts: {},
        }],
        team: { inputs: {}, facts: { polarFieldActive: fact({ kind: 'boolean', value: false }) }, actorFacts: {} },
        sources: [],
        factIntervals: [{
          id: 'gear',
          subject: { kind: 'actor' as const, id: 'anastasya' },
          startMs: 0,
          endMs: 5000,
          facts: {
            onField: fact({ kind: 'boolean', value: true }),
            radiance: fact({ kind: 'enum', value: 'stellar-conduct' }),
            'anastasya.loveBlessing': fact({ kind: 'boolean', value: false }),
            'anastasya.honorBlessing': fact({ kind: 'boolean', value: true }),
            'anastasya.sealed': fact({ kind: 'boolean', value: false }),
            'silverdawn.whiteCrownBequest': fact({ kind: 'boolean', value: true }),
            'silverdawn.energyReady': fact({ kind: 'boolean', value: false }),
            'epochaladvent.undyingRadiance': fact({ kind: 'boolean', value: true }),
          },
        }],
        events: [{ id: 'hit', kind: 'hit' as const, actorId: 'anastasya', targetIds: ['enemy'], timeMs: 1000, order: 0, skillId, hitId, category, sourceEventIds: [], facts: {} }],
      };
      const res = evaluateStructuredHit(anaPrepared.team, setup, {
        actorId: 'anastasya',
        hit: { definition: { group: 'characters', namespace: 'builtin', id: 'anastasya' }, hitId },
        critMode,
        reactionMode: 'none',
        frame: { targetId: 'enemy', eventId: 'hit', sourceEventId: null, phase: 'before', facts: {}, actorFacts: {}, captures: {}, applications: [], factOverrides: [] },
      });
      expect(res.execution).toBe('complete');
      return numeric(res.totals.all);
    };

    const silverCd = anaSilver.weapon!.baseStat * anaSilver.weapon!.statCurve[90];
    const baseCd = anaSilver.character.attributes.base.critDamage + anaSilver.character.progression.promotion[6].specialized + silverCd;
    // Ordinary Cryo skill hit (anastasya.skill.param2): +20% CR from Epochal Advent 4pc, NO +40% stellar CD from Silverdawn.
    const ordNonCrit = evalAnaGear('anastasya.skill.param2', 'anastasya.skill', 'skill', 'noncritical');
    const ordCrit = evalAnaGear('anastasya.skill.param2', 'anastasya.skill', 'skill', 'critical');
    const ordExp = evalAnaGear('anastasya.skill.param2', 'anastasya.skill', 'skill', 'expected');
    expect(ordCrit / ordNonCrit).toBeCloseTo(1 + baseCd, 7);
    expect(ordExp / ordNonCrit).toBeCloseTo(1 + (0.05 + 0.2) * baseCd, 7);

    // Stellar Cryo hit (anastasya.burst.param7): +40% CR from Epochal Advent 4pc AND +40% stellar CD from Silverdawn.
    const stNonCrit = evalAnaGear('anastasya.burst.param7', 'anastasya.burst', 'burst', 'noncritical');
    const stCrit = evalAnaGear('anastasya.burst.param7', 'anastasya.burst', 'burst', 'critical');
    const stExp = evalAnaGear('anastasya.burst.param7', 'anastasya.burst', 'burst', 'expected');
    expect(stCrit / stNonCrit).toBeCloseTo(1 + baseCd + 0.4, 7);
    expect(stExp / stNonCrit).toBeCloseTo(1 + (0.05 + 0.4) * (baseCd + 0.4), 7);

    // 2. Torrents of Spring R1: base +16% ATK, measure +20% on-field team stellar-conduct DMG, enhanced doubles both (+32% ATK, +40% conduct DMG).
    const danicaSpring = await buildFrom('danica', 'torrentsofspring');
    const springPrepared = prepareStructuredBuilds([
      { id: 'danica', build: { ...danicaSpring, talents: { normal: 10, skill: 10, burst: 10 } } },
    ]);
    expect(springPrepared.ok).toBe(true);
    if (!springPrepared.ok) return;
    const springWhite = danicaSpring.character.attributes.base.attack * danicaSpring.character.progression.curves.attack[90]
      + danicaSpring.character.progression.promotion[6].attack
      + danicaSpring.weapon!.baseAttack * danicaSpring.weapon!.attackCurve[90]
      + danicaSpring.weapon!.promotion[6];
    const springSub = danicaSpring.weapon!.baseStat * danicaSpring.weapon!.statCurve[90];
    const danicaAsc = danicaSpring.character.progression.promotion[6].specialized;
    const purgeCoeff = danicaSpring.character.talents.find(t => t.id === 'danica.skill')!.parameters.find(p => p.id === 'param3')!.values[9];
    const evalSpring = (measure: boolean, enhanced: boolean) => {
      const setup = {
        targets: [{
          id: 'enemy',
          inputs: { level: fact(quantity('count', 90)), 'resistance.electro': fact(quantity('scalar', 0.1)) },
          facts: {},
        }],
        team: { inputs: {}, facts: { polarFieldActive: fact({ kind: 'boolean', value: false }) }, actorFacts: {} },
        sources: [],
        factIntervals: [{
          id: 'spring',
          subject: { kind: 'actor' as const, id: 'danica' },
          startMs: 0,
          endMs: 5000,
          facts: {
            onField: fact({ kind: 'boolean', value: true }),
            radiance: fact({ kind: 'enum', value: 'none' }),
            'danica.guardForm': fact({ kind: 'boolean', value: false }),
            'danica.cleanerForm': fact({ kind: 'boolean', value: false }),
            'danica.c2CleansingEdict': fact({ kind: 'boolean', value: false }),
            'danica.c2ChorusActive': fact({ kind: 'boolean', value: false }),
            'torrentsofspring.measure': fact({ kind: 'boolean', value: measure }),
            'torrentsofspring.enhanced': fact({ kind: 'boolean', value: enhanced }),
          },
        }],
        events: [{
          id: 'hit',
          kind: 'hit' as const,
          actorId: 'danica',
          targetIds: ['enemy'],
          timeMs: 1000,
          order: 0,
          skillId: 'danica.skill',
          hitId: 'danica.skill.param3',
          category: 'skill' as const,
          sourceEventIds: [],
          facts: {},
        }],
      };
      const res = evaluateStructuredHit(springPrepared.team, setup, {
        actorId: 'danica',
        hit: { definition: { group: 'characters', namespace: 'builtin', id: 'danica' }, hitId: 'danica.skill.param3' },
        critMode: 'noncritical',
        reactionMode: 'none',
        frame: { targetId: 'enemy', eventId: 'hit', sourceEventId: null, phase: 'before', facts: {}, actorFacts: {}, captures: {}, applications: [], factOverrides: [] },
      });
      expect(res.execution).toBe('complete');
      return numeric(res.totals.all);
    };
    const atkMeasure = springWhite * (1 + danicaAsc + springSub + 0.16);
    const atkEnhanced = springWhite * (1 + danicaAsc + springSub + 0.32);
    expect(evalSpring(true, false)).toBeCloseTo(
      atkMeasure * purgeCoeff * (1 + Math.min(0.14, atkMeasure * 0.00007)) * 1.2 * 0.9,
      6,
    );
    expect(evalSpring(true, true)).toBeCloseTo(
      atkEnhanced * purgeCoeff * (1 + Math.min(0.14, atkEnhanced * 0.00007)) * 1.4 * 0.9,
      6,
    );

    // 3. Blazing Lionfang R1 (+20% ATK & 280% switch-aoe physical hit) + Empyrean Sojourn 4pc (+20% ER, +25% Skill/Burst DMG only).
    const kaeyaLion = await buildFrom('danica', 'blazinglionfang');
    const danicaEmpyrean: Build = {
      ...kaeyaLion,
      sets: [empyrean],
      theoreticalSetSlots: empyrean.slots.slice(0, 4).map(slot => ({ slot, setId: empyrean.id })),
    };
    const lionPrepared = prepareStructuredBuilds([{ id: 'danica', build: danicaEmpyrean }]);
    expect(lionPrepared.ok).toBe(true);
    if (!lionPrepared.ok) return;

    const lionWeapon = kaeyaLion.weapon!;
    const danicaLionWhite = kaeyaLion.character.attributes.base.attack * kaeyaLion.character.progression.curves.attack[90]
      + kaeyaLion.character.progression.promotion[6].attack
      + lionWeapon.baseAttack * lionWeapon.attackCurve[90]
      + lionWeapon.promotion[6];
    const lionAtk = danicaLionWhite * (1 + kaeyaLion.character.progression.promotion[6].specialized + 0.2);

    const evalLionHit = (definition: { group: 'characters' | 'weapons'; id: string }, hitId: string, category: 'normal' | 'skill' | 'burst' | null) => {
      const setup = {
        targets: [{
          id: 'enemy',
          inputs: {
            level: fact(quantity('count', 90)),
            defenseReduction: fact(quantity('scalar', 0)),
            ordinaryDamageReduction: fact(quantity('scalar', 0)),
            'resistance.physical': fact(quantity('scalar', 0.1)),
            'resistance.electro': fact(quantity('scalar', 0.1)),
          },
          facts: {},
        }],
        team: { inputs: {}, facts: { polarFieldActive: fact({ kind: 'boolean', value: false }) }, actorFacts: {} },
        sources: [],
        factIntervals: [{
          id: 'lion',
          subject: { kind: 'actor' as const, id: 'danica' },
          startMs: 0,
          endMs: 5000,
          facts: {
            onField: fact({ kind: 'boolean', value: true }),
            radiance: fact({ kind: 'enum', value: 'none' }),
            'danica.guardForm': fact({ kind: 'boolean', value: false }),
            'danica.cleanerForm': fact({ kind: 'boolean', value: false }),
            'danica.c2CleansingEdict': fact({ kind: 'boolean', value: false }),
            'danica.c2ChorusActive': fact({ kind: 'boolean', value: false }),
            'blazinglionfang.spark': fact({ kind: 'boolean', value: true }),
          },
        }],
        events: [{
          id: 'hit',
          kind: 'hit' as const,
          actorId: 'danica',
          targetIds: ['enemy'],
          timeMs: 1000,
          order: 0,
          ...(category ? { skillId: `danica.${category}`, category } : {}),
          hitId,
          sourceEventIds: [],
          facts: {},
        }],
      };
      const res = evaluateStructuredHit(lionPrepared.team, setup, {
        actorId: 'danica',
        hit: { definition: { group: definition.group, namespace: 'builtin', id: definition.id }, hitId },
        critMode: 'noncritical',
        reactionMode: 'none',
        frame: {
          targetId: 'enemy',
          eventId: 'hit',
          sourceEventId: null,
          phase: 'before',
          facts: { 'blazinglionfang.switchHitReady': fact({ kind: 'boolean', value: true }) },
          actorFacts: {},
          captures: {},
          applications: [],
          factOverrides: [],
        },
      });
      expect(res.execution).toBe('complete');
      return numeric(res.totals.all);
    };

    // Blazing Lionfang R1 switch-aoe: 280% ATK physical ordinary hit (no Empyrean 4pc skill/burst bonus).
    expect(evalLionHit({ group: 'weapons', id: 'blazinglionfang' }, 'blazinglionfang.switch-aoe', null))
      .toBeCloseTo(lionAtk * 2.8 * 0.5 * 0.9, 6);
    // Empyrean Sojourn 4pc: +25% DMG on Skill (param1) & Burst (param1), +0% on Normal (param1).
    const normalP1 = kaeyaLion.character.talents.find(t => t.id === 'danica.normal')!.parameters.find(p => p.id === 'param1')!.values[8];
    const skillP1 = kaeyaLion.character.talents.find(t => t.id === 'danica.skill')!.parameters.find(p => p.id === 'param1')!.values[8];
    const burstP1 = kaeyaLion.character.talents.find(t => t.id === 'danica.burst')!.parameters.find(p => p.id === 'param1')!.values[8];
    expect(evalLionHit({ group: 'characters', id: 'danica' }, 'danica.normal.param1', 'normal'))
      .toBeCloseTo(lionAtk * normalP1 * 0.5 * 0.9, 6);
    expect(evalLionHit({ group: 'characters', id: 'danica' }, 'danica.skill.param1', 'skill'))
      .toBeCloseTo(lionAtk * skillP1 * 1.25 * 0.5 * 0.9, 6);
    expect(evalLionHit({ group: 'characters', id: 'danica' }, 'danica.burst.param1', 'burst'))
      .toBeCloseTo(lionAtk * burstP1 * 1.25 * 0.5 * 0.9, 6);
  });
});
