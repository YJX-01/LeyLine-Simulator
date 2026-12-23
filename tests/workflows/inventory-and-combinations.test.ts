import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import { evaluateDamage } from '@leyline/engine';
import {
  DATA_VERSION,
  getCharacter,
  getCharacterActions,
  loadCatalog,
} from '@leyline/game-data';
import { characterHitRef, definitionKey, talentLevelBonus, type Build, type CharacterDefinition } from '@leyline/schema';
import {
  accountSlots,
  cloneAccount,
  equipArtifact,
  parseAccount,
} from '../../src/web/src/domain/account/account';
import type { FullAccountRecord } from '../../src/web/src/domain/account/account-bundle';
import {
  hasLocalConfiguration,
  planConfigurationRemoval,
  preparePreferredConfiguration,
} from '../../src/web/src/domain/account/account-configurations';
import {
  applyCombination,
  combinationName,
  combinationSignature,
  effectiveTotal,
  normalizeEffectiveStats,
  usesAutomaticCombinationName,
} from '../../src/web/src/domain/account/artifact-combinations';
import {
  artifactReferences,
  copyArtifact,
  detachArtifact,
  removeInventoryArtifact,
} from '../../src/web/src/domain/account/artifact-references';
import {
  averageRollCount,
  confirmedUpgradeCounts,
  cycleUpgradeHistory,
  legalUpgradeHistories,
  persistArtifactRolls,
  preferredUpgradeCounts,
  upgradeCounts,
} from '../../src/web/src/domain/account/artifact-rolls';
import {
  characterLoadoutName,
  defaultEffectiveStats,
  effectiveRollBreakdown,
} from '../../src/web/src/domain/account/character-loadout-name';
import { buildRollBasis, defaultRollBasis } from '../../src/web/src/domain/account/effective-roll-basis';
import { planShowcaseInventory, showcaseArtifact } from '../../src/web/src/domain/account/showcase-inventory';
import { useArtifactRemoval } from '../../src/web/src/composables/ui/use-artifact-removal';
import { useInventoryHistoryMerge } from '../../src/web/src/composables/ui/use-inventory-history-merge';
import {
  applyCharacterDefinition,
  copyCharacterDefinition,
  parseCharacterDefinition,
  prepareCharacterDefinition,
} from '../../src/web/src/domain/imports/character-definition';
import { exportCharacterSnapshot } from '../../src/web/src/domain/imports/structured-character-import';
import { confirmEnkaImport, previewEnkaImport } from '../../src/web/src/domain/imports/enka-import';
import { packDocument } from '../../src/web/src/domain/shared/content-document';
import { addActorFromBuild, createEmptyProject, importProject } from '../../src/web/src/domain/workbench/project-mutations';
import { resetMemoryVaultForTests } from '../../src/web/src/platform/account-vault';
import { useAccountStore } from '../../src/web/src/stores/account/account';
import { useArtifactCombinationsStore } from '../../src/web/src/stores/library/artifact-combinations';
import { useCharacterLoadoutsStore } from '../../src/web/src/stores/library/character-loadouts';
import {
  createLegalArtifact,
  createSampleAccount,
  createSampleEnkaResponse,
  loadTestBuild,
  type EnkaSampleResponse,
} from '../helpers/test-fixtures';

let sampleAccount: FullAccountRecord;
let sampleEnka: EnkaSampleResponse;
let sets: Awaited<ReturnType<typeof loadCatalog>>['sets'];
let xingqiu: CharacterDefinition;
let jean: CharacterDefinition;
let xingqiuBuild: Build;
let pinia: ReturnType<typeof createPinia>;

beforeAll(async () => {
  const [loadedAccount, catalog, cXingqiu, cJean, bXingqiu] = await Promise.all([
    createSampleAccount({ id: 'inv-acc-01', name: '库存测试号', artifactCount: 30 }),
    loadCatalog(),
    getCharacter('xingqiu'),
    getCharacter('jean'),
    loadTestBuild('xingqiu', 'favoniussword'),
  ]);
  sampleAccount = loadedAccount;
  sampleEnka = createSampleEnkaResponse('100000002', 20260405);
  sets = catalog.sets;
  xingqiu = cXingqiu;
  jean = cJean;
  xingqiuBuild = bXingqiu;
});

beforeEach(() => {
  resetMemoryVaultForTests();
  pinia = createPinia();
  setActivePinia(pinia);
});

afterEach(() => {
  disposePinia(pinia);
  vi.unstubAllGlobals();
});

async function buildEnkaSyncedAccount() {
  const account = cloneAccount(sampleAccount.account);
  account.uid = undefined;
  account.characters = [];
  account.artifacts = [];
  const preview = await previewEnkaImport(sampleEnka, sampleEnka.uid, account);
  confirmEnkaImport(account, preview, preview.rows.map(row => row.character.id), true);
  return account;
}

describe('effective rolls, distributions, and default stats', () => {
  it('computes average and effective roll totals using build white stats vs default basis', () => {
    const account = cloneAccount(sampleAccount.account);
    const char = account.characters.find(c => Object.keys(c.equipment).length === 5)!;
    const items = accountSlots.map(slot => account.artifacts.find(a => a.id === char.equipment[slot])!);
    const basis = buildRollBasis(char.build!);
    expect(basis.attack).toBeGreaterThan(0);
    expect(defaultRollBasis()).toEqual({ hp: 14000, attack: 750, defense: 700, source: 'default' });

    const breakdown = effectiveRollBreakdown(items, basis);
    const attackRow = breakdown.find(row => row.stat === 'attack')!;
    expect(attackRow.value).toBeGreaterThan(0);

    const tracked = defaultEffectiveStats(char.name);
    expect(tracked.length).toBeGreaterThan(0);
    const total = effectiveTotal(items, tracked, basis);
    expect(total).toBeGreaterThan(0);
    expect(characterLoadoutName(char, account, tracked, sets)).toContain(`${char.name} | `);

    const firstPiece = items[0].real!;
    const sub = firstPiece.substats[0];
    expect(averageRollCount(sub.stat, sub.value, 5)).toBeGreaterThan(0);
    expect(upgradeCounts(firstPiece).every(count => Boolean(count?.recorded))).toBe(true);

    // Without recorded rolls/tiers, inference keeps counts within legal bounds and supports cycling.
    const stripped = structuredClone(firstPiece);
    stripped.substats.forEach(s => {
      delete s.rolls;
      delete s.tiers;
    });
    const inferred = upgradeCounts(stripped);
    expect(inferred.every(count => Boolean(count && !count.recorded))).toBe(true);
    firstPiece.substats.forEach((s, idx) => {
      if (s.rolls !== undefined) {
        expect(inferred[idx]!.min).toBeLessThanOrEqual(s.rolls - 1);
        expect(inferred[idx]!.max).toBeGreaterThanOrEqual(s.rolls - 1);
      }
    });
    const preferred = preferredUpgradeCounts(stripped);
    expect(preferred.every(Boolean)).toBe(true);
    const confirmed = confirmedUpgradeCounts(stripped);
    inferred.forEach((entry, idx) => {
      if (entry && entry.min !== entry.max) expect(confirmed[idx]).toBeUndefined();
    });
    const histories = legalUpgradeHistories(firstPiece);
    expect(histories.length).toBeGreaterThan(0);
    const ambiguous = createLegalArtifact({
      id: 'ambig-cycle',
      setId: 'gladiatorsfinale',
      slot: 'flower',
      rarity: 5,
      level: 20,
      mainStat: 'hp',
      seed: 9,
    });
    ambiguous.substats = [
      { stat: 'critRate', value: 0.039 },
      { stat: 'critDamage', value: 0.14 },
      { stat: 'attackPercent', value: 0.099 },
      { stat: 'hp', value: 866 },
    ];
    expect(cycleUpgradeHistory(ambiguous, 3)).toBe(true);
    expect(ambiguous.substats[3].tiers).toBeUndefined();
  });

  it('covers built-in effective stat defaults including traveler and manekin rules', () => {
    expect(defaultEffectiveStats('空（草）')).toContain('elementalMastery');
    expect(defaultEffectiveStats('荧（雷）')).toContain('elementalMastery');
    expect(defaultEffectiveStats('空（岩）')).not.toContain('elementalMastery');
    expect(defaultEffectiveStats('空（水）')).toEqual([
      'critDamage',
      'critRate',
      'elementalMastery',
      'attack',
      'attackPercent',
      'hp',
      'hpPercent',
      'energyRecharge',
    ]);
    expect(defaultEffectiveStats('奇偶·男性')).toEqual([
      'critDamage',
      'critRate',
      'elementalMastery',
      'attack',
      'attackPercent',
    ]);
    expect(defaultEffectiveStats('奇偶·女性')).toEqual(defaultEffectiveStats('奇偶·男性'));
    expect(defaultEffectiveStats('琴')).toEqual(['attack', 'attackPercent', 'energyRecharge']);
  });
});

describe('artifact references, showcase matching, and combinations', () => {
  it('copies items cleanly, tracks references, and detaches deleted physical items with history merge', async () => {
    const accountStore = useAccountStore();
    const loadouts = useCharacterLoadoutsStore();
    const groups = useArtifactCombinationsStore();
    await accountStore.hydrate();

    const record = await buildEnkaSyncedAccount();
    const item = record.artifacts[0];
    item.alias = '原件别名';
    const copy = copyArtifact(item, record.artifacts);
    expect(copy.id).not.toBe(item.id);
    expect(copy.real?.source).toBeUndefined();
    expect(copy.rollSource).toBe('inferred');
    expect(copy.alias).toBe('原件别名 · 副本1');
    expect(copy.isCopy).toBe(true);

    const role = record.characters[0];
    const secondRole = record.characters[1];
    equipArtifact(record, role.id, item.id);
    equipArtifact(record, secondRole.id, item.id);
    accountStore.commitEdit(record);

    const presetId = loadouts.save(role.name, record, role);
    const groupId = groups.save(record, [item], ['critRate'], role.name).id;
    const refs = artifactReferences(
      record,
      [{ id: `cur-${role.id}`, character: role, source: record, presetId: '' }],
      groups.combinations,
      item.id,
    );
    expect(refs.map(ref => ref.kind)).toEqual(['character', 'character', 'configuration', 'combination']);

    // Degrade saved combination snapshot to rounded display values, then merge exact history back.
    const savedPiece = groups.combinations[0].items[0];
    for (const sub of savedPiece.real!.substats) {
      const scale = ['hp', 'attack', 'defense', 'elementalMastery'].includes(sub.stat) ? 1 : 1000;
      sub.value = Math.round(sub.value * scale + 1e-7) / scale;
      delete sub.rolls;
      delete sub.tiers;
    }
    savedPiece.rollSource = 'inferred';
    useInventoryHistoryMerge()(record);
    expect(groups.combinations[0].items[0].rollSource).toBe('showcase');
    expect(groups.combinations[0].items[0].real!.substats).toEqual(item.real!.substats);

    const originalValues = item.real!.substats.map(({ stat, value }) => ({ stat, value }));
    const commitSpy = vi.spyOn(accountStore, 'commitEdit').mockImplementationOnce(() => {
      throw new Error('本地保存失败');
    });
    expect(() => useArtifactRemoval()(item.id)).toThrow('本地保存失败');
    commitSpy.mockRestore();
    expect(accountStore.account.artifacts.some(p => p.id === item.id)).toBe(true);

    const detachedPreview = removeInventoryArtifact(record, item.id);
    expect(detachedPreview.artifacts.some(p => p.id === item.id)).toBe(false);
    useArtifactRemoval()(item.id);
    expect(accountStore.account.artifacts.some(p => p.id === item.id)).toBe(false);
    const worn = accountStore.account.artifacts.find(p => p.id === accountStore.account.characters[0].equipment[item.slot])!;
    expect(accountStore.account.characters[1].equipment[item.slot]).toBe(worn.id);
    expect(worn.inventoryId).toBeNull();
    expect(worn.real!.substats.map(({ stat, value }) => ({ stat, value }))).toEqual(originalValues);
    expect(groups.combinations.find(g => g.id === groupId)!.items[0].inventoryId).toBeNull();
    expect(loadouts.loadouts.find(p => p.id === presetId)!.snapshot.artifacts[0].inventoryId).toBeNull();
  });

  it('matches showcase artifacts by ordered substats, favors originals over copies, and persists inferred rolls', async () => {
    const account = await buildEnkaSyncedAccount();
    const role = account.characters[0];
    const physical = planShowcaseInventory(account, [role], ['flower']).items[role.id][0];
    const original = account.artifacts.find(item => item.id === physical.id)!;
    const copy = copyArtifact(original, account.artifacts);
    account.artifacts.unshift(copy);
    expect(planShowcaseInventory(account, [role]).items[role.id].some(item => item.id === original.id)).toBe(true);
    expect(planShowcaseInventory(account, [role]).items[role.id].some(item => item.id === copy.id)).toBe(false);

    const empty = cloneAccount(account);
    empty.characters.forEach(ch => {
      ch.equipment = {};
    });
    empty.artifacts = [];
    expect(showcaseArtifact(role, 'flower', empty)?.inventoryId).toBeNull();
    empty.artifacts = [detachArtifact(original), copy];
    expect(showcaseArtifact(role, 'flower', empty)?.inventoryId).toBeNull();

    const inferredItem = structuredClone(original);
    for (const sub of inferredItem.real!.substats) delete sub.rolls;
    delete inferredItem.rollSource;
    persistArtifactRolls(inferredItem);
    expect(inferredItem.rollSource).toBe('inferred');

    const reordered = structuredClone(original);
    reordered.real!.substats.reverse();
    empty.artifacts = [reordered];
    expect(planShowcaseInventory(empty, [role]).added).toBe(5);
  });

  it('saves, deduplicates, names, shares, and rolls back combinations safely', () => {
    const store = useArtifactCombinationsStore();
    const account = cloneAccount(sampleAccount.account);
    const char = account.characters.find(c => Object.keys(c.equipment).length === 5)!;
    const items = accountSlots.map(slot => account.artifacts.find(a => a.id === char.equipment[slot])!);
    const stats = defaultEffectiveStats(char.name);
    const basis = buildRollBasis(char.build!);

    const first = store.save(account, items, stats, char.name, '', undefined, undefined, basis);
    expect(first.duplicate).toBe(false);
    expect(store.save(account, [...items].reverse(), [...stats].reverse(), char.name, '', undefined, undefined, basis))
      .toEqual({ id: first.id, duplicate: true });

    const saveAs = store.save(account, items, stats, char.name, first.id, undefined, '另存组合', basis, true);
    expect(saveAs.id).not.toBe(first.id);
    expect(store.combinations).toHaveLength(2);

    const combo = store.combinations[0];
    const autoName = combinationName({ ...combo, name: undefined }, sets);
    expect(autoName).toContain('词条');
    expect(usesAutomaticCombinationName({ ...combo, name: autoName, nameMode: undefined })).toBe(true);
    expect(usesAutomaticCombinationName({ ...combo, name: '自定义名称', nameMode: 'custom' })).toBe(false);
    expect(combinationSignature(items, stats)).toBe(combinationSignature([...items].reverse(), [...stats].reverse()));
    expect(normalizeEffectiveStats(['attackPercent'])).toEqual(['attack', 'attackPercent']);

    const draft = applyCombination(account, char.id, combo);
    expect(Object.values(draft.next.characters[0].equipment)).toHaveLength(5);
    const target = account.characters.find(c => c.id !== char.id)!;
    const shared = applyCombination(draft.next, target.id, combo);
    expect(shared.next.characters.find(c => c.id === target.id)!.equipment).toEqual(draft.next.characters[0].equipment);
    expect(parseAccount(shared.next)).toEqual(shared.next);

    const changed = cloneAccount(account);
    changed.artifacts.find(a => a.id === items[0].id)!.real!.level -= 1;
    expect(() => applyCombination(changed, char.id, combo)).toThrow('词条已变化');

    expect(() => store.save(account, items, [...stats, 'defense'], char.name, '', () => {
      throw new Error('write failed');
    })).toThrow('write failed');
    expect(store.combinations).toHaveLength(2);

    store.remove(account.id, first.id);
    expect(store.combinations).toHaveLength(1);
  });
});

describe('configuration removal, character deletion, and portable definitions', () => {
  it('promotes alternatives on primary removal, guards failed commits, and removes only target character data', async () => {
    const loadouts = useCharacterLoadoutsStore();
    const account = await buildEnkaSyncedAccount();
    const [target, other] = account.characters;
    const trial = cloneAccount(account);
    const alt = trial.characters.find(c => c.id === target.id)!;
    delete alt.equipment.flower;
    const presetId = loadouts.save('缺花试配', trial, alt);

    const removePreset = planConfigurationRemoval(account, loadouts.loadouts, target.id, presetId);
    expect(removePreset.accountChanged).toBe(false);
    expect(removePreset.removedIds).toEqual([presetId]);

    const removePrimary = planConfigurationRemoval(account, loadouts.loadouts, target.id);
    expect(removePrimary.promotedId).toBe(presetId);
    expect(removePrimary.next.characters.find(c => c.id === target.id)!.equipment).toEqual(alt.equipment);

    const missingArt = cloneAccount(account);
    missingArt.artifacts = missingArt.artifacts.filter(a => a.id !== alt.equipment.plume);
    expect(() => preparePreferredConfiguration(missingArt, {
      id: presetId,
      presetId,
      character: alt,
      source: { ...trial, characters: [alt], artifacts: trial.artifacts.filter(a => Object.values(alt.equipment).includes(a.id)) },
    })).toThrow('实物已缺失');

    const lastRemoved = planConfigurationRemoval(account, [], target.id);
    expect(hasLocalConfiguration(lastRemoved.next.characters.find(c => c.id === target.id)!)).toBe(false);

    expect(() => loadouts.removeConfigurations(account.id, target.id, '', removePrimary, () => {
      throw new Error('account write failed');
    })).toThrow('account write failed');
    expect(loadouts.loadouts).toHaveLength(1);

    // Full character deletion keeps physical artifacts and unrelated characters intact.
    loadouts.save('另一角色培养', account, other);
    const inventoryJson = JSON.stringify(account.artifacts);
    expect(() => loadouts.removeCharacter(account.id, target.id, () => {
      throw new Error('delete failed');
    })).toThrow('delete failed');
    expect(loadouts.loadouts).toHaveLength(2);

    const next = cloneAccount(account);
    next.characters = next.characters.filter(c => c.id !== target.id);
    loadouts.removeCharacter(account.id, target.id, () => {
      account.characters = parseAccount(next).characters;
    });
    expect(account.characters).toHaveLength(3);
    expect(JSON.stringify(account.artifacts)).toBe(inventoryJson);
    expect(loadouts.loadouts).toHaveLength(1);
    expect(loadouts.loadouts[0].characterId).toBe(other.id);
  });

  it('copies custom character definitions, edits talent multipliers, rebinds actionStates, and roundtrips axis files', async () => {
    const jeanCopy = copyCharacterDefinition(jean, DATA_VERSION);
    expect(jeanCopy.origin).toBe('custom');
    expect(jeanCopy.derivedFrom?.id).toBe('jean');
    const jeanSkill = jeanCopy.talents.find(t => t.category === 'skill')!;
    const editedJean = prepareCharacterDefinition(jeanCopy, { [JSON.stringify([jeanSkill.id, '0', '0'])]: '2.92' });
    expect(editedJean.talents.find(t => t.category === 'skill')!.parameters[0].values[0]).toBe(2.92);
    expect(parseCharacterDefinition(exportCharacterSnapshot(editedJean))).toMatchObject({ id: editedJean.id });
    expect(() => prepareCharacterDefinition(jeanCopy, { [JSON.stringify([jeanSkill.id, '0', '0'])]: '' })).toThrow('非负');

    const actions = (await getCharacterActions(xingqiu))!;
    const smKey = definitionKey(actions.calculation.stateMachine);
    const sm = actions.calculation.bundle.stateMachines.find(entry => definitionKey(entry.identity) === smKey);
    const initial = Object.fromEntries((sm?.states ?? []).map(state => [state.key, { value: state.inactiveValue, expiresAtMs: null }]));
    const project = createEmptyProject();
    const actorId = addActorFromBuild(project, structuredClone(xingqiuBuild));
    project.actionStates = [{ actorId, startMs: 0, actions, initial }];

    const copy = copyCharacterDefinition(xingqiu, DATA_VERSION);
    const skill = copy.talents.find(t => t.category === 'skill')!;
    const level = xingqiuBuild.talents.skill + talentLevelBonus(copy, 'skill', xingqiuBuild.constellation);
    const trialVal = skill.parameters[0].values[level - 1] * 2;
    const trialDef = prepareCharacterDefinition(copy, { [JSON.stringify([skill.id, '0', String(level - 1)])]: String(trialVal) });
    const nextProject = applyCharacterDefinition(project, actorId, trialDef);
    expect(nextProject.actionStates![0].actions.character).toEqual({ namespace: trialDef.namespace, id: trialDef.id });

    const trialBuild = nextProject.candidate.actors[0].build!;
    const evaluated = evaluateDamage(trialBuild, {
      hit: characterHitRef(trialBuild.character, skill.hits[0].id),
      crit: null,
      reaction: null,
    }, undefined);
    expect(evaluated.parts.multiplier).toBe(trialVal);
    expect(evaluated.status).toBe('complete');

    const reopened = importProject(JSON.stringify(packDocument('axis', nextProject)));
    expect(reopened.candidate.actors[0].build!.character.id).toBe(trialDef.id);
    expect(reopened.actionStates![0].actions.character).toEqual({ namespace: trialDef.namespace, id: trialDef.id });
    expect(() => applyCharacterDefinition(project, actorId, jeanCopy)).toThrow('当前队员');
  });

  it('produces valid artifact pieces with legal substats via generator fixture', () => {
    const piece = createLegalArtifact({ setId: 'gladiatorsfinale', slot: 'sands', rarity: 5, level: 20, seed: 77 });
    expect(piece.substats).toHaveLength(4);
    expect(piece.substats.every(sub => sub.stat !== piece.mainStat)).toBe(true);
  });
});
