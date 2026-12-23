import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { getArtifactMain, getArtifactSet, getBuildSources, getCharacter, getWeapon } from '@leyline/game-data';
import {
  damageRequestSchema,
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
  compileCalculation,
  createStructuredCombatContext,
  describeCalculationTemplate,
  evaluateAggregate,
  evaluateBoundAggregate,
  evaluateDamage,
  evaluateDamageQuery,
  evaluateStructuredHit,
  evaluateTimeline,
  prepareStructuredBuilds,
  selectCalculationValue,
  evaluateFormula,
  type CompiledCalculation,
} from '@leyline/engine';
import { createLegalArtifact } from '../helpers/test-fixtures';
import { buildPreNormalizedBaseBundle } from '../../tools/lib/catalog/calculation-library.mjs';
import {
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
});
