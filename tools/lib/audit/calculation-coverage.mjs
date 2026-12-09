import { authoredHitEntries } from '../../../src/schema/src/calculation/hit-bindings.ts';
import { APP_VERSION } from '../../../src/schema/src/common/version.ts';
import { combatRuleAudit, damagePathAudit } from './damage-path-audit.mjs';
import { readContentSource } from '../catalog/content-source.mjs';

const depotArchive = readContentSource(new URL('../../data/sources/anime-game-data/base-and-manekin.json', import.meta.url));
const { equipmentLifecycleGaps, characterLifecycleGaps } = readContentSource(new URL('../../data/sources/catalog/combat-lifecycle.json', import.meta.url));
const unranked = new Set(Object.entries(depotArchive.bindings).filter(([, binding]) => {
  const slots = depotArchive.skillDepots[binding.skillDepotId]?.talents;
  return slots?.length === 6 && slots.every(talentId => talentId === 0);
}).map(([id]) => id));

const structured = entity => entity.schemaVersion === APP_VERSION && entity.calculation?.bundle !== undefined;

export function calculationCoverage(manifest, characters, weapons, sets, options = {}) {
  for (const [group, entities] of [['characters', characters], ['weapons', weapons], ['sets', sets]]) {
    if (JSON.stringify(entities.map(entity => entity.id)) !== JSON.stringify(manifest[group])) throw new Error(group + ': coverage entities must match the complete ordered manifest.');
  }
  const paths = damagePathAudit(manifest, characters);
  const rules = combatRuleAudit(manifest, characters, weapons, sets);
  const entries = [];
  const validations = new Map();
  for (const [kind, entities] of [['character', characters], ['weapon', weapons], ['set', sets]]) for (const entity of entities) {
    if (structured(entity)) validations.set(entity, typeof options.validate === 'function' ? options.validate(kind, entity)
      : { ok: false, diagnostics: [{ code: 'missing-dependency', message: '缺少当前结构化定义的编译校验。', jsonPointer: '' }] });
  }
  const add = (kind, entity, pointer, selector, declarations, complete = false, scopes = [], reason) => {
    const entry = { kind, entityId: entity.id, pointer, selector, declarations, resolution: complete ? 'complete' : 'unavailable',
      reason: reason ?? (complete ? '此条目的全部范围已通过编译与结构校验。' : '此条目的全部范围尚未闭合；具体结构与审计结果单独列出。'), scopes };
    if (pointer === '' && validations.has(entity)) entry.diagnostics = validations.get(entity).diagnostics;
    entries.push(entry); return entry;
  };
  const validationGaps = entity => {
    const validation = validations.get(entity);
    if (validation?.ok) return [];
    return [...new Set(validation?.diagnostics?.map(item => item.message) ?? ['缺少当前定义的编译校验。'])];
  };
  for (const character of characters) {
    const gaps = validationGaps(character);
    const valid = gaps.length === 0;
    const maxRank = character.namespace === 'builtin' && unranked.has(character.id) && !character.constellations.length ? 0 : 6;
    const context = { resolution: valid ? 'complete' : 'unavailable', constellations: { min: 0, max: maxRank }, sourceRefs: character.sources, gaps };
    const root = add('character', character, '', {}, { maxConstellation: maxRank }, false, [context], valid ? undefined : gaps.join('；'));
    const branches = [];
    for (const [talentIndex, talent] of character.talents.entries()) {
      const pointer = `/talents/${talentIndex}`;
      const talentEntry = add('talent', character, pointer, { skillId: talent.id }, { noIndependentDamage: talent.noIndependentDamage ?? false },
        false, [], valid ? undefined : gaps.join('；'));
      const hits = [];
      const declarations = authoredHitEntries(character.metadata, talent.id);
      for (const [hitIndex, hit] of talent.hits.entries()) {
        const scopes = Object.entries(hit.damage).map(([family, invocation]) => ({
          family,
          formula: invocation.formula,
          resolution: valid ? 'complete' : 'unavailable',
          constellations: { min: 0, max: maxRank },
          sourceRefs: hit.sources,
          gaps,
        }));
        const complete = valid && scopes.length > 0 && scopes.every(scope => scope.resolution === 'complete');
        hits.push(complete);
        add('hit', character, declarations[hitIndex].field, { skillId: talent.id, ...hit.id ? { hitId: hit.id } : { hitIndex } },
          { ...hit, effectiveElement: hit.element ?? talent.element, effectiveCategory: hit.category ?? talent.category }, complete, scopes,
          complete ? undefined : (gaps.length ? gaps.join('；') : '此命中尚缺已解析的伤害输出。'));
      }
      const complete = valid && (hits.length ? hits.every(Boolean) : talent.noIndependentDamage === true);
      if (complete) { talentEntry.resolution = 'complete'; talentEntry.reason = '此技能的全部命中与绑定已通过编译校验。'; }
      branches.push(complete);
    }
    for (const [index, passive] of character.passives.entries()) {
      branches.push(valid);
      add('passive', character, `/passives/${index}`, { passiveId: passive.id, unlockAscension: passive.unlockAscension },
        { ruleIds: passive.ruleIds }, valid, [], valid ? undefined : gaps.join('；'));
    }
    for (const [index, constellation] of character.constellations.entries()) {
      branches.push(valid);
      add('constellation', character, `/constellations/${index}`, { rank: constellation.rank },
        { talentBonuses: constellation.talentBonuses, ruleIds: constellation.ruleIds }, valid, [], valid ? undefined : gaps.join('；'));
    }
    if (valid && branches.every(Boolean)) { root.resolution = 'complete'; root.reason = '角色全部输出、被动与命座分支均已通过编译与结构校验。'; }
  }
  for (const weapon of weapons) {
    const gaps = validationGaps(weapon);
    const complete = gaps.length === 0;
    const scope = { resolution: complete ? 'complete' : 'unavailable', constellations: null, sourceRefs: weapon.sources, gaps };
    add('weapon', weapon, '', { refinements: Array.from({ length: weapon.maxRefinement }, (_, i) => i + 1) },
      { ruleIds: weapon.calculation.ruleIds }, complete, [scope], complete ? undefined : gaps.join('；'));
  }
  for (const set of sets) {
    const gaps = validationGaps(set);
    const valid = gaps.length === 0;
    const root = add('set', set, '', {}, { sources: set.sources }, false, [], valid ? undefined : gaps.join('；'));
    const complete = [];
    for (const [index, effect] of set.effects.entries()) {
      const scope = { resolution: valid ? 'complete' : 'unavailable', constellations: null, sourceRefs: set.sources, gaps };
      complete.push(valid);
      add('set-effect', set, `/effects/${index}`, { pieces: effect.pieces },
        { ruleIds: effect.ruleIds }, valid, [scope], valid ? undefined : gaps.join('；'));
    }
    if (complete.length && complete.every(Boolean)) { root.resolution = 'complete'; root.reason = '套装全部件数分支均已通过编译与结构校验。'; }
  }
  const actionGaps = (manifest.actions ?? []).flatMap(id => {
    const actions = readContentSource(new URL('../../../src/game-data/data/actions/' + id + '.json', import.meta.url));
    const fields = id === 'vesna' ? readContentSource(new URL('../../data/sources/calculation-hits/vesna-actions.json', import.meta.url)).fieldGaps : {};
    return actions.gaps.map((gap, index) => ({ kind: 'character', entity: actions.character.id, field: '/gaps/' + index,
      document: 'actions/' + id, area: gap.area, missing: [gap.id], reason: '正式动作库登记的未决条件。', ...fields?.[gap.id] }));
  });
  const lifecycleGaps = [...equipmentLifecycleGaps.filter(gap => manifest[gap.kind === 'weapon' ? 'weapons' : 'sets'].includes(gap.entity)),
    ...characterLifecycleGaps.filter(gap => manifest.characters.includes(gap.entity)), ...actionGaps];
  for (const gap of lifecycleGaps) {
    if (gap.area === 'observation') continue;
    for (const entry of entries.filter(row => row.entityId === gap.entity && (row.kind === gap.kind && (gap.pieces === undefined || row.selector.pieces === gap.pieces)
      || gap.kind === 'set-effect' && row.kind === 'set'))) {
      entry.resolution = 'unavailable';
      entry.reason = '明确单击条件下的数值与全套战斗行为分别核验。该实体仍有未决的触发、时序或状态条件。';
      (entry.lifecycleGaps ??= []).push(gap);
    }
  }
  return { schemaVersion: APP_VERSION, dataVersion: manifest.dataVersion, material: 'canonical',
    meaning: 'Empirical coverage derived from compilation, structural bindings, evaluation audits, and explicit lifecycle gaps.',
    summary: { characters: characters.length, weapons: weapons.length, sets: sets.length, entries: entries.length,
      complete: entries.filter(entry => entry.resolution === 'complete').length, unavailable: entries.filter(entry => entry.resolution === 'unavailable').length,
      boundOutputs: paths.summary.outputs,
      supportedOutputs: entries.filter(entry => entry.kind === 'hit').reduce((sum, entry) => sum + entry.scopes.filter(scope => scope.resolution === 'complete').length, 0),
      invalidDefinitions: [...validations.values()].filter(result => !result.ok).length },
    entries, lifecycleGaps, bindings: paths, rules,
  };
}
