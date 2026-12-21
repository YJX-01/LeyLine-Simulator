import { assembleHit } from './character-hits.ts';
import { expression, all, grantBuffs, type FactDeclarations } from '@leyline/schema/buffs';
import type { ArtifactSetDefinition, EffectDefinition, WeaponDefinition } from '@leyline/schema';

export type WeaponMetadata = WeaponDefinition['metadata'];
export type ArtifactSetMetadata = ArtifactSetDefinition['metadata'];
export type EquipmentMetadata = WeaponMetadata | ArtifactSetMetadata;

export function assembleEquipment(metadata: EquipmentMetadata) {
  const { buffs, facts = {}, formulas = [], namespace = 'builtin', id } = metadata;
  const typedFacts = facts as FactDeclarations;
  const weapon = metadata.kind === 'weapon-definition';
  const sources = ['content.' + (weapon ? 'weapon.' : 'set.') + id];
  const effects: EffectDefinition[] = [];
  const ruleIds = grantBuffs({ buffs }, effects, sources, typedFacts);
  const families = new Set<string>(['ordinary']);

  function hitEntries(owner: { hits?: WeaponMetadata['hits'] }) {
    if (!owner.hits) return {};
    return {
      hits: owner.hits.map(({ family, when = [], ...hit }) => {
        families.add(family);
        const condition = all(when.map(entry => expression(typeof entry === 'string' ? { fact: entry } : entry, typedFacts)));
        return assembleHit({ ...hit, origin: 'triggered', sources }, undefined, [{ family, condition }], typedFacts);
      }),
    };
  }

  const bundle = {
    sources: sources.map(sourceId => ({ id: sourceId, kind: 'definition' as const })),
    tables: [],
    attributes: [],
    stateMachines: [],
    aggregates: [],
    damageFamilies: [...families],
    formulas: formulas.map(({ id: formulaId, template }) => ({
      identity: { namespace, id: formulaId },
      sources,
      template,
    })),
    effects,
  };
  Object.defineProperty(bundle, '__leylineNormalized', { value: true });

  if (metadata.kind === 'weapon-definition') {
    const {
      buffs: _buffs,
      facts: _facts,
      formulas: _formulas,
      calculator: _calculator,
      ...fields
    } = metadata;
    return { ...fields, namespace, ...hitEntries(metadata), metadata: { ...metadata, namespace }, sources, calculation: { ruleIds, bundle } };
  }

  const {
    buffs: _buffs,
    facts: _facts,
    formulas: _formulas,
    calculator: _calculator,
    effects: pieces,
    ...fields
  } = metadata;
  return {
    ...fields,
    namespace,
    effects: pieces.map(piece => ({
      pieces: piece.pieces,
      ruleIds: grantBuffs(piece, effects, sources, typedFacts, { set: { id, pieces: piece.pieces } }),
      ...hitEntries(piece),
    })),
    metadata: { ...metadata, namespace },
    sources,
    calculation: { ruleIds, bundle },
  };
}
