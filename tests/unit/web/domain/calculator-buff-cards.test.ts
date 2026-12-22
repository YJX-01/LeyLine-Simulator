import { describe, expect, it } from 'vitest';
import { collectCalculationRoots, evaluateTimeline, resolveEquipmentPanel } from '@leyline/engine';
import {
  getArtifactMain,
  getArtifactSet,
  getBuildSources,
  getCharacter,
  getReactionCalculationBundle,
  getWeapon,
  type ArtifactSetDefinition,
  type CharacterDefinition,
  type WeaponDefinition,
} from '@leyline/game-data';
import { linkCharacterFile } from '@leyline/game-data/character-file';
import {
  findBuildHit,
  putHitFact,
  subjectFacts,
  type AttributePanel,
  type Build,
  type DamageRequest,
  type DamageResult,
  type Project,
} from '@leyline/schema';
import { catalogInventory } from '../../../../tools/lib/catalog/catalog-data.mjs';
import {
  applyCalculatorBuffs,
  buildCalculatorBuffCards,
  buildCalculatorFactFields,
  buffConditionsMet,
  buffOriginTone,
  buffScopeInfo,
  buffValueTone,
  calculatorBuffChecked,
  calculatorBuffChoices,
  calculatorFactValue,
  calculatorBuffReadouts,
  calculatorHitChoices,
  calculatorMainPageEventFields,
  calculatorMainPageFactKeys,
  createDamageCalculation,
  disableCalculatorBuff,
  elementTone,
  enableCalculatorBuff,
  hitChoiceTone,
  hitUnmetTeamPremise,
  inputNames,
  prepareCalculatorEvaluationProject,
  reactionTone,
  resolveBuffSelection,
  setCalculatorFact,
  type CalculatorBuff,
} from '../../../../src/web/src/domain/calculator';
import { addActorFromBuild, addSelectedHit, addTransformativeReaction, defaultEnemy } from '../../../../src/web/src/domain/workbench/project-mutations';
import { createEmptyProject } from '../../../../src/web/src/domain/workbench/project-mutations';
import { stripRichText } from '../../../../src/web/src/domain/shared/rich-text';

const defaultWeaponIds: Record<CharacterDefinition['identity']['weaponType'], string> = {
  WEAPON_SWORD_ONE_HAND: 'dullblade',
  WEAPON_BOW: 'huntersbow',
  WEAPON_POLE: 'beginnersprotector',
  WEAPON_CLAYMORE: 'wastergreatsword',
  WEAPON_CATALYST: 'apprenticesnotes',
};

const defaultCarrierIds: Record<WeaponDefinition['weaponType'], string> = {
  WEAPON_SWORD_ONE_HAND: 'kaeya',
  WEAPON_BOW: 'ganyu',
  WEAPON_POLE: 'xiangling',
  WEAPON_CLAYMORE: 'noelle',
  WEAPON_CATALYST: 'lisa',
};

async function buildActor(
  character: CharacterDefinition,
  weapon: WeaponDefinition,
  options: { set?: ArtifactSetDefinition; pieces?: number; constellation?: number; refinement?: number; ascension?: number; level?: number } = {},
): Promise<Build> {
  const [artifactMain, sources] = await Promise.all([getArtifactMain(), getBuildSources()]);
  const set = options.set;
  const pieces = options.pieces ?? (set ? 4 : 0);
  return {
    ...sources,
    dataVersion: character.dataVersion,
    kind: 'calculation-build',
    character,
    weapon,
    artifactMain,
    level: options.level ?? 90,
    ascension: options.ascension ?? 6,
    weaponLevel: weapon.rarity >= 3 ? 90 : 70,
    weaponAscension: weapon.rarity >= 3 ? 6 : 4,
    constellation: options.constellation ?? 0,
    refinement: options.refinement ?? 1,
    talents: { normal: 10, skill: 10, burst: 10 },
    artifacts: [],
    sets: set ? [set] : [],
    theoreticalSetSlots: set && pieces > 0 ? set.slots.slice(0, pieces).map(slot => ({ slot, setId: set.id })) : undefined,
  };
}

function makeProjectWithHit(builds: Build[], ownerIndex = 0, hitId?: string): {
  project: Project;
  ownerId: string;
  actorIds: string[];
  recordId: string;
  damage: DamageRequest;
} {
  const project = createEmptyProject();
  const actorIds = builds.map(b => addActorFromBuild(project, b));
  const ownerId = actorIds[ownerIndex];
  const ownerBuild = builds[ownerIndex];
  const chosenHit = hitId
    ? calculatorHitChoices(ownerBuild.character, ownerBuild).find(h => h.ref.hitId === hitId)
    : calculatorHitChoices(ownerBuild.character, ownerBuild).find(h => h.available);
  if (!chosenHit) throw new Error(`Missing hit ${hitId ?? '(default)'} on ${ownerBuild.character.id}`);
  const recordId = addSelectedHit(project, ownerId, chosenHit.ref, 0, { crit: 'critical', reaction: 'none' });
  const record = project.timeline.find(entry => entry.id === recordId)!;
  return { project, ownerId, actorIds, recordId, damage: record.damage! };
}

function overlayBuiltinBuffNotes(choices: CalculatorBuff[], project: Project): CalculatorBuff[] {
  return choices.map(choice => {
    const char = project.candidate.actors.find(a => a.id === choice.ownerId)?.build?.character;
    const entry = char?.metadata.calculator?.buffs?.[choice.effect.id];
    if (!entry) return choice;
    return {
      ...choice,
      code: entry.code ?? choice.code,
      alias: entry.alias ?? choice.alias,
      intro: entry.note ?? choice.intro,
    };
  });
}

function makeActorNames(project: Project): Map<string, string> {
  return new Map(
    project.candidate.actors.map(a => [a.id, a.build?.character.identity.name ?? a.name ?? a.id]),
  );
}

function testFactFields(project: Project, ownerId: string, damage: DamageRequest, buffs: CalculatorBuff[]) {
  const actor = project.candidate.actors.find(a => a.id === ownerId);
  const selected = findBuildHit(actor?.build, damage.hit);
  return buildCalculatorFactFields({
    project,
    selectedBinding: selected,
    hitOwner: actor,
    damage,
    hitTimeMs: 0,
    buffs,
    mainPageFactKeys: calculatorMainPageFactKeys(selected, actor?.build?.constellation ?? 0),
  });
}

describe('calculator buff cards & normalization', () => {
  it('gives both Pirouette and Lunar Prayer C1 and applies explicit C4 burst bonus cleanly', async () => {
    const build = await buildActor(await getCharacter('nilou'), await getWeapon('dullblade'), { constellation: 4 });
    const pirouette = 'nilou.skill.param4';
    const lunarPrayer = 'nilou.skill.lunar-prayer-param4';
    const read = (hitId: string, withC4: boolean) => {
      const { project, ownerId, recordId, damage } = makeProjectWithHit([build], 0, hitId);
      project.enemy = defaultEnemy();
      const bonus = calculatorBuffChoices(project, ownerId, damage, 0, recordId)
        .find(item => item.effect.id === 'nilou.c1.luminous-illusion')!;
      const damageAt = (id: string) => evaluateTimeline(prepareCalculatorEvaluationProject(project, ownerId, id))
        .points.find(point => point.id === id)?.value;
      expect(bonus.relevant).toBe(true);
      enableCalculatorBuff(bonus, damage, {}, ownerId);
      const waterMoon = damageAt(recordId)!;
      const burst = calculatorHitChoices(build.character, build).find(hit => hit.ref.hitId === 'nilou.burst.param1')!;
      const burstId = addSelectedHit(project, ownerId, burst.ref, 1000, { crit: 'critical', reaction: 'none' });
      if (withC4) {
        project.buffs = [{ id: 'buff-nilou-c4', actorId: ownerId, buff: { namespace: 'builtin', id: 'nilou.c4.fricative-pulse' }, startMs: 0, endMs: 8000 }];
      }
      return { waterMoon, burst: damageAt(burstId)! };
    };
    const finish = read(pirouette, true);
    const repeat = read(lunarPrayer, false);
    expect(finish.waterMoon).toBeGreaterThan(0);
    expect(finish.waterMoon).toBeCloseTo(repeat.waterMoon, 8);
    expect(repeat.burst).toBeGreaterThan(0);
    expect(finish.burst / repeat.burst).toBeCloseTo(1.5, 8);
  }, 15000);

  it('lets Faruzan’s C6 buff a Wanderer wind arrow without applying Hurricane Guard', async () => {
    const wanderer = await buildActor(await getCharacter('wanderer'), await getWeapon('apprenticesnotes'));
    const faruzan = await buildActor(await getCharacter('faruzan'), await getWeapon('huntersbow'), { constellation: 6 });
    const { project, ownerId, recordId, damage } = makeProjectWithHit([wanderer, faruzan], 0, 'wanderer.a1.descent-arrow');
    project.enemy = defaultEnemy();
    const actor = { kind: 'actor', id: ownerId } as const;
    setCalculatorFact(damage, { key: 'wanderer.windfavored', subject: actor, value: { kind: 'boolean', value: true } }, ownerId);
    const buffs = calculatorBuffChoices(project, ownerId, damage, 0, recordId);
    const windCrit = buffs.find(item => item.effect.id === 'faruzan.c6-wind-crit')!;
    expect(windCrit.relevant).toBe(true);
    expect(buffs.find(item => item.effect.id === 'faruzan.hurricane-guard')?.relevant).not.toBe(true);
    const read = (enabled: boolean, crit: DamageRequest['crit']) => {
      damage.crit = crit;
      const changes = new Map([[windCrit.id, enabled]]);
      if (enabled) enableCalculatorBuff(windCrit, damage, {}, ownerId);
      const selected = resolveBuffSelection(buffs, damage, {}, ownerId, changes);
      const applied = applyCalculatorBuffs(project, damage, buffs, selected, 0, recordId);
      applied.project.timeline.find(entry => entry.id === recordId)!.damage = { ...damage, effectApplications: applied.applications };
      return evaluateTimeline(prepareCalculatorEvaluationProject(applied.project, ownerId, recordId))
        .points.find(point => point.id === recordId)?.value;
    };
    const unbuffed = read(false, 'noncritical')!;
    expect(unbuffed).toBeGreaterThan(0);
    expect(read(false, 'critical')! / unbuffed).toBeCloseTo(1.5, 8);
    expect(read(true, 'critical')! / read(true, 'noncritical')!).toBeCloseTo(1.9, 8);
  });

  it('uses Wanderer’s actual Airborne Stamina deficit for C2 and caps it at 50', async () => {
    const build = await buildActor(await getCharacter('wanderer'), await getWeapon('apprenticesnotes'), { constellation: 2 });
    const { project, ownerId, recordId, damage } = makeProjectWithHit([build], 0, 'wanderer.burst.param1');
    project.enemy = defaultEnemy();
    const buffs = calculatorBuffChoices(project, ownerId, damage, 0, recordId);
    const deficitBonus = buffs.find(item => item.effect.id === 'wanderer.c2.kugen-burst')!;
    expect(deficitBonus.controls.fields.some(field => field.key === 'wanderer.kugoryokuDepletion')).toBe(true);
    enableCalculatorBuff(deficitBonus, damage, {}, ownerId);
    const read = () => evaluateTimeline(prepareCalculatorEvaluationProject(project, ownerId, recordId))
      .points.find(point => point.id === recordId)?.value;
    const baseline = read()!;
    expect(baseline).toBeGreaterThan(0);
    for (const [deficit, damageRatio] of [[25, 2], [50, 3], [80, 3]]) {
      setCalculatorFact(damage, {
        key: 'wanderer.kugoryokuDepletion', subject: { kind: 'event' }, value: { kind: 'quantity', unit: 'scalar', value: deficit },
      }, ownerId);
      expect(read()! / baseline).toBeCloseTo(damageRatio, 8);
    }
  });

  it.each([
    { hitId: 'lohen.skill.param1', parameterId: 'param1', will: 0 },
    { hitId: 'lohen.skill.param17', parameterId: 'param17', will: 25 },
  ])('applies Lohen’s High Spirits skill level on top of C3 to $hitId', async ({ hitId, parameterId, will }) => {
    const lohen = await getCharacter('lohen');
    const build = await buildActor(lohen, await getWeapon('beginnersprotector'), { constellation: 3 });
    const { project, ownerId, recordId, damage } = makeProjectWithHit([build], 0, hitId);
    project.enemy = defaultEnemy();
    if (will) setCalculatorFact(damage, {
      key: 'lohen.will', subject: { kind: 'event' }, value: { kind: 'quantity', unit: 'scalar', value: will },
    }, ownerId);
    const read = () => evaluateTimeline(prepareCalculatorEvaluationProject(project, ownerId, recordId))
      .points.find(point => point.id === recordId)?.value;
    const baseline = read();
    expect(baseline).toBeGreaterThan(0);
    const choices = calculatorBuffChoices(project, ownerId, damage, 0, recordId);
    const bonus = choices.find(item => item.effect.id === 'lohen.high-spirits')!;
    expect(bonus.relevant).toBe(true);
    enableCalculatorBuff(bonus, damage, {}, ownerId);
    const parameters = lohen.talents.find(talent => talent.category === 'skill')!.parameters;
    const rates = parameters.find(parameter => parameter.id === parameterId)!.values;
    const willRates = parameters.find(parameter => parameter.id === 'param18')!.values;
    const multiplier = (index: number) => rates[index] * (1 + will * willRates[index]);
    expect(read()! / baseline!).toBeCloseTo(multiplier(13) / multiplier(12), 8);
  }, 15000);

  it('finds Lohen’s High Spirits skill level through cross-talent damage and effect bindings', async () => {
    const lohen = await getCharacter('lohen');
    const metadata = structuredClone(lohen.metadata);
    const normal = metadata.talents.find(talent => talent.category === 'normal')!;
    const base = normal.hits.find(hit => hit.id === 'lohen.normal.param1')!.base;
    if (!Array.isArray(base)) throw new Error('Expected a normal attack multiplier');
    base[0].skill = 'lohen.skill';
    const burst = metadata.talents.find(talent => talent.category === 'burst')!;
    const willFactor = burst.buffs!.find(buff => buff.id === 'lohen.burst.will-factor')!;
    willFactor.condition = { fact: 'lohen.masterstroke' };
    willFactor.modifiers[0].value = { skill: 'lohen.skill', parameter: 'param18' };
    const character = linkCharacterFile(metadata, lohen.dataVersion, collectCalculationRoots);
    const build = await buildActor(character, await getWeapon('beginnersprotector'));

    for (const hitId of ['lohen.normal.param1', 'lohen.burst.param1']) {
      const { project, ownerId, recordId, damage } = makeProjectWithHit([build], 0, hitId);
      if (hitId === 'lohen.burst.param1') setCalculatorFact(damage, {
        key: 'lohen.masterstroke', subject: { kind: 'actor', id: ownerId }, value: { kind: 'boolean', value: true },
      }, ownerId);
      const choices = calculatorBuffChoices(project, ownerId, damage, 0, recordId);
      expect(choices.find(item => item.effect.id === 'lohen.high-spirits')?.relevant, hitId).toBe(true);
    }
  });

  it('keeps Lohen’s High Spirits skill level irrelevant when a teammate supplies skill-scaled attack', async () => {
    const [lohen, nicole] = await Promise.all([
      buildActor(await getCharacter('lohen'), await getWeapon('beginnersprotector')),
      buildActor(await getCharacter('nicole'), await getWeapon('apprenticesnotes')),
    ]);
    for (const hitId of ['lohen.normal.param1', 'lohen.burst.param1']) {
      const { project, ownerId, recordId, damage } = makeProjectWithHit([lohen, nicole], 0, hitId);
      const choices = calculatorBuffChoices(project, ownerId, damage, 0, recordId);
      expect(choices.find(item => item.effect.id === 'nicole.kenosis')?.relevant, hitId).toBe(true);
      expect(choices.find(item => item.effect.id === 'lohen.high-spirits')?.relevant, hitId).toBe(false);
    }
  });

  it('filters Moonsign recipients with specific scope, keeps Linnea off-field fact usable, and toggles Linnea catalogue independently', async () => {
    async function build(id: string, options: Parameters<typeof buildActor>[2] = {}) {
      const character = await getCharacter(id);
      return buildActor(character, await getWeapon(defaultWeaponIds[character.identity.weaponType]), options);
    }
    const [kaeya, aino, zibai, linnea, jahoda] = await Promise.all([
      build('kaeya'), build('aino'), build('zibai'),
      build('linnea', { constellation: 6 }), build('jahoda', { constellation: 6 }),
    ]);

    function evaluate(builds: Build[], hit: string, effect: string, enabled: boolean) {
      const { project, ownerId, recordId, damage } = makeProjectWithHit(builds, 0, hit);
      project.enemy = defaultEnemy();
      damage.crit = 'noncritical';
      const choices = calculatorBuffChoices(project, ownerId, damage, 0, recordId);
      const changes = new Map<string, boolean>();
      const cards = buildCalculatorBuffCards({
        choices, current: damage, changes, fields: [], hitOwnerId: ownerId, actorNames: makeActorNames(project),
      }).flatMap(group => group.cards);
      const card = cards.find(row => row.primary.effect.id === effect)!;
      if (enabled) {
        enableCalculatorBuff(card.primary, damage, {}, ownerId);
        changes.set(card.primary.id, true);
      }
      const selected = resolveBuffSelection(choices, damage, {}, ownerId, changes);
      const applied = applyCalculatorBuffs(project, damage, choices, selected, 0, recordId);
      applied.project.timeline.find(row => row.id === recordId)!.damage = { ...damage, effectApplications: applied.applications };
      const prepared = prepareCalculatorEvaluationProject(applied.project, ownerId, recordId);
      const point = evaluateTimeline(prepared).points.find(row => row.id === recordId)!;
      expect(point.value).toBeGreaterThan(0);
      return { damage: point.value! };
    }

    const catalogue = (enabled: boolean) => evaluate([zibai, linnea], 'zibai.skill.param2', 'linnea.c6.catalogue-ordinary', enabled);
    expect(catalogue(false).damage).toBeCloseTo(5731.998461, 4);
    expect(catalogue(true).damage).toBeCloseTo(8027.574295, 4);

    for (const [dealer, expectedMoonsign] of [[kaeya, false], [aino, true]] as const) {
      const { project, ownerId, recordId, damage } = makeProjectWithHit([dealer, linnea, jahoda], 0);
      const choices = calculatorBuffChoices(project, ownerId, damage, 0, recordId);
      const cards = buildCalculatorBuffCards({
        choices, current: damage, changes: new Map(), fields: [], hitOwnerId: ownerId, actorNames: makeActorNames(project),
      }).flatMap(group => group.cards);
      const jahodaCrit = cards.find(row => row.primary.effect.id === 'jahoda.c6.full-bottle-crit');
      const linneaOther = cards.find(row => row.primary.effect.id === 'linnea.a1.other-moonsign');
      expect(Boolean(jahodaCrit)).toBe(expectedMoonsign);
      expect(Boolean(linneaOther)).toBe(expectedMoonsign);
      if (expectedMoonsign) {
        expect(jahodaCrit?.primary.recipientScope).toBe('specific');
        expect(linneaOther?.primary.recipientScope).toBe('specific');
      }
    }

    const offField = makeProjectWithHit([linnea, kaeya], 0, 'linnea.skill.param1');
    offField.project.enemy = defaultEnemy();
    setCalculatorFact(offField.damage, { key: 'onField', value: { kind: 'boolean', value: false } }, offField.ownerId, 'explicit');
    const offChoices = calculatorBuffChoices(offField.project, offField.ownerId, offField.damage, 0, offField.recordId);
    const noMoonsign = offChoices.find(choice => choice.effect.id === 'linnea.a1.no-moonsign');
    expect(noMoonsign).toBeDefined();
    const offChanges = new Map<string, boolean>([[noMoonsign!.id, true]]);
    enableCalculatorBuff(noMoonsign!, offField.damage, {}, offField.ownerId);
    const offSelected = resolveBuffSelection(offChoices, offField.damage, {}, offField.ownerId, offChanges);
    const offApplied = applyCalculatorBuffs(offField.project, offField.damage, offChoices, offSelected, 0, offField.recordId);
    offApplied.project.timeline.find(row => row.id === offField.recordId)!.damage = { ...offField.damage, effectApplications: offApplied.applications };
    const offPrepared = prepareCalculatorEvaluationProject(offApplied.project, offField.ownerId, offField.recordId);
    const offResult = evaluateTimeline(offPrepared);
    expect(offResult.points.find(row => row.id === offField.recordId)?.value).toBeGreaterThan(0);
  }, 20000);

  it('eliminates negative double signs, middle dots, and leaked keys across all characters, weapons, and sets', async () => {
    const inventory = catalogInventory();
    const defaultWeapons = new Map(
      await Promise.all(
        Object.entries(defaultWeaponIds).map(async ([type, id]) => [type, await getWeapon(id)] as const),
      ),
    );
    const defaultCarriers = new Map(
      await Promise.all(
        Object.entries(defaultCarrierIds).map(async ([type, id]) => [type, await getCharacter(id)] as const),
      ),
    );
    const kaeya = defaultCarriers.get('WEAPON_SWORD_ONE_HAND')!;
    const dullBlade = defaultWeapons.get('WEAPON_SWORD_ONE_HAND')!;
    const bannedKeys = /(?:energyCapacity|whiteDefense|whiteAttack|whiteHp|flatAttack|flatHp|flatDefense|ordinaryDamageReduction)\b/;

    const checkChoices = (choices: CalculatorBuff[], contextLabel: string) => {
      for (const buff of choices) {
        const texts = [buff.name, buff.alias, buff.description, buff.autoNote, buff.intro].filter((v): v is string => Boolean(v));
        for (const text of texts) {
          const plain = stripRichText(text);
          expect(plain, `${contextLabel} / ${buff.id}: ${plain}`).not.toContain('+-');
          expect(plain, `${contextLabel} / ${buff.id}: ${plain}`).not.toContain(' · ');
          expect(plain, `${contextLabel} / ${buff.id}: ${plain}`).not.toMatch(bannedKeys);
        }
      }
    };

    for (const charId of inventory.characters) {
      const char = await getCharacter(charId);
      const weapon = defaultWeapons.get(char.identity.weaponType)!;
      const actor = await buildActor(char, weapon, { constellation: 6 });
      const { project, ownerId, recordId, damage } = makeProjectWithHit([actor]);
      const choices = calculatorBuffChoices(project, ownerId, damage, 0, recordId);
      checkChoices(choices, `char:${charId}`);
    }

    for (const weaponId of inventory.weapons) {
      const weapon = await getWeapon(weaponId);
      const carrier = defaultCarriers.get(weapon.weaponType)!;
      const actor = await buildActor(carrier, weapon, { refinement: 5 });
      const { project, ownerId, recordId, damage } = makeProjectWithHit([actor]);
      const choices = calculatorBuffChoices(project, ownerId, damage, 0, recordId);
      checkChoices(choices.filter(c => c.effect.id.startsWith(`${weaponId}.`)), `weapon:${weaponId}`);
    }

    for (const setId of inventory.sets) {
      const set = await getArtifactSet(setId);
      const actor = await buildActor(kaeya, dullBlade, { set, pieces: 4 });
      const { project, ownerId, recordId, damage } = makeProjectWithHit([actor]);
      const choices = calculatorBuffChoices(project, ownerId, damage, 0, recordId);
      checkChoices(choices.filter(c => c.effect.id.startsWith(`${setId}.`)), `set:${setId}`);
    }
  }, 60000);

  it('formats Ganyu C4, Raiden ER cap, Bennett Q+C1, and Odette C2 resistance shred cleanly', async () => {
    const [ganyu, raiden, bennett, odette, huntersBow, beginnersProtector, skywardBlade] = await Promise.all([
      getCharacter('ganyu'),
      getCharacter('raidenshogun'),
      getCharacter('bennett'),
      getCharacter('odette'),
      getWeapon('huntersbow'),
      getWeapon('beginnersprotector'),
      getWeapon('skywardblade'),
    ]);

    const team = [
      await buildActor(odette, skywardBlade, { constellation: 6 }),
      await buildActor(ganyu, huntersBow, { constellation: 4 }),
      await buildActor(raiden, beginnersProtector, { constellation: 0 }),
      await buildActor(bennett, skywardBlade, { constellation: 6 }),
    ];
    const { project, ownerId, recordId, damage } = makeProjectWithHit(team, 0, 'odette.burst.param1');
    const choices = overlayBuiltinBuffNotes(calculatorBuffChoices(project, ownerId, damage, 0, recordId), project);

    const ganyuC4 = choices.find(c => c.effect.id === 'ganyu.c4.celestial-shower-vulnerability');
    expect(ganyuC4?.description).toContain('敌人受伤害提升');
    expect(ganyuC4?.description).not.toContain('+-');

    const raidenEye = choices.find(c => c.effect.id === 'raidenshogun.eye');
    expect(raidenEye?.description).toContain('元素爆发能量上限');
    expect(raidenEye?.description).not.toContain('energyCapacity');

    const bennettAtk = choices.find(c => c.effect.id === 'bennett.inspiration');
    expect(bennettAtk?.description).not.toContain('队伍');
    expect(bennettAtk?.description).toContain('基础攻击力 × 139%');

    const odetteShred = choices.find(c => c.effect.id === 'odette.c2.mirror-shred-electro');
    expect(odetteShred?.description).toMatch(/雷.*冰.*抗性 -20%/);
    expect(odetteShred?.intro).toContain('独舞倒影');
    expect(stripRichText(odetteShred?.intro ?? '')).not.toContain('·');
  });

  it('defines all seven Nicole C2 resistance reductions without hit-element selectors', async () => {
    const nicole = await getCharacter('nicole');
    const c2 = nicole.metadata.constellations.find(entry => entry.rank === 2);
    const shred = c2?.buffs?.find(buff => buff.id === 'nicole.c2.blessed-direction-shred');
    expect(shred?.modifiers).toHaveLength(7);
    expect(shred?.modifiers.every(modifier => modifier.appliesTo?.elements === undefined)).toBe(true);
  });

  it('selects Nicole C2 resistance by the damage element for an Anemo hit and its Pyro Swirl', async () => {
    const [venti, nicole, bow, catalyst, reactionRules] = await Promise.all([
      getCharacter('venti'),
      getCharacter('nicole'),
      getWeapon('huntersbow'),
      getWeapon('apprenticesnotes'),
      getReactionCalculationBundle(),
    ]);
    const team = await Promise.all([buildActor(venti, bow), buildActor(nicole, catalyst, { constellation: 2 })]);
    const { project, ownerId, recordId: anemoId } = makeProjectWithHit(team, 0, 'venti.skill.param1');
    project.enemy = defaultEnemy();
    project.enemy.resistances.pyro = 0.3;
    const swirlId = addTransformativeReaction(project, ownerId, 'swirl', 'pyro', 1, reactionRules);
    project.timeline.find(record => record.id === swirlId)!.sourceEventIds = [anemoId];

    const cases = [
      // 10% Anemo RES becomes -15%, so the negative-resistance branch halves the excess shred.
      { id: anemoId, element: 'anemo', fact: 'nicole.c2ShredAnemo', damageRatio: 1.075 / 0.9 },
      // 30% Pyro RES becomes 5%, so both multipliers use the positive-resistance branch.
      { id: swirlId, element: 'pyro', fact: 'nicole.c2ShredPyro', damageRatio: 0.95 / 0.7 },
    ];
    for (const { id, element, fact, damageRatio } of cases) {
      const record = project.timeline.find(entry => entry.id === id)!;
      const damage: DamageRequest = record.damage ?? {
        hit: { definition: { group: 'characters', namespace: 'builtin', id: '' }, hitId: '' },
        crit: 'noncritical',
        reaction: 'none',
      };
      const readDamage = () => {
        if (record.reactionEvent) record.reactionEvent.facts = damage.facts;
        return evaluateTimeline(prepareCalculatorEvaluationProject(project, ownerId, id)).points.find(point => point.id === id)?.value;
      };
      const choices = calculatorBuffChoices(project, ownerId, damage, record.timeMs, id);
      const card = buildCalculatorBuffCards({
        choices,
        current: damage,
        changes: new Map(),
        fields: testFactFields(project, ownerId, damage, choices),
        hitOwnerId: ownerId,
        actorNames: makeActorNames(project),
      }).flatMap(group => group.cards).find(item => item.primary.effect.id === 'nicole.c2.blessed-direction-shred')!;
      expect(card.relevant).toBe(true);
      expect(card.checked).toBe(false);
      const shred = card.primary;
      expect(shred.modifiers.map(modifier => modifier.target)).toEqual([`target.resistance.${element}`]);
      expect(shred.controls.requirements.map(requirement => requirement.key)).toEqual([fact]);
      expect(shred.controls.toggleFact).toBe(fact);

      const baseline = readDamage();
      expect(baseline).toBeGreaterThan(0);
      enableCalculatorBuff(shred, damage, {}, ownerId);
      expect(readDamage()! / baseline!).toBeCloseTo(damageRatio, 8);
      disableCalculatorBuff(shred, damage, {}, ownerId, choices, new Map(), new Set(), []);
      expect(readDamage()).toBeCloseTo(baseline!, 8);
    }
  });

  it('filters unused energyRecharge/healingBonus buffs but keeps ER when consumed', async () => {
    const [kaeya, dullBlade, fleuve, emblem, maiden] = await Promise.all([
      getCharacter('kaeya'),
      getWeapon('dullblade'),
      getWeapon('fleuvecendreferryman'),
      getArtifactSet('emblemofseveredfate'),
      getArtifactSet('maidenbeloved'),
    ]);

    // Kaeya with Fleuve Cendre Ferryman (ER buff after skill) + no ER conversion -> ER buff is filtered out.
    const kaeyaSolo = await buildActor(kaeya, fleuve);
    const soloProj = makeProjectWithHit([kaeyaSolo], 0, 'kaeya.burst.param1');
    const soloChoices = calculatorBuffChoices(soloProj.project, soloProj.ownerId, soloProj.damage, 0, soloProj.recordId);
    expect(soloChoices.some(c => c.effect.id.startsWith('fleuvecendreferryman.') && c.target === 'attribute.energyRecharge')).toBe(false);

    const maidenActor = await buildActor(kaeya, dullBlade, { set: maiden, pieces: 2 });
    const maidenProj = makeProjectWithHit([maidenActor]);
    const maidenChoices = calculatorBuffChoices(maidenProj.project, maidenProj.ownerId, maidenProj.damage, 0, maidenProj.recordId);
    expect(maidenChoices.some(c => c.target === 'attribute.healingBonus')).toBe(false);

    // Kaeya wearing 4pc Emblem consumes his own energyRecharge -> Fleuve Cendre Ferryman ER buff IS kept!
    const emblemActor = await buildActor(kaeya, fleuve, { set: emblem, pieces: 4 });
    const emblemProj = makeProjectWithHit([emblemActor], 0, 'kaeya.burst.param1');
    const emblemChoices = calculatorBuffChoices(emblemProj.project, emblemProj.ownerId, emblemProj.damage, 0, emblemProj.recordId);
    expect(emblemChoices.some(c => c.effect.id.startsWith('fleuvecendreferryman.') && c.target === 'attribute.energyRecharge')).toBe(true);
  });

  it('merges Blizzard Strayer, Mistsplitter, and The Widsith into tiered cards and keeps non-applicable buffs dimmed under their source group', async () => {
    const [odette, mistsplitter, widsith, blizzard] = await Promise.all([
      getCharacter('odette'),
      getWeapon('mistsplitterreforged'),
      getWeapon('thewidsith'),
      getArtifactSet('blizzardstrayer'),
    ]);
    const lisa = await getCharacter('lisa');

    // Odette on Stellar Conduct reaction hit: Cryo% / DMG% are irrelevant -> dimmed inside Odette's group (no separate "其他" group).
    const odetteActor = await buildActor(odette, mistsplitter, { set: blizzard, pieces: 4 });
    const lisaActor = await buildActor(lisa, widsith);
    const { project, ownerId, recordId, damage } = makeProjectWithHit([odetteActor, lisaActor], 0, 'odette.skill.param6');
    const choices = overlayBuiltinBuffNotes(calculatorBuffChoices(project, ownerId, damage, 0, recordId), project);
    const fields = testFactFields(project, ownerId, damage, choices);

    const groups = buildCalculatorBuffCards({
      choices,
      current: damage,
      changes: new Map(),
      fields,
      hitOwnerId: ownerId,
      actorNames: makeActorNames(project),
    });

    expect(groups.find(g => g.id === 'other')).toBeUndefined();
    const odetteStellarGroup = groups.find(g => g.id === `actor:${ownerId}`)!;
    expect(odetteStellarGroup).toBeDefined();
    expect(odetteStellarGroup.defaultExpanded).toBe(true);
    const firstDimmedIndex = odetteStellarGroup.cards.findIndex(c => !c.relevant);
    expect(firstDimmedIndex).toBeGreaterThan(0);
    expect(odetteStellarGroup.cards.slice(firstDimmedIndex).every(c => !c.relevant)).toBe(true);

    const allCards = groups.flatMap(g => g.cards);
    const blizzardCard = allCards.find(c => c.key === `tier:${ownerId}:blizzardstrayer`);
    expect(blizzardCard?.tiers?.map(t => t.label)).toEqual(['冰附着 +20%', '冻结 +40%']);
    expect(blizzardCard?.checked).toBe(false);
    expect(blizzardCard?.fields).toEqual([]);

    const mistsplitterCards = allCards.filter(c => c.primary.effect.id.startsWith('mistsplitterreforged.'));
    // 1 static 12% bonus card + 1 merged 3-tier emblem card = 2 cards (instead of 4 separate cards).
    expect(mistsplitterCards.length).toBe(2);
    const mistsplitterTiered = mistsplitterCards.find(c => Boolean(c.tiers));
    expect(mistsplitterTiered?.tiers?.length).toBe(3);
    expect(mistsplitterTiered?.relevant).toBe(false);
    expect(odetteStellarGroup.cards.some(c => c.key === mistsplitterTiered?.key)).toBe(true);

    // Switch to Odette Cryo direct hit (param1): Blizzard Strayer & Mistsplitter become relevant!
    const cryoHit = calculatorHitChoices(odette, odetteActor).find(h => h.ref.hitId === 'odette.skill.param1')!;
    const cryoDamage: DamageRequest = { hit: cryoHit.ref, crit: 'critical', reaction: 'none' };
    const cryoChoices = overlayBuiltinBuffNotes(calculatorBuffChoices(project, ownerId, cryoDamage, 0, recordId), project);
    const cryoGroups = buildCalculatorBuffCards({
      choices: cryoChoices,
      current: cryoDamage,
      changes: new Map(),
      fields: testFactFields(project, ownerId, cryoDamage, cryoChoices),
      hitOwnerId: ownerId,
      actorNames: makeActorNames(project),
    });
    const odetteGroup = cryoGroups.find(g => g.id === `actor:${ownerId}`);
    expect(odetteGroup?.cards.some(c => c.key === `tier:${ownerId}:blizzardstrayer`)).toBe(true);
    expect(odetteGroup?.cards.some(c => c.primary.effect.id.startsWith('mistsplitterreforged.'))).toBe(true);

    // Widsith check (on catalyst Lisa): 3 songs merged into 1 card with 3 tiers.
    const lisaProj = makeProjectWithHit([lisaActor]);
    const lisaChoices = calculatorBuffChoices(lisaProj.project, lisaProj.ownerId, lisaProj.damage, 0, lisaProj.recordId);
    const lisaGroups = buildCalculatorBuffCards({
      choices: lisaChoices,
      current: lisaProj.damage,
      changes: new Map(),
      fields: testFactFields(lisaProj.project, lisaProj.ownerId, lisaProj.damage, lisaChoices),
      hitOwnerId: lisaProj.ownerId,
      actorNames: makeActorNames(lisaProj.project),
    });
    const widsithCards = lisaGroups.flatMap(g => g.cards).filter(c => c.primary.effect.id.startsWith('thewidsith.'));
    expect(widsithCards.length).toBe(1);
    expect(widsithCards[0].tiers?.length).toBe(3);
  });

  it('satisfies anyRequirements on enable and protects shared facts on disable', async () => {
    const [shenhe, ganyu, beginnersProtector, huntersBow, dullBlade, coolness, kaeya, bennett] = await Promise.all([
      getCharacter('shenhe'),
      getCharacter('ganyu'),
      getWeapon('beginnersprotector'),
      getWeapon('huntersbow'),
      getWeapon('dullblade'),
      getWeapon('coolsteel'),
      getCharacter('kaeya'),
      getCharacter('bennett'),
    ]);
    const team = [await buildActor(ganyu, huntersBow), await buildActor(shenhe, beginnersProtector)];
    const { project, ownerId, actorIds, recordId, damage } = makeProjectWithHit(team, 0, 'ganyu.burst.param1');
    const shenheId = actorIds[1];
    const choices = calculatorBuffChoices(project, ownerId, damage, 0, recordId);

    // Shenhe's Icy Quill applies to Cryo hits and uses condition.any (`shenhe.quillTap` OR `shenhe.quillHold`).
    const quill = choices.find(c => c.effect.id === 'shenhe.icy-quill')!;
    expect(quill.controls.anyRequirements?.length).toBeGreaterThan(0);
    expect(buffConditionsMet(quill, damage)).toBe(false);

    enableCalculatorBuff(quill, damage, {}, ownerId);
    expect(buffConditionsMet(quill, damage)).toBe(true);
    expect(calculatorBuffChecked(quill, damage, true)).toBe(true);

    // Cool Steel uses condition.any (`aura.hydro` OR `aura.cryo`); disabling clears it cleanly.
    const bennettActor = await buildActor(bennett, dullBlade);
    const kActor = await buildActor(kaeya, coolness);
    const kProj = makeProjectWithHit([kActor, bennettActor], 0);
    const kChoices = calculatorBuffChoices(kProj.project, kProj.ownerId, kProj.damage, 0, kProj.recordId);
    const coolSteelBuff = kChoices.find(c => c.effect.id.startsWith('coolsteel.'))!;
    expect(buffConditionsMet(coolSteelBuff, kProj.damage)).toBe(false);
    enableCalculatorBuff(coolSteelBuff, kProj.damage, {}, kProj.ownerId);
    expect(buffConditionsMet(coolSteelBuff, kProj.damage)).toBe(true);

    disableCalculatorBuff(
      coolSteelBuff,
      kProj.damage,
      {},
      kProj.ownerId,
      kChoices,
      new Map([[coolSteelBuff.id, false]]),
      new Set(),
      [],
      new Set(),
    );
    expect(buffConditionsMet(coolSteelBuff, kProj.damage)).toBe(false);
    expect(shenheId).toBeDefined();
  });

  it('exposes polar field as a global buff card with 0..12 stellarAttachments stacks instead of a main-page event field', async () => {
    const [odette, dullBlade] = await Promise.all([getCharacter('odette'), getWeapon('dullblade')]);
    const odetteActor = await buildActor(odette, dullBlade, { constellation: 6 });
    const stellarHit = calculatorHitChoices(odette, odetteActor).find(h => h.ref.hitId === 'odette.skill.param6')!;
    const doc = createDamageCalculation(
      odetteActor,
      { hit: stellarHit.ref, crit: 'critical', reaction: 'none' },
      defaultEnemy(),
    );
    const prepared = prepareCalculatorEvaluationProject(doc.project, doc.actorId, doc.recordId!);
    const hitRecord = prepared.timeline.find(entry => entry.id === doc.recordId)!;
    const choices = calculatorBuffChoices(prepared, doc.actorId, hitRecord.damage!, 0, doc.recordId!);

    const selected = findBuildHit(odetteActor, stellarHit.ref);
    const extraFields = calculatorMainPageEventFields(selected, doc.actorId, 6);
    expect(extraFields.some(f => f.key === 'stellarAttachments')).toBe(false);
    const mainKeys = calculatorMainPageFactKeys(selected, 6);
    expect(mainKeys.has('stellarAttachments')).toBe(false);

    // Polar field should be presented under 共鸣与场景 with its 0..12 layer stack stepper and no orphan 本击条件 group.
    const fields = testFactFields(prepared, doc.actorId, hitRecord.damage!, choices);
    const groups = buildCalculatorBuffCards({
      choices,
      current: hitRecord.damage!,
      changes: new Map(),
      fields,
      hitOwnerId: doc.actorId,
      actorNames: makeActorNames(prepared),
    });
    expect(groups.some(g => g.label === '本击条件')).toBe(false);
    const sceneGroup = groups.find(g => g.label === '共鸣与场景');
    expect(sceneGroup).toBeDefined();
    const polarCard = sceneGroup!.cards.find(c => c.primary.effect.id === 'reaction.stellar-conduct.polar-field');
    expect(polarCard).toBeDefined();
    expect(polarCard!.relevant).toBe(true);
    expect(polarCard!.primary.controls.stacks).toMatchObject({ key: 'stellarAttachments', max: 12, allowZero: true, defaultValue: 0 });
    expect(polarCard!.fields.some(f => f.key === 'stellarAttachments')).toBe(false);

    // Enabling 极星辉域 defaults to 0 layers (not 12), stays checked at 0 layers, fixes radiance='stellar-conduct', and hides any radiance dropdown.
    const draft = JSON.parse(JSON.stringify(hitRecord.damage!));
    const changes = new Map<string, boolean>();
    enableCalculatorBuff(polarCard!.primary, draft, {}, doc.actorId);
    changes.set(polarCard!.primary.id, true);
    expect(calculatorFactValue(draft, 'stellarAttachments', doc.actorId, { kind: 'event' })).toBe(0);
    expect(calculatorFactValue(draft, 'radiance', doc.actorId)).toBe('stellar-conduct');
    expect(buffConditionsMet(polarCard!.primary, draft)).toBe(true);

    const enabledGroups = buildCalculatorBuffCards({
      choices,
      current: draft,
      changes,
      fields,
      hitOwnerId: doc.actorId,
      actorNames: makeActorNames(prepared),
    });
    const enabledPolarCard = enabledGroups.find(g => g.label === '共鸣与场景')!
      .cards.find(c => c.primary.effect.id === 'reaction.stellar-conduct.polar-field')!;
    expect(enabledPolarCard.checked).toBe(true);
    expect(enabledPolarCard.fields.map(f => f.key)).toEqual(['stellarAttachments']);
  });

  it('classifies semantic palette tones aligned with formula factors, elements, reactions, and scopes', () => {
    expect(elementTone('cryo')).toBe('cryo');
    expect(elementTone('physical')).toBe('neutral');
    expect(elementTone(undefined)).toBe('neutral');

    expect(reactionTone('stellar-conduct', 'cryo')).toBe('cryo');
    expect(reactionTone('stellar-conduct', 'electro')).toBe('electro');
    expect(reactionTone('stellar-conduct')).toBe('neutral');
    expect(reactionTone('stellar-swirl', 'anemo')).toBe('anemo');
    expect(reactionTone('stellar-swirl', 'cryo')).toBe('cryo');
    expect(reactionTone('stellar-swirl')).toBe('neutral');
    expect(reactionTone('lunar-bloom')).toBe('dendro');
    expect(reactionTone('lunar-crystallize')).toBe('geo');
    expect(reactionTone('overloaded')).toBe('pyro');
    expect(reactionTone('overload')).toBe('pyro');
    expect(reactionTone('superconduct')).toBe('cryo');
    expect(reactionTone('swirl', 'pyro')).toBe('pyro');
    expect(reactionTone('swirl')).toBe('anemo');

    expect(hitChoiceTone({ element: 'pyro', group: 'skill' })).toBe('pyro');
    expect(hitChoiceTone({ element: 'physical', group: 'normal' })).toBe('neutral');
    expect(hitChoiceTone({ element: 'physical', group: 'scene' })).toBe('geo');

    expect(buffOriginTone({ category: 'character', originTag: '命座' })).toBe('electro');
    expect(buffOriginTone({ category: 'character', originTag: '天赋' })).toBe('hydro');
    expect(buffOriginTone({ category: 'character', originTag: '战技' })).toBe('hydro');
    expect(buffOriginTone({ category: 'weapon', originTag: '武器' })).toBe('geo');
    expect(buffOriginTone({ category: 'artifact', originTag: '圣遗物' })).toBe('dendro');
    expect(buffOriginTone({ category: 'resonance', originTag: '共鸣' })).toBe('anemo');
    expect(buffOriginTone({ category: 'resonance', originTag: '共鸣', icon: { kind: 'elements', id: 'pyro' } })).toBe('pyro');
    expect(buffOriginTone({ category: 'gleam', originTag: '满辉' })).toBe('anemo');

    expect(buffScopeInfo('team')).toEqual({ label: '全队', tone: 'anemo' });
    expect(buffScopeInfo('on-field')).toEqual({ label: '前台', tone: 'geo' });
    expect(buffScopeInfo('target')).toEqual({ label: '怪物', tone: 'pyro' });
    expect(buffScopeInfo('specific')).toEqual({ label: '特定', tone: 'hydro' });
    expect(buffScopeInfo('owner')).toBeUndefined();

    // Base / Core (anemo)
    expect(buffValueTone({ target: 'attribute.baseDamageBonus', modifiers: [{ id: 'm1', target: 'attribute.baseDamageBonus' }] })).toBe('anemo');
    expect(buffValueTone({ target: 'attribute.attackPercent', modifiers: [{ id: 'm1', target: 'attribute.attackPercent' }] })).toBe('anemo');
    expect(buffValueTone({ target: 'attribute.reaction.stellar-conduct.baseBonus', modifiers: [{ id: 'm1', target: 'attribute.reaction.stellar-conduct.baseBonus' }] })).toBe('anemo');
    expect(buffValueTone({ target: 'attribute.reaction.stellar-conduct.baseMultiplier', modifiers: [{ id: 'm1', target: 'attribute.reaction.stellar-conduct.baseMultiplier' }] })).toBe('anemo');
    // Bonus DMG (pyro)
    expect(buffValueTone({ target: 'attribute.damageBonus', modifiers: [{ id: 'm1', target: 'attribute.damageBonus' }] })).toBe('pyro');
    expect(buffValueTone({ target: 'attribute.cryoBonus', modifiers: [{ id: 'm1', target: 'attribute.cryoBonus' }] })).toBe('pyro');
    expect(buffValueTone({ target: 'target.ordinaryDamageReduction', modifiers: [{ id: 'm1', target: 'target.ordinaryDamageReduction' }] })).toBe('pyro');
    // Crit (geo)
    expect(buffValueTone({ target: 'attribute.critRate', modifiers: [{ id: 'm1', target: 'attribute.critRate' }] })).toBe('geo');
    expect(buffValueTone({ target: 'attribute.critDamage', modifiers: [{ id: 'm1', target: 'attribute.critDamage' }] })).toBe('geo');
    // Defense (hydro)
    expect(buffValueTone({ target: 'target.defenseReduction', modifiers: [{ id: 'm1', target: 'target.defenseReduction' }] })).toBe('hydro');
    expect(buffValueTone({ target: 'attribute.defenseIgnore', modifiers: [{ id: 'm1', target: 'attribute.defenseIgnore' }] })).toBe('hydro');
    // Resistance (cryo)
    expect(buffValueTone({ target: 'target.resistance.cryo', modifiers: [{ id: 'm1', target: 'target.resistance.cryo' }] })).toBe('cryo');
    // Reaction / EM (electro)
    expect(buffValueTone({ target: 'attribute.reaction.stellar-conduct.damageBonus', modifiers: [{ id: 'm1', target: 'attribute.reaction.stellar-conduct.damageBonus' }] })).toBe('electro');
    expect(buffValueTone({ target: 'attribute.elementalMastery', modifiers: [{ id: 'm1', target: 'attribute.elementalMastery' }] })).toBe('electro');
    // Elevation (dendro)
    expect(buffValueTone({ target: 'attribute.elevationFactor', modifiers: [{ id: 'm1', target: 'attribute.elevationFactor' }] })).toBe('dendro');
    expect(buffValueTone({ target: 'attribute.reaction.stellar-swirl.elevation', modifiers: [{ id: 'm1', target: 'attribute.reaction.stellar-swirl.elevation' }] })).toBe('dendro');
    // Irrelevant -> neutral
    expect(buffValueTone({ target: 'attribute.damageBonus', modifiers: [{ id: 'm1', target: 'attribute.damageBonus' }] }, false)).toBe('neutral');
  });

  it('assigns element/emblem icons for resonances and gleam and resolves live auto-scaled buff readouts', async () => {
    const [odette, mistsplitter, kaeya, xiangling, bennett, dullBlade, beginnersProtector, inazumaChar] = await Promise.all([
      getCharacter('odette'),
      getWeapon('mistsplitterreforged'),
      getCharacter('kaeya'),
      getCharacter('xiangling'),
      getCharacter('bennett'),
      getWeapon('dullblade'),
      getWeapon('beginnersprotector'),
      getCharacter('diona'),
    ]);

    // 1. Pyro resonance in 2-pyro party + Cryo resonance + Gleam icon checks.
    const pyroTeam = [
      await buildActor(xiangling, beginnersProtector),
      await buildActor(bennett, dullBlade, { constellation: 6 }),
      await buildActor(odette, mistsplitter),
      await buildActor(inazumaChar, await getWeapon('huntersbow')),
    ];
    const resProj = makeProjectWithHit(pyroTeam, 0);
    const resChoices = calculatorBuffChoices(resProj.project, resProj.ownerId, resProj.damage, 0, resProj.recordId);
    const pyroRes = resChoices.find(c => c.effect.id === 'resonance.pyro')!;
    const cryoRes = resChoices.find(c => c.effect.id === 'resonance.cryo')!;
    expect(pyroRes.icon).toEqual({ kind: 'elements', id: 'pyro' });
    expect(buffOriginTone(pyroRes)).toBe('pyro');
    expect(cryoRes.icon).toEqual({ kind: 'elements', id: 'cryo' });
    expect(buffOriginTone(cryoRes)).toBe('cryo');

    // Distinct 4-element party -> Protective Canopy resonance uses crystal-link-all buff icon.
    const canopyTeam = [
      await buildActor(xiangling, beginnersProtector),
      await buildActor(kaeya, dullBlade),
      await buildActor(await getCharacter('lisa'), await getWeapon('apprenticesnotes')),
      await buildActor(await getCharacter('noelle'), await getWeapon('wastergreatsword')),
    ];
    const canopyProj = makeProjectWithHit(canopyTeam, 0);
    const canopyChoices = calculatorBuffChoices(canopyProj.project, canopyProj.ownerId, canopyProj.damage, 0, canopyProj.recordId);
    const canopyRes = canopyChoices.find(c => c.effect.id === 'resonance.protectiveCanopy');
    if (canopyRes) {
      expect(canopyRes.icon).toEqual({ kind: 'buffs', id: 'crystal-link-all' });
      expect(buffOriginTone(canopyRes)).toBe('anemo');
    }

    // 2. Odette A4 & Blessing avoid nested parentheses and compute live auto values + readouts.
    const odetteActor = await buildActor(odette, mistsplitter);
    const odetteProj = makeProjectWithHit([odetteActor], 0, 'odette.skill.param6');
    const odetteChoices = overlayBuiltinBuffNotes(
      calculatorBuffChoices(odetteProj.project, odetteProj.ownerId, odetteProj.damage, 0, odetteProj.recordId),
      odetteProj.project,
    );
    const odetteA4 = odetteChoices.find(c => c.effect.id === 'odette.a1.overstreamed-attack')!;
    const odetteBlessing = odetteChoices.find(c => c.effect.id === 'odette.reaction-blessing')!;
    expect(odetteA4.description).not.toMatch(/（[^）]*（/);
    expect(odetteBlessing.description).not.toMatch(/（[^）]*（/);

    const odettePanel = resolveEquipmentPanel(odetteActor);
    const panelAtk = odettePanel.stats.attack!;
    const expectedMult = Math.min(1.3, 1 + Math.max(0, panelAtk - 1000) * 0.00015);
    const expectedMultStr = expectedMult.toLocaleString('zh-CN', { useGrouping: false, maximumFractionDigits: 3 });
    const expectedBonusPct = Math.min(14, (panelAtk / 100) * 0.7).toLocaleString('zh-CN', { useGrouping: false, maximumFractionDigits: 2 });

    const odetteGroups = buildCalculatorBuffCards({
      choices: odetteChoices,
      current: odetteProj.damage,
      changes: new Map(),
      fields: testFactFields(odetteProj.project, odetteProj.ownerId, odetteProj.damage, odetteChoices),
      hitOwnerId: odetteProj.ownerId,
      actorNames: makeActorNames(odetteProj.project),
      actorPanels: new Map([[odetteProj.ownerId, odettePanel]]),
    });
    const odetteCards = odetteGroups.flatMap(g => g.cards);
    const a4Card = odetteCards.find(c => c.primary.effect.id === 'odette.a1.overstreamed-attack')!;
    const blessingCard = odetteCards.find(c => c.primary.effect.id === 'odette.reaction-blessing')!;
    expect(a4Card.valueText).toContain(`×${expectedMultStr}`);
    expect(a4Card.valueText).toContain('上限 ×1.3');
    expect(a4Card.autoReadouts).toEqual([
      { label: '当前攻击力', value: Math.round(panelAtk).toLocaleString('zh-CN', { useGrouping: false, maximumFractionDigits: 0 }) },
    ]);
    expect(blessingCard.valueText).toContain(`+${expectedBonusPct}%`);
    expect(blessingCard.valueText).toContain('上限 14%');
    expect(blessingCard.autoReadouts).toEqual([
      { label: '当前攻击力', value: Math.round(panelAtk).toLocaleString('zh-CN', { useGrouping: false, maximumFractionDigits: 0 }) },
    ]);

    // 3. Bennett Q + C1 sums multiple `effectValues` modifiers for the same target into a single readout.
    const bennettActor = await buildActor(bennett, dullBlade, { constellation: 6 });
    const bProj = makeProjectWithHit([bennettActor], 0, 'bennett.burst.param1');
    const bChoices = calculatorBuffChoices(bProj.project, bProj.ownerId, bProj.damage, 0, bProj.recordId);
    const bennettQ = bChoices.find(c => c.effect.id === 'bennett.inspiration')!;
    const bPanel: AttributePanel = resolveEquipmentPanel(bennettActor);
    enableCalculatorBuff(bennettQ, bProj.damage, {}, bProj.ownerId);
    const fakeResult = {
      status: 'exact',
      value: 1000,
      baseDamage: 1000,
      parts: { attack: 1000, multiplier: 1, bonus: 1, crit: 1, defense: 0.5, resistance: 0.9 },
      scaling: [],
      panel: {
        ...bPanel,
        effectValues: bennettQ.modifiers.map((mod, idx) => ({
          instanceId: bennettQ.id,
          modifierId: mod.id,
          value: idx === 0 ? 500 : 120,
          unit: 'attack',
        })),
      },
    } as unknown as DamageResult;

    const bGroups = buildCalculatorBuffCards({
      choices: bChoices,
      current: bProj.damage,
      changes: new Map([[bennettQ.id, true]]),
      fields: testFactFields(bProj.project, bProj.ownerId, bProj.damage, bChoices),
      hitOwnerId: bProj.ownerId,
      actorNames: makeActorNames(bProj.project),
      realResult: fakeResult,
      actorPanels: new Map([[bProj.ownerId, bPanel]]),
    });
    const bennettCard = bGroups.flatMap(g => g.cards).find(c => c.primary.effect.id === 'bennett.inspiration')!;
    expect(bennettCard.valueText).toBe('攻击力 +620');
    expect(bennettCard.autoReadouts?.[0].label).toBe('基础攻击力');
  });

  it('formats attribute-conversion weapons (PJC and Homa) with live auto-readouts and loads Vesna curated buffs', async () => {
    const [kaeya, xiangling, vesna, pjc, homa, dullBlade] = await Promise.all([
      getCharacter('kaeya'),
      getCharacter('xiangling'),
      getCharacter('vesna'),
      getWeapon('primordialjadecutter'),
      getWeapon('staffofhoma'),
      getWeapon('dullblade'),
    ]);

    // 1. Primordial Jade Cutter: shows exact 1.2% HP conversion + live ATK + 当前生命值 readout.
    const kaeyaActor = await buildActor(kaeya, pjc, { refinement: 1 });
    const kProj = makeProjectWithHit([kaeyaActor], 0, 'kaeya.normal.param1');
    const kChoices = calculatorBuffChoices(kProj.project, kProj.ownerId, kProj.damage, 0, kProj.recordId);
    const pjcBuff = kChoices.find(c => c.effect.id === 'primordialjadecutter.hp-to-attack.attack')!;
    expect(pjcBuff.description).toBe('攻击力 +生命值 × 1.2%');
    expect(pjcBuff.autoNote).toContain('1.2%');
    expect(pjcBuff.intro).toBeTruthy();
    const kPanel = resolveEquipmentPanel(kaeyaActor);
    const kGroups = buildCalculatorBuffCards({
      choices: kChoices,
      current: kProj.damage,
      changes: new Map(),
      fields: testFactFields(kProj.project, kProj.ownerId, kProj.damage, kChoices),
      hitOwnerId: kProj.ownerId,
      actorNames: makeActorNames(kProj.project),
      actorPanels: new Map([[kProj.ownerId, kPanel]]),
    });
    const pjcCard = kGroups.flatMap(g => g.cards).find(c => c.primary.effect.id === 'primordialjadecutter.hp-to-attack.attack')!;
    const expectedPjcAtk = (kPanel.stats.hp! * 0.012).toLocaleString('zh-CN', { useGrouping: false, maximumFractionDigits: 1 });
    expect(pjcCard.valueText).toBe(`攻击力 +${expectedPjcAtk}`);
    expect(pjcCard.autoReadouts).toEqual([
      { label: '当前生命值', value: Math.round(kPanel.stats.hp!).toLocaleString('zh-CN', { useGrouping: false, maximumFractionDigits: 0 }) },
    ]);

    // 2. Staff of Homa: switches preview cleanly between full HP (0.8%) and low HP (<50%, 1.8%).
    const xlActor = await buildActor(xiangling, homa, { refinement: 1 });
    const hProj = makeProjectWithHit([xlActor], 0, 'xiangling.normal.param1');
    const hChoices = calculatorBuffChoices(hProj.project, hProj.ownerId, hProj.damage, 0, hProj.recordId);
    const homaBuff = hChoices.find(c => c.effect.id === 'staffofhoma.hp-to-attack.attack')!;
    expect(homaBuff.description).toBe('攻击力 +生命值 × 0.8%（生命低于 50% 额外 +1%）');
    const xlPanel = resolveEquipmentPanel(xlActor);
    const hpVal = xlPanel.stats.hp!;
    const fullAtk = (hpVal * 0.008).toLocaleString('zh-CN', { useGrouping: false, maximumFractionDigits: 1 });
    const lowAtk = (hpVal * 0.018).toLocaleString('zh-CN', { useGrouping: false, maximumFractionDigits: 1 });
    const fullGroups = buildCalculatorBuffCards({
      choices: hChoices,
      current: hProj.damage,
      changes: new Map(),
      fields: testFactFields(hProj.project, hProj.ownerId, hProj.damage, hChoices),
      hitOwnerId: hProj.ownerId,
      actorNames: makeActorNames(hProj.project),
      actorPanels: new Map([[hProj.ownerId, xlPanel]]),
    });
    expect(fullGroups.flatMap(g => g.cards).find(c => c.primary.effect.id === homaBuff.effect.id)!.valueText).toBe(`攻击力 +${fullAtk}`);

    const lowDamage: DamageRequest = { ...hProj.damage, facts: [] };
    putHitFact(lowDamage.facts!, { kind: 'actor', id: hProj.ownerId }, 'hpRatio', { kind: 'quantity', unit: 'scalar', value: 0.4 }, 'explicit');
    const lowGroups = buildCalculatorBuffCards({
      choices: hChoices,
      current: lowDamage,
      changes: new Map(),
      fields: testFactFields(hProj.project, hProj.ownerId, lowDamage, hChoices),
      hitOwnerId: hProj.ownerId,
      actorNames: makeActorNames(hProj.project),
      actorPanels: new Map([[hProj.ownerId, xlPanel]]),
    });
    expect(lowGroups.flatMap(g => g.cards).find(c => c.primary.effect.id === homaBuff.effect.id)!.valueText).toBe(`攻击力 +${lowAtk}`);

    // 3. Vesna curated `calculator.buffs`: all 7 merged entries present with clean aliases, notes, and zero middle dots.
    const vesnaEntries = Object.entries(vesna.metadata.calculator?.buffs ?? {});
    expect(vesnaEntries.length).toBe(7);
    for (const [id, meta] of vesnaEntries) {
      expect(meta.alias, id).toBeTruthy();
      expect(stripRichText(meta.note ?? ''), id).not.toBe('');
      expect(stripRichText(meta.note ?? ''), id).not.toContain(' · ');
    }
    const vesnaActor = await buildActor(vesna, dullBlade, { constellation: 6 });
    const vProj = makeProjectWithHit([vesnaActor], 0, 'vesna.skill.param5');
    const vChoices = overlayBuiltinBuffNotes(calculatorBuffChoices(vProj.project, vProj.ownerId, vProj.damage, 0, vProj.recordId), vProj.project);
    const vBlessing = vChoices.find(c => c.effect.id === 'vesna.linchpin-base.effect')!;
    expect(vBlessing.alias).toBe('薇斯纳星耀祝礼');
    expect(stripRichText(vBlessing.intro ?? '')).toContain('0.7%');

    // 4. Origin tags ('天赋', '命座', '圣遗物'), normalized scopes ('前台', '怪物', '特定', '全队'), per-stack wording, and locked state.
    const [odette, blizzard, bennett, ganyu, huntersBow, skywardBlade] = await Promise.all([
      getCharacter('odette'),
      getArtifactSet('blizzardstrayer'),
      getCharacter('bennett'),
      getCharacter('ganyu'),
      getWeapon('huntersbow'),
      getWeapon('skywardblade'),
    ]);
    const odetteFull = await buildActor(odette, pjc, { set: blizzard, pieces: 4, constellation: 6 });
    const bennettFull = await buildActor(bennett, skywardBlade, { constellation: 6 });
    const ganyuFull = await buildActor(ganyu, huntersBow, { constellation: 4 });
    const scopeProj = makeProjectWithHit([odetteFull, bennettFull, ganyuFull], 0, 'odette.skill.param6');
    const scopeChoices = calculatorBuffChoices(scopeProj.project, scopeProj.ownerId, scopeProj.damage, 0, scopeProj.recordId);
    const scopeGroups = buildCalculatorBuffCards({
      choices: scopeChoices,
      current: scopeProj.damage,
      changes: new Map(),
      fields: testFactFields(scopeProj.project, scopeProj.ownerId, scopeProj.damage, scopeChoices),
      hitOwnerId: scopeProj.ownerId,
      actorNames: makeActorNames(scopeProj.project),
    });
    const scopeCards = scopeGroups.flatMap(g => g.cards);

    const a1Card = scopeCards.find(c => c.primary.effect.id === 'odette.a1.overstreamed-attack')!;
    const c2Card = scopeCards.find(c => c.primary.effect.id === 'odette.c2.mirror-shred-electro')!;
    const blessingTeamCard = scopeCards.find(c => c.primary.effect.id === 'odette.reaction-blessing')!;
    const splendorReactionCard = scopeCards.find(c => c.primary.effect.id === 'odette.a1.splendor-reaction-damage')!;
    const splendorAttackCard = scopeCards.find(c => c.primary.effect.id === 'odette.c2.splendor-attack')!;
    const splendorElevationCard = scopeCards.find(c => c.primary.effect.id === 'odette.c6-splendor-elevation')!;
    const bennettQCard = scopeCards.find(c => c.primary.effect.id === 'bennett.inspiration')!;
    const blizzardScopeCard = scopeCards.find(c => c.key === `tier:${scopeProj.ownerId}:blizzardstrayer`)!;
    const pjcLockedCard = scopeCards.find(c => c.primary.effect.id === 'primordialjadecutter.hp-to-attack.attack')!;

    const vesnaOdetteProj = makeProjectWithHit([vesnaActor, odetteFull], 0, 'vesna.skill.param5');
    const vesnaOdetteChoices = calculatorBuffChoices(vesnaOdetteProj.project, vesnaOdetteProj.ownerId, vesnaOdetteProj.damage, 0, vesnaOdetteProj.recordId);
    const vesnaOdetteCards = buildCalculatorBuffCards({
      choices: vesnaOdetteChoices,
      current: vesnaOdetteProj.damage,
      changes: new Map(),
      fields: testFactFields(vesnaOdetteProj.project, vesnaOdetteProj.ownerId, vesnaOdetteProj.damage, vesnaOdetteChoices),
      hitOwnerId: vesnaOdetteProj.ownerId,
      actorNames: makeActorNames(vesnaOdetteProj.project),
    }).flatMap(g => g.cards);
    const c4SharedCard = vesnaOdetteCards.find(c => c.primary.effect.id === 'odette.c4.swan-dream-shared')!;

    expect(a1Card.primary.originTag).toBe('天赋');
    expect(c2Card.primary.originTag).toBe('命座');
    expect(blizzardScopeCard.primary.originTag).toBe('圣遗物');
    expect(bennettQCard.primary.recipientScope).toBe('on-field');
    expect(c2Card.primary.recipientScope).toBe('target');
    expect(c4SharedCard.primary.recipientScope).toBe('specific');
    expect(splendorReactionCard.primary.recipientScope).toBe('specific');
    expect(splendorAttackCard.primary.recipientScope).toBe('specific');
    expect(splendorElevationCard.primary.recipientScope).toBe('specific');
    expect(blessingTeamCard.primary.recipientScope).toBe('team');
    expect(a1Card.inherent).toBe(true);
    expect((a1Card.inherent && a1Card.checked)).toBe(true);
    expect((pjcLockedCard.inherent && pjcLockedCard.checked)).toBe(true);
    expect((blizzardScopeCard.inherent && blizzardScopeCard.checked)).toBe(false);
    expect((bennettQCard.inherent && bennettQCard.checked)).toBe(false);

    const disabledA1Card = buildCalculatorBuffCards({
      choices: scopeChoices,
      current: scopeProj.damage,
      changes: new Map([[a1Card.primary.id, false]]),
      fields: testFactFields(scopeProj.project, scopeProj.ownerId, scopeProj.damage, scopeChoices),
      hitOwnerId: scopeProj.ownerId,
      actorNames: makeActorNames(scopeProj.project),
    }).flatMap(g => g.cards).find(c => c.primary.effect.id === 'odette.a1.overstreamed-attack')!;
    expect(disabledA1Card.inherent).toBe(true);
    expect(disabledA1Card.checked).toBe(false);
    expect((disabledA1Card.inherent && disabledA1Card.checked)).toBe(false);

    const reenabledA1Card = buildCalculatorBuffCards({
      choices: scopeChoices,
      current: scopeProj.damage,
      changes: new Map([[a1Card.primary.id, true]]),
      fields: testFactFields(scopeProj.project, scopeProj.ownerId, scopeProj.damage, scopeChoices),
      hitOwnerId: scopeProj.ownerId,
      actorNames: makeActorNames(scopeProj.project),
    }).flatMap(g => g.cards).find(c => c.primary.effect.id === 'odette.a1.overstreamed-attack')!;
    expect(reenabledA1Card.inherent).toBe(true);
    expect(reenabledA1Card.checked).toBe(true);
    expect((reenabledA1Card.inherent && reenabledA1Card.checked)).toBe(true);

    for (const choice of vChoices) {
      expect(choice.description, choice.id).not.toContain('+每层');
      expect(choice.description, choice.id).not.toContain('-每层');
    }
    const vDiscipline = vChoices.find(c => c.effect.id === 'vesna.discipline.effect')!;
    expect(vDiscipline.description).toMatch(/^每层 .+ \+/);
  });

  it('handles Alyosha C0/C6 Hunter Precision 1/2 tiers, C6 mastery toggle, and A4 ER readout accurately', async () => {
    const [alyosha, sandrone, beginnersProtector, wasterGreatsword] = await Promise.all([
      getCharacter('alyosha'),
      getCharacter('sandrone'),
      getWeapon('beginnersprotector'),
      getWeapon('wastergreatsword'),
    ]);

    const c0Team = [
      await buildActor(sandrone, wasterGreatsword, { constellation: 0 }),
      await buildActor(alyosha, beginnersProtector, { constellation: 0 }),
    ];
    const c0Proj = makeProjectWithHit(c0Team, 0, 'sandrone.normal.param6');
    c0Proj.project.enemy = defaultEnemy();
    const c0Choices = overlayBuiltinBuffNotes(
      calculatorBuffChoices(c0Proj.project, c0Proj.ownerId, c0Proj.damage, 0, c0Proj.recordId),
      c0Proj.project,
    );
    expect(c0Choices.some(c => c.effect.id === 'alyosha.c6.hunter-precision-mastery')).toBe(false);

    const c0Draft = JSON.parse(JSON.stringify(c0Proj.damage)) as DamageRequest;
    const c0InitCards = buildCalculatorBuffCards({
      choices: c0Choices,
      current: c0Draft,
      changes: new Map(),
      fields: testFactFields(c0Proj.project, c0Proj.ownerId, c0Draft, c0Choices),
      hitOwnerId: c0Proj.ownerId,
      actorNames: makeActorNames(c0Proj.project),
    }).flatMap(g => g.cards);
    const c0T1 = c0InitCards.find(c => c.primary.effect.id === 'alyosha.t1.hunter-precision-attack')!;
    const c0A2 = c0InitCards.find(c => c.primary.effect.id === 'alyosha.a2.stellar-conduct')!;
    expect(c0T1.tiers).toBeUndefined();
    expect(c0A2.tiers).toBeUndefined();

    enableCalculatorBuff(c0T1.primary, c0Draft, {}, c0Proj.ownerId);
    enableCalculatorBuff(c0A2.primary, c0Draft, {}, c0Proj.ownerId);
    const c0Changes = new Map<string, boolean>([
      [c0T1.primary.id, true],
      [c0A2.primary.id, true],
    ]);
    const c0EnabledCards = buildCalculatorBuffCards({
      choices: c0Choices,
      current: c0Draft,
      changes: c0Changes,
      fields: testFactFields(c0Proj.project, c0Proj.ownerId, c0Draft, c0Choices),
      hitOwnerId: c0Proj.ownerId,
      actorNames: makeActorNames(c0Proj.project),
    }).flatMap(g => g.cards);
    expect(c0EnabledCards.find(c => c.primary.effect.id === 'alyosha.t1.hunter-precision-attack')).toMatchObject({ checked: true, fields: [] });
    expect(c0EnabledCards.find(c => c.primary.effect.id === 'alyosha.a2.stellar-conduct')).toMatchObject({ checked: true, fields: [] });

    // C6 Alyosha supporting Sandrone's Stellar Conduct hit.
    const c6Team = [
      await buildActor(sandrone, wasterGreatsword, { constellation: 0 }),
      await buildActor(alyosha, beginnersProtector, { constellation: 6 }),
    ];
    const c6Proj = makeProjectWithHit(c6Team, 0, 'sandrone.normal.param6');
    c6Proj.project.enemy = defaultEnemy();
    const c6Choices = overlayBuiltinBuffNotes(
      calculatorBuffChoices(c6Proj.project, c6Proj.ownerId, c6Proj.damage, 0, c6Proj.recordId),
      c6Proj.project,
    );
    const c6Fields = testFactFields(c6Proj.project, c6Proj.ownerId, c6Proj.damage, c6Choices);
    const c6InitCards = buildCalculatorBuffCards({
      choices: c6Choices,
      current: c6Proj.damage,
      changes: new Map(),
      fields: c6Fields,
      hitOwnerId: c6Proj.ownerId,
      actorNames: makeActorNames(c6Proj.project),
    }).flatMap(g => g.cards);

    const t1Init = c6InitCards.find(c => c.primary.effect.id === 'alyosha.t1.hunter-precision-attack')!;
    const a2Init = c6InitCards.find(c => c.primary.effect.id === 'alyosha.a2.stellar-conduct')!;
    const c6Init = c6InitCards.find(c => c.primary.effect.id === 'alyosha.c6.hunter-precision-mastery')!;
    expect(t1Init.valueText).toBe('攻击力 +25.016%（满层 +50.032%）');
    expect(t1Init.tiers?.map(t => t.label)).toEqual(['1层 +25.016%', '2层 +50.032%']);
    expect(t1Init.defaultTierId).toBe(t1Init.tiers![1].id);
    expect(a2Init.valueText).toBe('星超导伤害加成 +20%（满层 +40%）');
    expect(a2Init.tiers?.map(t => t.label)).toEqual(['1层 +20%', '2层 +40%']);
    expect(c6Init.checked).toBe(false);

    // Enable T1, A2, and C6 mastery (defaults to 2 stacks, hiding redundant stack steppers).
    const c6Draft = JSON.parse(JSON.stringify(c6Proj.damage)) as DamageRequest;
    enableCalculatorBuff(t1Init.primary, c6Draft, {}, c6Proj.ownerId);
    enableCalculatorBuff(a2Init.primary, c6Draft, {}, c6Proj.ownerId);
    enableCalculatorBuff(c6Init.primary, c6Draft, {}, c6Proj.ownerId);
    const c6Changes = new Map<string, boolean>([
      [t1Init.primary.id, true],
      [a2Init.primary.id, true],
      [c6Init.primary.id, true],
    ]);
    const stackFieldKey = JSON.stringify([{ kind: 'actor', id: c6Proj.ownerId }, 'alyosha.hunterPrecisionStacks']);
    expect(t1Init.primary.controls.fieldMaxes?.[stackFieldKey]).toBe(2);

    const tier2Cards = buildCalculatorBuffCards({
      choices: c6Choices,
      current: c6Draft,
      changes: c6Changes,
      fields: testFactFields(c6Proj.project, c6Proj.ownerId, c6Draft, c6Choices),
      hitOwnerId: c6Proj.ownerId,
      actorNames: makeActorNames(c6Proj.project),
    }).flatMap(g => g.cards);
    expect(tier2Cards.find(c => c.primary.effect.id === 'alyosha.t1.hunter-precision-attack')).toMatchObject({
      checked: true,
      activeTierId: t1Init.tiers![1].id,
      valueText: '攻击力 +50.032%',
      fields: [],
    });
    expect(tier2Cards.find(c => c.primary.effect.id === 'alyosha.a2.stellar-conduct')).toMatchObject({
      checked: true,
      activeTierId: a2Init.tiers![1].id,
      valueText: '星超导伤害加成 +40%',
      fields: [],
    });
    expect(tier2Cards.find(c => c.primary.effect.id === 'alyosha.c6.hunter-precision-mastery')).toMatchObject({
      checked: true,
      fields: [],
    });

    const evalWithState = (draft: DamageRequest, changes: ReadonlyMap<string, boolean>) => {
      const clonedProj: Project = JSON.parse(JSON.stringify(c6Proj.project));
      const clonedDamage: DamageRequest = JSON.parse(JSON.stringify(draft));
      const selected = resolveBuffSelection(c6Choices, clonedDamage, {}, c6Proj.ownerId, changes);
      const applied = applyCalculatorBuffs(clonedProj, clonedDamage, c6Choices, selected, 0, c6Proj.recordId);
      clonedDamage.effectApplications = applied.applications;
      applied.project.timeline.find(r => r.id === c6Proj.recordId)!.damage = clonedDamage;
      const prepared = prepareCalculatorEvaluationProject(applied.project, c6Proj.ownerId, c6Proj.recordId);
      const evaluated = evaluateTimeline(prepared);
      const point = evaluated.points.find(p => p.id === c6Proj.recordId)!;
      expect(evaluated.diagnostics.filter(d => d.code === 'unknown' || d.code === 'invalid-input')).toEqual([]);
      return { prepared, point };
    };

    // Baseline (0 stacks): neither T1 nor A2 nor C6 enabled.
    const baseEval = evalWithState(c6Proj.damage, new Map());

    // 2 stacks (T1 + A2 + C6).
    const tier2Eval = evalWithState(c6Draft, c6Changes);
    const sandroneBaseAtk = tier2Eval.point.real!.panel.baseStats!.attack!;
    const tier2AtkGain = tier2Eval.point.real!.panel.stats.attack! - baseEval.point.real!.panel.stats.attack!;
    expect(tier2AtkGain).toBeCloseTo(sandroneBaseAtk * 0.50032, 4);
    expect(tier2Eval.point.real!.panel.attributes!['reaction.stellar-conduct.damageBonus']! - baseEval.point.real!.panel.attributes!['reaction.stellar-conduct.damageBonus']!).toBeCloseTo(0.4, 6);
    expect(tier2Eval.point.real!.panel.stats.elementalMastery! - baseEval.point.real!.panel.stats.elementalMastery!).toBeCloseTo(100 + tier2AtkGain * 0.08, 6);

    // Switch to 1 stack: T1 & A2 stay checked at 1-stack values, C6 mastery drops off.
    const tier1Draft = JSON.parse(JSON.stringify(c6Draft)) as DamageRequest;
    for (const setting of t1Init.tiers![0].facts) {
      setCalculatorFact(tier1Draft, setting, t1Init.primary.ownerId);
    }
    expect(buffConditionsMet(c6Init.primary, tier1Draft)).toBe(false);
    const tier1Changes = new Map<string, boolean>([
      [t1Init.primary.id, true],
      [a2Init.primary.id, true],
    ]);
    const tier1Eval = evalWithState(tier1Draft, tier1Changes);
    expect(tier1Eval.point.value!).toBeGreaterThan(baseEval.point.value!);
    expect(tier2Eval.point.value!).toBeGreaterThan(tier1Eval.point.value!);
    const tier1AtkGain = tier1Eval.point.real!.panel.stats.attack! - baseEval.point.real!.panel.stats.attack!;
    expect(tier1AtkGain).toBeCloseTo(sandroneBaseAtk * 0.25016, 4);
    expect(tier1Eval.point.real!.panel.attributes!['reaction.stellar-conduct.damageBonus']! - baseEval.point.real!.panel.attributes!['reaction.stellar-conduct.damageBonus']!).toBeCloseTo(0.2, 6);
    expect(tier1Eval.point.real!.panel.stats.elementalMastery! - baseEval.point.real!.panel.stats.elementalMastery!).toBeCloseTo(tier1AtkGain * 0.08, 6);

    // Re-open buff choices on the prepared 1-stack project: T1 & A2 remain checked at 1层!
    const reopenedDamage = tier1Eval.prepared.timeline.find(r => r.id === c6Proj.recordId)!.damage!;
    const reopenedChoices = overlayBuiltinBuffNotes(
      calculatorBuffChoices(tier1Eval.prepared, c6Proj.ownerId, reopenedDamage, 0, c6Proj.recordId),
      tier1Eval.prepared,
    );
    const reopenedCards = buildCalculatorBuffCards({
      choices: reopenedChoices,
      current: reopenedDamage,
      changes: new Map(),
      fields: testFactFields(tier1Eval.prepared, c6Proj.ownerId, reopenedDamage, reopenedChoices),
      hitOwnerId: c6Proj.ownerId,
      actorNames: makeActorNames(tier1Eval.prepared),
    }).flatMap(g => g.cards);
    expect(reopenedCards.find(c => c.primary.effect.id === 'alyosha.t1.hunter-precision-attack')).toMatchObject({
      checked: true,
      activeTierId: t1Init.tiers![0].id,
      valueText: '攻击力 +25.016%',
      fields: [],
    });
    expect(reopenedCards.find(c => c.primary.effect.id === 'alyosha.a2.stellar-conduct')).toMatchObject({
      checked: true,
      activeTierId: a2Init.tiers![0].id,
      valueText: '星超导伤害加成 +20%',
      fields: [],
    });

    // Self burst hit: A4 ER conversion is locked & inherent with updated alias; C6 EM stays dimmed inside Alyosha's group.
    const selfActor = await buildActor(alyosha, beginnersProtector, { constellation: 6 });
    const selfProj = makeProjectWithHit([selfActor], 0, 'alyosha.burst.param1');
    selfProj.project.enemy = defaultEnemy();
    const selfChoices = overlayBuiltinBuffNotes(
      calculatorBuffChoices(selfProj.project, selfProj.ownerId, selfProj.damage, 0, selfProj.recordId),
      selfProj.project,
    );
    const selfPanel = resolveEquipmentPanel(selfActor);
    const selfGroups = buildCalculatorBuffCards({
      choices: selfChoices,
      current: selfProj.damage,
      changes: new Map(),
      fields: testFactFields(selfProj.project, selfProj.ownerId, selfProj.damage, selfChoices),
      hitOwnerId: selfProj.ownerId,
      actorNames: makeActorNames(selfProj.project),
      actorPanels: new Map([[selfProj.ownerId, selfPanel]]),
    });
    expect(selfGroups.find(g => g.id === 'other')).toBeUndefined();
    const selfActorGroup = selfGroups.find(g => g.id === `actor:${selfProj.ownerId}`)!;
    expect(selfActorGroup).toBeDefined();
    expect(selfActorGroup.defaultExpanded).toBe(true);
    const a4Index = selfActorGroup.cards.findIndex(c => c.primary.effect.id === 'alyosha.a1.recharge-damage');
    const c6MasteryIndex = selfActorGroup.cards.findIndex(c => c.primary.effect.id === 'alyosha.c6.hunter-precision-mastery');
    expect(a4Index).toBeGreaterThanOrEqual(0);
    expect(c6MasteryIndex).toBeGreaterThan(a4Index);
    expect(selfActorGroup.cards[c6MasteryIndex].relevant).toBe(false);
    const a4Card = selfActorGroup.cards[a4Index];
    expect(a4Card.primary.alias).toBe('充能转EQ增伤');
    expect(a4Card.inherent).toBe(true);
    expect((a4Card.inherent && a4Card.checked)).toBe(true);
  });

  it('resolves hover readouts for guaranteed-trigger 4pc Noblesse Oblige alongside 2pc Noblesse on burst hits', async () => {
    const [alyosha, favonius, noblesse] = await Promise.all([
      getCharacter('alyosha'),
      getWeapon('favoniuslance'),
      getArtifactSet('noblesseoblige'),
    ]);
    const alyoshaNoblesse = await buildActor(alyosha, favonius, { set: noblesse, pieces: 4 });
    const burstProj = makeProjectWithHit([alyoshaNoblesse], 0, 'alyosha.burst.param1');
    burstProj.project.enemy = defaultEnemy();

    const rawBuffs = calculatorBuffChoices(burstProj.project, burstProj.ownerId, burstProj.damage, 0, burstProj.recordId);
    const noblesse2 = rawBuffs.find(b => b.effect.id === 'noblesseoblige.burst-bonus.bonus');
    const noblesse4 = rawBuffs.find(b => b.effect.id === 'noblesseoblige.burst-team-attack.team-attack');
    expect(noblesse2).toMatchObject({ checked: true, alias: '2宗室爆发增伤' });
    expect(noblesse4).toMatchObject({ checked: true, trigger: { guaranteed: true }, alias: '4宗室全队加攻' });

    const prepared = prepareCalculatorEvaluationProject(burstProj.project, burstProj.ownerId, burstProj.recordId);
    const evaluated = evaluateTimeline(prepared);
    const point = evaluated.points.find(p => p.id === burstProj.recordId)!;
    const readouts = calculatorBuffReadouts(point.real, rawBuffs);

    expect(readouts.get(noblesse2!.id)).toEqual([['阿罗夏 / 2宗室爆发增伤 伤害加成', '20%']]);
    expect(readouts.get(noblesse4!.id)).toEqual([['阿罗夏 / 4宗室全队加攻 攻击力加成', '20%']]);
  });

  it('covers Stellar-system buff card fixes across weapons, presets, priority dedupe, recipient HP, and sibling isolation', async () => {
    const [
      mitya,
      vesna,
      valeriy,
      vodyanitsa,
      qiqi,
      diona,
      cyno,
      beidou,
      starsealededict,
      dullBlade,
      beginnersProtector,
      wasterGreatsword,
      huntersBow,
    ] = await Promise.all([
      getCharacter('mitya'),
      getCharacter('vesna'),
      getCharacter('valeriy'),
      getCharacter('vodyanitsa'),
      getCharacter('qiqi'),
      getCharacter('diona'),
      getCharacter('cyno'),
      getCharacter('beidou'),
      getWeapon('starsealededict'),
      getWeapon('dullblade'),
      getWeapon('beginnersprotector'),
      getWeapon('wastergreatsword'),
      getWeapon('huntersbow'),
    ]);

    // 1. Starsealed Edict 3-layer crit damage preset + Mitya C1 cap evaluation (120 EM).
    const mityaActor = await buildActor(mitya, starsealededict, { constellation: 1, refinement: 1 });
    const mityaProj = makeProjectWithHit([mityaActor], 0, 'mitya.skill.param4');
    const mityaChoices = calculatorBuffChoices(mityaProj.project, mityaProj.ownerId, mityaProj.damage, 0, mityaProj.recordId);
    const torchCrit = mityaChoices.find(c => c.effect.id === 'starsealededict.torch-crit')!;
    const steadyMastery = mityaChoices.find(c => c.effect.id === 'mitya.a0.steady-mastery')!;
    expect(torchCrit.controls.stacks).toEqual({ key: 'starsealededict.torchLayers', max: 3 });
    expect(torchCrit.description).toContain('每层 暴击伤害 +12%');
    expect(torchCrit.description).toContain('上限 36%');
    enableCalculatorBuff(torchCrit, mityaProj.damage, {}, mityaProj.ownerId);
    expect(subjectFacts(mityaProj.damage.facts, { kind: 'actor', id: mityaProj.ownerId })?.['starsealededict.torchLayers']?.value?.value).toBe(3);
    expect(steadyMastery.description).toContain('上限 150');
    const mityaC0Actor = await buildActor(mitya, starsealededict, { constellation: 0, refinement: 1 });
    const mityaC0Proj = makeProjectWithHit([mityaC0Actor], 0, 'mitya.skill.param4');
    const mityaC0Choices = calculatorBuffChoices(mityaC0Proj.project, mityaC0Proj.ownerId, mityaC0Proj.damage, 0, mityaC0Proj.recordId);
    expect(mityaC0Choices.find(c => c.effect.id === 'mitya.a0.steady-mastery')!.description).toContain('上限 120');

    // 2. Vesna C4+: hit switching does not lock discipline buff; team-count uses 每名; A4/C4 dedupes cleanly.
    const vesnaActor = await buildActor(vesna, dullBlade, { constellation: 4 });
    const wodyActor = await buildActor(vodyanitsa, starsealededict, { constellation: 6 });
    const vOrdProj = makeProjectWithHit([vesnaActor, wodyActor], 0, 'vesna.skill.param4');
    const vOrdChoices = calculatorBuffChoices(vOrdProj.project, vOrdProj.ownerId, vOrdProj.damage, 0, vOrdProj.recordId);
    const vOrdDiscipline = vOrdChoices.find(c => c.effect.id === 'vesna.discipline.effect')!;
    const vOrdSelection = resolveBuffSelection([vOrdDiscipline], vOrdProj.damage, {}, vOrdProj.ownerId, new Map());
    expect(vOrdSelection.has(vOrdDiscipline.id)).toBe(false);

    const vSwirlProj = makeProjectWithHit([vesnaActor, wodyActor], 0, 'vesna.skill.param5');
    const vSwirlChoices = calculatorBuffChoices(vSwirlProj.project, vSwirlProj.ownerId, vSwirlProj.damage, 0, vSwirlProj.recordId);
    const vAttackBuff = vSwirlChoices.find(c => c.effect.id === 'vesna.party-composition.effect')!;
    expect(vAttackBuff.description).toContain('每名');
    expect(vAttackBuff.description).not.toContain('每层');
    const vCards = buildCalculatorBuffCards({
      choices: vSwirlChoices,
      current: vSwirlProj.damage,
      changes: new Map(),
      fields: testFactFields(vSwirlProj.project, vSwirlProj.ownerId, vSwirlProj.damage, vSwirlChoices),
      hitOwnerId: vSwirlProj.ownerId,
      actorNames: makeActorNames(vSwirlProj.project),
    }).flatMap(g => g.cards);
    expect(vCards.filter(c => c.primary.exclusive?.group === 'vesna.party-composition')).toHaveLength(1);

    // 3. Vodyanitsa Q baseMultiplier description + C6 relevant-only stellar-swirl card description.
    const vC6Song = vSwirlChoices.find(c => c.effect.id === 'vodyanitsa.c6-song-bonus')!;
    expect(vC6Song.description).toContain('星扩散');
    expect(vC6Song.description).not.toContain('冰元素');
    expect(vC6Song.description).not.toContain('水元素');
    const wodyBurstProj = makeProjectWithHit([wodyActor], 0, 'vodyanitsa.burst.param1');
    const wodyBurstChoices = calculatorBuffChoices(wodyBurstProj.project, wodyBurstProj.ownerId, wodyBurstProj.damage, 0, wodyBurstProj.recordId);
    const longSong = wodyBurstChoices.find(c => c.effect.id === 'vodyanitsa.long-song-damage')!;
    expect(longSong.description).toContain('×');
    expect(longSong.description).not.toContain('scalar');

    // 4. Valeriy C6 cannon-potency promotes preset facts cleanly.
    const valeriyActor = await buildActor(valeriy, dullBlade, { constellation: 6 });
    const cynoActor = await buildActor(cyno, beginnersProtector, { constellation: 6 });
    const valProj = makeProjectWithHit([cynoActor, valeriyActor], 0, 'cyno.skill.param1');
    const valChoices = calculatorBuffChoices(valProj.project, valProj.ownerId, valProj.damage, 0, valProj.recordId);
    const potencyBuff = valChoices.find(c => c.effect.id === 'valeriy.cannon-potency');
    expect(potencyBuff).toBeDefined();
    enableCalculatorBuff(potencyBuff!, valProj.damage, {}, valProj.ownerId);
    expect(calculatorBuffChecked(potencyBuff!, valProj.damage, true)).toBe(true);

    // 5. Qiqi C2 condition.any & Diona C6 recipient HP check.
    const qiqiActor = await buildActor(qiqi, dullBlade, { constellation: 2 });
    const dionaActor = await buildActor(diona, huntersBow, { constellation: 6 });
    const teamProj = makeProjectWithHit([cynoActor, qiqiActor, dionaActor, await buildActor(beidou, wasterGreatsword, { constellation: 6 })], 0, 'cyno.skill.param1');
    const qiqiSoloProj = makeProjectWithHit([qiqiActor, dionaActor], 0);
    const qChoices = calculatorBuffChoices(qiqiSoloProj.project, qiqiSoloProj.ownerId, qiqiSoloProj.damage, 0, qiqiSoloProj.recordId);
    const qiqiC2 = qChoices.find(c => c.effect.id === 'qiqi.c2.stellar-attack')!;
    expect(qiqiC2.controls.anyRequirements?.length).toBeGreaterThan(0);
    enableCalculatorBuff(qiqiC2, qiqiSoloProj.damage, {}, qiqiSoloProj.ownerId);
    expect(calculatorBuffChecked(qiqiC2, qiqiSoloProj.damage, true)).toBe(true);
    disableCalculatorBuff(qiqiC2, qiqiSoloProj.damage, {}, qiqiSoloProj.ownerId, qChoices, new Map([[qiqiC2.id, false]]), new Set([qiqiC2.id]), []);
    expect(calculatorBuffChecked(qiqiC2, qiqiSoloProj.damage, false)).toBe(false);

    const cynoDionaProj = makeProjectWithHit([cynoActor, dionaActor], 0, 'cyno.skill.param1');
    const dionaChoices = calculatorBuffChoices(cynoDionaProj.project, cynoDionaProj.ownerId, cynoDionaProj.damage, 0, cynoDionaProj.recordId);
    const dionaC6 = dionaChoices.find(c => c.effect.id === 'diona.c6.signature-mix')!;
    expect(dionaC6.controls.hp?.subject).toEqual({ kind: 'actor', id: cynoDionaProj.ownerId });
    putHitFact(cynoDionaProj.damage.facts ??= [], { kind: 'actor', id: cynoDionaProj.ownerId }, 'hpRatio', { kind: 'quantity', unit: 'scalar', value: 0.8 }, 'explicit');
    enableCalculatorBuff(dionaC6, cynoDionaProj.damage, {}, cynoDionaProj.ownerId);
    expect(calculatorBuffChecked(dionaC6, cynoDionaProj.damage, true)).toBe(true);

    // 6. Cryo Traveler frostglow label.
    expect(inputNames.frostglow).toBe('寒辉层数');

    // 7. Beidou sibling isolation when triggering beidou.burst.
    const teamChoices = calculatorBuffChoices(teamProj.project, teamProj.ownerId, teamProj.damage, 0, teamProj.recordId);
    const masteryBuff = teamChoices.find(c => c.effect.id === 'beidou.stormbreaker-stellar-mastery')!;
    const applied = applyCalculatorBuffs(teamProj.project, teamProj.damage, teamChoices, new Map([[masteryBuff.id, true]]), 0, teamProj.recordId);
    const afterChoices = calculatorBuffChoices(applied.project, teamProj.ownerId, teamProj.damage, 0, teamProj.recordId);
    const afterCryoShred = afterChoices.find(c => c.effect.id === 'beidou.stormbreaker-shred')!;
    expect(calculatorBuffChecked(afterCryoShred, teamProj.damage)).toBe(false);
  });

  it('collapses single-buff mutually-exclusive count tiers for yaemiko C2, neuvillette A0, and xianyun A0', async () => {
    const [yaemiko, cyno, neuvillette, xianyun, apprenticesNotes, beginnersProtector] = await Promise.all([
      getCharacter('yaemiko'),
      getCharacter('cyno'),
      getCharacter('neuvillette'),
      getCharacter('xianyun'),
      getWeapon('apprenticesnotes'),
      getWeapon('beginnersprotector'),
    ]);

    // 1. Yae Miko C2 owner mastery buff + filtering non-damage mechanic buffs.
    const yaeActor = await buildActor(yaemiko, apprenticesNotes, { constellation: 2 });
    const yaeProj = makeProjectWithHit([yaeActor], 0, 'yaemiko.skill.param3');
    const yaeChoices = overlayBuiltinBuffNotes(
      calculatorBuffChoices(yaeProj.project, yaeProj.ownerId, yaeProj.damage, 0, yaeProj.recordId),
      yaeProj.project,
    );
    expect(yaeChoices.some(c => [
      'yaemiko.skillReset',
      'yaemiko.directEnergy.c1',
      'yaemiko.directEnergy.c4',
      'yaemiko.c2.sesshou-sakura-range',
    ].includes(c.effect.id))).toBe(false);

    const ownerBuff = yaeChoices.find(c => c.effect.id === 'yaemiko.c2.mastery-owner')!;
    expect(ownerBuff).toBeDefined();
    expect(ownerBuff.modifierSpecs).toHaveLength(4);
    expect(ownerBuff.controls.anyRequirements).toHaveLength(1);

    const initialCards = buildCalculatorBuffCards({
      choices: yaeChoices,
      current: yaeProj.damage,
      changes: new Map(),
      fields: testFactFields(yaeProj.project, yaeProj.ownerId, yaeProj.damage, yaeChoices),
      hitOwnerId: yaeProj.ownerId,
      actorNames: makeActorNames(yaeProj.project),
    }).flatMap(g => g.cards);
    const initialOwnerCard = initialCards.find(c => c.primary.effect.id === 'yaemiko.c2.mastery-owner')!;
    expect(initialOwnerCard.checked).toBe(false);
    expect(initialOwnerCard.tiers?.map(t => t.label)).toEqual(['1阶 +60', '2阶 +90', '3阶 +120', '4阶 +200']);
    expect(initialOwnerCard.defaultTierId).toBe(`${ownerBuff.id}:tier:4`);

    enableCalculatorBuff(ownerBuff, yaeProj.damage, {}, yaeProj.ownerId);
    expect(subjectFacts(yaeProj.damage.facts, { kind: 'actor', id: yaeProj.ownerId })?.['yaemiko.c2SakuraRank']?.value?.value).toBe(4);
    expect(buffConditionsMet(ownerBuff, yaeProj.damage)).toBe(true);
    expect(calculatorBuffChecked(ownerBuff, yaeProj.damage, true)).toBe(true);

    const maxCards = buildCalculatorBuffCards({
      choices: yaeChoices,
      current: yaeProj.damage,
      changes: new Map([[ownerBuff.id, true]]),
      fields: testFactFields(yaeProj.project, yaeProj.ownerId, yaeProj.damage, yaeChoices),
      hitOwnerId: yaeProj.ownerId,
      actorNames: makeActorNames(yaeProj.project),
    }).flatMap(g => g.cards);
    const maxOwnerCard = maxCards.find(c => c.primary.effect.id === 'yaemiko.c2.mastery-owner')!;
    expect(maxOwnerCard.checked).toBe(true);
    expect(maxOwnerCard.activeTierId).toBe(`${ownerBuff.id}:tier:4`);
    expect(maxOwnerCard.valueText).toBe('元素精通 +200');
    expect(maxOwnerCard.fields).toEqual([]);

    setCalculatorFact(yaeProj.damage, {
      key: 'yaemiko.c2SakuraRank',
      subject: { kind: 'actor', id: yaeProj.ownerId },
      value: { kind: 'quantity', unit: 'count', value: 2 },
    }, yaeProj.ownerId);
    const rank2Choices = overlayBuiltinBuffNotes(
      calculatorBuffChoices(yaeProj.project, yaeProj.ownerId, yaeProj.damage, 0, yaeProj.recordId),
      yaeProj.project,
    );
    const rank2Buff = rank2Choices.find(c => c.effect.id === 'yaemiko.c2.mastery-owner')!;
    expect(rank2Buff.checked).toBe(true);
    expect(calculatorBuffChecked(rank2Buff, yaeProj.damage)).toBe(true);
    const rank2Cards = buildCalculatorBuffCards({
      choices: rank2Choices,
      current: yaeProj.damage,
      changes: new Map(),
      fields: testFactFields(yaeProj.project, yaeProj.ownerId, yaeProj.damage, rank2Choices),
      hitOwnerId: yaeProj.ownerId,
      actorNames: makeActorNames(yaeProj.project),
    }).flatMap(g => g.cards);
    const rank2Card = rank2Cards.find(c => c.primary.effect.id === 'yaemiko.c2.mastery-owner')!;
    expect(rank2Card.activeTierId).toBe(`${ownerBuff.id}:tier:2`);
    expect(rank2Card.valueText).toBe('元素精通 +90');

    disableCalculatorBuff(ownerBuff, yaeProj.damage, {}, yaeProj.ownerId, rank2Choices, new Map([[ownerBuff.id, false]]), new Set([ownerBuff.id]), []);
    expect(subjectFacts(yaeProj.damage.facts, { kind: 'actor', id: yaeProj.ownerId })?.['yaemiko.c2SakuraRank']?.value?.value).toBe(0);
    expect(calculatorBuffChecked(rank2Buff, yaeProj.damage, false)).toBe(false);

    // 2. Yae Miko C2 teammate buff: preserves onField when disabled and resets c2SakuraRank.
    const cynoActor = await buildActor(cyno, beginnersProtector, { constellation: 0 });
    const teamProj = makeProjectWithHit([cynoActor, yaeActor], 0, 'cyno.skill.param1');
    const teamChoices = overlayBuiltinBuffNotes(
      calculatorBuffChoices(teamProj.project, teamProj.ownerId, teamProj.damage, 0, teamProj.recordId),
      teamProj.project,
    );
    const teamBuff = teamChoices.find(c => c.effect.id === 'yaemiko.c2.mastery-team')!;
    const yaeTeamMemberId = teamProj.actorIds[1];
    expect(teamBuff.modifierSpecs).toHaveLength(4);
    expect(teamBuff.controls.requirements).toEqual([
      { key: 'onField', subject: { kind: 'actor', id: teamProj.ownerId }, value: { kind: 'boolean', value: true } },
    ]);
    const teamCards = buildCalculatorBuffCards({
      choices: teamChoices,
      current: teamProj.damage,
      changes: new Map(),
      fields: testFactFields(teamProj.project, teamProj.ownerId, teamProj.damage, teamChoices),
      hitOwnerId: teamProj.ownerId,
      actorNames: makeActorNames(teamProj.project),
    }).flatMap(g => g.cards);
    const teamCard = teamCards.find(c => c.primary.effect.id === 'yaemiko.c2.mastery-team')!;
    expect(teamCard.tiers?.map(t => t.label)).toEqual(['1阶 +60', '2阶 +90', '3阶 +120', '4阶 +200']);

    enableCalculatorBuff(teamBuff, teamProj.damage, {}, teamProj.ownerId);
    expect(subjectFacts(teamProj.damage.facts, { kind: 'actor', id: teamProj.ownerId })?.onField?.value?.value).toBe(true);
    expect(subjectFacts(teamProj.damage.facts, { kind: 'actor', id: yaeTeamMemberId })?.['yaemiko.c2SakuraRank']?.value?.value).toBe(4);
    expect(calculatorBuffChecked(teamBuff, teamProj.damage, true)).toBe(true);

    disableCalculatorBuff(teamBuff, teamProj.damage, {}, teamProj.ownerId, teamChoices, new Map([[teamBuff.id, false]]), new Set([teamBuff.id]), []);
    expect(subjectFacts(teamProj.damage.facts, { kind: 'actor', id: yaeTeamMemberId })?.['yaemiko.c2SakuraRank']?.value?.value).toBe(0);
    expect(subjectFacts(teamProj.damage.facts, { kind: 'actor', id: teamProj.ownerId })?.onField?.value?.value).toBe(true);

    // 3. Existing single-buff mutually-exclusive tiered passives: Neuvillette A0 & Xianyun A0.
    const neuviActor = await buildActor(neuvillette, apprenticesNotes, { constellation: 0 });
    const neuviProj = makeProjectWithHit([neuviActor], 0, 'neuvillette.normal.param5');
    const neuviChoices = calculatorBuffChoices(neuviProj.project, neuviProj.ownerId, neuviProj.damage, 0, neuviProj.recordId);
    const dragonGlory = neuviChoices.find(c => c.effect.id === 'neuvillette.a0.dragon-glory')!;
    expect(dragonGlory.modifierSpecs).toHaveLength(3);
    setCalculatorFact(neuviProj.damage, {
      key: 'neuvillette.dragonGloryStacks',
      subject: { kind: 'actor', id: neuviProj.ownerId },
      value: { kind: 'quantity', unit: 'count', value: 2 },
    }, neuviProj.ownerId);
    const neuviCards = buildCalculatorBuffCards({
      choices: neuviChoices,
      current: neuviProj.damage,
      changes: new Map([[dragonGlory.id, true]]),
      fields: testFactFields(neuviProj.project, neuviProj.ownerId, neuviProj.damage, neuviChoices),
      hitOwnerId: neuviProj.ownerId,
      actorNames: makeActorNames(neuviProj.project),
    }).flatMap(g => g.cards);
    const neuviCard = neuviCards.find(c => c.primary.effect.id === 'neuvillette.a0.dragon-glory')!;
    expect(neuviCard.tiers?.map(t => t.label)).toEqual(['1层 ×1.1', '2层 ×1.25', '3层 ×1.6']);
    expect(neuviCard.checked).toBe(true);
    expect(neuviCard.activeTierId).toBe(`${dragonGlory.id}:tier:2`);

    const xianyunActor = await buildActor(xianyun, apprenticesNotes, { constellation: 0 });
    const xianyunProj = makeProjectWithHit([xianyunActor], 0, 'xianyun.skill.param4');
    const xianyunChoices = calculatorBuffChoices(xianyunProj.project, xianyunProj.ownerId, xianyunProj.damage, 0, xianyunProj.recordId);
    const stormPinion = xianyunChoices.find(c => c.effect.id === 'xianyun.a0.storm-pinion-crit')!;
    expect(stormPinion.modifierSpecs).toHaveLength(4);
    enableCalculatorBuff(stormPinion, xianyunProj.damage, {}, xianyunProj.ownerId);
    setCalculatorFact(xianyunProj.damage, {
      key: 'xianyun.stormPinionStacks',
      subject: { kind: 'actor', id: xianyunProj.ownerId },
      value: { kind: 'quantity', unit: 'count', value: 3 },
    }, xianyunProj.ownerId);
    const xianyunCards = buildCalculatorBuffCards({
      choices: xianyunChoices,
      current: xianyunProj.damage,
      changes: new Map([[stormPinion.id, true]]),
      fields: testFactFields(xianyunProj.project, xianyunProj.ownerId, xianyunProj.damage, xianyunChoices),
      hitOwnerId: xianyunProj.ownerId,
      actorNames: makeActorNames(xianyunProj.project),
    }).flatMap(g => g.cards);
    const xianyunCard = xianyunCards.find(c => c.primary.effect.id === 'xianyun.a0.storm-pinion-crit')!;
    expect(xianyunCard.tiers?.map(t => t.label)).toEqual(['1层 +4%', '2层 +6%', '3层 +8%', '4层 +10%']);
    expect(xianyunCard.checked).toBe(true);
    expect(xianyunCard.activeTierId).toBe(`${stormPinion.id}:tier:3`);
  });

  it('describes public.gleam E/Q triggers accurately and auto-detects Hexerei team rite and recipients', async () => {
    const [flins, columbina, kaeya, albedo, fischl, klee, mona, sucrose, nicole, venti, angelos] = await Promise.all([
      getCharacter('flins'),
      getCharacter('columbina'),
      getCharacter('kaeya'),
      getCharacter('albedo'),
      getCharacter('fischl'),
      getCharacter('klee'),
      getCharacter('mona'),
      getCharacter('sucrose'),
      getCharacter('nicole'),
      getCharacter('venti'),
      getWeapon('angelosheptades'),
    ]);
    const buildWithDefault = async (char: CharacterDefinition, opts: Parameters<typeof buildActor>[2] = {}) =>
      buildActor(char, await getWeapon(defaultWeaponIds[char.identity.weaponType]), opts);

    const [flinsB, columbinaB, kaeyaB, albedoB, fischlB, kleeB, monaB, sucroseB, nicoleB, ventiB] = await Promise.all([
      buildWithDefault(flins),
      buildWithDefault(columbina),
      buildWithDefault(kaeya),
      buildWithDefault(albedo),
      buildWithDefault(fischl),
      buildWithDefault(klee),
      buildWithDefault(mona, { constellation: 4 }),
      buildWithDefault(sucrose, { constellation: 6 }),
      buildActor(nicole, angelos),
      buildWithDefault(venti),
    ]);

    const gleamProj = makeProjectWithHit([flinsB, columbinaB, kaeyaB], 0, 'flins.burst.symphony');
    const gleamChoices = calculatorBuffChoices(gleamProj.project, gleamProj.ownerId, gleamProj.damage, 0, gleamProj.recordId);
    const gleamCards = buildCalculatorBuffCards({
      choices: gleamChoices,
      current: gleamProj.damage,
      changes: new Map(),
      fields: testFactFields(gleamProj.project, gleamProj.ownerId, gleamProj.damage, gleamChoices),
      hitOwnerId: gleamProj.ownerId,
      actorNames: makeActorNames(gleamProj.project),
    }).flatMap(g => g.cards);
    const gleamCard = gleamCards.find(c => c.primary.effect.id === 'public.gleam')!;
    expect(gleamCard).toBeDefined();
    expect(gleamCard.primary.note).toBe('施放元素战技或元素爆发后持续20秒');
    expect(gleamCard.note).toBe(
      '每 100 点攻击力提升全队<b>0.9%月曜反应伤害</b>，上限36%；非月兆队友施放<b>战技</b>或<b>元素爆发</b>后触发，按实时面板结算，持续20秒，不可叠加，后触发覆盖前者',
    );
    expect(gleamCard.note).not.toContain('霜袭');

    const soloHexProj = makeProjectWithHit([kaeyaB, fischlB], 0);
    const soloHexChoices = calculatorBuffChoices(soloHexProj.project, soloHexProj.ownerId, soloHexProj.damage, 0, soloHexProj.recordId);
    const soloOverload = soloHexChoices.find(c => c.effect.id === 'fischl.hexerei.overload-attack')!;
    const soloCards = buildCalculatorBuffCards({
      choices: soloHexChoices,
      current: soloHexProj.damage,
      changes: new Map(),
      fields: testFactFields(soloHexProj.project, soloHexProj.ownerId, soloHexProj.damage, soloHexChoices),
      hitOwnerId: soloHexProj.ownerId,
      actorNames: makeActorNames(soloHexProj.project),
    }).flatMap(g => g.cards);
    const soloOverloadCard = soloCards.find(c => c.primary.effect.id === 'fischl.hexerei.overload-attack')!;
    expect(soloOverloadCard.fields.some(f => f.key === 'hexereiSecretRite')).toBe(false);
    setCalculatorFact(soloHexProj.damage, {
      key: 'onField',
      subject: { kind: 'actor', id: soloHexProj.ownerId },
      value: { kind: 'boolean', value: true },
    }, soloHexProj.ownerId);
    setCalculatorFact(soloHexProj.damage, {
      key: 'fischl.hexereiOverloadActive',
      subject: { kind: 'actor', id: soloOverload.ownerId },
      value: { kind: 'boolean', value: true },
    }, soloOverload.ownerId);
    expect(buffConditionsMet(soloOverload, soloHexProj.damage)).toBe(false);

    const dualHexProj = makeProjectWithHit([kaeyaB, fischlB, albedoB], 0);
    const dualHexChoices = calculatorBuffChoices(dualHexProj.project, dualHexProj.ownerId, dualHexProj.damage, 0, dualHexProj.recordId);
    const dualOverload = dualHexChoices.find(c => c.effect.id === 'fischl.hexerei.overload-attack')!;
    const dualCards = buildCalculatorBuffCards({
      choices: dualHexChoices,
      current: dualHexProj.damage,
      changes: new Map(),
      fields: testFactFields(dualHexProj.project, dualHexProj.ownerId, dualHexProj.damage, dualHexChoices),
      hitOwnerId: dualHexProj.ownerId,
      actorNames: makeActorNames(dualHexProj.project),
    }).flatMap(g => g.cards);
    const dualOverloadCard = dualCards.find(c => c.primary.effect.id === 'fischl.hexerei.overload-attack')!;
    expect(dualOverloadCard.fields.some(f => f.key === 'hexereiSecretRite')).toBe(false);
    for (const [item, setup, active] of [[soloOverload, soloHexProj, false], [dualOverload, dualHexProj, true]] as const) {
      const draft = structuredClone(setup.damage);
      enableCalculatorBuff(item, draft, {}, setup.ownerId);
      expect(subjectFacts(draft.facts, { kind: 'team' })?.hexereiSecretRite).toBeUndefined();
      expect(buffConditionsMet(item, draft)).toBe(active);
      disableCalculatorBuff(item, draft, {}, setup.ownerId, [item], new Map(), new Set(), []);
      expect(subjectFacts(draft.facts, { kind: 'team' })?.hexereiSecretRite).toBeUndefined();
    }
    setCalculatorFact(dualHexProj.damage, {
      key: 'onField',
      subject: { kind: 'actor', id: dualHexProj.ownerId },
      value: { kind: 'boolean', value: true },
    }, dualHexProj.ownerId);
    setCalculatorFact(dualHexProj.damage, {
      key: 'fischl.hexereiOverloadActive',
      subject: { kind: 'actor', id: dualOverload.ownerId },
      value: { kind: 'boolean', value: true },
    }, dualOverload.ownerId);
    expect(buffConditionsMet(dualOverload, dualHexProj.damage)).toBe(true);

    const hexSupports = [albedoB, monaB, sucroseB, nicoleB];
    for (const [dealer, expectedHexerei] of [[kaeyaB, false], [kleeB, true]] as const) {
      const proj = makeProjectWithHit([dealer, ...hexSupports], 0);
      const choices = calculatorBuffChoices(proj.project, proj.ownerId, proj.damage, 0, proj.recordId);
      for (const id of [
        'albedo.hexerei.fumo-damage',
        'mona.c4.hexerei-omen-crit-damage',
        'sucrose.hexerei.large-spirit-damage',
        'angelosheptades.leading-light-backstage',
      ]) {
        const match = choices.find(c => c.effect.id === id);
        expect(Boolean(match), `${dealer.character.id}:${id}`).toBe(expectedHexerei);
        if (expectedHexerei) expect(match?.recipientScope).toBe('specific');
      }
    }

    const soloVenti = makeProjectWithHit([ventiB], 0, 'venti.normal.param1.windsunder');
    const soloSelected = findBuildHit(ventiB, soloVenti.damage.hit);
    expect(hitUnmetTeamPremise(soloSelected, soloVenti.project.candidate.actors, soloVenti.ownerId)).toBe('需要魔导·秘仪（队内至少2名魔导角色）');
    const dualVenti = makeProjectWithHit([ventiB, albedoB], 0, 'venti.normal.param1.windsunder');
    expect(hitUnmetTeamPremise(soloSelected, dualVenti.project.candidate.actors, dualVenti.ownerId)).toBeUndefined();
  }, 20000);
});
