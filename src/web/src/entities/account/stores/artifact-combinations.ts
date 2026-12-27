import { readRollBasis, type EffectiveRollBasis } from '../model/artifacts';
import { defineStore } from 'pinia';
import { ref } from 'vue';
import type { StatKey } from '@leyline/schema';
import { parseAccount, type AccountArtifact, type LocalAccount } from '../model/account';
import { combinationSignature, normalizeEffectiveStats, type ArtifactCombination } from '../model/artifact-combinations';

export const useArtifactCombinationsStore = defineStore('artifact-combinations', () => {
  const combinations = ref<ArtifactCombination[]>([]);
  const error = ref('');
  const artifactFavorites = ref<Record<string, number>>({});

  function updateCombinations(next: ArtifactCombination[]) {
    if (error.value) throw new Error(error.value);
    combinations.value = next;
  }
  function loadSnapshot(next: ArtifactCombination[]) {
    error.value = '';
    combinations.value = next;
  }
  function saveCombination(
    account: LocalAccount,
    items: AccountArtifact[],
    stats: StatKey[],
    referenceName = '',
    id = '',
    commit?: () => void,
    name?: string,
    basis?: EffectiveRollBasis,
    copy = false,
  ) {
    if (copy) id = '';
    if (name !== undefined && (!name.trim() || name.length > 160)) throw new Error('请输入1至160字的组合名称，或使用自动命名。');
    if (!items.length) throw new Error('请至少选择一件圣遗物。');
    if (!normalizeEffectiveStats(stats).length) throw new Error('请选择组合的有效属性。');
    const snapshot = parseAccount({ ...account, characters: [], artifacts: items });
    if (items.length > 5 || new Set(items.map(item => item.slot)).size !== items.length) throw new Error('每个部位只能选择一件圣遗物。');
    if (id && !combinations.value.some(entry => entry.id === id && entry.accountId === account.id)) throw new Error('组合已不存在，请重新打开。');
    const referenceBasis = readRollBasis(basis);
    const normalized = normalizeEffectiveStats(stats);
    const signature = combinationSignature(items, normalized, referenceBasis, referenceName);
    const duplicate = !id && !copy && combinations.value.find(entry => entry.accountId === account.id && entry.id !== id && combinationSignature(entry.items, entry.stats, entry.basis, entry.referenceName) === signature);
    if (duplicate) {
      commit?.();
      return { id: duplicate.id, duplicate: true };
    }
    if (!id && combinations.value.length >= 200) throw new Error('组合已达200份，请先导出备份并整理。');
    const favorite = id ? combinations.value.find(entry => entry.id === id && entry.accountId === account.id)?.favorite : undefined;
    const entry = {
      id: id || crypto.randomUUID(),
      accountId: account.id,
      items: snapshot.artifacts,
      stats: normalized,
      referenceName,
      nameMode: name === undefined ? 'auto' as const : 'custom' as const,
      basis: referenceBasis,
      ...(name === undefined ? {} : { name: name.trim() }),
      ...(favorite === undefined ? {} : { favorite }),
    };
    const before = combinations.value;
    updateCombinations(id ? before.map(item => item.id === id ? entry : item) : [...before, entry]);
    try {
      commit?.();
    } catch (cause) {
      combinations.value = before;
      throw cause;
    }
    return { id: entry.id, duplicate: false };
  }
  function removeCombination(accountId: string, id: string) {
    if (!combinations.value.some(item => item.id === id && item.accountId === accountId)) throw new Error('组合已不存在，请重新打开。');
    updateCombinations(combinations.value.filter(item => item.accountId !== accountId || item.id !== id));
  }
  function setFavorite(accountId: string, id: string, value: number) {
    if (!Number.isInteger(value) || value < 0 || value > 3) throw new Error('收藏等级无效。');
    if (!combinations.value.some(item => item.id === id && item.accountId === accountId)) throw new Error('组合已不存在，请重新打开。');
    updateCombinations(combinations.value.map(item => item.id === id && item.accountId === accountId ? { ...item, favorite: value } : item));
  }
  function artifactFavoriteLevel(accountId: string, itemId: string) {
    return artifactFavorites.value[`${accountId}/${itemId}`] ?? 0;
  }
  function setArtifactFavorite(accountId: string, itemId: string, value: number) {
    if (!Number.isInteger(value) || value < 0 || value > 3) throw new Error('收藏等级无效。');
    const next = { ...artifactFavorites.value };
    const id = `${accountId}/${itemId}`;
    if (value) next[id] = value;
    else delete next[id];
    artifactFavorites.value = next;
  }
  function removeArtifactFavorite(accountId: string, itemId: string, commit: () => void) {
    const before = artifactFavorites.value;
    setArtifactFavorite(accountId, itemId, 0);
    try {
      commit();
    } catch (cause) {
      artifactFavorites.value = before;
      throw cause;
    }
  }
  function loadArtifactFavoritesSnapshot(next: Record<string, number>) {
    artifactFavorites.value = next;
  }
  function replaceCombinations(next: ArtifactCombination[], commit: () => void) {
    const before = combinations.value;
    updateCombinations(next);
    try {
      commit();
    } catch (cause) {
      combinations.value = before;
      throw cause;
    }
  }
  return {
    combinations, error, artifactFavorites,
    saveCombination, removeCombination, replaceCombinations, setFavorite, loadSnapshot,
    artifactFavoriteLevel, setArtifactFavorite, removeArtifactFavorite, loadArtifactFavoritesSnapshot,
  };
});
