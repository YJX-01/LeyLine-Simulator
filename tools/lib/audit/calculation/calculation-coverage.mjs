import { APP_VERSION, authoredHit, authoredHitEntries } from '../../catalog/domain-modules.mjs';
import { readContentSource } from '../../catalog/content-source.mjs';

const depotArchive = readContentSource(new URL('../../../data/sources/anime-game-data/base-and-manekin.json', import.meta.url));
const { equipmentLifecycleGaps, characterLifecycleGaps } = readContentSource(
  new URL('../../../data/sources/catalog/combat-lifecycle.json', import.meta.url),
);
const unranked = new Set(
  Object.entries(depotArchive.bindings)
    .filter(([, binding]) => {
      const slots = depotArchive.skillDepots[binding.skillDepotId]?.talents;
      return slots?.length === 6 && slots.every(talentId => talentId === 0);
    })
    .map(([id]) => id),
);

const structured = entity => entity.calculation?.bundle !== undefined;

/** Explicit current hit bindings and owned effects; no retired support flags. */
function damagePathAudit(manifest, characters) {
  const entities = characters.map(character => ({
    id: character.id,
    name: character.identity.name,
    talents: character.talents.map(talent => ({
      id: talent.id,
      category: talent.category,
      inputs: talent.inputs ?? [],
      hits: talent.hits.map(hit => ({
        id: hit.id,
        base: authoredHit(character.metadata, talent.id, hit.id).base,
        category: hit.category,
        element: hit.element,
        families: Object.keys(hit.damage),
        captures: hit.base.captures,
      })),
    })),
    passives: character.passives.map(passive => ({ id: passive.id, rules: passive.ruleIds })),
    constellations: character.constellations.map(item => ({ rank: item.rank, rules: item.ruleIds })),
  }));
  const talents = entities.flatMap(entity => entity.talents);
  return {
    formatVersion: 2,
    dataVersion: manifest.dataVersion,
    meaning: 'Current stable bindings, not full content or observed damage.',
    entities,
    summary: {
      entities: entities.length,
      talents: talents.length,
      hits: talents.reduce((sum, talent) => sum + talent.hits.length, 0),
      boundHits: talents.reduce((sum, talent) => sum + talent.hits.filter(hit => hit.families.length).length, 0),
      outputs: talents.reduce(
        (sum, talent) => sum + talent.hits.reduce((total, hit) => total + hit.families.length, 0),
        0,
      ),
    },
  };
}

function combatRuleAudit(manifest, characters, weapons, sets) {
  const tagged = [
    ...characters.map(entity => ({ kind: 'character', entity })),
    ...weapons.map(entity => ({ kind: 'weapon', entity })),
    ...sets.map(entity => ({ kind: 'set', entity })),
  ];
  const entities = tagged.map(({ kind, entity }) => {
    const owners = [
      entity.calculation,
      ...(entity.talents ?? []),
      ...(entity.passives ?? []),
      ...(entity.constellations ?? []),
      ...(entity.effects ?? []),
    ];
    const key = ref => JSON.stringify([ref.namespace, ref.id]);
    const granted = new Set(owners.flatMap(owner => owner.ruleIds.map(key)));
    const rules = entity.calculation.bundle.effects
      .filter(effect => granted.has(key(effect.identity)))
      .map(effect => ({
        identity: effect.identity,
        sources: effect.sources,
        activation: effect.activation,
        target: effect.target,
        trigger: effect.trigger,
        lifetime: effect.lifetime,
      }));
    return { kind, id: entity.id, rules };
  });
  return {
    formatVersion: 2,
    dataVersion: manifest.dataVersion,
    meaning: 'Owned current effects only; bindings do not prove complete support.',
    entities,
    summary: {
      entities: entities.length,
      entitiesWithRules: entities.filter(entity => entity.rules.length).length,
      rules: entities.reduce((sum, entity) => sum + entity.rules.length, 0),
    },
  };
}

function validateEntities(characters, weapons, sets, options) {
  const validations = new Map();
  const missingResult = {
    ok: false,
    diagnostics: [{
      code: 'missing-dependency',
      message: '缺少当前结构化定义的编译校验。',
      jsonPointer: '',
    }],
  };
  for (const [kind, entities] of [['character', characters], ['weapon', weapons], ['set', sets]]) {
    for (const entity of entities) {
      if (!structured(entity)) continue;
      const result = typeof options.validate === 'function' ? options.validate(kind, entity) : missingResult;
      validations.set(entity, result);
    }
  }
  return validations;
}

function collectActionGaps(manifest) {
  return (manifest.actions ?? []).flatMap(id => {
    const actions = readContentSource(new URL('../../../../src/game-data/data/actions/' + id + '.json', import.meta.url));
    const fields = id === 'vesna'
      ? readContentSource(new URL('../../../data/sources/calculation-hits/vesna-actions.json', import.meta.url)).fieldGaps
      : {};
    return (actions.gaps ?? []).map((gap, index) => ({
      kind: 'character',
      entity: actions.character.id,
      field: '/gaps/' + index,
      document: 'actions/' + id,
      area: gap.area,
      missing: [gap.id],
      reason: '正式动作库登记的未决条件。',
      ...fields?.[gap.id],
    }));
  });
}

export function calculationCoverage(manifest, characters, weapons, sets, options = {}) {
  for (const [group, entities] of [['characters', characters], ['weapons', weapons], ['sets', sets]]) {
    if (JSON.stringify(entities.map(entity => entity.id)) !== JSON.stringify(manifest[group])) {
      throw new Error(group + ': coverage entities must match the complete ordered manifest.');
    }
  }
  const paths = damagePathAudit(manifest, characters);
  const rules = combatRuleAudit(manifest, characters, weapons, sets);
  const entries = [];
  const validations = validateEntities(characters, weapons, sets, options);

  const add = (kind, entity, pointer, selector, declarations, complete = false, scopes = [], reason) => {
    const defaultReason = complete
      ? '此条目的全部范围已通过编译与结构校验。'
      : '此条目的全部范围尚未闭合；具体结构与审计结果单独列出。';
    const entry = {
      kind,
      entityId: entity.id,
      pointer,
      selector,
      declarations,
      resolution: complete ? 'complete' : 'unavailable',
      reason: reason ?? defaultReason,
      scopes,
    };
    if (pointer === '' && validations.has(entity)) {
      entry.diagnostics = validations.get(entity).diagnostics;
    }
    entries.push(entry);
    return entry;
  };

  const validationGaps = entity => {
    const validation = validations.get(entity);
    if (validation?.ok) return [];
    return [...new Set(validation?.diagnostics?.map(item => item.message) ?? ['缺少当前定义的编译校验。'])];
  };

  for (const character of characters) {
    const gaps = validationGaps(character);
    const valid = gaps.length === 0;
    const isUnranked = character.namespace === 'builtin'
      && unranked.has(character.id)
      && !character.constellations.length;
    const maxRank = isUnranked ? 0 : 6;
    const context = {
      resolution: valid ? 'complete' : 'unavailable',
      constellations: { min: 0, max: maxRank },
      sourceRefs: character.sources,
      gaps,
    };
    const root = add(
      'character',
      character,
      '',
      {},
      { maxConstellation: maxRank },
      false,
      [context],
      valid ? undefined : gaps.join('；'),
    );
    const branches = [];
    for (const [talentIndex, talent] of character.talents.entries()) {
      const pointer = `/talents/${talentIndex}`;
      const talentEntry = add(
        'talent',
        character,
        pointer,
        { skillId: talent.id },
        { noIndependentDamage: talent.noIndependentDamage ?? false },
        false,
        [],
        valid ? undefined : gaps.join('；'),
      );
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
        const selector = { skillId: talent.id, ...(hit.id ? { hitId: hit.id } : { hitIndex }) };
        const hitDeclarations = {
          ...hit,
          effectiveElement: hit.element ?? talent.element,
          effectiveCategory: hit.category ?? talent.category,
        };
        const hitReason = complete ? undefined : (gaps.length ? gaps.join('；') : '此命中尚缺已解析的伤害输出。');
        add('hit', character, declarations[hitIndex].field, selector, hitDeclarations, complete, scopes, hitReason);
      }
      const complete = valid && (hits.length ? hits.every(Boolean) : talent.noIndependentDamage === true);
      if (complete) {
        talentEntry.resolution = 'complete';
        talentEntry.reason = '此技能的全部命中与绑定已通过编译校验。';
      }
      branches.push(complete);
    }
    for (const [index, passive] of character.passives.entries()) {
      branches.push(valid);
      add(
        'passive',
        character,
        `/passives/${index}`,
        { passiveId: passive.id, unlockAscension: passive.unlockAscension },
        { ruleIds: passive.ruleIds },
        valid,
        [],
        valid ? undefined : gaps.join('；'),
      );
    }
    for (const [index, constellation] of character.constellations.entries()) {
      branches.push(valid);
      add(
        'constellation',
        character,
        `/constellations/${index}`,
        { rank: constellation.rank },
        { talentBonuses: constellation.talentBonuses, ruleIds: constellation.ruleIds },
        valid,
        [],
        valid ? undefined : gaps.join('；'),
      );
    }
    if (valid && branches.every(Boolean)) {
      root.resolution = 'complete';
      root.reason = '角色全部输出、被动与命座分支均已通过编译与结构校验。';
    }
  }

  for (const weapon of weapons) {
    const gaps = validationGaps(weapon);
    const complete = gaps.length === 0;
    const scope = {
      resolution: complete ? 'complete' : 'unavailable',
      constellations: null,
      sourceRefs: weapon.sources,
      gaps,
    };
    add(
      'weapon',
      weapon,
      '',
      { refinements: Array.from({ length: weapon.maxRefinement }, (_, i) => i + 1) },
      { ruleIds: weapon.calculation.ruleIds },
      complete,
      [scope],
      complete ? undefined : gaps.join('；'),
    );
  }

  for (const set of sets) {
    const gaps = validationGaps(set);
    const valid = gaps.length === 0;
    const root = add('set', set, '', {}, { sources: set.sources }, false, [], valid ? undefined : gaps.join('；'));
    const complete = [];
    for (const [index, effect] of set.effects.entries()) {
      const scope = {
        resolution: valid ? 'complete' : 'unavailable',
        constellations: null,
        sourceRefs: set.sources,
        gaps,
      };
      complete.push(valid);
      add(
        'set-effect',
        set,
        `/effects/${index}`,
        { pieces: effect.pieces },
        { ruleIds: effect.ruleIds },
        valid,
        [scope],
        valid ? undefined : gaps.join('；'),
      );
    }
    if (complete.length && complete.every(Boolean)) {
      root.resolution = 'complete';
      root.reason = '套装全部件数分支均已通过编译与结构校验。';
    }
  }

  const actionGaps = collectActionGaps(manifest);
  const lifecycleGaps = [
    ...equipmentLifecycleGaps.filter(gap => manifest[gap.kind === 'weapon' ? 'weapons' : 'sets'].includes(gap.entity)),
    ...characterLifecycleGaps.filter(gap => manifest.characters.includes(gap.entity)),
    ...actionGaps,
  ];
  for (const gap of lifecycleGaps) {
    if (gap.area === 'observation') continue;
    const affected = entries.filter(row => {
      if (row.entityId !== gap.entity) return false;
      const matchesKind = row.kind === gap.kind && (gap.pieces === undefined || row.selector.pieces === gap.pieces);
      return matchesKind || (gap.kind === 'set-effect' && row.kind === 'set');
    });
    for (const entry of affected) {
      entry.resolution = 'unavailable';
      entry.reason = '明确单击条件下的数值与全套战斗行为分别核验。该实体仍有未决的触发、时序或状态条件。';
      (entry.lifecycleGaps ??= []).push(gap);
    }
  }

  const supportedOutputs = entries
    .filter(entry => entry.kind === 'hit')
    .reduce((sum, entry) => sum + entry.scopes.filter(scope => scope.resolution === 'complete').length, 0);

  return {
    schemaVersion: APP_VERSION,
    dataVersion: manifest.dataVersion,
    material: 'canonical',
    meaning: 'Empirical coverage derived from compilation, structural bindings, evaluation audits, and explicit lifecycle gaps.',
    summary: {
      characters: characters.length,
      weapons: weapons.length,
      sets: sets.length,
      entries: entries.length,
      complete: entries.filter(entry => entry.resolution === 'complete').length,
      unavailable: entries.filter(entry => entry.resolution === 'unavailable').length,
      boundOutputs: paths.summary.outputs,
      supportedOutputs,
      invalidDefinitions: [...validations.values()].filter(result => !result.ok).length,
    },
    entries,
    lifecycleGaps,
    bindings: paths,
    rules,
  };
}
