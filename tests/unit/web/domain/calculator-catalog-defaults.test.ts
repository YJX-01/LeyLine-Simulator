import { beforeAll, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { getArtifactMain, getArtifactSet, getBuildSources, getCharacter, getWeapon, loadBattleScenes } from '@leyline/game-data';
import { derivedTeamFactKeys, evaluateTimeline } from '@leyline/engine';
import { authoredHit } from '@leyline/schema/hit-bindings';
import { grantBuffs } from '@leyline/schema/buffs';
import { characterHitRef, createTalentRankReader, findBuildHit, isCalculatorDamageModifier, putHitFact, subjectFacts, talentInputIssues, valueMatchesType, type Build,
  type CalculationBinding, type CharacterDefinition, type DamageRequest, type FactSubject, type HitRef, type Project, type WeaponDefinition } from '@leyline/schema';
import { catalogInventory, readCalculationData } from '../../../../tools/lib/catalog/catalog-data.mjs';
import { readCalculationLibrary } from '../../../helpers/read-calculation-library';
import {
  addCalculatorCapture,
  calculatorBuffChecked,
  calculatorBuffChoices,
  calculatorCritProject,
  calculatorEffectControls,
  calculatorFactPreset,
  calculatorHitChoices,
  calculatorHitFactFields,
  calculatorIntervals,
  calculatorLayerSeconds,
  calculatorSupportText,
  createDamageCalculation,
  enableCalculatorBuff,
  missingCalculatorPresets,
  prepareCalculatorEvaluationProject,
  presetCalculatorHitInputs,
  resolveBuffSelection,
  setCalculatorFact,
  type CalculatorFactField,
} from '../../../../src/web/src/domain/calculator';
import { addActorFromBuild, addSkillHit, defaultEnemy } from '../../../../src/web/src/domain/workbench/project-mutations';
import { createEmptyProject } from '../../../../src/web/src/domain/workbench/project-mutations';

let library: ReturnType<typeof readCalculationLibrary>;
beforeAll(() => { library = readCalculationLibrary(); });

// Inspect the bindings independently of the picker's field collector. A dropped field must fail the audit.
function editableFacts(binding?: CalculationBinding, owner = 'owner'): CalculatorFactField[] {
  if (binding?.kind === 'formula') return Object.values(binding.inputs).flatMap(input => editableFacts(input, owner));
  if (binding?.kind !== 'fact' || binding.at === 'source-event' || binding.scope === 'source-event') return [];
  const subjects: Record<typeof binding.scope, FactSubject> = {
    owner: { kind: 'actor', id: owner }, recipient: { kind: 'actor', id: 'recipient' },
    'event-actor': { kind: 'actor', id: 'recipient' }, contributor: { kind: 'actor', id: 'contributor' },
    query: { kind: 'event' }, team: { kind: 'team' }, target: { kind: 'target', id: 'target' },
  };
  return [{ key: binding.key, type: binding.type, subject: subjects[binding.scope] }];
}

function checkField(field: CalculatorFactField, source: string) {
  const value = calculatorFactPreset(field, 'owner');
  expect(valueMatchesType(value, field.type), source + '/' + field.key).toBe(true);
  if (value.kind === 'quantity') {
    const initial = field.key === 'mavuika.initialKiongoziSpirit' ? 100
      : ['hpRatio', 'targetHpRatio', 'nearbyEnemies', 'targetsHit', 'targetsDamaged', 'reactionCoefficient'].includes(field.key) ? 1 : 0;
    expect(value.value, source + '/' + field.key).toBe(initial);
  }
  if (field.type.kind === 'enum' && field.type.values.includes('none')) expect(value.value, source).toBe('none');
  if (field.type.kind === 'boolean') {
    expect(value.value, source).toBe(field.key === 'onField' && field.subject?.kind === 'actor' && field.subject.id === 'owner');
  }
}

it('provides initial and enabled card values for every modifier in the calculation library and every battle scene', async () => {
  const effects = [...library.effects];
  for (const scene of await loadBattleScenes()) grantBuffs(scene, effects, [scene.id], scene.facts ?? {});
  const character = await getCharacter('kaeya');
  const hit = characterHitRef(character, character.talents[0].hits[0].id);

  for (const effect of effects) {
    const id = effect.identity.id;
    const damage: DamageRequest = { hit, crit: 'critical', reaction: 'none' };
    const controls = calculatorEffectControls(effect, library, 'owner', 'recipient', 'contributor');
    const card = {
      id, ownerId: 'owner', disabled: false, checked: !effect.application || effect.application !== 'explicit',
      explicit: effect.application === 'explicit',
      ...(effect.trigger.kind === 'event' ? { trigger: { confirm: true } } : {}),
      controls,
    };
    expect(calculatorBuffChecked(card, damage), id).toBe(!card.explicit && !card.trigger?.confirm
      && !controls.requirements.length && !(controls.anyRequirements?.length) && !controls.hp && !controls.stacks);
    for (const binding of [effect.predicate, effect.value]) {
      for (const expected of editableFacts(binding)) expect(controls.fields, id).toContainEqual(expected);
    }
    for (const field of controls.fields) checkField(field, id);
    const initial = resolveBuffSelection([card], damage, {}, 'owner', new Map());
    if (card.explicit && !card.trigger?.confirm) {
      expect(initial.get(id), id).toBe(false);
      const reopened = { ...damage, effectApplications: [{ instanceId: id, active: null }] };
      expect(resolveBuffSelection([card], reopened, {}, 'owner', new Map()).get(id), id).toBe(false);
    }
    if (card.trigger?.confirm) expect(initial.has(id), id).toBe(false);
    enableCalculatorBuff(card, damage, {}, 'owner');
    for (const field of controls.fields) {
      if (field.fromTrigger || (field.subject?.kind === 'team' && derivedTeamFactKeys.has(field.key))) continue;
      const saved = subjectFacts(damage.facts, field.subject!)?.[field.key]?.value;
      expect(saved && valueMatchesType(saved, field.type), id + '/' + field.key).toBe(true);
    }
    const derivedTeamFacts: Record<string, { value: import('@leyline/schema').Value; provenance: 'derived'; sourceRefs: [] }> = {};
    for (const req of [...controls.requirements, ...(controls.anyRequirements?.flat(2) ?? [])]) {
      if (req.subject?.kind === 'team' && derivedTeamFactKeys.has(req.key)) {
        derivedTeamFacts[req.key] = { value: req.value, provenance: 'derived', sourceRefs: [] };
      }
    }
    const checkedCard = Object.keys(derivedTeamFacts).length ? { ...card, facts: { team: derivedTeamFacts } } : card;
    expect(calculatorBuffChecked(checkedCard, damage, true), id).toBe(true);
    if (controls.stacks) expect(subjectFacts(damage.facts, controls.stacks.subject ?? { kind: 'actor', id: 'owner' })?.[controls.stacks.key]?.value?.value, id).toBe(controls.stacks.defaultValue ?? controls.stacks.max);
    if (effect.lifetime.kind === 'interval') {
      const seconds = calculatorLayerSeconds({ durationMs: effect.lifetime.durationMs, maxLayers: effect.stacking.maxStacks });
      expect(seconds * 1000, id).toBeCloseTo(effect.lifetime.durationMs);
      expect(seconds, id).toBeGreaterThan(0);
    }
  }
  expect(effects.length).toBeGreaterThan(library.effects.length);
}, 60000);

it('checks every catalog hit and validates talent input defaults against its limits at every constellation', () => {
  const inventory = catalogInventory();
  const modifierIds = new Set(library.effects.map(effect => effect.identity.id));
  for (const group of ['characters', 'weapons', 'sets'] as const) {
    for (const id of inventory[group]) {
      const folder = group === 'sets' ? 'artifact-sets' : group;
      const entity: Build['character'] | NonNullable<Build['weapon']> | Build['sets'][number] = readCalculationData('src/game-data/data/' + folder + '/' + id + '.json');
      const owners = entity.kind === 'character-definition' ? [...entity.metadata.talents, ...entity.metadata.passives, ...entity.metadata.constellations]
        : entity.kind === 'artifact-set-definition' ? entity.metadata.effects : [];
      for (const owner of [entity.metadata, ...owners]) for (const buff of owner.buffs ?? []) {
        for (const index of buff.modifiers.keys()) expect(modifierIds.has(index ? buff.id + '.' + index : buff.id), id + '/' + buff.id).toBe(true);
      }
      const rows = entity.kind === 'character-definition' ? entity.talents.flatMap(talent => talent.hits.map(hit => ({ entity, talent, hit })))
        : (entity.kind === 'weapon-definition' ? entity.hits ?? [] : entity.effects.flatMap(piece => piece.hits ?? [])).map(hit => ({ entity, hit, talent: undefined }));
      for (const row of rows) {
        const hitId = row.hit.id;
        const fields = calculatorHitFactFields(row, 'contributor', 'recipient');
        const bindings = [...Object.values(row.hit.base.bindings), ...Object.values(row.hit.damage)
          .flatMap(branch => [...Object.values(branch.bindings), branch.predicate])];
        for (const binding of bindings) for (const field of editableFacts(binding, 'recipient')) {
          expect(fields, hitId).toContainEqual(expect.objectContaining(field));
        }
        for (const field of fields) checkField(field, hitId);
        if (!row.talent?.inputs?.length) continue;
        const damage: DamageRequest = { hit: characterHitRef(entity, hitId), crit: 'critical', reaction: 'none' };
        const inputs = row.talent.inputs;
        presetCalculatorHitInputs(damage, inputs);
        const facts = subjectFacts(damage.facts, { kind: 'event' });
        const values = Object.fromEntries(inputs.map(input => {
          const value = facts?.[input.id]?.value;
          expect(value?.kind === 'quantity' && value.value, hitId + '/' + input.id).toBe(input.min);
          return [input.id, value?.kind === 'quantity' ? value.value : NaN];
        }));
        for (let rank = 0; rank <= 6; rank++) expect(talentInputIssues(row.talent, values, rank), hitId).toEqual([]);
      }
    }
  }
}, 60000);

it('fills only a requested missing fact, once, and preserves explicit zero and false', async () => {
  const character = await getCharacter('kaeya');
  const damage: DamageRequest = { hit: characterHitRef(character, character.talents[0].hits[0].id), crit: 'critical', reaction: 'none' };
  const subject = { kind: 'actor', id: 'owner' } as const;
  const fields: CalculatorFactField[] = [{ key: 'hpRatio', type: { kind: 'quantity', unit: 'scalar' }, subject },
    { key: 'onField', type: { kind: 'boolean' }, subject }];
  const inputs = fields.map(({ key, type }) => ({ key, type, scope: 'owner', requiredBy: ['hit'], sourceRefs: [] }));
  const resolve = () => missingCalculatorPresets(damage.facts, fields, inputs, 'owner');
  expect(resolve().map(setting => setting.value.value)).toEqual([1, true]);
  expect(missingCalculatorPresets(undefined, fields, inputs.map(input => ({ ...input, scope: 'peer' })), 'owner')).toEqual([]);
  for (const preset of resolve()) setCalculatorFact(damage, preset, 'owner');
  expect(resolve()).toEqual([]);
  setCalculatorFact(damage, { ...fields[0], value: { kind: 'quantity', unit: 'scalar', value: 0 } }, 'owner');
  setCalculatorFact(damage, { ...fields[1], value: { kind: 'boolean', value: false } }, 'owner');
  expect(resolve()).toEqual([]);
});

it('guards calculator copy in the page and its imported Vue components, including conditional dialogs', () => {
  const visited = new Set<string>();
  function check(component: URL) {
    if (visited.has(component.href)) return;
    visited.add(component.href);
    const source = readFileSync(component, 'utf8');
    expect(source.match(/待核实|待核验|待确认|需补充条件/), component.pathname).toBeNull();
    for (const match of source.matchAll(/from ['"](\.[^'"]+\.vue)['"]/g)) check(new URL(match[1], component));
  }
  check(new URL('../../../../src/web/src/pages/calculator/DamageCalculator.vue', import.meta.url));
  expect([...visited].some(url => url.endsWith('/CalculatorBuffPicker.vue'))).toBe(true);
});

it('presents current catalog evidence and older calculator notes without pending-status placeholders', async () => {
  const forbidden = /待核实|待核验|待确认|需补充条件/;
  const inventory = catalogInventory();
  const entities = await Promise.all([
    ...inventory.characters.map((id: string) => getCharacter(id)),
    ...inventory.weapons.map((id: string) => getWeapon(id)),
    ...inventory.sets.map((id: string) => getArtifactSet(id)),
  ]);
  const notes = entities.flatMap(entity => {
    const calculator = entity.metadata.calculator;
    if (!calculator) return [];
    const hitNotes = Object.values(calculator.hits ?? {}).map(entry => entry.note ?? '');
    const buffNotes = Object.values(calculator.buffs ?? {}).map(entry => entry.note ?? '');
    return [...hitNotes, ...buffNotes];
  }).filter(Boolean);
  for (const note of new Set(notes)) expect(calculatorSupportText(note)).not.toMatch(forbidden);
  for (const wording of ['待核实', '待核验', '待确认']) {
    expect(calculatorSupportText('伤害元素' + wording)).toBe('伤害元素尚无验证结论');
  }
  expect(calculatorSupportText('需补充条件')).not.toMatch(forbidden);
}, 20000);

it('excludes non-damage modifiers while keeping damage-relevant modifiers in isCalculatorDamageModifier', () => {
  const excludedTargets = [
    'attribute.equipmentHealing',
    'attribute.equipmentBaseHealingTotal',
    'attribute.equipmentBaseHealingTick',
    'attribute.incomingHealingBonus',
    'attribute.saurianBaseHealing',
    'attribute.talentHealingChance',
    'attribute.bondOfLifeFromHealing',
    'attribute.directEnergyRestored',
    'attribute.directEnergyChange',
    'attribute.particleEnergyRecharge',
    'attribute.shieldStrength',
    'attribute.shieldAbsorption',
    'attribute.shieldAbsorptionCap',
    'attribute.shieldAbsorptionAdded',
    'attribute.effectiveShieldAbsorption',
    'attribute.elementalSkillCooldownReduction',
    'attribute.elementalSkillCooldownReductionMs',
    'attribute.elementalBurstCooldownReductionMs',
    'attribute.currentCastSkillCooldownReduction',
    'attribute.currentCastBurstCooldownReduction',
    'attribute.currentCastSkillCooldownReductionMs',
    'attribute.confirmedSkillCooldownResetMs',
    'attribute.confirmedSkillChargesRestored',
    'attribute.northernSpearArrayBaseCooldownOverrideMs',
    'attribute.passionOverloadCooldownAfterPassivesMs',
    'attribute.forwardGrappleCooldownReduction',
    'attribute.spiritEnvoyFormCooldownReduction',
    'attribute.xenochromaticFontemerAbilityCooldownReduction',
    'attribute.nightsoulTransmissionCooldownReduction',
    'attribute.aimChargeInstant',
    'attribute.aimChargeTimeReductionRatio',
    'attribute.aimChargeTimeReductionMs',
    'attribute.aimChargeTimeReductionPerEnergy',
    'attribute.normalAttackSpeed',
    'attribute.chargedAttackSpeed',
    'attribute.movementSpeed',
    'attribute.glideSpeed',
    'attribute.staminaRestored',
    'attribute.staminaCostReduction',
    'attribute.staminaCostReduction.charged',
    'attribute.staminaCostReduction.climb',
    'attribute.staminaCostReduction.glide',
    'attribute.staminaCostReduction.swim',
    'attribute.chargedAttackStaminaCost',
    'attribute.sprintStartStaminaCostAdded',
    'attribute.sprintSustainStaminaCostAdded',
    'attribute.actorEndureDelta',
    'attribute.incomingPoiseDamageMultiplier',
    'attribute.attackRangeBonus',
    'attribute.impactRangeBonus',
    'attribute.flameReachBonus',
    'attribute.reaction.electro-charged.rangeBonus',
    'target.attackReduction',
    'attribute.incomingDamageReduction',
    'attribute.fallDamageReduction',
    'attribute.summonInitialHp',
    'attribute.auraDurationReduction.pyro',
    'attribute.foodPhlogistonRestored',
  ];
  for (const target of excludedTargets) {
    expect(isCalculatorDamageModifier(target), target).toBe(false);
  }
  expect(isCalculatorDamageModifier('attribute.attackPercent', { scope: 'exploration' })).toBe(false);
  expect(isCalculatorDamageModifier('attribute.damageBonus', { scope: 'exploration' })).toBe(false);

  const keptTargets = [
    'attribute.energyRecharge',
    'attribute.healingBonus',
    'target.ordinaryDamageReduction',
    'target.defenseReduction',
    'target.resistance.pyro',
    'target.resistance.cryo',
    'target.resistance.physical',
    'attribute.hp',
    'attribute.flatHp',
    'attribute.hpPercent',
    'attribute.whiteHp',
    'attribute.attack',
    'attribute.flatAttack',
    'attribute.attackPercent',
    'attribute.whiteAttack',
    'attribute.defense',
    'attribute.flatDefense',
    'attribute.defensePercent',
    'attribute.whiteDefense',
    'attribute.critRate',
    'attribute.critDamage',
    'attribute.elementalMastery',
    'attribute.damageBonus',
    'attribute.physicalBonus',
    'attribute.pyroBonus',
    'attribute.baseDamageBonus',
    'base-flat',
    'attribute.baseMultiplier',
    'attribute.elevationFactor',
    'attribute.defenseIgnore',
    'attribute.amplifyingReactionBonus',
    'attribute.additiveReactionBonus',
    'attribute.reaction.vaporize.damageBonus',
    'attribute.reaction.swirl.damageBonus',
    'attribute.reaction.lunar.damageBonus',
    'attribute.reaction.lunar.flatBaseBonus',
    'attribute.reaction.lunar.elevation',
    'attribute.reaction.stellar-swirl.baseMultiplier',
    'attribute.reaction.stellar-swirl.baseBonus',
    'attribute.reaction.stellar-swirl.damageBonus',
    'attribute.reaction.stellar-swirl.elevation',
    'attribute.reaction.transformative.critRate',
    'attribute.reaction.transformative.critDamage',
  ];
  for (const target of keptTargets) {
    expect(isCalculatorDamageModifier(target), target).toBe(true);
  }
});

it('applies default-on and default-off buff policies consistently in resolveBuffSelection and prepareCalculatorEvaluationProject', async () => {
  const [artifactMain, sources, gladiators] = await Promise.all([
    getArtifactMain(), getBuildSources(), getArtifactSet('gladiatorsfinale'),
  ]);
  const makeBuild = async (characterId: string, weaponId: string, constellation = 0, sets: Build['sets'] = [], pieces = 0): Promise<Build> => {
    const [character, weapon] = await Promise.all([getCharacter(characterId), getWeapon(weaponId)]);
    return {
      ...sources, dataVersion: character.dataVersion,
      kind: 'calculation-build', character, weapon, artifactMain,
      level: 90, ascension: 6, weaponLevel: weapon.rarity >= 3 ? 90 : 70, weaponAscension: weapon.rarity >= 3 ? 6 : 4, constellation, refinement: 1,
      talents: { normal: 10, skill: 10, burst: 10 }, artifacts: [], sets,
      ...(sets.length && pieces ? { theoreticalSetSlots: sets[0].slots.slice(0, pieces).map(slot => ({ slot, setId: sets[0].id })) } : {}),
    };
  };

  // 1. Permanent unconditional damage buffs (character A4 & 2pc set) -> default ON.
  {
    const build = await makeBuild('xingqiu', 'dullblade', 0, [gladiators], 2);
    const doc = createDamageCalculation(build, { hit: characterHitRef(build.character, 'xingqiu.skill.param1'), crit: 'critical', reaction: 'none' }, defaultEnemy());
    const prepared = prepareCalculatorEvaluationProject(doc.project, doc.actorId, doc.recordId!);
    const choices = calculatorBuffChoices(prepared, doc.actorId, prepared.timeline[0].damage!, 0, doc.recordId);
    expect(choices.find(c => c.effect.id === 'xingqiu.static-hydroBonus')?.checked).toBe(true);
    expect(choices.find(c => c.effect.id === 'gladiatorsfinale.static-attackPercent')?.checked).toBe(true);
  }

  // 2. Hit-premise buff -> default ON when hit satisfies premise, OFF when premise is false.
  {
    const build = await makeBuild('aloy', 'huntersbow', 0);
    const iceDoc = createDamageCalculation(build, { hit: characterHitRef(build.character, 'aloy.normal.ice-1'), crit: 'critical', reaction: 'none' }, defaultEnemy());
    const preparedIce = prepareCalculatorEvaluationProject(iceDoc.project, iceDoc.actorId, iceDoc.recordId!);
    const iceChoices = calculatorBuffChoices(preparedIce, iceDoc.actorId, preparedIce.timeline[0].damage!, 0, iceDoc.recordId);
    expect(iceChoices.find(c => c.effect.id === 'aloy.rushing-ice-bonus')).toMatchObject({ hitSatisfied: true, checked: true });

    const cryoSkillDoc = createDamageCalculation(build, { hit: characterHitRef(build.character, 'aloy.skill.param1'), crit: 'critical', reaction: 'none' }, defaultEnemy());
    const preparedSkill = prepareCalculatorEvaluationProject(cryoSkillDoc.project, cryoSkillDoc.actorId, cryoSkillDoc.recordId!);
    const skillChoices = calculatorBuffChoices(preparedSkill, cryoSkillDoc.actorId, preparedSkill.timeline[0].damage!, 0, cryoSkillDoc.recordId);
    expect(skillChoices.find(c => c.effect.id === 'aloy.rushing-ice-bonus')).toMatchObject({ hitSatisfied: false, checked: false });
  }

  // 3. Guaranteed-on-cast self buff -> ON for matching skill hit; OFF for other-skill hit.
  {
    const keqingBuild = await makeBuild('keqing', 'dullblade', 0);
    const burstDoc = createDamageCalculation(keqingBuild, { hit: characterHitRef(keqingBuild.character, 'keqing.burst.param1'), crit: 'critical', reaction: 'none' }, defaultEnemy());
    const preparedBurst = prepareCalculatorEvaluationProject(burstDoc.project, burstDoc.actorId, burstDoc.recordId!);
    const burstChoices = calculatorBuffChoices(preparedBurst, burstDoc.actorId, preparedBurst.timeline[0].damage!, 0, burstDoc.recordId);
    expect(burstChoices.find(c => c.effect.id === 'keqing.aristocratic-dignity')?.checked).toBe(true);
    expect(preparedBurst.buffs?.some(buff => buff.actorId === burstDoc.actorId && buff.buff.id === 'keqing.aristocratic-dignity' && !buff.disabled)).toBe(true);
    expect(preparedBurst.timeline.some(record => record.kind === 'action' && record.skillId === 'keqing.burst')).toBe(false);

    const normalDoc = createDamageCalculation(keqingBuild, { hit: characterHitRef(keqingBuild.character, 'keqing.normal.param1'), crit: 'critical', reaction: 'none' }, defaultEnemy());
    const preparedNormal = prepareCalculatorEvaluationProject(normalDoc.project, normalDoc.actorId, normalDoc.recordId!);
    const normalChoices = calculatorBuffChoices(preparedNormal, normalDoc.actorId, preparedNormal.timeline[0].damage!, 0, normalDoc.recordId);
    expect(normalChoices.find(c => c.effect.id === 'keqing.aristocratic-dignity')?.checked).toBe(false);
    expect(preparedNormal.buffs?.some(buff => buff.buff.id === 'keqing.aristocratic-dignity')).toBe(false);
    expect(preparedNormal.timeline.some(record => record.kind === 'action' && record.skillId === 'keqing.burst')).toBe(false);

    // Arlecchino C6 triggers on skill (Masque/All Is Ash), so burst & normal evaluations leave it OFF unless cast explicitly.
    const arleBuild = await makeBuild('arlecchino', 'beginnersprotector', 6);
    for (const hitId of ['arlecchino.burst.param1', 'arlecchino.normal.param1'] as const) {
      const arleDoc = createDamageCalculation(arleBuild, { hit: characterHitRef(arleBuild.character, hitId), crit: 'critical', reaction: 'none' }, defaultEnemy());
      const preparedArle = prepareCalculatorEvaluationProject(arleDoc.project, arleDoc.actorId, arleDoc.recordId!);
      const arleChoices = calculatorBuffChoices(preparedArle, arleDoc.actorId, preparedArle.timeline[0].damage!, 0, arleDoc.recordId);
      expect(arleChoices.find(c => c.effect.id === 'arlecchino.c6.burst-crit')?.checked).toBe(false);
      expect(preparedArle.buffs?.some(buff => buff.buff.id === 'arlecchino.c6.burst-crit')).toBe(false);
      expect(preparedArle.timeline.some(record => record.kind === 'action' && record.skillId === 'arlecchino.skill')).toBe(false);
    }
  }

  // 4. Conditional, HP threshold, stack, explicit, and teammate buffs -> default OFF.
  {
    const [kaeyaCool, kaeyaHarbinger, kaeyaBlackcliff, yunjinBuild, bennettBuild] = await Promise.all([
      makeBuild('kaeya', 'coolsteel', 0),
      makeBuild('kaeya', 'harbingerofdawn', 0),
      makeBuild('kaeya', 'blackclifflongsword', 0),
      makeBuild('yunjin', 'beginnersprotector', 2),
      makeBuild('bennett', 'dullblade', 1, [await getArtifactSet('noblesseoblige')], 4),
    ]);

    for (const [build, hitId, effectId] of [
      [kaeyaCool, 'kaeya.normal.param1', 'coolsteel.targetBonus'],
      [kaeyaHarbinger, 'kaeya.normal.param1', 'harbingerofdawn.static-critRate'],
      [kaeyaBlackcliff, 'kaeya.normal.param1', 'blackclifflongsword.defeat'],
      [yunjinBuild, 'yunjin.normal.param1', 'yunjin.flying-cloud-base.base'],
      [yunjinBuild, 'yunjin.normal.param1', 'yunjin.c2-cast'],
    ] as const) {
      const doc = createDamageCalculation(build, { hit: characterHitRef(build.character, hitId), crit: 'critical', reaction: 'none' }, defaultEnemy());
      const initialDamage = doc.project.timeline[0].damage!;
      const initialChoices = calculatorBuffChoices(doc.project, doc.actorId, initialDamage, 0, doc.recordId);
      const initialTarget = initialChoices.find(c => c.effect.id === effectId);
      expect(initialTarget?.checked, effectId).toBe(false);
      const resolved = resolveBuffSelection(initialChoices, initialDamage, calculatorIntervals(doc.project, doc.actorId, 0, doc.recordId), doc.actorId, new Map());
      if (initialTarget?.explicit && !initialTarget.trigger?.skill && !initialTarget.trigger?.confirm) {
        expect(resolved.get(initialTarget.id), effectId).toBe(false);
      }

      const prepared = prepareCalculatorEvaluationProject(doc.project, doc.actorId, doc.recordId!);
      const hitRecord = prepared.timeline.find(record => record.id === doc.recordId)!;
      const choices = calculatorBuffChoices(prepared, doc.actorId, hitRecord.damage!, 0, doc.recordId);
      const targetChoice = choices.find(c => c.effect.id === effectId);
      expect(targetChoice?.checked, effectId).toBe(false);
      if (targetChoice?.explicit && !targetChoice.trigger?.skill && !targetChoice.trigger?.confirm) {
        expect(hitRecord.damage!.effectApplications?.find(entry => entry.instanceId === targetChoice.id)?.active, effectId).toBe(false);
      }
    }

    // Teammate buffs must default OFF when another party member is the active hit owner.
    const teamProject = createEmptyProject();
    teamProject.enemy = defaultEnemy();
    const dealerId = addActorFromBuild(teamProject, kaeyaCool);
    const supporterId = addActorFromBuild(teamProject, bennettBuild);
    const yunjinId = addActorFromBuild(teamProject, yunjinBuild);
    const hitId = addSkillHit(teamProject, dealerId, 'kaeya.normal', 0, 0, { crit: 'critical', reaction: 'none' });
    const preparedTeam = prepareCalculatorEvaluationProject(teamProject, dealerId, hitId);
    const teamChoices = calculatorBuffChoices(preparedTeam, dealerId, preparedTeam.timeline.find(r => r.id === hitId)!.damage!, 0, hitId);
    const teammateBuffs = teamChoices.filter(c => c.ownerId === supporterId || c.ownerId === yunjinId);
    expect(teammateBuffs.length).toBeGreaterThan(0);
    for (const buff of teammateBuffs) {
      expect(buff.ownerId !== dealerId, buff.effect.id).toBe(true);
      expect(buff.checked, buff.effect.id).toBe(false);
    }
  }
});

async function createTestSetup() {
  const [artifactMain, sources] = await Promise.all([getArtifactMain(), getBuildSources()]);
  const noviceByType = new Map<WeaponDefinition['weaponType'], WeaponDefinition>();
  for (const weaponId of ['dullblade', 'wastergreatsword', 'huntersbow', 'apprenticesnotes', 'beginnersprotector']) {
    const weapon = await getWeapon(weaponId);
    noviceByType.set(weapon.weaponType, weapon);
  }
  const makeBuild = (character: CharacterDefinition, constellation: 0 | 6): Build => ({
    ...sources, dataVersion: character.dataVersion,
    kind: 'calculation-build', character, weapon: noviceByType.get(character.identity.weaponType)!, artifactMain,
    level: 90, ascension: 6, weaponLevel: 70, weaponAscension: 4,
    constellation, refinement: 1, talents: { normal: 10, skill: 10, burst: 10 },
    artifacts: [], sets: [],
  });
  return { enemy: defaultEnemy(), makeBuild };
}

function evaluatePreparedHit(project: Project, actorId: string, hitRef: HitRef) {
  const recordId = 'calc-hit-0';
  project.timeline = [{
    id: recordId, actor: actorId, timeMs: 0, order: 0, kind: 'damage',
    definition: `${actorId}-real-damage`,
    damage: { hit: hitRef, crit: 'critical', reaction: 'none' },
  }];
  const prepared = prepareCalculatorEvaluationProject(project, actorId, recordId);
  const outcomes = (['critical', 'expected'] as const).map(critMode => {
    const evaluated = evaluateTimeline(calculatorCritProject(prepared, recordId, critMode));
    const point = evaluated.points.find(p => p.id === recordId);
    return { critMode, evaluated, point };
  });
  return { recordId, prepared, outcomes };
}

it('evaluates every catalog hit with positive damage and team premise detection', async () => {
  const inventory = catalogInventory();
  expect(inventory.characters).toHaveLength(154);

  const { enemy, makeBuild } = await createTestSetup();
  const [ineffaCharacter, kleeCharacter] = await Promise.all([getCharacter('ineffa'), getCharacter('klee')]);
  const ineffaBuild = makeBuild(ineffaCharacter, 0);
  const kleeBuild = makeBuild(kleeCharacter, 0);
  const forbiddenCodes = new Set(['unknown', 'stale-revision', 'invalid-input']);
  const c0RepresentativeIds = new Set([
    'amber', 'kaeya', 'lisa', 'barbara', 'noelle', 'xiangling', 'xingqiu', 'bennett', 'beidou',
    'aether-anemo', 'lumine-anemo', 'nicole', 'vesna',
  ]);
  const failures: string[] = [];
  const evaluatedHitIds = new Set<string>();

  for (const characterId of inventory.characters) {
    const character = await getCharacter(characterId);
    const isSpecialHit = (build: Build, choice: ReturnType<typeof calculatorHitChoices>[number]) => {
      const found = findBuildHit(build, choice.ref);
      const hit = found?.hit;
      const talent = found?.talent;
      const authored = authoredHit(character.metadata, talent?.id, hit?.id);
      const special = Boolean(
        hit?.snapshot || hit?.coordinated || hit?.elementBy || hit?.infusion
        || typeof authored?.family === 'object' || authored?.when?.length
        || talent?.inputs?.length
      );
      const differsByConstellation = Boolean(
        hit?.infusion?.minConstellation
        || authored?.when?.some(term => JSON.stringify(term).includes('constellation'))
        || talent?.inputs?.some(input => JSON.stringify(input).includes('constellation')),
      );
      return { special, differsByConstellation };
    };

    const checkEvaluation = (
      label: string,
      recordId: string,
      outcomes: ReturnType<typeof evaluatePreparedHit>['outcomes'],
      expectZero: boolean,
    ) => {
      for (const { critMode, evaluated, point } of outcomes) {
        const badDiagnostics = evaluated.diagnostics.filter(d =>
          forbiddenCodes.has(d.code)
          && (!d.path.startsWith('timeline.') || d.path === 'timeline.' + recordId || d.path.startsWith('timeline.' + recordId + '.')),
        );
        if (badDiagnostics.length) failures.push(`${label}[${critMode}]: diagnostics=${JSON.stringify(badDiagnostics)}`);
        if (point?.value == null || !Number.isFinite(point.value)) {
          failures.push(`${label}[${critMode}]: value=${String(point?.value)} issues=${JSON.stringify(point?.real?.issues ?? [])}`);
        } else if (expectZero ? point.value !== 0 : !(point.value > 0)) {
          failures.push(`${label}[${critMode}]: expected ${expectZero ? '0' : '> 0'}, got ${point.value}`);
        }
        const badIssues = (point?.real?.issues ?? []).filter(issue => issue.code === 'unknown' || issue.code === 'invalid-input');
        if (badIssues.length) failures.push(`${label}[${critMode}]: issues=${JSON.stringify(badIssues)}`);
      }
    };

    const c6AvailableIds = new Set<string>();
    for (const constellation of [6, 0] as const) {
      const build = makeBuild(character, constellation);
      const availableHits = calculatorHitChoices(character, build).filter(choice => choice.available);
      if (!availableHits.length) {
        failures.push(`${characterId}@C${constellation}: no available selectable hits`);
        continue;
      }
      if (constellation === 6) {
        for (const choice of availableHits) c6AvailableIds.add(choice.ref.hitId);
      }
      const classified = availableHits.map(choice => ({ choice, ...isSpecialHit(build, choice) }));
      const selectedHits = constellation === 6
        ? availableHits
        : (() => {
            const picked = classified
              .filter(row => !c6AvailableIds.has(row.choice.ref.hitId) || (row.special && row.differsByConstellation))
              .map(row => row.choice);
            if (!classified.some(row => row.special) || c0RepresentativeIds.has(characterId)) {
              const rep = classified.find(row => !row.special)?.choice ?? availableHits[0];
              if (!picked.includes(rep)) picked.push(rep);
            }
            return picked;
          })();
      if (!selectedHits.length) continue;

      const baseProject = createEmptyProject();
      baseProject.enemy = enemy;
      const actorId = addActorFromBuild(baseProject, build);
      for (const hitChoice of selectedHits) {
        evaluatedHitIds.add(hitChoice.ref.hitId);
        const { recordId, prepared, outcomes } = evaluatePreparedHit(baseProject, actorId, hitChoice.ref);
        const choices = calculatorBuffChoices(prepared, actorId, prepared.timeline.find(r => r.id === recordId)!.damage!, 0, recordId);
        for (const buff of choices) {
          for (const mod of buff.modifiers) {
            if (!isCalculatorDamageModifier(mod.target)) {
              failures.push(`${characterId}@C${constellation}/${hitChoice.ref.hitId}: non-damage modifier ${buff.effect.id} -> ${mod.target}`);
            }
          }
        }
        checkEvaluation(`${characterId}@C${constellation}/${hitChoice.ref.hitId}`, recordId, outcomes, Boolean(hitChoice.teamRequirement));

        if (hitChoice.teamRequirement) {
          const teamProject = createEmptyProject();
          teamProject.enemy = enemy;
          const teamActorId = addActorFromBuild(teamProject, build);
          addActorFromBuild(teamProject, hitChoice.teamRequirement.includes('月兆') ? ineffaBuild : kleeBuild);
          const teamChoice = calculatorHitChoices(
            character,
            build,
            createTalentRankReader(teamProject.candidate.actors),
            character.metadata.calculator,
            teamProject.candidate.actors,
            teamActorId,
          ).find(choice => choice.ref.hitId === hitChoice.ref.hitId);
          if (teamChoice?.teamRequirement) {
            failures.push(`${characterId}@C${constellation}/${hitChoice.ref.hitId}: unexpected teamRequirement after adding teammate: ${teamChoice.teamRequirement}`);
          }
          const teamResult = evaluatePreparedHit(teamProject, teamActorId, hitChoice.ref);
          checkEvaluation(`${characterId}@C${constellation}/${hitChoice.ref.hitId}+team`, teamResult.recordId, teamResult.outcomes, false);
        }
      }
    }
  }
  expect(failures).toEqual([]);
  expect(evaluatedHitIds.size).toBe(2397);
}, 180000);

it('handles team premises, castWindow actions, preset min fallbacks, base count defaults, and C6 rank replacements cleanly', async () => {
  const { enemy, makeBuild } = await createTestSetup();
  const [ineffaCharacter, bennettCharacter, kleeCharacter] = await Promise.all([getCharacter('ineffa'), getCharacter('bennett'), getCharacter('klee')]);
  const ineffaBuild = makeBuild(ineffaCharacter, 0);
  const bennettBuild = makeBuild(bennettCharacter, 0);
  const kleeBuild = makeBuild(kleeCharacter, 0);

  for (const spec of [
    { id: 'flins', constellation: 0 as const, hitIds: ['flins.burst.param2-extra', 'flins.burst.symphony-extra'], snippet: '月兆·满辉', teammate: ineffaBuild },
    { id: 'chasca', constellation: 6 as const, hitIds: ['chasca.skill.param4', 'chasca.burst.param3', 'chasca.a1.covering-fire-converted', 'chasca.c2.converted-explosion', 'chasca.c4.converted-explosion'], snippet: '火/水/雷/冰', teammate: ineffaBuild },
    { id: 'varka', constellation: 6 as const, hitIds: ['varka.c2.four-winds'], snippet: '火/水/雷/冰', teammate: bennettBuild },
    { id: 'venti', constellation: 6 as const, hitIds: ['venti.c1.windsunder-followup-1'], snippet: '魔导', teammate: kleeBuild },
    { id: 'razor', constellation: 0 as const, hitIds: ['razor.hexerei.sigil-overflow'], snippet: '魔导', teammate: kleeBuild },
  ]) {
    const character = await getCharacter(spec.id);
    const build = makeBuild(character, spec.constellation);
    const soloChoices = calculatorHitChoices(character, build);
    for (const hitId of spec.hitIds) {
      const soloChoice = soloChoices.find(choice => choice.ref.hitId === hitId);
      expect(soloChoice?.teamRequirement).toContain(spec.snippet);
      const soloProject = createEmptyProject();
      soloProject.enemy = enemy;
      const actorId = addActorFromBuild(soloProject, build);
      const solo = evaluatePreparedHit(soloProject, actorId, soloChoice!.ref);
      for (const { point } of solo.outcomes) expect(point?.value).toBe(0);

      const teamProject = createEmptyProject();
      teamProject.enemy = enemy;
      const teamOwnerId = addActorFromBuild(teamProject, build);
      const teammateId = addActorFromBuild(teamProject, spec.teammate);
      if (hitId === 'chasca.skill.param4') {
        const placeholder = teamProject.candidate.actors.find(member => member.id === teammateId)!;
        delete placeholder.build;
      }
      const teamChoice = calculatorHitChoices(
        character,
        build,
        createTalentRankReader(teamProject.candidate.actors),
        character.metadata.calculator,
        teamProject.candidate.actors,
        teamOwnerId,
      ).find(choice => choice.ref.hitId === hitId);
      expect(teamChoice?.teamRequirement).toBeUndefined();
      const team = evaluatePreparedHit(teamProject, teamOwnerId, soloChoice!.ref);
      if (spec.id === 'chasca') {
        const damage = team.prepared.timeline.find(record => record.id === team.recordId)?.damage;
        expect(subjectFacts(damage?.facts, { kind: 'event' })?.absorbedElement?.value?.value).toBe('electro');
      }
      if (hitId === 'chasca.skill.param4') {
        addActorFromBuild(teamProject, bennettBuild);
        const damage = teamProject.timeline.find(record => record.id === team.recordId)!.damage!;
        const subject = { kind: 'event' } as const;
        for (const [choice, expected] of [['electro', 'electro'], ['hydro', 'none']]) {
          putHitFact(damage.facts ??= [], subject, 'absorbedElement', { kind: 'enum', value: choice });
          const proj = prepareCalculatorEvaluationProject(teamProject, teamOwnerId, team.recordId);
          const hit = proj.timeline.find(record => record.id === team.recordId)!.damage!;
          expect(subjectFacts(hit.facts, subject)?.absorbedElement?.value?.value).toBe(expected);
        }
      }
      for (const { point } of team.outcomes) expect(point?.value).toBeGreaterThan(0);
    }
  }

  for (const spec of [
    { id: 'yoimiya', hitIds: ['yoimiya.normal.param1.pyro'], constellation: 0 as const, expectWindow: true },
    { id: 'sangonomiyakokomi', hitIds: ['sangonomiyakokomi.normal.c1-fish'], constellation: 6 as const, expectWindow: true },
    { id: 'manekin-anemo', hitIds: ['manekin-anemo.burst.param2'], constellation: 0 as const, expectWindow: true },
    { id: 'lauma', hitIds: ['lauma.skill.param2', 'lauma.skill.param3'], constellation: 0 as const, expectWindow: false },
    { id: 'mualani', hitIds: ['mualani.skill.shark-missile'], constellation: 0 as const, expectWindow: false },
    { id: 'mitya', hitIds: ['mitya.skill.param5'], constellation: 0 as const, expectWindow: false },
    { id: 'skirk', hitIds: ['skirk.burst.c6-slash'], constellation: 6 as const, expectWindow: false },
  ]) {
    const character = await getCharacter(spec.id);
    const build = makeBuild(character, spec.constellation);
    for (const hitId of spec.hitIds) {
      const choice = calculatorHitChoices(character, build).find(row => row.ref.hitId === hitId);
      expect(choice?.available).toBe(true);
      const project = createEmptyProject();
      project.enemy = enemy;
      const actorId = addActorFromBuild(project, build);
      const { outcomes } = evaluatePreparedHit(project, actorId, choice!.ref);
      for (const { point } of outcomes) expect(point?.value).toBeGreaterThan(0);
    }
  }

  const nefer = await getCharacter('nefer');
  const neferC0Build = makeBuild(nefer, 0);
  const neferC0Choice = calculatorHitChoices(nefer, neferC0Build).find(row => row.ref.hitId === 'nefer.skill.param7');
  expect(neferC0Choice).toMatchObject({ available: true, common: true });
  const neferProject = createEmptyProject();
  neferProject.enemy = enemy;
  const neferId = addActorFromBuild(neferProject, neferC0Build);
  const neferEval = evaluatePreparedHit(neferProject, neferId, neferC0Choice!.ref);
  for (const { point } of neferEval.outcomes) expect(point?.value).toBeGreaterThan(0);

  const neferC6Choice = calculatorHitChoices(nefer, makeBuild(nefer, 6)).find(row => row.ref.hitId === 'nefer.skill.param7');
  expect(neferC6Choice).toMatchObject({ available: false, common: false });

  const ayato = await getCharacter('kamisatoayato');
  const ayatoBuild = makeBuild(ayato, 6);
  const ayatoChoice = calculatorHitChoices(ayato, ayatoBuild).find(row => row.ref.hitId === 'kamisatoayato.skill.param1');
  expect(ayatoChoice?.available).toBe(true);
  const ayatoProject = createEmptyProject();
  ayatoProject.enemy = enemy;
  const ayatoId = addActorFromBuild(ayatoProject, ayatoBuild);
  const ayatoEval = evaluatePreparedHit(ayatoProject, ayatoId, ayatoChoice!.ref);
  expect(ayatoEval.prepared.timeline.some(entry => entry.id.startsWith('calc-window-'))).toBe(false);
  for (const { evaluated, point } of ayatoEval.outcomes) {
    expect(evaluated.diagnostics.filter(d => d.code === 'unknown' || d.code === 'invalid-input')).toEqual([]);
    expect(point?.value).toBeGreaterThan(0);
  }
}, 60000);

it('evaluates Fontaine charged forms and Arkhe follow-ups with their calculator presets', async () => {
  const { makeBuild, enemy } = await createTestSetup();
  const cases = [
    ['aether-hydro', ['normal.deluge-1', 'normal.deluge-1-suffused']],
    ['lumine-hydro', ['normal.deluge-2', 'normal.deluge-2-suffused']],
    ['navia', ['skill.param1', 'skill.param5']],
    ['furina', ['normal.arkhe', 'normal.c6-param9']],
  ] as const;
  for (const [id, suffixes] of cases) {
    const character = await getCharacter(id);
    const project = createEmptyProject();
    project.enemy = enemy;
    const actorId = addActorFromBuild(project, makeBuild(character, 6));
    const values: number[] = [];
    for (const suffix of suffixes) {
      const hitId = id + '.' + suffix;
      const { outcomes } = evaluatePreparedHit(project, actorId, characterHitRef(character, hitId));
      for (const { evaluated, point } of outcomes) {
        expect(evaluated.diagnostics.filter(d => ['unknown', 'invalid-input'].includes(d.code)), hitId).toEqual([]);
        expect(point?.value, hitId).toBeGreaterThan(0);
      }
      values.push(outcomes[0].point!.value!);
    }
    if (id.endsWith('-hydro')) expect(values[1], id).toBeGreaterThan(values[0]);
  }
}, 20000);

it('uses the lamp snapshot for both Dendro Traveler burst hits and current EM for Spread', async () => {
  const { enemy, makeBuild } = await createTestSetup();
  for (const id of ['aether-dendro', 'lumine-dendro']) {
    const character = await getCharacter(id);
    const project = createEmptyProject();
    project.enemy = enemy;
    const actor = addActorFromBuild(project, makeBuild(character, 0));
    for (const suffix of ['param1', 'param2']) {
      const hit = characterHitRef(character, id + '.burst.' + suffix);
      const { prepared, recordId, outcomes } = evaluatePreparedHit(project, actor, hit);
      // Single-hit mode relies on engine L3 virtual instant capture (no synthetic capture record injected).
      expect(prepared.timeline.some(entry => entry.kind === 'capture')).toBe(false);
      expect(outcomes[0].point?.value, id + suffix).toBeGreaterThan(0);
      expect(outcomes[0].point?.real?.capture?.attributes).toEqual(expect.arrayContaining([
        'attack', 'critRate', 'critDamage', 'dendroBonus', 'damageBonus',
      ]));
      // When an explicit earlier capture record is anchored, snapshotted stats follow capture-time while Spread EM follows hit-time.
      const captureId = addCalculatorCapture(prepared, actor, id + '.burst', 0, recordId);
      const record = prepared.timeline.find(entry => entry.id === recordId)!;
      const capture = prepared.timeline.find(entry => entry.id === captureId)!;
      record.damage!.capture = { recordId: captureId, phase: 'before' };
      record.timeMs = capture.timeMs + 1000;
      const owner = { kind: 'actor', id: actor } as const;
      const key = 'traveler.enhancedResonance.dendro';
      const damageAt = (resonance: boolean) => {
        putHitFact(record.damage!.facts ??= [], owner, key, { kind: 'boolean', value: resonance });
        const result = evaluateTimeline(prepared);
        const point = result.points.find(point => point.id === recordId);
        expect(point?.value, JSON.stringify(result.diagnostics)).toBeGreaterThan(0);
        return point!.value!;
      };
      const base = damageAt(false);
      expect(damageAt(true)).toBeCloseTo(base, 8);
      putHitFact(capture.captureFacts ??= [], owner, key, { kind: 'boolean', value: true });
      expect(damageAt(false)).toBeCloseTo(base * 1.06, 6);
      putHitFact(capture.captureFacts, owner, key, { kind: 'boolean', value: false });
      record.damage!.reaction = { type: 'spread', trigger: 'record-owner' };
      expect(damageAt(true)).toBeGreaterThan(damageAt(false));
    }
  }
}, 15000);

it('prepares Cyno’s two bolt variants and both arrows of Sethos’s second Dusk Bolt', async () => {
  const { makeBuild, enemy } = await createTestSetup();
  const cases = [
    ['cyno', ['a0.duststalker-bolt', 'a0.duststalker-stellar']],
    ['sethos', ['burst.dusk-bolt-2', 'burst.dusk-bolt-2-2']],
  ] as const;
  for (const [id, suffixes] of cases) {
    const character = await getCharacter(id);
    for (const rank of [0, 6] as const) {
      const project = createEmptyProject();
      project.enemy = enemy;
      const actor = addActorFromBuild(project, makeBuild(character, rank));
      for (const suffix of suffixes) {
        const hitId = id + '.' + suffix;
        const { outcomes } = evaluatePreparedHit(project, actor, characterHitRef(character, hitId));
        for (const { evaluated, point } of outcomes) {
          expect(evaluated.diagnostics.filter(d => ['unknown', 'invalid-input'].includes(d.code)), hitId).toEqual([]);
          expect(point?.value, hitId).toBeGreaterThan(0);
        }
      }
    }
  }
}, 15000);

it('anchors Collei’s burst leaps to the initial explosion while keeping the explosion independently selectable', async () => {
  const { makeBuild, enemy } = await createTestSetup();
  const character = await getCharacter('collei');
  const project = createEmptyProject();
  project.enemy = enemy;
  const actor = addActorFromBuild(project, makeBuild(character, 0));
  const cast = evaluatePreparedHit(project, actor, characterHitRef(character, 'collei.burst.param1'));
  expect(cast.outcomes[0].point?.value).toBeGreaterThan(0);
  expect(cast.outcomes[0].point?.real?.capture).toBeUndefined();
  const { prepared, recordId, outcomes } = evaluatePreparedHit(project, actor, characterHitRef(character, 'collei.burst.param2'));
  expect(outcomes[0].point?.value).toBeGreaterThan(0);
  expect(prepared.timeline.some(entry => entry.kind === 'capture')).toBe(false);
  expect(outcomes[0].point?.real?.capture?.attributes.length).toBeGreaterThan(0);
  const captureId = addCalculatorCapture(prepared, actor, 'collei.burst', 0, recordId);
  const record = prepared.timeline.find(entry => entry.id === recordId)!;
  record.damage!.capture = { recordId: captureId, phase: 'before' };
  record.timeMs = 1000;
  const anchoredPoint = evaluateTimeline(prepared).points.find(point => point.id === recordId);
  expect(anchoredPoint?.real?.capture).toMatchObject({ recordId: captureId });
  expect(anchoredPoint?.value).toBeCloseTo(outcomes[0].point!.value!, 8);
}, 15000);

it('uses the cast-time attack for each Anemo, Geo and Electro Traveler burst follow-up', async () => {
  const { enemy, makeBuild } = await createTestSetup();
  for (const traveler of ['aether', 'lumine']) {
    for (const [element, suffix] of [['anemo', 'param1'], ['anemo', 'param2'], ['geo', 'param1'], ['electro', 'param2']]) {
      const id = traveler + '-' + element;
      const character = await getCharacter(id);
      const project = createEmptyProject();
      project.enemy = enemy;
      const actor = addActorFromBuild(project, makeBuild(character, 0));
      const hit = characterHitRef(character, id + '.burst.' + suffix);
      const { prepared, recordId, outcomes } = evaluatePreparedHit(project, actor, hit);
      expect(outcomes[0].point?.value, id + suffix).toBeGreaterThan(0);
      expect(prepared.timeline.some(entry => entry.kind === 'capture')).toBe(false);
      const record = prepared.timeline.find(entry => entry.id === recordId)!;
      const captureId = addCalculatorCapture(prepared, actor, id + '.burst', 0, recordId);
      const capture = prepared.timeline.find(entry => entry.id === captureId)!;
      record.damage!.capture = { recordId: captureId, phase: 'before' };
      record.timeMs = capture.timeMs + 1000;
      const damageAt = (onCast: boolean, onHit: boolean) => {
        const owner = { kind: 'actor', id: actor } as const;
        const key = 'traveler.enhancedResonance.pyro';
        putHitFact(capture.captureFacts ??= [], owner, key, { kind: 'boolean', value: onCast });
        putHitFact(record.damage!.facts ??= [], owner, key, { kind: 'boolean', value: onHit });
        const result = evaluateTimeline(prepared);
        const value = result.points.find(point => point.id === recordId)?.value;
        expect(value, id + suffix).toBeGreaterThan(0);
        return value!;
      };
      const base = damageAt(false, false);
      expect(damageAt(false, true), id + suffix).toBeCloseTo(base, 8);
      expect(damageAt(true, false), id + suffix).toBeGreaterThan(base);
    }
  }
}, 15000);
