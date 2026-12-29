import { beforeAll, describe, expect, it } from 'vitest';
import { getArtifactMain, getArtifactSet, getCharacter, getWeapon } from '@leyline/game-data';
import {
  DEFAULT_COMBAT_BASELINE,
  characterHitRef,
  elements,
  type ArtifactMainTable,
  type ArtifactSetDefinition,
  type BoundFormula,
  type Build,
  type CalculationBundle,
  type CalculationFact,
  type CharacterDefinition,
  type CombatActor,
  type CombatContext,
  type CombatFrame,
  type DefinitionRef,
  type EffectDefinition,
  type Project,
  type StatKey,
  type StructuredCombatSetup,
  type Value,
  type WeaponDefinition,
} from '@leyline/schema';
import {
  CalculatorBuffApplyError,
  applyCalculatorBuffs,
  compileCalculation,
  compileStructuredCharacter,
  createStructuredCombatContext,
  disableCalculatorBuff,
  evaluateBoundFormula,
  evaluateCalculatorSingleHit,
  evaluateCombatBindings,
  evaluateDamage,
  evaluateStructuredHit,
  pruneObsoleteProjectFacts,
  evaluateTimeline,
  prepareCalculatorEvaluationProject,
  prepareStructuredBuilds,
  resolveBuild,
  resolveConfirmedBuffPredicateDefaults,
  resolveEvaluatedGrantChoices,
  resolveEquipmentPanel,
  spawnBuffsForRecords,
} from '@leyline/engine';
import {
  collectConfirmedPredicateDefaults,
  compareContribution,
  safeFactFallback,
  type RuntimeEffectContribution,
} from '../../src/engine/src/calculation/runtime/effect-resolution';
import { prepareProjectRuntime } from '../../src/engine/src/calculation/project/project';
import { evaluateRuntimeHit, readRuntimePanel } from '../../src/engine/src/calculation/project/project-eval';
import { createLegalArtifact, loadTestBuild } from '../helpers/test-fixtures';
import { buildPreNormalizedBaseBundle } from '../../tools/lib/catalog/calculation-library.mjs';
import {
  addTimelineAction,
  addTimelineActor,
  addTimelineHit,
  createTimelineProject,
  selectCatalogHit,
} from '../helpers/timeline-fixtures';

const ref = (id: string): DefinitionRef => ({ namespace: 'builtin', id });
const quantity = (unit: Extract<Value, { kind: 'quantity' }>['unit'], value: number): Value => ({ kind: 'quantity', unit, value });
const fact = (value: Value | null): CalculationFact => ({ value, provenance: 'explicit', sourceRefs: [] });
const enemy = {
  level: 90,
  resistances: Object.fromEntries(elements.map(el => [el, 0.1])) as Record<typeof elements[number], number>,
  defenseReduction: 0,
  defenseIgnore: 0,
};

function makeEffect(id: string, priority: number): EffectDefinition {
  return {
    identity: ref(id),
    sources: [],
    activation: {},
    target: { kind: 'attribute', attribute: ref('attribute.attack') },
    value: { kind: 'constant', value: quantity('attack', 100) },
    trigger: { kind: 'permanent' },
    lifetime: { kind: 'permanent' },
    application: 'always',
    appliesTo: {},
    recipient: { role: 'owner' },
    stacking: { group: id, scope: 'owner', policy: 'add', maxStacks: 1, retain: 'latest' },
    priority,
  };
}

describe('buffs, condition grants, default resolution, and content rules', () => {
  let library: CalculationBundle;
  let noblesse: ArtifactSetDefinition;
  let mainTable: ArtifactMainTable;
  const chars = new Map<string, CharacterDefinition>();
  const weapons = new Map<string, WeaponDefinition>();

  beforeAll(async () => {
    library = structuredClone(buildPreNormalizedBaseBundle()) as CalculationBundle;
    const charIds = [
      'jean',
      'noelle',
      'neuvillette',
      'amber',
      'candace',
      'furina',
      'gorou',
      'emilie',
      'clorinde',
    ];
    const weaponIds = [
      'primordialjadecutter',
      'favoniussword',
      'athousandblazingsuns',
      'apprenticesnotes',
      'huntersbow',
      'wastergreatsword',
      'beginnersprotector',
      'dullblade',
    ];
    const [loadedChars, loadedWeapons, loadedSet, loadedMain] = await Promise.all([
      Promise.all(charIds.map(async id => [id, await getCharacter(id)] as const)),
      Promise.all(weaponIds.map(async id => [id, await getWeapon(id)] as const)),
      getArtifactSet('noblesseoblige'),
      getArtifactMain(),
    ]);
    for (const [id, def] of loadedChars) chars.set(id, def);
    for (const [id, def] of loadedWeapons) weapons.set(id, def);
    noblesse = loadedSet;
    mainTable = loadedMain;
  });

  function probeHit(
    charId: string,
    hitSuffix: string,
    options: {
      ascension?: number;
      constellation?: number;
      critMode?: 'noncritical' | 'critical' | 'expected';
      radiance?: 'none' | 'stellar-conduct';
      changes?: Record<string, boolean | number | string>;
      party?: { id: string; element: CharacterDefinition['identity']['element'] }[];
      buffs?: StructuredCombatSetup['buffs'];
      hitTimeMs?: number;
    } = {},
  ) {
    const character = chars.get(charId)!;
    const talent = character.talents.find(t => t.hits.some(h => h.id === `${charId}.${hitSuffix}`))!;
    const hit = talent.hits.find(h => h.id === `${charId}.${hitSuffix}`)!;
    const ascension = options.ascension ?? 0;
    const level = [1, 20, 40, 50, 60, 70, 80][ascension];
    const weaponKey = ({
      WEAPON_BOW: 'huntersbow',
      WEAPON_CATALYST: 'apprenticesnotes',
      WEAPON_CLAYMORE: 'wastergreatsword',
      WEAPON_POLE: 'beginnersprotector',
      WEAPON_SWORD_ONE_HAND: 'dullblade',
    } as Record<string, string>)[character.identity.weaponType];
    if (!weaponKey) throw new Error(`Unsupported weaponType: ${character.identity.weaponType}`);
    const weapon = weapons.get(weaponKey)!;
    const build: Build = {
      kind: 'calculation-build',
      dataVersion: character.dataVersion,
      character,
      weapon,
      sets: [],
      artifacts: [],
      artifactMain: mainTable,
      artifactMainSourceRefs: ['content.artifact-main'],
      sources: [{ id: 'content.artifact-main', kind: 'definition' }],
      level,
      ascension,
      weaponLevel: 1,
      weaponAscension: 0,
      constellation: options.constellation ?? 0,
      refinement: 1,
      talents: { normal: 1, skill: 1, burst: 1 },
    };
    const team = prepareStructuredBuilds([{ id: 'actor', build }, ...(options.party ?? [])]);
    expect(team.ok, JSON.stringify(team.diagnostics)).toBe(true);
    if (!team.ok) throw new Error('Team prep failed');

    const actorFacts: Record<string, CalculationFact> = {
      onField: fact({ kind: 'boolean', value: true }),
      hpRatio: fact(quantity('scalar', 1)),
      shielded: fact({ kind: 'boolean', value: false }),
      radiance: fact({ kind: 'enum', value: options.radiance ?? 'none' }),
    };
    const targetFacts: Record<string, CalculationFact> = {};
    const teamFacts: Record<string, CalculationFact> = {
      firstMoonsign: fact({ kind: 'boolean', value: false }),
      fullMoonsign: fact({ kind: 'boolean', value: false }),
    };
    const queryFacts: Record<string, CalculationFact> = {};
    const scoped = {
      owner: actorFacts,
      recipient: actorFacts,
      target: targetFacts,
      team: teamFacts,
      query: queryFacts,
      contributor: actorFacts,
      'source-event': queryFacts,
    };
    for (const [key, field] of Object.entries(character.metadata.facts ?? {})) {
      const selected = options.changes?.[key]
        ?? (field.type.kind === 'enum' ? field.type.values[0] : field.type.kind === 'boolean' ? false : 0);
      scoped[field.scope][key] = fact(
        field.type.kind === 'quantity'
          ? quantity(field.type.unit, Number(selected))
          : field.type.kind === 'enum'
            ? { kind: 'enum', value: String(selected) }
            : { kind: 'boolean', value: Boolean(selected) },
      );
    }
    const setup: StructuredCombatSetup = {
      targets: [{
        id: 'enemy',
        inputs: {
          level: fact(quantity('count', level)),
          defenseReduction: fact(quantity('scalar', 0)),
          ordinaryDamageReduction: fact(quantity('scalar', 0)),
          ...Object.fromEntries(elements.map(el => [`resistance.${el}`, fact(quantity('scalar', 0.1))])),
        },
        facts: targetFacts,
      }],
      team: { inputs: {}, facts: teamFacts, actorFacts: {} },
      sources: [],
      factIntervals: [],
      events: [{
        id: 'hit',
        kind: 'hit',
        actorId: 'actor',
        targetIds: ['enemy'],
        timeMs: options.hitTimeMs ?? 1000,
        order: 1,
        skillId: talent.id,
        hitId: hit.id,
        category: hit.category,
        sourceEventIds: [],
        facts: {},
      }],
      ...(options.buffs ? { buffs: options.buffs } : {}),
    };
    const res = evaluateStructuredHit(team.team, setup, {
      actorId: 'actor',
      hit: characterHitRef(character, hit.id),
      critMode: options.critMode ?? 'noncritical',
      reactionMode: 'none',
      frame: {
        eventId: 'hit',
        targetId: 'enemy',
        sourceEventId: null,
        phase: 'before',
        facts: queryFacts,
        actorFacts: {},
        applications: [],
        captures: hit.snapshot ? { panel: { eventId: 'hit', phase: 'before' } } : {},
        factOverrides: [{ subject: { kind: 'actor', id: 'actor' }, facts: actorFacts }],
      },
    });
    expect(res.diagnostics.filter(d => d.code !== 'unreviewed-mechanism')).toEqual([]);
    const total = res.totals.all;
    expect(total.state).toBe('known');
    return {
      value: total.state === 'known' && total.value.kind === 'quantity' ? total.value.value : NaN,
      team: team.team,
      setup,
      queryFacts,
      actorFacts,
    };
  }

  it('computes safe fallbacks, predicate defaults, and deterministic contribution merge ordering', () => {
    expect(safeFactFallback('flag', { kind: 'boolean' })).toEqual({ kind: 'boolean', value: false });
    expect(safeFactFallback('mode', { kind: 'enum', values: ['active', '未触发'] })).toEqual({ kind: 'enum', value: '未触发' });
    expect(safeFactFallback('hpRatio', { kind: 'quantity', unit: 'scalar' })).toEqual({ kind: 'quantity', unit: 'scalar', value: 1 });
    expect(safeFactFallback('hpRatio', { kind: 'quantity', unit: 'scalar' }, { max: 0.5 })).toEqual({ kind: 'quantity', unit: 'scalar', value: 0.5 });

    const defaults = new Map<string, Value>();
    const conflicts = new Set<string>();
    const groupLookup = (r: DefinitionRef) => {
      if (r.id === 'not-any-3') return { id: 'condition-group' as const, revision: '1' as const, operator: 'any' as const, terms: 3, negate: true };
      if (r.id === 'not-all-2') return { id: 'condition-group' as const, revision: '1' as const, operator: 'all' as const, terms: 2, negate: true };
      if (r.id === 'any-2') return { id: 'condition-group' as const, revision: '1' as const, operator: 'any' as const, terms: 2, negate: false };
      return undefined;
    };
    collectConfirmedPredicateDefaults(
      {
        kind: 'formula',
        formula: ref('not-any-3'),
        output: 'active',
        inputs: {
          a: { kind: 'fact', key: 'stance', scope: 'owner', type: { kind: 'boolean' } },
          b: { kind: 'fact', key: 'onField', scope: 'owner', type: { kind: 'boolean' } },
          c: { kind: 'fact', key: 'castFlag', scope: 'owner', at: 'source-event', type: { kind: 'boolean' } },
        },
      },
      groupLookup,
      true,
      defaults,
      conflicts,
    );
    expect(defaults.get('stance')).toEqual({ kind: 'boolean', value: false });
    expect(defaults.get('source:castFlag')).toEqual({ kind: 'boolean', value: false });
    expect(defaults.has('onField')).toBe(false);
    collectConfirmedPredicateDefaults({ kind: 'fact', key: 'stance', scope: 'owner', type: { kind: 'boolean' } }, groupLookup, true, defaults, conflicts);
    expect(conflicts.has('stance')).toBe(true);

    for (const formulaId of ['not-all-2', 'any-2'] as const) {
      const disjDefaults = new Map<string, Value>();
      const disjConflicts = new Set<string>();
      collectConfirmedPredicateDefaults(
        {
          kind: 'formula',
          formula: ref(formulaId),
          output: 'active',
          inputs: {
            a: { kind: 'fact', key: 'stance', scope: 'owner', type: { kind: 'boolean' } },
            b: { kind: 'fact', key: 'castFlag', scope: 'owner', at: 'source-event', type: { kind: 'boolean' } },
          },
        },
        groupLookup,
        true,
        disjDefaults,
        disjConflicts,
      );
      expect(disjDefaults.size).toBe(0);
    }

    const owner = { id: 'a', inputs: {}, facts: {}, actorFacts: {}, ascension: 6, constellation: 0, refinement: 1, setCounts: {}, effects: [], talents: [] } as CombatActor;
    const val = { state: 'known' as const, value: quantity('attack', 10), traceId: '' };
    const mk = (id: string, priority: number, timeMs: number | null): RuntimeEffectContribution => ({
      instance: {
        id,
        owner,
        definition: makeEffect(id, priority),
        source: timeMs === null ? null : { id: `ev-${id}`, kind: 'action', actorId: 'a', targetIds: [], timeMs, order: 0, sourceEventIds: [], facts: {} },
        triggerKnown: true,
      },
      value: val,
    });
    expect([mk('untimed', 1, null), mk('early', 1, 100), mk('high', 2, null), mk('late', 1, 200)].sort(compareContribution).map(x => x.instance.id)).toEqual([
      'high',
      'late',
      'early',
      'untimed',
    ]);
  });

  it('resolves confirmed buff predicate defaults without cross-branch or cross-recipient leakage', () => {
    const keyOf = (r: DefinitionRef) => `${r.namespace}:${r.id}`;
    const lookup = (r: DefinitionRef) => {
      if (r.id === 'all-2') return { id: 'condition-group' as const, revision: '1' as const, operator: 'all' as const, terms: 2, negate: false };
      if (r.id === 'mode-a') return { id: 'enum-condition' as const, revision: '1' as const, input: 'mode', values: ['A', 'B'], equals: 'A' };
      if (r.id === 'mode-b') return { id: 'enum-condition' as const, revision: '1' as const, input: 'mode', values: ['A', 'B'], equals: 'B' };
      return undefined;
    };
    const withBuff = (
      id: string,
      recipient: EffectDefinition['recipient'],
      predicate: EffectDefinition['predicate'],
    ): EffectDefinition => ({
      ...makeEffect(id, 1),
      buff: ref('shared-buff'),
      recipient,
      predicate,
    });

    const modeFact = { kind: 'fact' as const, key: 'mode', scope: 'owner' as const, type: { kind: 'enum' as const, values: ['A', 'B'] } };
    const bonusFact = { kind: 'fact' as const, key: 'bonus', scope: 'owner' as const, type: { kind: 'boolean' as const } };
    const ownerFlag = { kind: 'fact' as const, key: 'ownerFlag', scope: 'owner' as const, type: { kind: 'boolean' as const } };
    const teamFlag = { kind: 'fact' as const, key: 'teamFlag', scope: 'owner' as const, type: { kind: 'boolean' as const } };

    // Mutually exclusive enum branches in the same recipient bucket must yield an empty default map.
    const branchEffects = [
      withBuff('branch-a', { role: 'owner' }, {
        kind: 'formula',
        formula: ref('all-2'),
        output: 'active',
        inputs: {
          mode: { kind: 'formula', formula: ref('mode-a'), output: 'matched', inputs: { mode: modeFact } },
          bonus: bonusFact,
        },
      }),
      withBuff('branch-b', { role: 'owner' }, {
        kind: 'formula',
        formula: ref('mode-b'),
        output: 'matched',
        inputs: { mode: modeFact },
      }),
    ];
    expect(resolveConfirmedBuffPredicateDefaults(branchEffects, keyOf(ref('shared-buff')), lookup, keyOf, { role: 'owner' }).size).toBe(0);

    // Cross-recipient split (owner vs team:excludeOwner, like Kazuha C2) isolates each bucket cleanly.
    const splitEffects = [
      withBuff('owner-eff', { role: 'owner' }, {
        kind: 'formula',
        formula: ref('all-2'),
        output: 'active',
        inputs: {
          ownerFlag,
          mode: { kind: 'formula', formula: ref('mode-a'), output: 'matched', inputs: { mode: modeFact } },
        },
      }),
      withBuff('teammate-eff', { role: 'team', excludeOwner: true }, teamFlag),
    ];
    const ownerDefaults = resolveConfirmedBuffPredicateDefaults(splitEffects, keyOf(ref('shared-buff')), lookup, keyOf, { role: 'owner' });
    expect([...ownerDefaults.entries()]).toEqual([
      ['ownerFlag', { kind: 'boolean', value: true }],
      ['mode', { kind: 'enum', value: 'A' }],
    ]);
    const teammateDefaults = resolveConfirmedBuffPredicateDefaults(
      splitEffects,
      keyOf(ref('shared-buff')),
      lookup,
      keyOf,
      { role: 'team', excludeOwner: true },
    );
    expect([...teammateDefaults.entries()]).toEqual([
      ['teamFlag', { kind: 'boolean', value: true }],
    ]);
    expect(resolveConfirmedBuffPredicateDefaults(splitEffects, keyOf(ref('shared-buff')), lookup, keyOf, { role: 'team', excludeOwner: false }).size).toBe(0);
  });

  it('evaluates bound formulas with default predicate assumptions and project runtime readiness', () => {
    const compiled = compileCalculation(library);
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;

    const hero: CombatActor = {
      id: 'hero',
      inputs: {
        whiteAttack: fact(quantity('attack', 1000)),
        attackPercent: fact(quantity('scalar', 0.5)),
        flatAttack: fact(quantity('attack', 100)),
      },
      facts: {},
      actorFacts: {},
      ascension: 6,
      constellation: 0,
      refinement: 1,
      setCounts: {},
      effects: [],
      talents: [],
    };
    const context: CombatContext = {
      actors: [hero],
      targets: [{ id: 'target', inputs: {}, facts: {} }],
      team: { inputs: {}, facts: {}, actorFacts: {} },
      sources: [],
      factIntervals: [],
      events: [{ id: 'hit-1', kind: 'hit', actorId: 'hero', targetIds: ['target'], timeMs: 0, order: 0, sourceEventIds: [], facts: {} }],
    };
    const frame: CombatFrame = {
      ownerId: 'hero',
      recipientId: 'hero',
      contributorId: null,
      targetId: 'target',
      eventId: 'hit-1',
      sourceEventId: null,
      phase: 'before',
      facts: {},
      actorFacts: {},
      hit: { skillId: 'hero.normal', hitId: 'hero.normal.param1', category: 'normal', element: 'physical', family: 'ordinary', origin: 'talent', reactionId: null },
      captures: {},
      applications: [],
      factOverrides: [],
    };
    const invocation: BoundFormula = {
      formula: ref('attack-damage-base'),
      output: 'base',
      captures: [],
      predicate: { kind: 'fact', key: 'unrecordedGate', scope: 'owner', type: { kind: 'boolean' } },
      bindings: {
        attribute: { kind: 'attribute', actor: { role: 'owner' }, key: ref('attribute.attack'), at: { kind: 'current', phase: 'before' } },
        ratio: { kind: 'constant', value: quantity('scalar', 2) },
      },
    };
    const evaluated = evaluateBoundFormula(compiled.program, context, invocation, frame);
    expect(evaluated.execution).toBe('complete');
    expect(evaluated.outputs.base).toMatchObject({ state: 'known', value: { value: 3200 } });
    expect(evaluated.assumptions?.some(item => item.category === 'hit-premise' && item.key === 'predicate')).toBe(true);

    const project: Project = {
      id: 'rt-1',
      name: 'rt-1',
      conditions: {},
      objective: {},
      combatBaseline: { ...DEFAULT_COMBAT_BASELINE },
      candidate: { id: 'c1', actors: [{ id: 'a1', character: 'kaeya', weapon: 'dullblade', inputs: {} }] },
      timeline: [{ id: 'ev1', actor: 'a1', kind: 'action', definition: 'kaeya.skill', skillId: 'kaeya.skill', timeMs: 0, order: 0 }],
    };
    const prepared = prepareProjectRuntime(project);
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(readRuntimePanel(prepared.runtime, 'a1', project.timeline[0]).status).toBe('partial');
    expect(evaluateRuntimeHit(prepared.runtime, 'a1', project.timeline[0]).status).toBe('partial');
  });

  it.each([1, 3, 5])('evaluates Jade Cutter R%i HP-to-ATK conversion and detects disabled/stale revisions', async refinement => {
    const build = await loadTestBuild('jean', 'primordialjadecutter', { refinement });
    const hp = (1143.984 * 8.739 + 4697.817) * [1.2, 1.25, 1.3, 1.35, 1.4][refinement - 1];
    const attack = 18.62 * 8.739 + 76.4582 + 44.3358 * 8.01 + 186.7 + hp * [0.012, 0.015, 0.018, 0.021, 0.024][refinement - 1];
    const panel = resolveBuild(build);
    expect(panel.stats.hp).toBeCloseTo(hp, 8);
    expect(panel.stats.attack).toBeCloseTo(attack, 8);
    const direct = evaluateDamage(build, { ...selectCatalogHit(build, 'jean.skill', 0), crit: 'noncritical', reaction: 'none' }, enemy);
    expect(direct.value).toBeCloseTo(attack * 4.964 * 0.45, 7);

    if (refinement === 1) {
      const project = createTimelineProject('jc-rev');
      project.enemy = structuredClone(enemy);
      project.calculationProfile = 'dependency';
      const actorId = addTimelineActor(project, build, 'jean');
      addTimelineHit(project, actorId, 'jean.skill.param1', 0, { crit: 'noncritical', reaction: 'none' });
      const initial = evaluateTimeline(project);
      const instance = initial.effectInstances!.find(item => item.content?.entity === 'primordialjadecutter')!;
      project.effectRevisions = [{ instanceId: instance.id, disabled: true }];
      expect(evaluateTimeline(project).totalValue!).toBeLessThan(initial.totalValue!);
      project.candidate.actors[0].build!.weapon = weapons.get('favoniussword')!;
      const swapped = evaluateTimeline(project);
      expect(swapped.status).toBe('partial');
      expect(swapped.diagnostics.some(d => d.code === 'stale-revision')).toBe(true);
    }
  });

  it('keeps Neuvillette A4 HP scaling and default equipment panel conversion honest', async () => {
    const noelle = await loadTestBuild('noelle', 'athousandblazingsuns', {
      level: 1,
      ascension: 0,
      weaponLevel: 1,
      weaponAscension: 0,
      talents: { normal: 1, skill: 1, burst: 1 },
    });
    expect(resolveEquipmentPanel(noelle).stats).toMatchObject({ attack: 16.0272 + 49.1377, critRate: 0.05 + 0.024 });

    const neuv = await loadTestBuild('neuvillette', 'apprenticesnotes', { weaponLevel: 70, weaponAscension: 4 });
    expect(resolveBuild(neuv, { hpRatio: 0.3 }).stats.hydroBonus).toBeCloseTo(0, 12);
    expect(resolveBuild(neuv, { hpRatio: 0.5 }).stats.hydroBonus).toBeCloseTo(0.12, 12);
    expect(resolveBuild(neuv, { hpRatio: 1 }).stats.hydroBonus).toBeCloseTo(0.3, 12);
    expect(resolveBuild({ ...neuv, ascension: 3, level: 60, talents: { normal: 1, skill: 1, burst: 1 } }, { hpRatio: 1 }).stats.hydroBonus).toBe(0);

    const broken = structuredClone(neuv.character);
    const eff = broken.calculation.bundle.effects.find(item => item.identity.id === 'neuvillette.ascension-four.hydro-bonus')!;
    if (eff.value.kind !== 'formula') throw new Error('Expected formula A4 effect');
    eff.value.formula.id = 'missing';
    expect(compileStructuredCharacter(broken).ok).toBe(false);
  });

  it('applies synthetic 4pc Noblesse team buff strictly inside [0, 12000) ms after burst action', async () => {
    const pieces = (['flower', 'plume', 'sands', 'goblet', 'circlet'] as const).map((slot, idx) =>
      createLegalArtifact({
        id: `buff-nob-${slot}`,
        setId: 'noblesseoblige',
        slot,
        rarity: 5,
        level: 20,
        mainStat: slot === 'flower' ? 'hp' : slot === 'plume' ? 'attack' : slot === 'sands' ? 'attackPercent' : slot === 'goblet' ? 'anemoBonus' : 'critRate',
        substats: ['hpPercent', 'hp', 'attackPercent', 'attack'],
        seed: 1201 + idx * 13,
      }),
    );
    const base = await loadTestBuild('jean', 'primordialjadecutter');
    const jean: Build = {
      ...base,
      sets: [noblesse],
      artifacts: pieces.map(item => ({ ...item, inventory: null, sourceRefs: [] })),
    };
    const totals: Partial<Record<StatKey, number>> = {};
    for (const item of pieces) {
      totals[item.mainStat] = (totals[item.mainStat] ?? 0) + base.artifactMain[item.rarity][item.mainStat]![item.level];
      for (const sub of item.substats) {
        totals[sub.stat] = (totals[sub.stat] ?? 0) + sub.value;
      }
    }
    const hp = (1143.984 * 8.739 + 4697.817) * (1.2 + (totals.hpPercent ?? 0)) + (totals.hp ?? 0);
    const white = 18.62 * 8.739 + 76.4582 + 44.3358 * 8.01 + 186.7;
    const expectedAtk = white * (1.2 + (totals.attackPercent ?? 0)) + (totals.attack ?? 0) + hp * 0.012;

    for (const timeMs of [0, 11999, 12000]) {
      const project = createTimelineProject(`nob-${timeMs}`);
      project.enemy = structuredClone(enemy);
      const actorId = addTimelineActor(project, jean, 'jean');
      const burstId = addTimelineAction(project, actorId, 'jean.burst', 0);
      addTimelineHit(project, actorId, 'jean.skill.param1', timeMs, { crit: 'noncritical', reaction: 'none' });
      spawnBuffsForRecords(project, [burstId]);
      const res = evaluateTimeline(project);
      expect(res.status).toBe('complete');
      const active = timeMs < 12000;
      expect(res.points[0].formula.effects.some(eff => eff.effect === 'noblesseoblige.burst-team-attack.team-attack')).toBe(active);
      if (active) {
        expect(res.points[0].real?.parts.attack).toBeCloseTo(expectedAtk, 8);
      }
    }
  });

  it('gates talent and constellation condition grants cleanly across representative kits', () => {
    // Amber C1 second arrow, Candace C6 wave, Furina Salon allies scaling, Gorou 3-Geo banner.
    expect(probeHit('amber', 'normal.c1-full', { constellation: 0 }).value).toBe(0);
    expect(probeHit('amber', 'normal.c1-full', { constellation: 1 }).value).toBeCloseTo(probeHit('amber', 'normal.param7', { constellation: 1 }).value * 0.2, 8);

    expect(probeHit('candace', 'burst.c6-wave', { constellation: 5 }).value).toBe(0);
    expect(probeHit('candace', 'burst.c6-wave', { constellation: 6 }).value).toBeGreaterThan(0);

    const salonBase = probeHit('furina', 'skill.param3', { changes: { 'furina.salonAllies': 0 } }).value;
    expect(probeHit('furina', 'skill.param3', { changes: { 'furina.salonAllies': 4 } }).value).toBeCloseTo(salonBase * 1.4, 8);

    const gorou2 = probeHit('gorou', 'skill.param1', { changes: { 'gorou.bannerDomain': true, 'gorou.burstDomain': false }, party: [{ id: 'g1', element: 'geo' }] }).value;
    const gorou3 = probeHit('gorou', 'skill.param1', { changes: { 'gorou.bannerDomain': true, 'gorou.burstDomain': false }, party: [{ id: 'g1', element: 'geo' }, { id: 'g2', element: 'geo' }] }).value;
    expect(gorou3).toBeCloseTo(gorou2 * 1.15, 8);

    // Emilie C1 bonus and C2 timed Dendro shred interval.
    const e0 = probeHit('emilie', 'skill.param5', { constellation: 0 }).value;
    expect(probeHit('emilie', 'skill.param5', { constellation: 1 }).value).toBeCloseTo(e0 * 1.2, 8);
    const shred = [{ id: 'emilie-c2', actorId: 'actor', buff: ref('emilie.c2.perfume-shred'), startMs: 100, endMs: 10100 }];
    const inside = probeHit('emilie', 'skill.param5', { constellation: 2, buffs: shred, hitTimeMs: 5000 }).value;
    const expired = probeHit('emilie', 'skill.param5', { constellation: 2, buffs: shred, hitTimeMs: 10100 }).value;
    expect(inside / expired).toBeCloseTo(1.1 / 0.9, 8);

    // Clorinde A4 swaps Bond of Life healing conversion from 80% to 100%.
    for (const [ascension, expected] of [[3, 800], [4, 1000]] as const) {
      const probed = probeHit('clorinde', 'skill.param10', {
        ascension,
        changes: { 'clorinde.nightVigil': true, 'clorinde.nonImpaleHealingConfirmed': true, 'clorinde.convertibleHealingHp': 1000 },
      });
      const conv = evaluateCombatBindings(
        probed.team.program,
        createStructuredCombatContext(probed.team, probed.setup),
        { converted: { kind: 'attribute', key: ref('attribute.bondOfLifeFromHealing'), actor: { role: 'owner' }, at: { kind: 'current', phase: 'same' } } },
        {
          ownerId: 'actor',
          recipientId: 'actor',
          contributorId: null,
          targetId: 'enemy',
          eventId: 'hit',
          sourceEventId: null,
          phase: 'before',
          facts: probed.queryFacts,
          actorFacts: {},
          captures: {},
          applications: [],
          factOverrides: [{ subject: { kind: 'actor', id: 'actor' }, facts: probed.actorFacts }],
          hit: null,
        },
      );
      expect(conv.outputs.converted).toMatchObject({ state: 'known', value: { value: expected } });
    }
  });

  it('evaluates pure snapshot buff grants with structured castCategories and typed apply errors', async () => {
    const bennett = await loadTestBuild('bennett', 'aquilafavonia', { setId: 'noblesseoblige', constellation: 5 });
    const jean = await loadTestBuild('jean', 'favoniussword');
    const project = createTimelineProject('snapshot-kernel');
    project.combatBaseline = { ...DEFAULT_COMBAT_BASELINE };
    const jeanId = addTimelineActor(project, jean, 'jean');
    addTimelineActor(project, bennett, 'bennett');
    const recId = addTimelineHit(project, jeanId, 'jean.skill.param1', 0, { crit: 'critical', reaction: 'none' });
    const damage = project.timeline.find(r => r.id === recId)!.damage!;

    const batch = resolveEvaluatedGrantChoices(project, jeanId, damage, 0, recId)!;
    const noblesseGrant = batch.grants.find(g => g.grant.effect.identity.id.includes('noblesseoblige'))!;
    expect(noblesseGrant.castContext.castCategories).toEqual(['burst']);

    const choices = batch.grants.flatMap(g => g.items.map(i => i.entry));
    const noblesseEntry = choices.find(c => c.effect.id.includes('noblesseoblige'))!;
    const enabled = applyCalculatorBuffs(project, damage, choices, new Map([[noblesseEntry.id, true]]), 0, recId);
    const prepared = prepareCalculatorEvaluationProject(enabled.project, jeanId, recId);
    const single = evaluateCalculatorSingleHit(prepared, jeanId, recId);
    const timeline = evaluateTimeline(prepared).points.find(p => p.id === recId)!;
    expect(single.value).toBeCloseTo(timeline.value!, 8);

    const disabledDamage = structuredClone(damage);
    disabledDamage.facts = [{ subject: { kind: 'actor', id: jeanId }, values: { toggleTest: { value: { kind: 'boolean', value: true }, provenance: 'explicit', sourceRefs: [] } } }];
    disableCalculatorBuff(
      { ...noblesseEntry, controls: { ...noblesseEntry.controls, toggleFact: 'toggleTest', toggleSubject: { kind: 'actor', id: jeanId } } },
      disabledDamage,
      {},
      jeanId,
      choices,
      new Map([[noblesseEntry.id, false]]),
      new Set([noblesseEntry.id]),
      [],
    );
    expect(disabledDamage.facts?.[0]?.values.toggleTest?.value).toEqual({ kind: 'boolean', value: false });

    const dirtyProj = structuredClone(prepared);
    const dirtyRec = dirtyProj.timeline.find(r => r.id === recId)!;
    dirtyRec.damage!.facts = [{ subject: { kind: 'actor', id: jeanId }, values: { obsoleteGhostKey: { value: { kind: 'boolean', value: true }, provenance: 'explicit', sourceRefs: [] } } }];
    expect(pruneObsoleteProjectFacts(dirtyProj, new Set(['obsoleteGhostKey']))).toEqual(['obsoleteGhostKey']);
    expect(dirtyRec.damage!.facts).toBeUndefined();

    const stale = { ...noblesseEntry, trigger: { timing: { durationMs: 12000, maxLayers: 1, source: 'missing-id', remainingMs: 5000 } } };
    expect(() => applyCalculatorBuffs(project, damage, [stale], new Map([[stale.id, true]]), 0, recId, new Map([[stale.id, [5000]]])))
      .toThrowError(CalculatorBuffApplyError);
  });

  it('evaluates multi-tier interval buff enum controls via unified inactive fallback without unknown assumptions', async () => {
    const [beidouC6, kaeya] = await Promise.all([
      loadTestBuild('beidou', 'favoniusgreatsword', { constellation: 6 }),
      loadTestBuild('kaeya', 'favoniussword'),
    ]);
    const baseProj = createTimelineProject('beidou-c6-shred-base');
    baseProj.enemy = structuredClone(enemy);
    addTimelineActor(baseProj, beidouC6, 'beidou');
    addTimelineActor(baseProj, kaeya, 'kaeya');
    const electroHit = addTimelineHit(baseProj, 'beidou', 'beidou.skill.param3', 1000, { crit: 'noncritical', reaction: 'none' });
    const cryoHit = addTimelineHit(baseProj, 'kaeya', 'kaeya.skill.param1', 1000, { crit: 'noncritical', reaction: 'none' });
    const baseEval = evaluateTimeline(baseProj);
    expect(baseEval.status).toBe('complete');
    const baseElectro = baseEval.points.find(p => p.id === electroHit)!.value!;
    const baseCryo = baseEval.points.find(p => p.id === cryoHit)!.value!;

    const buffProj = structuredClone(baseProj);
    buffProj.buffs = [{
      id: 'beidou-q-shred',
      actorId: 'beidou',
      buff: ref('beidou.stormbreaker-shred'),
      startMs: 0,
      endMs: 15000,
    }];
    const buffEval = evaluateTimeline(buffProj);
    expect(buffEval.status).toBe('complete');
    const electroPoint = buffEval.points.find(p => p.id === electroHit)!;
    const cryoPoint = buffEval.points.find(p => p.id === cryoHit)!;
    // Electro resistance drops 0.1 -> -0.05 (1.025 / 0.9); Cryo shred stays off with radiance unset.
    expect(electroPoint.value! / baseElectro).toBeCloseTo(1.025 / 0.9, 7);
    expect(cryoPoint.value!).toBeCloseTo(baseCryo, 7);
    // Neither hit incurs a spurious unknown/buff-fallback assumption for the unset enum control `radiance`.
    for (const point of [electroPoint, cryoPoint]) {
      expect(point.real?.assumptions?.filter(a => a.category === 'buff-fallback' || a.key === 'radiance') ?? []).toEqual([]);
      expect(point.real?.structured?.trace.filter(node => node.nodeId === 'radiance' && node.state === 'unknown') ?? []).toEqual([]);
    }
  });
});
