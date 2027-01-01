import { beforeAll, describe, expect, it } from 'vitest';
import { getArtifactMain, getArtifactSet, getBuildSources, getCharacter, getWeapon } from '@leyline/game-data';
import {
  characterDefinitionSchema,
  characterHitRef,
  elements,
  projectSchema,
  putHitFact,
  type ArtifactMainTable,
  type ArtifactSetDefinition,
  type Build,
  type CharacterDefinition,
  type Enemy,
  type Project,
  type StatKey,
  type WeaponDefinition,
} from '@leyline/schema';
import {
  compileCalculation,
  computeCharacterBaseStats,
  computeWeaponBaseStats,
  evaluateDamage,
  evaluateFormula,
  evaluateTimeline,
  resolveBuild,
  spawnBuffsForRecords,
} from '@leyline/engine';
import { createLegalArtifact } from '../helpers/test-fixtures';
import {
  addTimelineActor,
  addTimelineAction,
  addTimelineHit,
  attachFourPieceSet,
  catalogBaseValue,
  createTimelineProject,
  evaluateCatalogBase,
  eventCounts,
  hpFacts,
  selectCatalogHit,
} from '../helpers/timeline-fixtures';

const hilichurl: Enemy = {
  level: 90,
  resistances: Object.fromEntries(elements.map(element => [element, 0.1])) as Enemy['resistances'],
  defenseReduction: 0,
  defenseIgnore: 0,
};

function makeProject(build: Build, actorId = build.character.id) {
  const project = createTimelineProject(`dp-${actorId}`);
  project.enemy = structuredClone(hilichurl);
  const id = addTimelineActor(project, build, actorId);
  return { project, actorId: id };
}

function addManualHit(
  project: Project,
  actorId: string,
  build: Build,
  skillId: string,
  hitIndex: number,
  timeMs: number,
  options: {
    crit?: 'noncritical' | 'critical' | 'expected' | null;
    reaction?: 'none' | { type: 'vaporize' | 'melt'; trigger: 'record-owner' | null } | null;
    capture?: { recordId: string | null; phase: 'before' | 'after' | null };
    facts?: Project['timeline'][number]['damage'] extends infer D
      ? D extends { facts?: infer F }
        ? F
        : never
      : never;
    effectApplications?: { instanceId: string; active: boolean | null }[];
  } = {},
): string {
  const talent = build.character.talents.find(item => item.id === skillId)!;
  const hit = talent.hits[hitIndex];
  const id = `hit-${project.timeline.length + 1}`;
  project.timeline.push({
    id,
    actor: actorId,
    kind: 'damage',
    definition: `${actorId}-real-damage`,
    timeMs,
    order: project.timeline.length,
    damage: {
      hit: characterHitRef(build.character, hit.id),
      crit: options.crit === undefined ? 'noncritical' : options.crit,
      reaction: options.reaction === undefined ? 'none' : options.reaction,
      ...(options.capture ? { capture: options.capture } : {}),
      ...(options.facts ? { facts: options.facts } : {}),
      ...(options.effectApplications ? { effectApplications: options.effectApplications } : {}),
    },
  });
  return id;
}

describe('damage pipeline, scaling, base bonus, thresholds, and snapshots', () => {
  const chars = new Map<string, CharacterDefinition>();
  const weapons = new Map<string, WeaponDefinition>();
  let artifactMain: ArtifactMainTable;
  let buildSources: Pick<Build, 'sources' | 'artifactMainSourceRefs'>;
  let noblesse: ArtifactSetDefinition;
  const jeanAttackFav = 18.62 * 8.739 + 76.4582 + 41.0671 * 7.275 + 155.6;
  const jeanDefenseCin = (59.83 * 8.739 + 245.7) * (1 + 0.150133 * 4.594);
  const kaeyaAttackFav = 18.6984 * 8.349 + 66.90411 + 41.0671 * 7.275 + 155.6;

  beforeAll(async () => {
    const charIds = [
      'jean',
      'kaeya',
      'xingqiu',
      'yunjin',
      'beidou',
      'kamisatoayato',
      'raidenshogun',
      'eula',
      'chiori',
      'nahida',
      'noelle',
      'barbara',
    ];
    const weaponIds = [
      'favoniussword',
      'harbingerofdawn',
      'festeringdesire',
      'cinnabarspindle',
      'wastergreatsword',
      'dullblade',
      'beginnersprotector',
      'apprenticesnotes',
      'oldmercspal',
    ];
    const [loadedChars, loadedWeapons, loadedSet, loadedMain, loadedSources] = await Promise.all([
      Promise.all(charIds.map(async id => [id, await getCharacter(id)] as const)),
      Promise.all(weaponIds.map(async id => [id, await getWeapon(id)] as const)),
      getArtifactSet('noblesseoblige'),
      getArtifactMain(),
      getBuildSources(),
    ]);
    for (const [id, def] of loadedChars) chars.set(id, def);
    for (const [id, def] of loadedWeapons) weapons.set(id, def);
    noblesse = loadedSet;
    artifactMain = loadedMain;
    buildSources = loadedSources;
  });

  async function buildFrom(
    charId: string,
    weaponId = 'favoniussword',
    overrides: Partial<Build> = {},
  ): Promise<Build> {
    const character = chars.get(charId) ?? await getCharacter(charId);
    const weapon = weapons.get(weaponId) ?? await getWeapon(weaponId);
    return {
      kind: 'calculation-build',
      dataVersion: character.dataVersion,
      character,
      weapon,
      sets: [],
      artifacts: [],
      artifactMain,
      ...structuredClone(buildSources),
      level: 90,
      ascension: 6,
      constellation: 0,
      talents: { normal: 9, skill: 9, burst: 9 },
      weaponLevel: 90,
      weaponAscension: 6,
      refinement: 1,
      ...overrides,
    };
  }

  it.each([
    ['jean', 0, 0.88796],
    ['jean', 5, 2.97672],
    ['kaeya', 0, 0.9875],
    ['xingqiu', 2, 0.52456],
    ['xingqiu', 11, 2.933586],
  ] as const)('evaluates %s normal-family hit %i identically in direct and timeline modes', async (id, hitIndex, coeff) => {
    const build = await buildFrom(id, 'favoniussword');
    const white = id === 'jean'
      ? 18.62 * 8.739 + 76.4582
      : id === 'kaeya'
        ? 18.6984 * 8.349 + 66.90411
        : 16.9176 * 8.349 + 60.53229;
    const attack = (white + 41.0671 * 7.275 + 155.6) * (id === 'xingqiu' ? 1.24 : 1);
    const expected = attack * coeff * 0.5 * 0.9;
    const damage = {
      ...selectCatalogHit(build, `${id}.normal`, hitIndex),
      crit: 'noncritical' as const,
      reaction: 'none' as const,
    };
    const direct = evaluateDamage(build, damage, hilichurl);
    expect(direct.status).toBe('complete');
    expect(direct.value).toBeCloseTo(expected, 8);

    const { project, actorId } = makeProject(build);
    addManualHit(project, actorId, build, `${id}.normal`, hitIndex, 0);
    const timeline = evaluateTimeline(project);
    expect(timeline.status).toBe('complete');
    expect(timeline.points).toHaveLength(1);
    expect(timeline.totalValue).toBeCloseTo(expected, 8);
  });

  it('applies Harbinger strict 90% HP threshold lazily only when crit probability is read', async () => {
    const build = await buildFrom('jean', 'harbingerofdawn');
    expect(resolveBuild(build, { hpRatio: 0.9 }).stats.critRate).toBeCloseTo(0.05, 12);
    expect(resolveBuild(build, { hpRatio: 1 }).stats.critRate).toBeCloseTo(0.19, 12);
    expect(resolveBuild({ ...build, refinement: 5 }, { hpRatio: 1 }).stats.critRate).toBeCloseTo(0.33, 12);
    expect(resolveBuild(build, { hpRatio: null }).stats.critRate).toBeCloseTo(0.05, 12);

    const request = {
      ...selectCatalogHit(build, 'jean.skill', 0),
      crit: 'noncritical' as const,
      reaction: 'none' as const,
    };
    const noncrit = evaluateDamage(build, request, hilichurl);
    const expectedBase = (18.62 * 8.739 + 76.4582 + 38.7413 * 7.346 + 116.7) * 4.964;
    expect(noncrit.value).toBeCloseTo(expectedBase * 0.45, 8);

    const expected = evaluateDamage(build, { ...request, crit: 'expected' }, hilichurl);
    expect(expected.status).toBe('complete');
    expect(expected.value!).toBeGreaterThan(noncrit.value!);
    expect(expected.assumptions?.some(item => item.key === 'hpRatio')).toBe(true);

    const defaulted = evaluateDamage(build, { ...request, crit: null, facts: hpFacts('owner', 1) }, hilichurl);
    expect(defaulted.status).toBe('complete');
    expect(defaulted.assumptions?.some(item => item.key === 'critMode')).toBe(true);
  });

  it('applies category-scoped weapon bonus on Festering Desire and rejects illegal build levels', async () => {
    const build = await buildFrom('jean', 'festeringdesire');
    const result = evaluateDamage(
      build,
      { ...selectCatalogHit(build, 'jean.skill', 0), crit: 'expected', reaction: 'none' },
      hilichurl,
    );
    const attack = 18.62 * 8.739 + 76.4582 + 42.401 * 8.349 + 155.6;
    expect(result.status).toBe('complete');
    expect(result.value).toBeCloseTo(attack * 4.964 * 1.16 * (1 + 0.11 * 0.5) * 0.45, 8);
    expect(evaluateDamage({ ...build, level: 19, ascension: 1 }, { ...selectCatalogHit(build, 'jean.skill', 0), crit: 'noncritical', reaction: 'none' }, hilichurl).status).toBe('invalid');
  });

  it('adds Cinnabar flat DEF base bonus at R1/R5 before recipient multipliers and ignores normals', async () => {
    for (const refinement of [1, 5]) {
      const build = await buildFrom('jean', 'cinnabarspindle', { refinement });
      const { project, actorId } = makeProject(build);
      addManualHit(project, actorId, build, 'jean.skill', 0, 0);
      project.buffs = [{
        id: 'buff-cinnabar',
        actorId,
        buff: { namespace: 'builtin', id: 'cinnabarspindle.defense-skill-base.base' },
        startMs: 0,
        endMs: 100,
      }];
      const result = evaluateTimeline(project);
      const added = jeanDefenseCin * [0.4, 0.5, 0.6, 0.7, 0.8][refinement - 1];
      expect(result.status).toBe('complete');
      expect(result.points[0].real?.baseDamage).toBeCloseTo(jeanAttackFav * 4.964, 8);
      expect(result.points[0].real?.baseDamageBonus).toBeCloseTo(added, 8);
      expect(result.totalValue).toBeCloseTo((jeanAttackFav * 4.964 + added) * 0.45, 8);
      expect(Object.hasOwn(resolveBuild(build).stats, 'baseDamageBonus')).toBe(false);
    }

    const normalBuild = await buildFrom('jean', 'cinnabarspindle');
    const { project, actorId } = makeProject(normalBuild);
    addManualHit(project, actorId, normalBuild, 'jean.normal', 0, 0);
    addManualHit(project, actorId, normalBuild, 'jean.skill', 0, 20);
    project.buffs = [{
      id: 'buff-cinnabar',
      actorId,
      buff: { namespace: 'builtin', id: 'cinnabarspindle.defense-skill-base.base' },
      startMs: 0,
      endMs: 100,
    }];
    const initial = evaluateTimeline(project);
    const instance = initial.effectInstances!.find(item => item.content?.entity === 'cinnabarspindle')!;
    expect(initial.points[0].real?.baseDamageBonus).toBe(0);
    expect(initial.points[1].real?.baseDamageBonus).toBeCloseTo(jeanDefenseCin * 0.4, 8);

    // Explicitly marking a mismatched skill-only effect on a normal hit fails validation.
    project.timeline[0].damage!.effectApplications = [{ instanceId: instance.id, active: true }];
    expect(evaluateTimeline(project).status).toBe('invalid');
  });

  it('distinguishes missing, unknown, and inactive Cinnabar and Yun Jin applications', async () => {
    const build = await buildFrom('jean', 'cinnabarspindle');
    const { project, actorId } = makeProject(build);
    addManualHit(project, actorId, build, 'jean.skill', 0, 0);
    project.buffs = [{
      id: 'buff-cinnabar',
      actorId,
      buff: { namespace: 'builtin', id: 'cinnabarspindle.defense-skill-base.base' },
      startMs: 0,
      endMs: 100,
    }];
    const instance = evaluateTimeline(project).effectInstances!.find(item => item.content?.entity === 'cinnabarspindle')!;
    for (const mode of ['inactive', 'unknown'] as const) {
      project.timeline[0].damage!.effectApplications = [{ instanceId: instance.id, active: mode === 'inactive' ? false : null }];
      const res = evaluateTimeline(project);
      expect(res.status).toBe('complete');
      expect(res.points[0].real?.baseDamageBonus).toBe(0);
    }

    const yunjin = chars.get('yunjin')!;
    const formula = yunjin.calculation.bundle.formulas.find(item => item.identity.id === 'yunjin.flying-cloud-base')!;
    const param = yunjin.talents.find(item => item.id === 'yunjin.burst')!.parameters.find(item => item.id === 'param2')!;
    const compiled = compileCalculation(yunjin.calculation.bundle);
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    const def9 = 61.5741 * 8.349 + 220.311;
    const evalOut = evaluateFormula(compiled.program, formula.identity, {
      def: { kind: 'quantity', unit: 'defense', value: def9 },
      rate: { kind: 'quantity', unit: 'scalar', value: param.values[8] },
    });
    expect(evalOut.outputs.bonus).toMatchObject({ state: 'known', value: { value: expect.closeTo(def9 * 0.54672, 8) } });

    const kaeya = await buildFrom('kaeya', 'favoniussword');
    const yjBuild = await buildFrom('yunjin', 'beginnersprotector', { weaponLevel: 70, weaponAscension: 4 });
    const team = makeProject(kaeya, 'kaeya');
    const yjId = addTimelineActor(team.project, yjBuild, 'yunjin');
    team.project.timeline.push({
      id: 'yj-q',
      actor: yjId,
      timeMs: 0,
      order: 0,
      kind: 'action',
      definition: `${yjId}-character`,
      skillId: 'yunjin.burst',
    });
    team.project.buffs = [{
      id: 'buff-yj-q',
      actorId: yjId,
      buff: { namespace: 'builtin', id: 'yunjin.flying-cloud-base.base' },
      startMs: 0,
      endMs: 12000,
      parentId: 'yj-q',
    }];
    const kaeyaHitId = addManualHit(team.project, 'kaeya', kaeya, 'kaeya.normal', 0, 1000);
    const hitRecord = team.project.timeline.find(item => item.id === kaeyaHitId)!;
    putHitFact(hitRecord.damage!.facts ??= [], { kind: 'actor', id: 'kaeya' }, 'yunjin.flagFormation', { kind: 'boolean', value: false });
    const yjInstance = evaluateTimeline(team.project).effectInstances!.find(
      item => item.modifiers?.some(mod => mod.definition === 'yunjin.flying-cloud-base.base'),
    )!;
    hitRecord.damage!.effectApplications = [{ instanceId: yjInstance.id, active: true }];
    expect(evaluateTimeline(team.project).points[0].real?.baseDamageBonus).toBeGreaterThan(0);
    hitRecord.damage!.effectApplications = [{ instanceId: yjInstance.id, active: false }];
    expect(evaluateTimeline(team.project).points[0].real?.baseDamageBonus).toBe(0);
  });

  it.each([0, 1, 2])('scales Beidou counter charge %i and rejects invalid count derivatives', async counterCharge => {
    const build = await buildFrom('beidou', 'wastergreatsword', {
      talents: { normal: 1, skill: 9, burst: 9 },
      weaponLevel: 70,
      weaponAscension: 4,
    });
    const attack = 18.87648 * 8.349 + 67.54129 + 23.245 * 5.968 + 46.7;
    const expectedBase = attack * (2.0672 + 2.72 * counterCharge);
    const request = {
      hit: characterHitRef(build.character, 'beidou.skill.param3'),
      crit: 'noncritical' as const,
      reaction: 'none' as const,
      facts: eventCounts({ counterCharge }),
    };
    const direct = evaluateDamage(build, request, hilichurl);
    expect(direct.status).toBe('complete');
    expect(direct.baseDamage).toBeCloseTo(expectedBase, 8);
    expect(direct.value).toBeCloseTo(expectedBase * 1.24 * 0.45, 8);

    if (counterCharge === 0) {
      const invalidCases: Record<string, number | null>[] = [
        { counterCharge: -1 },
        { counterCharge: 3 },
        { counterCharge: 0.5 },
        { resolve: 1 },
      ];
      for (const invalid of invalidCases) {
        expect(evaluateDamage(build, { ...request, facts: eventCounts(invalid) }, hilichurl).status).toBe('invalid');
      }
      const missingCount = evaluateDamage(build, { ...request, facts: undefined }, hilichurl);
      expect(missingCount.status).toBe('complete');
      expect(missingCount.scaling[1].count).toEqual({ input: 'counterCharge', value: 0 });
      expect(missingCount.scaling[1].multiplier).toBeNull();
    }
  });

  it('handles multi-stat bases, fractional Resolve, Namisen C1/C2 gates, and missing required inputs', () => {
    const ayato = chars.get('kamisatoayato')!;
    const ayatoAtk = 23.275 * 8.739 + 95.57275 + 23.245 * 5.968 + 46.7;
    const ayatoHp = 1067.7184 * 8.739 + 4384.629;
    const shunsuiken = evaluateCatalogBase(ayato, 'kamisatoayato.skill', 0, 9, stat => (stat === 'attack' ? ayatoAtk : stat === 'hp' ? ayatoHp : null), { namisen: 4 });
    expect(catalogBaseValue(shunsuiken)).toBeCloseTo(ayatoAtk * 0.9717 + ayatoHp * 0.010308 * 4, 8);
    const zeroNamisen = evaluateCatalogBase(ayato, 'kamisatoayato.skill', 0, 9, stat => (stat === 'attack' ? ayatoAtk : null), { namisen: 0 });
    expect(catalogBaseValue(zeroNamisen)).toBeCloseTo(ayatoAtk * 0.9717, 8);
    expect(zeroNamisen.trace.some(node => node.nodeId === 'attribute.hp')).toBe(false);

    const raiden = chars.get('raidenshogun')!;
    const raidenAtk = 26.2542 * 8.739 + 107.80606 + 23.245 * 5.968 + 46.7;
    const resolveRes = evaluateCatalogBase(raiden, 'raidenshogun.burst', 0, 9, () => raidenAtk, { resolve: 15.2 });
    expect(catalogBaseValue(resolveRes)).toBeCloseTo(raidenAtk * (6.8136 + 0.066096 * 15.2), 8);

    const eula = chars.get('eula')!;
    const eulaOmitted = evaluateCatalogBase(eula, 'eula.burst', 1, 9, () => 1000);
    expect(catalogBaseValue(eulaOmitted)).toBeCloseTo(1000 * 6.74344, 8);
    expect(eulaOmitted.assumptions?.some(item => item.key === 'lightfallEnergy')).toBe(true);
    const eulaNull = evaluateCatalogBase(eula, 'eula.burst', 1, 9, () => 1000, { lightfallEnergy: null });
    expect(catalogBaseValue(eulaNull)).toBeNull();
    expect(eulaNull.requiredInputs.some(input => input.key === 'lightfallEnergy')).toBe(true);

    const chiori = chars.get('chiori')!;
    expect(catalogBaseValue(evaluateCatalogBase(chiori, 'chiori.skill', 0, 9, stat => (stat === 'attack' ? 1000 : stat === 'defense' ? 2000 : null)))).toBeCloseTo(1395.36 + 3488.4, 8);
    const nahida = chars.get('nahida')!;
    expect(catalogBaseValue(evaluateCatalogBase(nahida, 'nahida.skill', 2, 9, stat => (stat === 'attack' ? 800 : null)))).toBeNull();

    const invalidChar = structuredClone(chars.get('beidou')!);
    delete invalidChar.talents.find(talent => talent.category === 'skill')!.inputs;
    expect(characterDefinitionSchema.safeParse(invalidChar).success).toBe(false);
  });

  it('enforces Ayato C2 max HP at 3+ Namisen stacks and C1 target HP <= 50% threshold', async () => {
    const build = await buildFrom('kamisatoayato', 'dullblade', {
      talents: { normal: 1, skill: 9, burst: 9 },
      weaponLevel: 70,
      weaponAscension: 4,
      constellation: 0,
    });
    const baseReq = {
      hit: characterHitRef(build.character, 'kamisatoayato.skill.param1'),
      crit: 'noncritical' as const,
      reaction: 'none' as const,
      facts: eventCounts({ namisen: 5 }),
    };
    expect(evaluateDamage(build, baseReq, hilichurl).status).toBe('invalid');
    const c2 = { ...build, constellation: 2 };
    const atk = 23.275 * 8.739 + 95.57275 + 23.245 * 5.968 + 46.7;
    const hp = 1067.7184 * 8.739 + 4384.629;
    for (const [stacks, targetHp] of [[2, 0.5], [3, 0.5], [5, 0.5001]] as const) {
      const req = {
        ...baseReq,
        facts: [
          ...eventCounts({ namisen: stacks }),
          {
            subject: { kind: 'target' as const, id: 'target' },
            values: {
              targetHpRatio: {
                value: { kind: 'quantity' as const, unit: 'scalar' as const, value: targetHp },
                provenance: 'explicit' as const,
                sourceRefs: [],
              },
            },
          },
        ],
      };
      const expected = (atk * 0.9717 + hp * (stacks >= 3 ? 1.5 : 1) * 0.010308 * stacks) * 0.45 * (targetHp <= 0.5 ? 1.4 : 1);
      expect(evaluateDamage(c2, req, hilichurl).value).toBeCloseTo(expected, 7);
    }
  });

  it('rejects standalone damage queries on auxiliary-only talents and preserves direct query coverage', async () => {
    for (const [charId, cat] of [['nahida', 'burst'], ['barbara', 'burst']] as const) {
      const character = chars.get(charId)!;
      const talent = character.talents.find(item => item.category === cat)!;
      expect(talent.noIndependentDamage).toBe(true);
      expect(talent.hits).toEqual([]);
      const build = await buildFrom(charId, 'apprenticesnotes', { weaponLevel: 70, weaponAscension: 4 });
      const res = evaluateDamage(build, { ...selectCatalogHit(build, talent.id, 0), crit: 'noncritical', reaction: 'none' }, hilichurl);
      expect(res.status).toBe('invalid');
    }

    const noelle = await buildFrom('noelle', 'wastergreatsword', { weaponLevel: 70, weaponAscension: 4 });
    const noelleDef = (66.95325 * 8.349 + 239.5575) * 1.3;
    expect(evaluateDamage(noelle, { ...selectCatalogHit(noelle, 'noelle.skill', 0), crit: 'noncritical', reaction: 'none' }, hilichurl).value).toBeCloseTo(noelleDef * 2.04 * 0.45, 7);
    const noelleOld = { ...noelle, weapon: weapons.get('oldmercspal')! };
    expect(evaluateDamage(noelleOld, { ...selectCatalogHit(noelleOld, 'noelle.skill', 0), crit: 'noncritical', reaction: 'none' }, hilichurl).value).toBeCloseTo(noelleDef * 2.04 * 0.45, 7);
  });

  it('captures before/after Noblesse snapshots on synthetic legal artifacts and retains after expiry', async () => {
    const pieces = (['flower', 'plume', 'sands', 'goblet', 'circlet'] as const).map((slot, index) =>
      createLegalArtifact({
        id: `snap-noblesse-${slot}`,
        setId: 'noblesseoblige',
        slot,
        rarity: 5,
        level: 20,
        mainStat: slot === 'flower' ? 'hp' : slot === 'plume' ? 'attack' : slot === 'sands' ? 'attackPercent' : slot === 'goblet' ? 'cryoBonus' : 'critRate',
        substats: ['attackPercent', 'attack', 'critRate', 'elementalMastery'],
        seed: 701 + index * 17,
      }),
    );
    const kaeyaBase = await buildFrom('kaeya', 'favoniussword', { talents: { normal: 1, skill: 9, burst: 9 } });
    const kaeyaWithSet = {
      ...kaeyaBase,
      sets: [noblesse],
      artifacts: pieces.map(piece => ({ ...structuredClone(piece), inventory: null, sourceRefs: [] })),
    };
    const stats: Partial<Record<StatKey, number>> = {};
    for (const item of pieces) {
      stats[item.mainStat] = (stats[item.mainStat] ?? 0) + kaeyaBase.artifactMain[item.rarity][item.mainStat]![item.level];
      for (const sub of item.substats) {
        stats[sub.stat] = (stats[sub.stat] ?? 0) + sub.value;
      }
    }
    const { project, actorId } = makeProject(kaeyaWithSet, 'kaeya');
    const source = addTimelineAction(project, actorId, 'kaeya.burst', 0);
    spawnBuffsForRecords(project, [source]);
    const hitId = addTimelineHit(project, actorId, 'kaeya.burst.param1', 13000, {
      crit: 'noncritical',
      reaction: 'none',
      capture: { recordId: source, phase: 'after' },
    });
    const baseAtk = kaeyaAttackFav * (1 + (stats.attackPercent ?? 0)) + (stats.attack ?? 0);
    const capturedAtk = baseAtk + kaeyaAttackFav * 0.2;
    // 4pc Noblesse includes the 2pc +20% Burst DMG bonus.
    const bonus = 1 + (stats.cryoBonus ?? 0) + 0.2;
    const afterRes = evaluateTimeline(project);
    expect(afterRes.status).toBe('complete');
    expect(afterRes.totalValue).toBeCloseTo(capturedAtk * 1.3192 * bonus * 0.45, 7);
    expect(afterRes.reads?.some(read => read.key === 'attack' && read.recordId === source)).toBe(true);

    const record = project.timeline.find(item => item.id === hitId)!;
    record.damage!.capture!.phase = 'before';
    expect(evaluateTimeline(project).totalValue).toBeCloseTo(baseAtk * 1.3192 * bonus * 0.45, 7);

    // Direct query without a source anchor cannot resolve a snapshotted hit.
    expect(evaluateDamage(kaeyaWithSet, record.damage, hilichurl).value).toBeNull();

    // Missing capture reference on a timeline auto-binds or falls back to virtual current-time capture.
    const orphan = structuredClone(project);
    orphan.timeline = orphan.timeline.filter(item => item.id !== source);
    orphan.buffs = (orphan.buffs ?? []).filter(buff => buff.parentId !== source);
    delete orphan.timeline[0].damage!.capture;
    const virtual = evaluateTimeline(orphan);
    expect(virtual.status).toBe('complete');
    expect(virtual.points[0].real?.assumptions?.some(item => item.category === 'hit-premise')).toBe(true);

    // Invalid future capture anchor is rejected by schema and timeline evaluation.
    const future = structuredClone(project);
    future.timeline.find(item => item.id === source)!.timeMs = 14000;
    expect(projectSchema.safeParse(future).success).toBe(false);
    expect(evaluateTimeline(future).status).toBe('invalid');

    // Jean theoretical 4pc Noblesse retains team buff on Kaeya burst cast at 6s and hit at 13s.
    const jeanBuff = await attachFourPieceSet(await buildFrom('jean', 'favoniussword'), noblesse);
    const team = makeProject(jeanBuff, 'jean');
    const kaeyaId = addTimelineActor(team.project, kaeyaBase, 'kaeya');
    const jeanBurst = addTimelineAction(team.project, 'jean', 'jean.burst', 0);
    spawnBuffsForRecords(team.project, [jeanBurst]);
    const kaeyaBurst = addTimelineAction(team.project, kaeyaId, 'kaeya.burst', 6000);
    addTimelineHit(team.project, kaeyaId, 'kaeya.burst.param1', 13000, {
      crit: 'noncritical',
      reaction: 'none',
      capture: { recordId: kaeyaBurst, phase: 'before' },
    });
    const teamRes = evaluateTimeline(team.project);
    expect(teamRes.status).toBe('complete');
    expect(teamRes.totalValue).toBeCloseTo(kaeyaAttackFav * 1.2 * 1.3192 * 0.45, 7);
  });

  it('computes character and weapon base stats directly from progression curves and promotions', async () => {
    const [furina, lauma, homa, dull] = await Promise.all([
      getCharacter('furina'),
      getCharacter('lauma'),
      getWeapon('staffofhoma'),
      getWeapon('dullblade'),
    ]);

    for (const [level, ascension] of [[1, 0], [90, 6], [100, 6]] as const) {
      const stats = computeCharacterBaseStats(furina, level, ascension);
      const promo = furina.progression.promotion[ascension];
      expect(stats.hp.total).toBeCloseTo(furina.attributes.base.hp * furina.progression.curves.hp[level] + promo.hp, 6);
      expect(stats.attack.total).toBeCloseTo(furina.attributes.base.attack * furina.progression.curves.attack[level] + promo.attack, 6);
      expect(stats.defense.total).toBeCloseTo(furina.attributes.base.defense * furina.progression.curves.defense[level] + promo.defense, 6);
      expect(stats.specialized).toEqual(promo.specialized ? { stat: 'critRate', value: promo.specialized } : null);
    }

    expect(computeCharacterBaseStats(lauma, 90, 6).elementalMastery).toBe(lauma.attributes.base.elementalMastery);

    const homa90 = computeWeaponBaseStats(homa, 90, 6);
    expect(homa90.attack.total).toBeCloseTo(homa.baseAttack * homa.attackCurve[90] + homa.promotion[6], 6);
    expect(homa90.substat?.stat).toBe(homa.stat);
    expect(homa90.substat?.value).toBeCloseTo(homa.baseStat * homa.statCurve[90], 6);

    const dull70 = computeWeaponBaseStats(dull, 70, 4);
    expect(dull70.attack.total).toBeCloseTo(dull.baseAttack * dull.attackCurve[70] + dull.promotion[4], 6);
    expect(dull70.substat).toBeNull();
  });
});
