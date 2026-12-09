import publicData from '../data/calculation/resonances.json' with { type: 'json' };
import { authoredHitEntries } from '@leyline/schema/hit-bindings';
import { all, expression, grantBuffs, type BuffExpression, type FactDeclarations } from '@leyline/schema/buffs';
import { APP_VERSION } from '@leyline/schema/version';
import { assembleHit } from './character-hits.ts';
import type { CalculationBinding, CharacterMetadata, DefinitionRef, EffectDefinition } from '@leyline/schema';

const ref = (id: string, namespace = 'builtin'): DefinitionRef => ({ namespace, id });
const mapValues = <T, U>(object: Record<string, T>, convert: (value: T) => U): Record<string, U> => (
  Object.fromEntries(Object.entries(object).map(([key, value]) => [key, convert(value)]))
);
const attributeKeys = [
  'hp', 'hpPercent', 'attack', 'attackPercent', 'defense', 'defensePercent',
  'critRate', 'critDamage', 'energyRecharge', 'elementalMastery',
  'physicalBonus', 'anemoBonus', 'geoBonus', 'electroBonus', 'hydroBonus', 'pyroBonus', 'cryoBonus', 'dendroBonus',
  'healingBonus',
] as const;

/** Load one authored definition. Shared curves and content version are supplied by the caller. */
export function assembleCharacter(
  metadata: CharacterMetadata,
  curves: Record<string, unknown>,
  dataVersion: string,
) {
  const { namespace, id, identity, attributes, progression, talents, passives, constellations, facts = {}, formulas = [] } = metadata;
  if (metadata.schemaVersion !== APP_VERSION || metadata.kind !== 'character-definition') {
    throw new Error('Unsupported character metadata: ' + id);
  }
  for (const key of Object.keys(metadata.curves ?? {})) {
    if (Object.hasOwn(curves, key)) throw new Error('自定义曲线与公共曲线 ID 冲突：' + key);
  }
  const growthCurves: Record<string, unknown> = { ...curves, ...metadata.curves };
  const sources = ['character.' + namespace + '.' + id];
  const effects: EffectDefinition[] = [];
  const localFormulas = [...formulas];
  const typedFacts = facts as FactDeclarations;
  const grant = (owner: object, unlock?: object, talent?: object): DefinitionRef[] => (
    grantBuffs(owner, effects, sources, typedFacts, unlock, talent, talents)
  );
  const innateRules = grant(metadata);

  const builtTalents = talents.map(({ buffs, ...talent }) => {
    const ruleIds = grant({ buffs }, {}, talent);
    return {
      ...talent,
      sources,
      ruleIds,
      hits: authoredHitEntries(metadata, talent.id).map(({ hit: declaration, unlock }) => {
        const { family = 'ordinary', when = [], skill: owningSkill, origin = owningSkill ? 'triggered' : 'talent', ...hit } = declaration;
        const conditions: CalculationBinding[] = when.map(v => expression(typeof v === 'string' ? { fact: v } : v, typedFacts));
        if (hit.coordinated) conditions.push(expression({ fact: hit.coordinated.readyFact }, typedFacts));
        if (unlock?.rank) {
          const rankExpression: BuffExpression = {
            call: 'rank.at-least-' + unlock.rank,
            inputs: { rank: { state: unlock.state, actor: hit.coordinated ? 'contributor' : 'owner' } },
            output: 'active',
          };
          conditions.unshift(expression(rankExpression, typedFacts));
        }
        if (hit.elementBy === 'absorbedElement') {
          conditions.push(expression({
            call: 'condition.not',
            inputs: {
              term0: {
                call: 'element.unconverted',
                inputs: { mode: { fact: hit.elementBy } },
                output: 'active',
              },
            },
            output: 'active',
          }, typedFacts));
        }
        const predicate = all(conditions);
        const branches = family === 'unresolved' ? [] : [{ family, condition: predicate }];
        return assembleHit(
          {
            ...hit,
            origin,
            category: hit.category ?? talent.category,
            element: hit.element ?? talent.element,
            sources,
          },
          talent.id,
          branches,
          typedFacts,
        );
      }),
    };
  });

  const builtPassives = passives.map(({ buffs, hits: _hits, ...p }) => ({
    ...p,
    ruleIds: grant({ buffs }, p.unlockAscension ? { ascension: p.unlockAscension } : {}),
  }));
  const builtConstellations = constellations.map(({ buffs, hits: _hits, ...c }) => ({
    ...c,
    ruleIds: grant({ buffs }, { constellation: c.rank }),
  }));

  const definition = {
    schemaVersion: APP_VERSION,
    kind: metadata.kind,
    namespace,
    id,
    origin: namespace === 'builtin' ? 'builtin' as const : 'custom' as const,
    dataVersion,
    identity,
    ...(metadata.derivedFrom ? { derivedFrom: metadata.derivedFrom } : {}),
    sources,
    progression: {
      curves: mapValues(progression.curveIds, key => {
        if (!Object.hasOwn(growthCurves, key)) throw new Error(id + ': unknown growth curve ' + key);
        return growthCurves[key];
      }),
      promotion: progression.promotion,
    },
    attributes: {
      ...attributes,
      outputs: Object.fromEntries(attributeKeys.map(key => [key, ref('attribute.' + key)])),
    },
    talents: builtTalents,
    passives: builtPassives,
    constellations: builtConstellations,
    calculation: {
      ruleIds: innateRules,
      gleam: {
        name: publicData.gleam.name,
        ruleIds: publicData.gleam.buffs.flatMap(b => b.modifiers.flatMap((m, i) => (
          m.ownerElements.includes(identity.element) ? [ref(i ? b.id + '.' + i : b.id)] : []
        ))),
      },
      resonances: publicData.resonances.map(({ element, name, buffs, ...rest }) => ({
        element,
        name,
        ruleIds: buffs.flatMap(buff => buff.modifiers.map((_, i) => ref(i ? buff.id + '.' + i : buff.id))),
        ...('particles' in rest && rest.particles ? { particles: rest.particles } : {}),
      })),
      bundle: {
        schemaVersion: APP_VERSION,
        runtimeVersion: APP_VERSION,
        requiredFeatures: [
          'fixed-templates-v1',
          'formula-call-v1',
          'table-lookup-v1',
          'combat-binding-v1',
          ...(effects.length ? ['effect-v1'] : []),
        ],
        sources: [{ kind: 'definition' as const, id: sources[0] }],
        tables: [],
        attributes: [],
        stateMachines: [],
        aggregates: [],
        damageFamilies: [...new Set(['ordinary', ...builtTalents.flatMap(t => t.hits.flatMap(h => Object.keys(h.damage)))])],
        formulas: localFormulas.map(({ id: formulaId, template }) => ({
          schemaVersion: APP_VERSION,
          identity: ref(formulaId),
          sources,
          template,
        })),
        effects,
      },
    },
  };

  if (namespace !== 'builtin') {
    const owned = new Set([...localFormulas.map(entry => entry.id), ...effects.map(entry => entry.identity.id)]);
    const relink = (value: unknown): void => {
      if (!value || typeof value !== 'object') return;
      const record = value as Record<string, unknown>;
      if (record.namespace === 'builtin' && typeof record.id === 'string' && owned.has(record.id)) {
        record.namespace = namespace;
      }
      Object.values(record).forEach(relink);
    };
    relink(definition);
  }
  return { ...definition, metadata };
}
