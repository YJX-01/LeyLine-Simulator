import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { getArtifactMain, getBuildSources, getCharacter, getWeapon } from '@leyline/game-data';
import { characterMetadataSchema, createTalentRankReader, weaponMetadataSchema, type Build } from '@leyline/schema';
import { formatMetadata } from '../../../../tools/lib/metadata-order.mjs';
import { calculatorHitChoices } from '../../../../src/web/src/domain/calculator/hits';

it('keeps the damage category independent of the casting talent and the curated pin order', async () => {
  const character = await getCharacter('varesa');
  const hits = calculatorHitChoices(character);
  expect(hits.filter(hit => hit.common).map(hit => hit.hitId)).toEqual(['varesa.burst.param5', 'varesa.normal.param16']);
  expect(hits[0]).toMatchObject({ code: '小q', group: 'plunge', source: '元素爆发' });
  const plunges = hits.filter(hit => hit.skillId === 'varesa.normal' && hit.group === 'plunge');
  expect(Object.fromEntries(plunges.map(hit => [hit.hitId, hit.code]))).toEqual({
    'varesa.normal.param6': 'x1', 'varesa.normal.param7': 'x2', 'varesa.normal.param8': 'x3',
    'varesa.normal.param14': 'x4', 'varesa.normal.param15': 'x5', 'varesa.normal.param16': 'x6',
  });
  const metadata = { ...character.metadata, calculator: undefined };
  expect(characterMetadataSchema.safeParse(metadata).success).toBe(true);
  const legacy = calculatorHitChoices({ ...character, metadata });
  expect(legacy.some(hit => hit.common)).toBe(false);
  expect(new Set(legacy.map(hit => hit.hitId))).toEqual(new Set(hits.map(hit => hit.hitId)));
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
  expect(weapon.calculator?.buffs?.['beyondthechrysalis.loyalWind']?.alias).toBe('忠忱之风');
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
  expect(unequipped.filter(hit => hit.common).map(hit => hit.hitId)).toEqual(expectedPinned);
  const skillHits = unequipped.filter(hit => hit.group === 'skill');
  const burstHits = unequipped.filter(hit => hit.group === 'burst');
  expect(skillHits).toHaveLength(12);
  expect(burstHits).toHaveLength(4);
  expect(new Set(skillHits.map(hit => hit.code)).size).toBe(12);
  expect(new Set(burstHits.map(hit => hit.code)).size).toBe(4);
  expect(skillHits.some(hit => hit.code === '超导e')).toBe(false);
  expect(Object.fromEntries(skillHits.map(hit => [hit.hitId, [hit.code, hit.alias]]))).toEqual({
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
  expect(Object.fromEntries(burstHits.map(hit => [hit.hitId, [hit.code, hit.alias]]))).toEqual({
    'odette.burst.param1': ['q1', 'q冰伤'],
    'odette.burst.param2': ['q2', 'q冰伤尾段'],
    'odette.c4.coordinated-conduct': ['4命协同1', '四命协同星超导'],
    'odette.c4.coordinated-swirl': ['4命协同2', '四命协同星扩散'],
  });
  for (const hit of [...skillHits, ...burstHits]) {
    expect(hit.note, hit.hitId).toBeTruthy();
  }
  expect(unequipped.find(hit => hit.hitId === 'odette.burst.param1')?.note).toContain('施放<b>元素爆发</b>的<b>前3段</b>冰伤');
  expect(unequipped.find(hit => hit.hitId === 'odette.burst.param1')?.note).toContain('单击，共3击');

  const baseBuild: Build = {
    ...sources, character, weapon, artifactMain, schemaVersion: character.schemaVersion, dataVersion: character.dataVersion,
    kind: 'calculation-build', sets: [], artifacts: [], constellation: 0, ascension: 0, level: 1,
    weaponLevel: 1, weaponAscension: 0, refinement: 1, talents: { normal: 1, skill: 1, burst: 1 },
  };
  const c0Hits = calculatorHitChoices(character, baseBuild);
  expect(c0Hits.filter(hit => hit.common).map(hit => hit.hitId)).toEqual([
    'odette.skill.param3', 'odette.skill.param4',
    'odette.skill.param6', 'odette.skill.param7',
    'odette.skill.param9', 'odette.skill.param10',
    'odette.burst.param2', 'odette.burst.param1',
  ]);
  for (const id of ['odette.c1.finale-conduct', 'odette.c1.finale-swirl']) {
    expect(c0Hits.find(hit => hit.hitId === id)).toMatchObject({ available: false, common: false, requirement: '需要命座 1' });
  }
  expect(c0Hits.find(hit => hit.hitId === 'odette.c1.finale-conduct')?.note).toContain('一命的额外强化E，共舞结束额外触发，视为<b>星超导</b>反应伤害');
  expect(c0Hits.find(hit => hit.hitId === 'odette.c1.finale-conduct')?.note).toContain('需要命座 1');

  const staleCharacter = { ...character, metadata: { ...character.metadata, calculator: undefined } };
  const overlaid = calculatorHitChoices(staleCharacter, baseBuild, createTalentRankReader([{ build: baseBuild }]), character.metadata.calculator);
  expect(overlaid).toEqual(c0Hits);

  const c1Hits = calculatorHitChoices(character, { ...baseBuild, constellation: 1 });
  expect(c1Hits.filter(hit => hit.common).map(hit => hit.hitId)).toEqual(expectedPinned);
  for (const id of ['odette.c1.finale-conduct', 'odette.c1.finale-swirl']) {
    expect(c1Hits.find(hit => hit.hitId === id)).toMatchObject({ available: true, common: true });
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
    const choicesById = new Map(choices.map(choice => [choice.hitId, choice]));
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
