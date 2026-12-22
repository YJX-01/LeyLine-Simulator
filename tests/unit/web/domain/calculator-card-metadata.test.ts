import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { getArtifactMain, getArtifactSet, getBuildSources, getCharacter, getWeapon, loadCatalog } from '@leyline/game-data';
import { characterMetadataSchema, createTalentRankReader, isCalculatorDamageModifier, weaponMetadataSchema, type Build } from '@leyline/schema';
import { formatMetadata } from '../../../../tools/lib/catalog/metadata-order.mjs';
import { calculatorHitChoices } from '../../../../src/web/src/domain/calculator';

it('keeps the damage category independent of the casting talent and the curated pin order', async () => {
  const character = await getCharacter('varesa');
  const hits = calculatorHitChoices(character);
  expect(hits.filter(hit => hit.common).map(hit => hit.ref.hitId)).toEqual(['varesa.burst.param5', 'varesa.normal.param16']);
  expect(hits[0]).toMatchObject({ code: '小q', group: 'plunge', source: '元素爆发' });
  const plunges = hits.filter(hit => hit.skillId === 'varesa.normal' && hit.group === 'plunge');
  expect(Object.fromEntries(plunges.map(hit => [hit.ref.hitId, hit.code]))).toEqual({
    'varesa.normal.param6': 'x1', 'varesa.normal.param7': 'x2', 'varesa.normal.param8': 'x3',
    'varesa.normal.param14': 'x4', 'varesa.normal.param15': 'x5', 'varesa.normal.param16': 'x6',
  });
  const metadata = { ...character.metadata, calculator: undefined };
  expect(characterMetadataSchema.safeParse(metadata).success).toBe(true);
  const legacy = calculatorHitChoices({ ...character, metadata });
  expect(legacy.some(hit => hit.common)).toBe(false);
  expect(new Set(legacy.map(hit => hit.ref.hitId))).toEqual(new Set(hits.map(hit => hit.ref.hitId)));
});

it('rejects orphaned card references and repeated pins or types before adopting metadata', async () => {
  const { metadata } = await getCharacter('varesa');
  const id = 'varesa.burst.param5';
  const group = { type: 'plunge', expanded: true };
  for (const calculator of [{ pinnedHits: [id, id] }, { pinnedHits: ['missing'] }, { groups: [group, group] },
    { hits: { missing: { alias: '别名' } } }, { buffs: { [id]: { note: '伤害 ID' } } }]) {
    expect(characterMetadataSchema.safeParse({ ...metadata, calculator }).success).toBe(false);
  }
  const weapon = (await getWeapon('beyondthechrysalis')).metadata;
  expect(weapon.calculator?.buffs?.['beyondthechrysalis.loyalWind']?.alias).toBe('蝶变忠忱之风');
  expect(weaponMetadataSchema.safeParse({ ...weapon, calculator: { buffs: { [id]: { alias: '错用来源' } } } }).success).toBe(false);
});

it('curates Odette E > Q pinned hits, unique codes, slang aliases, and constellation gating', async () => {
  const [character, weapon, artifactMain, sources] = await Promise.all([
    getCharacter('odette'), getWeapon('dullblade'), getArtifactMain(), getBuildSources(),
  ]);
  const expectedPinned = [
    'odette.skill.param3', 'odette.skill.param4',
    'odette.c1.finale-conduct', 'odette.c1.finale-swirl',
    'odette.skill.param6', 'odette.skill.param7',
    'odette.skill.param9', 'odette.skill.param10',
    'odette.burst.param2', 'odette.burst.param1',
  ];
  const unequipped = calculatorHitChoices(character);
  expect(unequipped.filter(hit => hit.common).map(hit => hit.ref.hitId)).toEqual(expectedPinned);
  const skillHits = unequipped.filter(hit => hit.group === 'skill');
  const burstHits = unequipped.filter(hit => hit.group === 'burst');
  expect(skillHits).toHaveLength(12);
  expect(burstHits).toHaveLength(4);
  expect(new Set(skillHits.map(hit => hit.code)).size).toBe(12);
  expect(new Set(burstHits.map(hit => hit.code)).size).toBe(4);
  expect(skillHits.some(hit => hit.code === '超导e')).toBe(false);
  expect(Object.fromEntries(skillHits.map(hit => [hit.ref.hitId, [hit.code, hit.alias]]))).toEqual({
    'odette.skill.param1': ['e1', 'e冰伤'],
    'odette.skill.param2': ['e2', '强化E冰伤'],
    'odette.skill.param3': ['e3', '强化E星超导'],
    'odette.skill.param4': ['e4', '强化E星扩散'],
    'odette.skill.param5': ['e5', '倒影小踢冰伤'],
    'odette.skill.param6': ['e6', '倒影小踢星超导'],
    'odette.skill.param7': ['e7', '倒影小踢星扩散'],
    'odette.skill.param8': ['e8', '倒影大踢冰伤'],
    'odette.skill.param9': ['e9', '倒影大踢星超导'],
    'odette.skill.param10': ['e10', '倒影大踢星扩散'],
    'odette.c1.finale-conduct': ['1命e3', '一命额外强化E星超导'],
    'odette.c1.finale-swirl': ['1命e4', '一命额外强化E星扩散'],
  });
  expect(Object.fromEntries(burstHits.map(hit => [hit.ref.hitId, [hit.code, hit.alias]]))).toEqual({
    'odette.burst.param1': ['q1', 'Q冰伤'],
    'odette.burst.param2': ['q2', 'Q冰伤尾段'],
    'odette.c4.coordinated-conduct': ['4命协同1', '四命协同星超导'],
    'odette.c4.coordinated-swirl': ['4命协同2', '四命协同星扩散'],
  });
  for (const hit of [...skillHits, ...burstHits]) {
    expect(hit.note, hit.ref.hitId).toBeTruthy();
  }
  expect(unequipped.find(hit => hit.ref.hitId === 'odette.burst.param1')?.note).toContain('<b>元素爆发</b>的<b>前3段</b>冰伤');
  expect(unequipped.find(hit => hit.ref.hitId === 'odette.burst.param1')?.note).toContain('单击，共3击');

  const baseBuild: Build = {
    ...sources, character, weapon, artifactMain, dataVersion: character.dataVersion,
    kind: 'calculation-build', sets: [], artifacts: [], constellation: 0, ascension: 0, level: 1,
    weaponLevel: 1, weaponAscension: 0, refinement: 1, talents: { normal: 1, skill: 1, burst: 1 },
  };
  const c0Hits = calculatorHitChoices(character, baseBuild);
  expect(c0Hits.filter(hit => hit.common).map(hit => hit.ref.hitId)).toEqual([
    'odette.skill.param3', 'odette.skill.param4',
    'odette.skill.param6', 'odette.skill.param7',
    'odette.skill.param9', 'odette.skill.param10',
    'odette.burst.param2', 'odette.burst.param1',
  ]);
  for (const id of ['odette.c1.finale-conduct', 'odette.c1.finale-swirl']) {
    expect(c0Hits.find(hit => hit.ref.hitId === id)).toMatchObject({ available: false, common: false, requirement: '需要命座 1' });
  }
  expect(c0Hits.find(hit => hit.ref.hitId === 'odette.c1.finale-conduct')?.note).toContain('<b>一命</b>，额外强化E，共舞结束额外触发，视为<b>星超导</b>反应伤害');
  expect(c0Hits.find(hit => hit.ref.hitId === 'odette.c1.finale-conduct')?.note).toContain('需要命座 1');

  const staleCharacter = { ...character, metadata: { ...character.metadata, calculator: undefined } };
  const overlaid = calculatorHitChoices(staleCharacter, baseBuild, createTalentRankReader([{ build: baseBuild }]), character.metadata.calculator);
  expect(overlaid).toEqual(c0Hits);

  const c1Hits = calculatorHitChoices(character, { ...baseBuild, constellation: 1 });
  expect(c1Hits.filter(hit => hit.common).map(hit => hit.ref.hitId)).toEqual(expectedPinned);
  for (const id of ['odette.c1.finale-conduct', 'odette.c1.finale-swirl']) {
    expect(c1Hits.find(hit => hit.ref.hitId === id)).toMatchObject({ available: true, common: true });
  }
});

it('curates Stellar-system calculator groups, pinned hits, unique codes, and rich notes without middle dots', async () => {
  const stellarIds = ['vesna', 'sandrone', 'mitya', 'aether-cryo', 'lumine-cryo', 'alyosha', 'valeriy', 'vodyanitsa'] as const;
  const characters = new Map(await Promise.all(stellarIds.map(async id => [id, await getCharacter(id)] as const)));

  for (const id of stellarIds) {
    const character = characters.get(id)!;
    const calculator = character.metadata.calculator;
    expect(calculator, id).toBeDefined();
    expect(calculator!.groups?.length, id).toBeGreaterThan(0);
    expect(calculator!.pinnedHits?.length, id).toBeGreaterThan(0);
    const curatedHits = Object.entries(calculator!.hits ?? {});
    const curatedBuffs = Object.entries(calculator!.buffs ?? {});
    expect(curatedHits.length, id).toBeGreaterThan(0);
    expect(curatedBuffs.length, id).toBeGreaterThan(0);

    const choices = calculatorHitChoices(character);
    const choicesById = new Map(choices.map(choice => [choice.ref.hitId, choice]));
    const curatedGroups = new Set(calculator!.groups!.map(group => group.type));
    const codesByGroup = new Map<string, Set<string>>();
    for (const choice of choices.filter(item => curatedGroups.has(item.group))) {
      const seen = codesByGroup.get(choice.group) ?? new Set<string>();
      expect(seen.has(choice.code), `${id}:${choice.group}:${choice.code}`).toBe(false);
      seen.add(choice.code);
      codesByGroup.set(choice.group, seen);
    }

    for (const [hitId, entry] of curatedHits) {
      const choice = choicesById.get(hitId);
      expect(choice, `${id}:${hitId}`).toBeDefined();
      expect(entry.alias?.trim(), `${id}:${hitId} alias`).toBeTruthy();
      expect(entry.note?.trim(), `${id}:${hitId} note`).toBeTruthy();
      expect(entry.note, `${id}:${hitId} middle dot`).not.toContain(' · ');
      expect(choice!.alias, `${id}:${hitId} resolved alias`).toBeTruthy();
      expect(choice!.note, `${id}:${hitId} resolved note`).toBeTruthy();
      expect(choice!.note, `${id}:${hitId} resolved middle dot`).not.toContain(' · ');
    }

    for (const [buffId, entry] of curatedBuffs) {
      expect(entry.alias?.trim(), `${id}:${buffId} buff alias`).toBeTruthy();
      expect(entry.note?.trim(), `${id}:${buffId} buff note`).toBeTruthy();
      expect(entry.note, `${id}:${buffId} buff middle dot`).not.toContain(' · ');
    }
  }

  const aetherCalc = characters.get('aether-cryo')!.metadata.calculator!;
  const lumineCalc = characters.get('lumine-cryo')!.metadata.calculator!;
  expect(JSON.stringify(aetherCalc)).toBe(JSON.stringify(lumineCalc).replaceAll('lumine-cryo.', 'aether-cryo.'));
});

it('orders character metadata keys deterministically with formatMetadata', () => {
  const raw = JSON.parse(readFileSync(new URL('../../../../src/game-data/data/characters/sandrone.json', import.meta.url), 'utf8')) as Record<string, unknown>;
  const { schemaVersion, calculator, ...rest } = raw;
  const reordered = { calculator, ...rest, schemaVersion };
  expect(Object.keys(reordered)[0]).toBe('calculator');
  expect(JSON.stringify(formatMetadata('characters', reordered))).toBe(JSON.stringify(raw));
});

const placeholderText = /待核实|待核验|待确认|需补充条件/;
const richTextTagRe = /<\/?(b|strong|i|em|color)(?:=[^>]*)?>/gi;

function assertRichTextBalanced(text: string, label: string) {
  const stack: string[] = [];
  for (const match of text.matchAll(richTextTagRe)) {
    const raw = match[0];
    const tag = match[1].toLowerCase();
    const norm = tag === 'strong' ? 'b' : tag === 'em' ? 'i' : tag;
    if (raw.startsWith('</')) {
      expect(stack.pop(), `${label}: unmatched closing tag ${raw}`).toBe(norm);
    } else {
      stack.push(norm);
    }
  }
  expect(stack, `${label}: unclosed rich-text tags`).toEqual([]);
}

function assertCleanCardText(value: string | undefined, label: string, allowTrailingPeriod = false) {
  if (value === undefined) return;
  expect(value.includes(' · '), `${label}: forbidden middle dot`).toBe(false);
  expect(placeholderText.test(value), `${label}: forbidden placeholder`).toBe(false);
  expect(/https?:\/\//.test(value), `${label}: forbidden URL`).toBe(false);
  if (!allowTrailingPeriod) {
    expect(value.endsWith('。'), `${label}: trailing period creates UI 。，`).toBe(false);
  }
  assertRichTextBalanced(value, label);
}

function assertCleanCalculatorStrings(
  calc: {
    hits?: Record<string, { code?: string; alias?: string; note?: string }>;
    buffs?: Record<string, { scope?: 'exploration'; alias?: string; note?: string }>;
  },
  ownerLabel: string,
  allowNotePeriod = false,
) {
  for (const [hitId, entry] of Object.entries(calc.hits ?? {})) {
    assertCleanCardText(entry.code, `${ownerLabel}.hits.${hitId}.code`);
    assertCleanCardText(entry.alias, `${ownerLabel}.hits.${hitId}.alias`);
    assertCleanCardText(entry.note, `${ownerLabel}.hits.${hitId}.note`, allowNotePeriod);
  }
  for (const [buffId, entry] of Object.entries(calc.buffs ?? {})) {
    assertCleanCardText(entry.alias, `${ownerLabel}.buffs.${buffId}.alias`);
    assertCleanCardText(entry.note, `${ownerLabel}.buffs.${buffId}.note`, allowNotePeriod);
  }
}

function assertCombatBuffCoverage(
  buffs: readonly { id: string; modifiers?: readonly { target: string }[] }[],
  calcBuffs: Record<string, { scope?: 'exploration'; alias?: string; note?: string }> | undefined,
  ownerLabel: string,
): number {
  let combatCount = 0;
  for (const buff of buffs) {
    const entry = calcBuffs?.[buff.id];
    const isCombat = (buff.modifiers ?? []).some(modifier => isCalculatorDamageModifier(modifier.target, entry));
    if (!isCombat || entry?.scope === 'exploration') continue;
    combatCount++;
    expect(entry?.alias?.trim(), `${ownerLabel}: missing buff alias for ${buff.id}`).toBeTruthy();
    expect(entry?.note?.trim(), `${ownerLabel}: missing buff note for ${buff.id}`).toBeTruthy();
  }
  return combatCount;
}

it('curates groups, pins, hits, and combat buffs across all 154 characters cleanly', async () => {
  const catalog = await loadCatalog();
  expect(catalog.characters).toHaveLength(154);

  const characters = await Promise.all(catalog.characters.map(({ id }) => getCharacter(id)));
  for (const character of characters) {
    const calc = character.metadata.calculator;
    expect(calc, `${character.id}: missing calculator`).toBeDefined();
    expect(calc!.groups?.length ?? 0, `${character.id}: empty groups`).toBeGreaterThan(0);
    expect(calc!.pinnedHits?.length ?? 0, `${character.id}: empty pinnedHits`).toBeGreaterThan(0);

    assertCleanCalculatorStrings(calc!, character.id);

    const choices = calculatorHitChoices(character);
    const choiceIds = new Set(choices.map(choice => choice.ref.hitId));
    for (const pinnedId of calc!.pinnedHits!) {
      expect(choiceIds.has(pinnedId), `${character.id}: pinned hit ${pinnedId} missing in choices`).toBe(true);
    }

    const curatedGroups = new Set(calc!.groups!.map(group => group.type));
    const codesByGroup = new Map<string, Set<string>>();
    for (const choice of choices) {
      if (!curatedGroups.has(choice.group)) continue;
      const seen = codesByGroup.get(choice.group) ?? new Set<string>();
      expect(seen.has(choice.code), `${character.id}: duplicate code "${choice.code}" in ${choice.group}`).toBe(false);
      seen.add(choice.code);
      codesByGroup.set(choice.group, seen);
      const entry = calc!.hits?.[choice.ref.hitId];
      expect(entry?.alias?.trim(), `${character.id}: hit ${choice.ref.hitId} missing alias`).toBeTruthy();
      expect(entry?.note?.trim(), `${character.id}: hit ${choice.ref.hitId} missing note`).toBeTruthy();
    }

    const meta = character.metadata;
    const allBuffs = [meta, ...meta.talents, ...meta.passives, ...meta.constellations].flatMap(owner => owner.buffs ?? []);
    assertCombatBuffCoverage(allBuffs, calc!.buffs, character.id);
  }
}, 20000);

it('keeps all 16 Traveler and Manekin mirror calculator metadata symmetrical', async () => {
  const elements = ['', '-anemo', '-geo', '-electro', '-dendro', '-hydro', '-pyro', '-cryo'];
  const pairs = [
    ...elements.map(suffix => [`aether${suffix}`, `lumine${suffix}`] as const),
    ...elements.map(suffix => [`manekin${suffix}`, `manekina${suffix}`] as const),
  ];
  expect(pairs).toHaveLength(16);

  for (const [leftId, rightId] of pairs) {
    const [left, right] = await Promise.all([getCharacter(leftId), getCharacter(rightId)]);
    const leftCalc = left.metadata.calculator;
    const rightCalc = right.metadata.calculator;
    expect(leftCalc).toBeDefined();
    expect(rightCalc).toBeDefined();
    expect(JSON.stringify(leftCalc)).toBe(JSON.stringify(rightCalc).replaceAll(`${rightId}.`, `${leftId}.`));
  }
});

it('curates combat hits and buffs across all weapons and artifact sets cleanly', async () => {
  const catalog = await loadCatalog();
  expect(catalog.weapons).toHaveLength(256);
  expect(catalog.sets).toHaveLength(63);

  const [weapons, sets] = await Promise.all([
    Promise.all(catalog.weapons.map(({ id }) => getWeapon(id))),
    Promise.all(catalog.sets.map(({ id }) => getArtifactSet(id))),
  ]);

  let combatWeapons = 0;
  for (const weapon of weapons) {
    const meta = weapon.metadata;
    const calc = meta.calculator;
    if (calc) assertCleanCalculatorStrings(calc, `weapon/${weapon.id}`, true);
    const hits = meta.hits ?? [];
    for (const hit of hits) {
      const entry = calc?.hits?.[hit.id];
      expect(entry?.code?.trim(), `${weapon.id}: hit ${hit.id} missing code`).toBeTruthy();
      expect(/^武器\d+$/.test(entry?.code ?? ''), `${weapon.id}: placeholder code ${entry?.code}`).toBe(false);
      expect(entry?.alias?.trim(), `${weapon.id}: hit ${hit.id} missing alias`).toBeTruthy();
      expect(entry?.note?.trim(), `${weapon.id}: hit ${hit.id} missing note`).toBeTruthy();
    }
    const combatBuffs = assertCombatBuffCoverage(meta.buffs ?? [], calc?.buffs, `weapon/${weapon.id}`);
    if (hits.length > 0 || combatBuffs > 0) combatWeapons++;
  }
  expect(combatWeapons).toBe(229);

  let combatSets = 0;
  for (const set of sets) {
    const meta = set.metadata;
    const calc = meta.calculator;
    if (calc) assertCleanCalculatorStrings(calc, `set/${set.id}`, true);
    const hits = meta.effects.flatMap(effect => effect.hits ?? []);
    const buffs = meta.effects.flatMap(effect => effect.buffs ?? []);
    for (const hit of hits) {
      const entry = calc?.hits?.[hit.id];
      expect(entry?.code?.trim(), `${set.id}: hit ${hit.id} missing code`).toBeTruthy();
      expect(entry?.alias?.trim(), `${set.id}: hit ${hit.id} missing alias`).toBeTruthy();
      expect(entry?.note?.trim(), `${set.id}: hit ${hit.id} missing note`).toBeTruthy();
    }
    const combatBuffs = assertCombatBuffCoverage(buffs, calc?.buffs, `set/${set.id}`);
    if (hits.length > 0 || combatBuffs > 0) combatSets++;
  }
  expect(combatSets).toBe(57);
}, 20000);

it('uses Chinese numerals for constellation labels in curated calculator cards', async () => {
  const targetIds = [
    'alyosha',
    'sandrone',
    'mitya',
    'vesna',
    'vodyanitsa',
    'valeriy',
    'aether-cryo',
    'lumine-cryo',
    'qiqi',
    'wriothesley',
    'yaemiko',
    'cyno',
    'beidou',
    'diona',
    'yumemizukimizuki',
    'mavuika', 'chasca', 'mualani', 'kinich', 'xilonen', 'citlali', 'kachina', 'ororon',
    'iansan', 'ifa', 'varesa', 'aether-pyro', 'lumine-pyro',
  ];
  for (const id of targetIds) {
    const character = await getCharacter(id);
    const calc = character.metadata.calculator;
    expect(calc, id).toBeDefined();
    for (const [key, entry] of [...Object.entries(calc!.hits ?? {}), ...Object.entries(calc!.buffs ?? {})]) {
      expect(entry.alias ?? '', `${id}:${key} alias`).not.toMatch(/\d命/);
      expect(entry.note ?? '', `${id}:${key} note`).not.toMatch(/\d命/);
    }
  }
});

it('offers Fontaine Arkhe hits without reactions and checks the curated card text', async () => {
  const arkheHits = [
    ['aether-hydro', 'skill.param3', 'skill'],
    ['charlotte', 'normal.param9', 'charged'],
    ['chevreuse', 'skill.param7', 'skill'],
    ['clorinde', 'skill.param10', 'skill'],
    ['emilie', 'skill.param5', 'skill'],
    ['escoffier', 'skill.param4', 'skill'],
    ['freminet', 'skill.param2', 'skill'],
    ['furina', 'normal.arkhe', 'normal'],
    ['lumine-hydro', 'skill.param3', 'skill'],
    ['lynette', 'skill.param3', 'skill'],
    ['lyney', 'normal.param16', 'charged'],
    ['navia', 'skill.param5', 'skill'],
    ['neuvillette', 'skill.param2', 'skill'],
    ['sigewinne', 'skill.param7', 'skill'],
    ['wriothesley', 'burst.param2', 'burst'],
  ] as const;
  const reactionControls: Readonly<Record<string, string>> = {
    'charlotte': 'normal.param4',
    'furina': 'skill.param1',
    'lynette': 'skill.param1',
    'lyney': 'normal.param11',
    'wriothesley': 'burst.param1',
  };
  const characters = await Promise.all(arkheHits.map(([id]) => getCharacter(id)));
  for (const [index, [id, suffix, category]] of arkheHits.entries()) {
    const character = characters[index];
    const hitId = `${id}.${suffix}`;
    const hits = character.talents.flatMap(talent => talent.hits);
    const choices = calculatorHitChoices(character);
    expect(choices.find(choice => choice.ref.hitId === hitId), hitId).toMatchObject({ available: true, group: category });
    expect(hits.find(hit => hit.id === hitId), hitId).toMatchObject({ category, reactions: false });

    const controlSuffix = reactionControls[id];
    if (controlSuffix) {
      const controlId = `${id}.${controlSuffix}`;
      const control = hits.find(hit => hit.id === controlId);
      expect(control, controlId).toBeDefined();
      expect(control?.reactions, controlId).not.toBe(false);
      expect(choices.find(choice => choice.ref.hitId === controlId)?.available, controlId).toBe(true);
    }

    assertRefinedCharacterCards(character);
  }
}, 15000);

function assertRefinedCharacterCards(character: Awaited<ReturnType<typeof getCharacter>>) {
  const { id } = character;
  const calculator = character.metadata.calculator;
  expect(calculator, id).toBeDefined();
  assertCleanCalculatorStrings(calculator!, id);
  for (const [entryId, { alias = '', note = '' }] of [
    ...Object.entries(calculator!.hits ?? {}), ...Object.entries(calculator!.buffs ?? {}),
  ]) {
    const label = `${id}:${entryId}`;
    for (const text of [alias, note]) {
      expect(text, label).not.toContain('·');
      expect(text, label).not.toMatch(/\d+\s*命/);
      expect(text.replaceAll(/<\/?b>/g, ''), label).not.toMatch(/<[^>]*>/);
    }
    const constellation = alias.match(/^([一二三四五六]命)/)?.[1];
    if (constellation) expect(note, label).toMatch(new RegExp(`^<b>${constellation}</b>，`));
    if (/^(?:<b>)?[一二三四五六]命/.test(note)) expect(note, label).toMatch(/^<b>[一二三四五六]命<\/b>，/);
  }
}

it('offers each Sumeru character’s main hit with the curated category, aliases and pins', async () => {
  const cases = [
    ['aether-dendro', 'burst.param1', 'burst'], ['lumine-dendro', 'burst.param1', 'burst'],
    ['alhaitham', 'skill.param8', 'skill'], ['candace', 'burst.param1', 'burst'],
    ['collei', 'skill.param1', 'skill'], ['cyno', 'skill.param2', 'skill'],
    ['dehya', 'skill.param3', 'skill'], ['dori', 'burst.param1', 'burst'],
    ['faruzan', 'skill.param2', 'skill'], ['kaveh', 'burst.param1', 'burst'],
    ['layla', 'skill.param2', 'skill'], ['nahida', 'skill.param3', 'skill'],
    ['nilou', 'skill.param4', 'skill'], ['sethos', 'burst.dusk-bolt-2', 'charged'],
    ['tighnari', 'normal.param7', 'charged'], ['wanderer', 'burst.param1', 'burst'],
  ] as const;
  for (const [id, suffix, group] of cases) {
    const character = await getCharacter(id);
    const hitId = id + '.' + suffix;
    assertRefinedCharacterCards(character);
    const choices = calculatorHitChoices(character);
    expect(choices.find(choice => choice.ref.hitId === hitId), id).toMatchObject({ group, available: true, common: true });
    expect(choices.filter(row => row.common).map(row => row.ref.hitId)).toEqual(character.metadata.calculator!.pinnedHits);
  }
}, 15000);

it('keeps the remaining 74 character definitions within the refined card naming conventions', async () => {
  const characters = [
    'aloy', 'amber', 'aratakiitto', 'arlecchino', 'baizhu', 'barbara', 'bennett', 'chiori', 'chongyun',
    'dahlia', 'diluc', 'eula', 'gaming', 'ganyu', 'gorou', 'hutao', 'jean', 'kaedeharakazuha', 'kaeya',
    'kamisatoayaka', 'kamisatoayato', 'keqing', 'kirara', 'kujousara', 'kukishinobu', 'lanyan', 'lisa',
    'mika', 'ningguang', 'noelle', 'raidenshogun', 'rosaria', 'sangonomiyakokomi', 'sayu', 'shenhe',
    'shikanoinheizou', 'skirk', 'tartaglia', 'thoma', 'xiangling', 'xianyun', 'xiao', 'xingqiu',
    'xinyan', 'yanfei', 'yaoyao', 'yelan', 'yoimiya', 'yunjin', 'zhongli',
    ...['aether', 'lumine'].flatMap(id => ['', '-anemo', '-geo', '-electro'].map(suffix => id + suffix)),
    ...['manekin', 'manekina'].flatMap(id =>
      ['', '-anemo', '-geo', '-electro', '-dendro', '-hydro', '-pyro', '-cryo'].map(suffix => id + suffix)),
  ];
  expect(new Set(characters).size).toBe(74);
  for (const id of characters) assertRefinedCharacterCards(await getCharacter(id));
}, 15000);
