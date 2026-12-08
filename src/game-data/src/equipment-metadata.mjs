import { APP_VERSION } from '@leyline/schema/version';
import { assembleHit } from './character-hits.mjs';
import { expression, all, grantBuffs } from '@leyline/schema/buffs';

export function assembleEquipment(metadata) {
  const { buffs, facts = {}, formulas = [], effects: pieces, calculator, categoryStacks, sharedEventStacks, backstageGrace, ...fields } = metadata;
  if (fields.schemaVersion !== APP_VERSION) throw new Error('不支持的装备版本。');
  const { namespace, id } = fields;
  const weapon = fields.kind === 'weapon-definition';
  const sources = ['content.' + (weapon ? 'weapon.' : 'set.') + id];
  const effects = [];
  const ruleIds = grantBuffs({ buffs }, effects, sources, facts);
  const families = new Set(['ordinary']);
  function hitEntries(owner) {
    if (!owner.hits) return {};
    return { hits: owner.hits.map(({ family, when = [], ...hit }) => {
      families.add(family);
      const condition = all(when.map(entry => expression(typeof entry === 'string' ? { fact: entry } : entry, facts)));
      return assembleHit({ ...hit, origin: 'triggered', sources }, undefined, [{ family, condition }], facts);
    }) };
  }
  const entries = weapon ? { ...hitEntries(metadata) } : { effects: pieces.map(piece => ({
    pieces: piece.pieces, ruleIds: grantBuffs(piece, effects, sources, facts, { set: { id, pieces: piece.pieces } }), ...hitEntries(piece),
  })) };
  return { ...fields, ...entries, metadata, sources, calculation: { ruleIds, bundle: {
    schemaVersion: APP_VERSION, runtimeVersion: APP_VERSION, requiredFeatures: ['fixed-templates-v1', 'combat-binding-v1', 'formula-call-v1', ...(effects.length ? ['effect-v1'] : [])],
    sources: sources.map(id => ({ id, kind: 'definition' })), tables: [], attributes: [], stateMachines: [], aggregates: [], damageFamilies: [...families],
    formulas: formulas.map(({ id, template }) => ({ schemaVersion: APP_VERSION, identity: { namespace, id }, sources, template })),
    effects,
  } } };
}
