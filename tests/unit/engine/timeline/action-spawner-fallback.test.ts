import { beforeAll, describe, expect, it } from 'vitest';
import {
  GENERIC_REFERENCE_TIMING_TABLE,
  listActionCandidateHits,
  resolveFallbackHits,
  resolveGenericActionTiming,
  spawnActionChildren,
} from '@leyline/engine';
import {
  APP_VERSION,
  characterHitRef,
  findBuildHit,
  type ActionKind,
  type Build,
  type CharacterDefinition,
  type Project,
  type WeaponDefinition,
} from '@leyline/schema';
import {
  DATA_VERSION,
  getArtifactMain,
  getBuildSources,
  getCharacter,
  getCharacterActions,
  getWeapon,
  loadCatalog,
} from '@leyline/game-data';
import { addTestAction, addTestActor, createTestProject } from '../../../helpers/timeline-action-fixture';

type ActorEntry = Project['candidate']['actors'][number];

let catalog: Awaited<ReturnType<typeof loadCatalog>>;
let artifactMain: Awaited<ReturnType<typeof getArtifactMain>>;
let buildSources: Awaited<ReturnType<typeof getBuildSources>>;
const weaponByType = new Map<string, WeaponDefinition>();
const characterCache = new Map<string, CharacterDefinition>();

async function loadCharacterCached(id: string): Promise<CharacterDefinition> {
  let cached = characterCache.get(id);
  if (!cached) {
    cached = await getCharacter(id);
    characterCache.set(id, cached);
  }
  return cached;
}

async function buildFor(characterId: string, constellation = 0): Promise<Build> {
  const character = await loadCharacterCached(characterId);
  const weapon = weaponByType.get(character.identity.weaponType);
  if (!weapon) throw new Error(`Missing weapon for ${character.identity.weaponType}`);
  return {
    schemaVersion: APP_VERSION,
    kind: 'calculation-build',
    dataVersion: character.dataVersion ?? DATA_VERSION,
    character,
    weapon,
    sets: [],
    artifacts: [],
    artifactMain,
    ...buildSources,
    level: 90,
    ascension: 6,
    constellation,
    talents: { normal: 9, skill: 9, burst: 9 },
    weaponLevel: 90,
    weaponAscension: 6,
    refinement: 1,
  };
}

function actorFromBuild(build: Build): ActorEntry {
  return {
    id: build.character.id,
    name: build.character.identity.name,
    character: `${build.character.id}-character`,
    weapon: `${build.character.id}-weapon`,
    element: build.character.identity.element,
    inputs: {},
    build,
  };
}

beforeAll(async () => {
  [catalog, artifactMain, buildSources] = await Promise.all([
    loadCatalog(),
    getArtifactMain(),
    getBuildSources(),
  ]);
  for (const entry of catalog.weapons) {
    if (!weaponByType.has(entry.weaponType)) {
      weaponByType.set(entry.weaponType, await getWeapon(entry.id));
    }
  }
}, 30000);

describe('Deterministic primary-hit fallback & candidate hit listing', () => {
  it('resolves bow aim vs charged and multi-tier charged attacks deterministically', async () => {
    const [amber, ganyu, lyney, tighnari, sethos] = await Promise.all([
      buildFor('amber'),
      buildFor('ganyu'),
      buildFor('lyney'),
      buildFor('tighnari'),
      buildFor('sethos'),
    ]);

    expect(resolveFallbackHits(actorFromBuild(amber), 'amber.normal', 'aim', 'aim').hitIds).toEqual(['amber.normal.param6']);
    expect(resolveFallbackHits(actorFromBuild(amber), 'amber.normal', 'charged', 'charged').hitIds).toEqual(['amber.normal.param7']);

    // Multi-tier charged bows separate uncharged aim from #1 pinned charged hit.
    expect(resolveFallbackHits(actorFromBuild(ganyu), 'ganyu.normal', 'aim', 'aim').hitIds).toEqual(['ganyu.normal.param7']);
    const ganyuCharged = resolveFallbackHits(actorFromBuild(ganyu), 'ganyu.normal', 'charged', 'charged');
    expect(ganyuCharged.hitIds).toEqual(['ganyu.normal.param10']);
    expect(ganyuCharged.gapReason).toContain('霜华矢·霜华绽发伤害');

    expect(resolveFallbackHits(actorFromBuild(lyney), 'lyney.normal', 'aim', 'aim').hitIds).toEqual(['lyney.normal.param9']);
    expect(resolveFallbackHits(actorFromBuild(lyney), 'lyney.normal', 'charged', 'charged').hitIds).toEqual(['lyney.normal.param11']);

    expect(resolveFallbackHits(actorFromBuild(tighnari), 'tighnari.normal', 'aim', 'aim').hitIds).toEqual(['tighnari.normal.param5']);
    expect(resolveFallbackHits(actorFromBuild(tighnari), 'tighnari.normal', 'charged', 'charged').hitIds).toEqual(['tighnari.normal.param7']);

    expect(resolveFallbackHits(actorFromBuild(sethos), 'sethos.normal', 'aim', 'aim').hitIds).toEqual(['sethos.normal.param5']);
    expect(resolveFallbackHits(actorFromBuild(sethos), 'sethos.normal', 'charged', 'charged').hitIds).toEqual(['sethos.normal.param7']);
  }, 15000);

  it('resolves multi-form skill tap/hold/hold-1/hold-2 and cross-category skills', async () => {
    const [eula, yunjin, lisa, zhongli, yaemiko, mualani] = await Promise.all([
      buildFor('eula'),
      buildFor('yunjin'),
      buildFor('lisa'),
      buildFor('zhongli'),
      buildFor('yaemiko', 0),
      buildFor('mualani'),
    ]);

    expect(resolveFallbackHits(actorFromBuild(eula), 'eula.skill', 'skill', 'tap').hitIds).toEqual(['eula.skill.param1']);
    expect(resolveFallbackHits(actorFromBuild(eula), 'eula.skill', 'skill', 'hold').hitIds).toEqual(['eula.skill.param2']);

    expect(resolveFallbackHits(actorFromBuild(yunjin), 'yunjin.skill', 'skill', 'tap').hitIds).toEqual(['yunjin.skill.param3']);
    expect(resolveFallbackHits(actorFromBuild(yunjin), 'yunjin.skill', 'skill', 'hold-1').hitIds).toEqual(['yunjin.skill.param4']);
    expect(resolveFallbackHits(actorFromBuild(yunjin), 'yunjin.skill', 'skill', 'hold-2').hitIds).toEqual(['yunjin.skill.param5']);
    const yunjinHold = resolveFallbackHits(actorFromBuild(yunjin), 'yunjin.skill', 'skill', 'hold');
    expect(yunjinHold.hitIds).toEqual(['yunjin.skill.param5']);
    expect(yunjinHold.gapReason).toBeTruthy();

    expect(resolveFallbackHits(actorFromBuild(lisa), 'lisa.skill', 'skill', 'tap').hitIds).toEqual(['lisa.skill.param6']);
    const lisaHold = resolveFallbackHits(actorFromBuild(lisa), 'lisa.skill', 'skill', 'hold');
    expect(lisaHold.hitIds).toEqual(['lisa.skill.param4']);
    expect(lisaHold.gapReason).toBeTruthy();

    expect(resolveFallbackHits(actorFromBuild(zhongli), 'zhongli.skill', 'skill', 'hold').hitIds).toEqual(['zhongli.skill.param4']);
    expect(resolveFallbackHits(actorFromBuild(zhongli), 'zhongli.skill', 'skill', 'tap').hitIds).toEqual(['zhongli.skill.param2']);

    // C0 Yae Miko prefers unlocked pinned hit (Tier 3) over C2-gated Tier 4.
    expect(resolveFallbackHits(actorFromBuild(yaemiko), 'yaemiko.skill', 'skill', 'tap').hitIds).toEqual(['yaemiko.skill.param3']);

    // Mualani skill deals normal-category damage; fallback relaxes category filter rather than returning empty.
    expect(resolveFallbackHits(actorFromBuild(mualani), 'mualani.skill', 'skill', 'tap').hitIds).toEqual(['mualani.skill.param1']);
  }, 15000);

  it('resolves multi-hit and cross-category bursts, normal steps, and plunge tiers', async () => {
    const [ayaka, tartaglia, rosaria, cyno, ningguang, aloy, yoimiya, varesa, yanfei] = await Promise.all([
      buildFor('kamisatoayaka'),
      buildFor('tartaglia'),
      buildFor('rosaria'),
      buildFor('cyno'),
      buildFor('ningguang'),
      buildFor('aloy'),
      buildFor('yoimiya'),
      buildFor('varesa'),
      buildFor('yanfei', 0),
    ]);

    expect(resolveFallbackHits(actorFromBuild(ayaka), 'kamisatoayaka.burst', 'burst', 'burst').hitIds).toEqual(['kamisatoayaka.burst.param1']);
    expect(resolveFallbackHits(actorFromBuild(tartaglia), 'tartaglia.burst', 'burst', 'burst').hitIds).toEqual(['tartaglia.burst.param3']);
    expect(resolveFallbackHits(actorFromBuild(rosaria), 'rosaria.burst', 'burst', 'burst').hitIds).toEqual([
      'rosaria.burst.param1',
      'rosaria.burst.param2',
    ]);
    expect(resolveFallbackHits(actorFromBuild(cyno), 'cyno.burst', 'burst', 'burst').hitIds).toEqual(['cyno.burst.param1']);

    // Ningguang has a single unnumbered normal attack hit.
    expect(resolveFallbackHits(actorFromBuild(ningguang), 'ningguang.normal', 'normal', 'a1').hitIds).toEqual(['ningguang.normal.param1']);

    // Aloy N1 has two sequential pairs (physical vs cryo-infused); pinned cryo pair is selected without mixing both pairs.
    expect(resolveFallbackHits(actorFromBuild(aloy), 'aloy.normal', 'normal', 'a1').hitIds).toEqual([
      'aloy.normal.ice-1',
      'aloy.normal.ice-2',
    ]);

    // Yoimiya N1 selects pinned infused hit; N2 has no pinned entry and selects named base step.
    expect(resolveFallbackHits(actorFromBuild(yoimiya), 'yoimiya.normal', 'normal', 'a1').hitIds).toEqual(['yoimiya.normal.param1.pyro']);
    expect(resolveFallbackHits(actorFromBuild(yoimiya), 'yoimiya.normal', 'normal', 'a2').hitIds).toEqual(['yoimiya.normal.param2']);

    // Plunge exact high/low vs generic default primary.
    expect(resolveFallbackHits(actorFromBuild(ayaka), 'kamisatoayaka.normal', 'plunge', 'high-plunge').hitIds).toEqual(['kamisatoayaka.normal.param12']);
    expect(resolveFallbackHits(actorFromBuild(ayaka), 'kamisatoayaka.normal', 'plunge', 'low-plunge').hitIds).toEqual(['kamisatoayaka.normal.param11']);
    const genericPlunge = resolveFallbackHits(actorFromBuild(ayaka), 'kamisatoayaka.normal', 'plunge', 'plunge');
    expect(genericPlunge.hitIds).toEqual(['kamisatoayaka.normal.param12']);
    expect(genericPlunge.gapReason).toContain('高空坠地冲击伤害');

    // Varesa pins passionate high plunge and special-burst plunge hit.
    expect(resolveFallbackHits(actorFromBuild(varesa), 'varesa.normal', 'plunge', 'plunge').hitIds).toEqual(['varesa.normal.param16']);
    expect(resolveFallbackHits(actorFromBuild(varesa), 'varesa.burst', 'burst', 'burst').hitIds).toEqual(['varesa.burst.param1']);
    expect(resolveFallbackHits(actorFromBuild(varesa), 'varesa.burst', 'burst', 'special-burst').hitIds).toEqual(['varesa.burst.param5']);

    // C0 Yanfei selects 3-seal charged hit rather than C6-gated 4-seal hit.
    expect(resolveFallbackHits(actorFromBuild(yanfei), 'yanfei.normal', 'charged', 'charged').hitIds).toEqual(['yanfei.normal.param7']);
  }, 15000);

  it('returns empty hitIds for utility actions and noIndependentDamage talents', async () => {
    const [nahida, barbara, yoimiya] = await Promise.all([
      buildFor('nahida'),
      buildFor('barbara'),
      buildFor('yoimiya'),
    ]);

    expect(resolveFallbackHits(actorFromBuild(nahida), 'nahida.burst', 'burst', 'burst')).toEqual({ hitIds: [] });
    expect(resolveFallbackHits(actorFromBuild(barbara), 'barbara.burst', 'burst', 'burst')).toEqual({ hitIds: [] });
    expect(resolveFallbackHits(actorFromBuild(yoimiya), 'yoimiya.skill', 'skill', 'tap')).toEqual({ hitIds: [] });

    for (const kind of ['swap', 'dash', 'jump', 'walk', 'other'] as const) {
      expect(resolveFallbackHits(actorFromBuild(nahida), 'nahida.skill', kind, undefined)).toEqual({ hitIds: [] });
    }
  });

  it('scans all 124 characters without actions/*.json and verifies non-empty valid hits for every damage-dealing A/C/P/E/Q', async () => {
    const probes: { kind: ActionKind; variant: string; talentCategory: 'normal' | 'skill' | 'burst' }[] = [
      { kind: 'normal', variant: 'a1', talentCategory: 'normal' },
      { kind: 'charged', variant: 'charged', talentCategory: 'normal' },
      { kind: 'aim', variant: 'aim', talentCategory: 'normal' },
      { kind: 'plunge', variant: 'plunge', talentCategory: 'normal' },
      { kind: 'plunge', variant: 'high-plunge', talentCategory: 'normal' },
      { kind: 'plunge', variant: 'low-plunge', talentCategory: 'normal' },
      { kind: 'skill', variant: 'tap', talentCategory: 'skill' },
      { kind: 'skill', variant: 'hold', talentCategory: 'skill' },
      { kind: 'burst', variant: 'burst', talentCategory: 'burst' },
      { kind: 'burst', variant: 'special-burst', talentCategory: 'burst' },
    ];

    let withoutActionsCount = 0;
    let verifiedDamageProbes = 0;
    let verifiedNoDamageProbes = 0;
    const failures: string[] = [];

    for (const entry of catalog.characters) {
      const character = await loadCharacterCached(entry.id);
      const actions = await getCharacterActions(character);
      if (actions) continue;

      withoutActionsCount++;
      const build = await buildFor(entry.id, 0);
      const actor = actorFromBuild(build);

      for (const probe of probes) {
        const talent = character.talents.find(t => t.category === probe.talentCategory);
        const res = resolveFallbackHits(actor, talent?.id, probe.kind, probe.variant);
        const hasDamage = Boolean(talent && !talent.noIndependentDamage && talent.hits.length > 0);

        if (!hasDamage) {
          verifiedNoDamageProbes++;
          if (res.hitIds.length !== 0) {
            failures.push(`${character.id}/${probe.kind}(${probe.variant}): expected empty for no-damage talent, got ${res.hitIds.join(',')}`);
          }
          continue;
        }

        verifiedDamageProbes++;
        if (res.hitIds.length === 0) {
          failures.push(`${character.id}/${probe.kind}(${probe.variant}): returned empty hitIds`);
          continue;
        }
        if (new Set(res.hitIds).size !== res.hitIds.length) {
          failures.push(`${character.id}/${probe.kind}(${probe.variant}): duplicate hitIds ${res.hitIds.join(',')}`);
        }
        for (const hitId of res.hitIds) {
          if (!findBuildHit(build, characterHitRef(character, hitId))) {
            failures.push(`${character.id}/${probe.kind}(${probe.variant}): dangling hitId ${hitId}`);
          }
        }
      }
    }

    expect(withoutActionsCount).toBe(124);
    expect(verifiedDamageProbes).toBeGreaterThan(1200);
    expect(verifiedNoDamageProbes).toBeGreaterThan(0);
    expect(failures).toEqual([]);
  }, 30000);

  it('spawns non-empty derived hits via spawnActionChildren for unmeasured multi-form characters', async () => {
    const [ganyu, zhongli, yoimiya] = await Promise.all([
      buildFor('ganyu'),
      buildFor('zhongli'),
      buildFor('yoimiya'),
    ]);

    const project = createTestProject('fallback-spawn');
    addTestActor(project, ganyu, 'ganyu');
    addTestActor(project, zhongli, 'zhongli');
    addTestActor(project, yoimiya, 'yoimiya');

    const ganyuCa = addTestAction(project, 'ganyu', 'ganyu.normal', 0, { actionKind: 'charged', actionVariant: 'charged' });
    const zhongliHoldE = addTestAction(project, 'zhongli', 'zhongli.skill', 1200, { actionKind: 'skill', actionVariant: 'hold' });
    const yoimiyaE = addTestAction(project, 'yoimiya', 'yoimiya.skill', 2400, { actionKind: 'skill', actionVariant: 'tap' });
    const yoimiyaN1 = addTestAction(project, 'yoimiya', 'yoimiya.normal', 3000, { actionKind: 'normal', actionVariant: 'a1' });

    const { spawnedRecords } = spawnActionChildren(project, [ganyuCa, zhongliHoldE, yoimiyaE, yoimiyaN1]);
    const spawnedByParent = (parentId: string) =>
      spawnedRecords.filter(r => r.kind === 'damage' && r.derivedFrom?.actionRecordId === parentId);

    expect(spawnedByParent(ganyuCa).map(r => r.damage?.hit.hitId)).toEqual(['ganyu.normal.param10']);
    expect(spawnedByParent(zhongliHoldE).map(r => r.damage?.hit.hitId)).toEqual(['zhongli.skill.param4']);
    expect(spawnedByParent(yoimiyaE)).toEqual([]);
    expect(spawnedByParent(yoimiyaN1).map(r => r.damage?.hit.hitId)).toEqual(['yoimiya.normal.param1.pyro']);
  });

  it('lists all legal candidate hits with accurate isDefaultPrimary, isPinned, and defaultOffsetMs', async () => {
    const [kaeya, ganyu, cyno, nahida, zhongli] = await Promise.all([
      buildFor('kaeya'),
      buildFor('ganyu'),
      buildFor('cyno'),
      buildFor('nahida'),
      buildFor('zhongli'),
    ]);

    // Normal candidates filter to normal category and map steps 1..5 to weapon generic hitOffsetMs.
    const kaeyaNormals = listActionCandidateHits(kaeya, 'kaeya.normal', 'normal');
    expect(kaeyaNormals.map(item => item.hitId)).toEqual([
      'kaeya.normal.param1',
      'kaeya.normal.param2',
      'kaeya.normal.param3',
      'kaeya.normal.param4',
      'kaeya.normal.param5',
    ]);
    expect(kaeyaNormals.map(item => item.defaultOffsetMs)).toEqual(
      GENERIC_REFERENCE_TIMING_TABLE.sword.normal.map(step => step.hitOffsetMs),
    );
    expect(kaeyaNormals.filter(item => item.isDefaultPrimary).map(item => item.hitId)).toEqual(['kaeya.normal.param1']);

    // Sequential charged sub-hits increment offset by 80ms and both mark isDefaultPrimary.
    const kaeyaCharged = listActionCandidateHits(kaeya, undefined, 'charged');
    expect(kaeyaCharged.map(item => item.hitId)).toEqual(['kaeya.normal.param6', 'kaeya.normal.param7']);
    const swordChargedBase = resolveGenericActionTiming('sword', 'charged').hitOffsetMs!;
    expect(kaeyaCharged.map(item => item.defaultOffsetMs)).toEqual([swordChargedBase, swordChargedBase + 80]);
    expect(kaeyaCharged.every(item => item.isDefaultPrimary)).toBe(true);

    // Aim maps to charged category and marks uncharged aim shot as default primary.
    const ganyuAim = listActionCandidateHits(ganyu, 'ganyu.normal', 'aim');
    expect(ganyuAim.every(item => item.category === 'charged')).toBe(true);
    expect(ganyuAim.filter(item => item.isDefaultPrimary).map(item => item.hitId)).toEqual(['ganyu.normal.param7']);
    expect(ganyuAim.filter(item => item.isPinned).map(item => item.hitId)).toEqual(['ganyu.normal.param9', 'ganyu.normal.param10']);

    // Skill / burst include all legal hits of the talent (including cross-category hits and hold offset).
    const zhongliSkill = listActionCandidateHits(zhongli, 'zhongli.skill', 'skill');
    expect(zhongliSkill.map(item => item.hitId)).toEqual([
      'zhongli.skill.param1',
      'zhongli.skill.param2',
      'zhongli.skill.param4',
    ]);
    const holdEntry = zhongliSkill.find(item => item.hitId === 'zhongli.skill.param4')!;
    const tapEntry = zhongliSkill.find(item => item.hitId === 'zhongli.skill.param1')!;
    expect(holdEntry.defaultOffsetMs).toBe(resolveGenericActionTiming('polearm', 'skill', 'hold').hitOffsetMs);
    expect(tapEntry.defaultOffsetMs).toBe(resolveGenericActionTiming('polearm', 'skill').hitOffsetMs);
    expect(zhongliSkill.filter(item => item.isDefaultPrimary).map(item => item.hitId)).toEqual(['zhongli.skill.param2']);

    const cynoBurst = listActionCandidateHits(cyno, undefined, 'burst');
    expect(cynoBurst.length).toBe(10);
    expect(cynoBurst.filter(item => item.isDefaultPrimary).map(item => item.hitId)).toEqual(['cyno.burst.param1']);

    // Omitting both skillId and kind returns all damage-dealing talents and skips noIndependentDamage talents.
    const nahidaAll = listActionCandidateHits(nahida);
    expect(nahidaAll.length).toBeGreaterThan(0);
    expect(nahidaAll.some(item => item.skillId === 'nahida.burst')).toBe(false);
    expect(nahidaAll.some(item => item.skillId === 'nahida.skill')).toBe(true);
    expect(nahidaAll.some(item => item.skillId === 'nahida.normal')).toBe(true);

    // Utility kinds return empty list.
    expect(listActionCandidateHits(kaeya, undefined, 'swap')).toEqual([]);
    expect(listActionCandidateHits(kaeya, 'kaeya.skill', 'dash')).toEqual([]);
  });
});
