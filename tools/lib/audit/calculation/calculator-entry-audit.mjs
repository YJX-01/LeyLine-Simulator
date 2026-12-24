import { authoredHitEntries } from '../../catalog/domain-modules.mjs';
import { withModuleLoader } from '../../shared/module-loader.mjs';
import { auditBuild } from '../shared/audit-harness.mjs';

const AUDIT_MODULE_PATHS = [
  '/src/web/src/domain/calculator/hits/index.ts',
  '/src/web/src/domain/calculator/buffs/index.ts',
  '/src/web/src/domain/workbench/project-mutations.ts',
  '/src/engine/src/index.ts',
  '/src/schema/src/index.ts',
];

const NOVICE_IDS = ['dullblade', 'wastergreatsword', 'huntersbow', 'apprenticesnotes', 'beginnersprotector'];
const CARRIER_IDS = ['kaeya', 'razor', 'amber', 'lisa', 'xiangling'];

function inspectCharacterEntries(entities, weapons, readings, api, out) {
  const { calculatorHitChoices, calculatorHitFactFields, findBuildHit } = api;
  for (const character of entities.characters) {
    const minimum = auditBuild(character, weapons.get(character.identity.weaponType));
    const maximum = { ...minimum, level: 90, ascension: 6, constellation: 6 };
    const available = new Map(calculatorHitChoices(character, maximum).map(choice => [choice.ref.hitId, choice]));
    const initial = new Map(calculatorHitChoices(character, minimum).map(choice => [choice.ref.hitId, choice]));
    for (const talent of character.talents) {
      for (const { hit, field, unlock } of authoredHitEntries(character.metadata, talent.id)) {
        const maxChoice = available.get(hit.id);
        const minChoice = initial.get(hit.id);
        const replacedAtMax = maxChoice?.available === false && maxChoice.requirement === '已由高阶效果替代';
        const activeBuild = replacedAtMax ? minimum : maximum;
        const choice = replacedAtMax ? minChoice : maxChoice;
        const found = choice && findBuildHit(activeBuild, choice.ref);
        const reading = readings.get(character.id + '/' + hit.id);
        const fields = calculatorHitFactFields(found, 'owner');
        const inputs = [
          ...new Map(
            fields.map(({ key, type, subject, label }) => [
              key + '/' + JSON.stringify(subject),
              { key, type, subject, label },
            ]),
          ).values(),
        ];
        const row = {
          entity: character.id,
          field,
          hit: hit.id,
          name: hit.name,
          category: found?.hit.category,
          element: found?.hit.element,
          selected: choice?.available === true && found?.hit.id === hit.id,
          unlock,
          inputs,
          comparison: reading && { value: reading.value, expected: reading.expected, issue: reading.issue },
          neutralComparison: reading?.baseComparison,
          source: hit.sources ?? character.sources,
          execution: reading?.status,
        };
        if (!row.selected) {
          row.issue = '正式命中未能从计算器菜单选中';
        } else if (unlock?.rank && minChoice?.available !== false) {
          row.issue = '解锁前仍能选择此命中';
        }
        out.hits.push(row);
        if (row.issue) out.failures.push(row);
      }
    }
    // Talent prose and unbound table rows remain in the inventory even when no control exists.
    for (const [index, talent] of character.metadata.talents.entries()) {
      out.clauses.push({
        entity: character.id,
        field: '/talents/' + index + '/description',
        text: talent.description,
        hitIds: talent.hits.map(hit => hit.id),
        buffIds: (talent.buffs ?? []).map(buff => buff.id),
      });
    }
  }
}

function inspectEquipmentHits(entities, weapons, equipmentChecks, api, out) {
  const { calculatorHitChoices, calculatorHitFactFields, findBuildHit } = api;
  const carriers = new Map(
    entities.characters
      .filter(character => CARRIER_IDS.includes(character.id))
      .map(character => [character.identity.weaponType, character]),
  );

  function probeEquipment(entity, part, field, build, below) {
    const choices = calculatorHitChoices(build.character, build);
    const locked = below && calculatorHitChoices(below.character, below);
    for (const [index, hit] of (part.hits ?? []).entries()) {
      const choice = choices.find(row => row.ref.definition.id === entity.id && row.ref.hitId === hit.id);
      const found = choice && findBuildHit(build, choice.ref);
      const pointer = field + '/' + index;
      const checks = equipmentChecks.filter(
        check => check.entity === entity.id && (check.field === '/hits/' + hit.id || check.settings?.hit === hit.id),
      );
      const sample = checks.find(
        check => check.value > 0
          && !check.issue
          && Number.isFinite(check.expected)
          && Math.abs(check.value - check.expected) <= Math.max(1e-8, Math.abs(check.expected) * 1e-9),
      );
      const comparison = sample
        ? {
          value: sample.value,
          expected: sample.expected,
          rank: sample.rank ?? sample.settings?.refinement,
          field: sample.field,
        }
        : undefined;
      const row = {
        entity: entity.id,
        field: pointer,
        hit: hit.id,
        comparison,
        selected: !!found && !!choice.available,
        inputs: calculatorHitFactFields(found, 'owner'),
        source: entity.sources,
      };
      const unlockedBeforeGrant = locked?.some(
        entry => entry.ref.definition.id === entity.id && entry.ref.hitId === hit.id,
      );
      if (!row.selected || unlockedBeforeGrant) {
        row.issue = '装备命中的配装授予或选择失败';
      }
      out.equipmentHits.push(row);
      if (row.issue) out.failures.push(row);
    }
  }

  for (const weapon of entities.weapons) {
    if (!weapon.hits?.length) continue;
    const build = auditBuild(carriers.get(weapon.weaponType), weapon);
    probeEquipment(weapon, weapon, '/hits', build, { ...build, weapon: undefined });
  }
  const carrier = carriers.values().next().value;
  for (const set of entities.sets) {
    for (const [index, part] of set.effects.entries()) {
      if (!part.hits?.length) continue;
      const slots = set.slots.slice(0, part.pieces).map(slot => ({ slot, setId: set.id }));
      const build = {
        ...auditBuild(carrier, weapons.get(carrier.identity.weaponType), [set]),
        theoreticalSetSlots: slots,
      };
      probeEquipment(set, part, '/effects/' + index + '/hits', build, {
        ...build,
        theoreticalSetSlots: slots.slice(1),
      });
    }
  }
}

function findSupplier(entity, metadata, buff, modifier, characters) {
  const allowed = metadata.kind === 'character-definition' ? [entity] : characters;
  const ownerElements = modifier.ownerElements ?? buff.activation?.elements;
  return allowed.find(candidate => {
    const hasCoreSkills = metadata.kind === 'character-definition'
      || (candidate.talents.some(talent => talent.category === 'skill')
        && candidate.talents.some(talent => talent.category === 'burst'));
    const weaponMatches = metadata.kind !== 'weapon-definition' || entity.weaponType === candidate.identity.weaponType;
    const typeAllowed = !buff.activation?.weaponTypes
      || buff.activation.weaponTypes.includes(candidate.identity.weaponType);
    const idAllowed = !buff.activation?.characterGameIds
      || buff.activation.characterGameIds.includes(candidate.identity.gameId);
    const elementAllowed = !ownerElements || ownerElements.includes(candidate.identity.element);
    return hasCoreSkills && weaponMatches && typeAllowed && idAllowed && elementAllowed;
  });
}

function findRecipient(supplier, buff, modifier, role, characters) {
  if (role !== 'team') return supplier;
  return [supplier, ...characters].find(candidate => {
    const notExcluded = !buff.excludeOwner || candidate.id !== supplier.id;
    const moonsignOk = !modifier.recipientMoonsign
      || candidate.passives.some(passive => passive.moonsignLevel === 1);
    const hexereiOk = !modifier.recipientHexerei || candidate.identity.hexerei === true;
    const elementOk = !modifier.recipientElements
      || modifier.recipientElements.includes(candidate.identity.element);
    const weaponOk = !modifier.recipientWeaponTypes
      || modifier.recipientWeaponTypes.includes(candidate.identity.weaponType);
    return notExcluded && moonsignOk && hexereiOk && elementOk && weaponOk;
  });
}

function inspectEntityBuffs(entity, entities, weapons, api, out) {
  const {
    calculatorBuffChoices,
    createEmptyProject,
    addActorFromBuild,
    isCalculatorDamageModifier,
  } = api;
  const metadata = entity.metadata;
  const menus = new Map();

  function inspect(owner, field) {
    for (const [index, buff] of (owner.buffs ?? []).entries()) {
      const pointer = field + '/buffs/' + index;
      if (!buff.modifiers.length) {
        out.buffs.push({
          entity: entity.id,
          field: pointer,
          id: buff.id,
          operation: buff.onDamage ? '命中资源变化' : '定期资源变化',
        });
        continue;
      }
      for (const [i, modifier] of buff.modifiers.entries()) {
        const card = metadata.calculator?.buffs?.[buff.id];
        if (!isCalculatorDamageModifier(modifier.target, card)) continue;
        const role = modifier.recipient ?? buff.recipient ?? 'owner';
        const supplier = findSupplier(entity, metadata, buff, modifier, entities.characters);
        if (!supplier) {
          const row = {
            entity: entity.id,
            field: pointer,
            id: buff.id,
            issue: '未找到满足授予门槛的正式配装',
          };
          out.buffs.push(row);
          out.failures.push(row);
          continue;
        }
        const recipient = findRecipient(supplier, buff, modifier, role, entities.characters);
        const pieces = owner.pieces ?? 0;
        const key = JSON.stringify([supplier.id, recipient?.id, pieces]);
        if (recipient && !menus.has(key)) {
          const isSet = entity.kind === 'artifact-set-definition';
          const weapon = entity.kind === 'weapon-definition'
            ? entity
            : weapons.get(supplier.identity.weaponType);
          const build = {
            ...auditBuild(supplier, weapon, isSet ? [entity] : []),
            level: 90,
            ascension: 6,
            constellation: 6,
            refinement: weapon.maxRefinement,
            ...(isSet
              ? { theoreticalSetSlots: entity.slots.slice(0, pieces).map(slot => ({ slot, setId: entity.id })) }
              : {}),
          };
          const project = createEmptyProject();
          const sourceId = addActorFromBuild(project, build);
          const actorId = recipient.id === supplier.id
            ? sourceId
            : addActorFromBuild(project, auditBuild(recipient, weapons.get(recipient.identity.weaponType)));
          const damage = {
            hit: { definition: { group: 'characters', namespace: 'builtin', id: '' }, hitId: '' },
            crit: 'noncritical',
            reaction: 'none',
          };
          const options = calculatorBuffChoices(project, actorId, damage, 0);
          menus.set(
            key,
            new Map(options.filter(option => option.ownerId === sourceId).map(option => [option.effect.id, option])),
          );
        }
        const option = menus.get(key)?.get(buff.id);
        const expectedId = i ? buff.id + '.' + i : buff.id;
        const row = {
          entity: entity.id,
          field: pointer + '/modifiers/' + i,
          id: buff.id,
          supplier: supplier.id,
          recipient: recipient?.id,
          role,
          target: modifier.target,
          appliesTo: { ...buff.appliesTo, ...modifier.appliesTo },
          listed: !!option?.modifiers.some(item => item.id === expectedId),
          inputs: (option?.fields ?? []).map(f => ({
            key: f.key,
            type: f.type,
            subject: f.subject,
            label: f.label,
          })),
          trigger: option?.triggerSkill ?? (option?.confirmTrigger ? '已确认触发' : undefined),
          layers: option?.stacks,
          duration: option?.timing?.durationMs,
          source: entity.sources,
        };
        if (!row.listed) row.issue = '授予条款缺少计算器增益候选或合法受益对象';
        out.buffs.push(row);
        if (row.issue) out.failures.push(row);
      }
    }
  }

  inspect(metadata, '');
  for (const group of ['talents', 'passives', 'constellations', 'effects']) {
    for (const [index, owner] of (metadata[group] ?? []).entries()) {
      inspect(owner, '/' + group + '/' + index);
    }
  }
}

/** Exercise the shipped selection and condition paths against the source inventory. */
export async function auditCalculatorEntries(entities, results, { loader } = {}) {
  const [
    { calculatorHitChoices },
    { calculatorBuffChoices },
    { createEmptyProject, addActorFromBuild },
    { calculatorHitFactFields },
    { findBuildHit, isCalculatorDamageModifier },
  ] = await (loader
    ? loader.loadMany(AUDIT_MODULE_PATHS)
    : withModuleLoader(activeLoader => activeLoader.loadMany(AUDIT_MODULE_PATHS)));

  const api = {
    calculatorHitChoices,
    calculatorHitFactFields,
    calculatorBuffChoices,
    createEmptyProject,
    addActorFromBuild,
    findBuildHit,
    isCalculatorDamageModifier,
  };
  const out = { hits: [], equipmentHits: [], buffs: [], clauses: [], failures: [] };
  const readings = new Map(results.evaluatedHits.map(row => [row.entity + '/' + row.hit, row]));
  const equipmentChecks = results.equipment?.rows ?? [];
  const weapons = new Map(
    entities.weapons
      .filter(weapon => NOVICE_IDS.includes(weapon.id))
      .map(weapon => [weapon.weaponType, weapon]),
  );

  inspectCharacterEntries(entities, weapons, readings, api, out);
  inspectEquipmentHits(entities, weapons, equipmentChecks, api, out);
  for (const entity of [...entities.characters, ...entities.weapons, ...entities.sets]) {
    inspectEntityBuffs(entity, entities, weapons, api, out);
  }

  return {
    hits: out.hits,
    equipmentHits: out.equipmentHits,
    buffs: out.buffs,
    talentDescriptions: out.clauses,
    failures: out.failures,
    summary: {
      calculatorCharacterHits: out.hits.length,
      calculatorSelectableHits: out.hits.filter(row => row.selected).length,
      calculatorEquipmentHits: out.equipmentHits.length,
      calculatorSelectableEquipmentHits: out.equipmentHits.filter(row => row.selected).length,
      calculatorEquipmentHitComparisons: out.equipmentHits.filter(row => row.selected && row.comparison).length,
      calculatorBuffModifiers: out.buffs.filter(row => row.target).length,
      calculatorListedBuffModifiers: out.buffs.filter(row => row.listed).length,
      calculatorEntryFailures: out.failures.length,
    },
  };
}
