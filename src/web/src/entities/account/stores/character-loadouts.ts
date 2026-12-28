import { defineStore } from 'pinia';
import { ref, shallowRef } from 'vue';
import type { StatKey } from '@leyline/schema';
import {
  configurationSignature,
  effectiveStatOptions,
  defaultEffectiveStats,
  effectiveStatGroups,
  hasLocalConfiguration,
} from '../model/loadouts';
import { parseAccount, type AccountCharacter, type LocalAccount } from '../model/account';

export interface CharacterLoadout { id: string; name: string; accountId: string; characterId: string; snapshot: LocalAccount }
const configurationKey = (accountId: string, characterId: string, presetId: string) => JSON.stringify([accountId, characterId, presetId]);

export const useCharacterLoadoutsStore = defineStore('character-loadouts', () => {
  const loadouts = shallowRef<CharacterLoadout[]>([]);
  const error = ref('');
  const favorites = ref<Record<string, number>>({});
  const effective = ref<Record<string, StatKey[]>>({});

  function favoriteLevel(accountId: string, characterId: string, presetId = '') {
    const level = favorites.value[configurationKey(accountId, characterId, presetId)] ?? 0;
    if (presetId) return level;
    return Math.max(level, favorites.value[`${accountId}/${characterId}`] ?? 0);
  }
  function setPreferredMark(marks: Record<string, number>, accountId: string, characterId: string, level: number) {
    delete marks[`${accountId}/${characterId}`];
    marks[configurationKey(accountId, characterId, '')] = level;
  }
  function writeFavorites(next: Record<string, number>, commit?: () => void) {
    const before = favorites.value;
    favorites.value = next;
    try {
      commit?.();
    } catch (cause) {
      favorites.value = before;
      throw cause;
    }
  }
  function setFavorite(accountId: string, characterId: string, level: number, presetId?: string) {
    if (!Number.isInteger(level) || level < 0 || level > 3) throw new Error('收藏等级无效。');
    const next = { ...favorites.value };
    if (presetId) {
      const id = configurationKey(accountId, characterId, presetId);
      if (level) next[id] = level;
      else delete next[id];
    } else {
      setPreferredMark(next, accountId, characterId, level);
    }
    writeFavorites(next);
  }

  function effectiveStats(accountId: string, characterId: string, name = '') {
    const selected = effective.value[`${accountId}/${characterId}`];
    return selected
      ? effectiveStatGroups.filter(group => group.members.some(stat => selected.includes(stat))).flatMap(group => group.members)
      : defaultEffectiveStats(name);
  }
  function setEffectiveStats(accountId: string, characterId: string, stats: StatKey[], commit?: () => void) {
    const before = effective.value;
    effective.value = { ...before, [`${accountId}/${characterId}`]: [...new Set(stats.filter(stat => effectiveStatOptions.includes(stat)))] };
    try {
      commit?.();
    } catch (cause) {
      effective.value = before;
      throw cause;
    }
  }
  function replaceLoadouts(next: CharacterLoadout[], commit: () => void) {
    if (error.value) throw new Error(error.value);
    const before = loadouts.value;
    loadouts.value = next;
    try {
      commit();
    } catch (cause) {
      loadouts.value = before;
      throw cause;
    }
  }
  function removeConfigurations(
    accountId: string,
    characterId: string,
    presetId: string,
    plan: { removedIds: readonly string[]; promotedId: string; removedCharacter: boolean },
    commit: () => void,
  ) {
    if (plan.removedCharacter) return removeCharacter(accountId, characterId, commit);
    if (error.value) throw new Error(error.value);
    const next = loadouts.value.filter(item => !plan.removedIds.includes(item.id));
    const marks = { ...favorites.value };
    for (const id of plan.removedIds) delete marks[configurationKey(accountId, characterId, id)];
    if (!presetId) {
      setPreferredMark(marks, accountId, characterId, plan.promotedId ? favoriteLevel(accountId, characterId, plan.promotedId) : 0);
    }
    writeFavorites(marks, () => next.length === loadouts.value.length ? commit() : replaceLoadouts(next, commit));
  }
  function removeCharacter(accountId: string, characterId: string, commit: () => void) {
    if (error.value) throw new Error(error.value);
    const preferenceId = `${accountId}/${characterId}`;
    const beforeLoadouts = loadouts.value;
    const beforeFavorites = favorites.value;
    const beforeEffective = effective.value;
    const nextLoadouts = beforeLoadouts.filter(item => item.accountId !== accountId || item.characterId !== characterId);
    const nextFavorites = { ...beforeFavorites };
    const nextEffective = { ...beforeEffective };
    for (const id of ['', ...beforeLoadouts.filter(item => item.accountId === accountId && item.characterId === characterId).map(item => item.id)]) {
      delete nextFavorites[configurationKey(accountId, characterId, id)];
    }
    delete nextFavorites[preferenceId];
    delete nextEffective[preferenceId];
    commit();
    loadouts.value = nextLoadouts;
    favorites.value = nextFavorites;
    effective.value = nextEffective;
  }
  function update(id: string, name: string, account: LocalAccount, character: AccountCharacter) {
    if (!name.trim() || name.length > 160) throw new Error('请输入不超过 160 字的方案名称。');
    if (error.value) throw new Error(error.value);
    const existing = loadouts.value.find(item => item.id === id);
    if (!existing || existing.accountId !== account.id || existing.characterId !== character.id) throw new Error('方案不属于当前账号角色。');
    const ids = new Set(Object.values(character.equipment));
    const snapshot = parseAccount({ ...account, characters: [character], artifacts: account.artifacts.filter(item => ids.has(item.id)) });
    loadouts.value = loadouts.value.map(item => item.id === id ? { ...item, name, snapshot } : item);
  }
  function newLoadout(name: string, account: LocalAccount, character: AccountCharacter) {
    if (error.value) throw new Error(error.value);
    if (!name.trim() || name.length > 160) throw new Error('请输入不超过 160 字的方案名称。');
    const selected = new Set(Object.values(character.equipment));
    const snapshot = parseAccount({ ...account, characters: [character], artifacts: account.artifacts.filter(item => selected.has(item.id)) });
    return { id: crypto.randomUUID(), name: name.trim(), accountId: account.id, characterId: character.id, snapshot };
  }
  function saveLoadout(name: string, account: LocalAccount, character: AccountCharacter) {
    const entry = newLoadout(name, account, character);
    loadouts.value = [...loadouts.value, entry];
    return entry.id;
  }
  function adoptPreferred(account: LocalAccount, current: AccountCharacter, name: string, selectedId: string, commit: () => void) {
    if (error.value) throw new Error(error.value);
    const remaining = loadouts.value.filter(item => item.id !== selectedId);
    const currentSignature = configurationSignature(current);
    const selected = loadouts.value.find(item => item.id === selectedId);
    const sameAsCurrent = !!selected && configurationSignature(selected.snapshot.characters[0]) === currentSignature;
    const previous = remaining.find(item => item.accountId === account.id && item.characterId === current.id
      && configurationSignature(item.snapshot.characters[0]) === currentSignature);
    const alternate = sameAsCurrent
      ? undefined
      : previous ?? (hasLocalConfiguration(current) ? newLoadout(name, account, current) : undefined);
    const next = alternate && !previous
      ? loadouts.value.map(item => (item.id === selectedId ? alternate : item))
      : remaining;
    const marks = { ...favorites.value };
    const selectedFavorite = favoriteLevel(account.id, current.id, selectedId);
    const currentFavorite = favoriteLevel(account.id, current.id, '');
    delete marks[configurationKey(account.id, current.id, selectedId)];
    if (alternate) {
      const alternateKey = configurationKey(account.id, current.id, alternate.id);
      if (currentFavorite) marks[alternateKey] = currentFavorite;
      else delete marks[alternateKey];
    }
    setPreferredMark(marks, account.id, current.id, sameAsCurrent ? Math.max(currentFavorite, selectedFavorite) : selectedFavorite);
    writeFavorites(marks, () => replaceLoadouts(next, commit));
  }
  function loadSnapshot(next: { loadouts: CharacterLoadout[]; favorites: Record<string, number>; effective: Record<string, StatKey[]> }) {
    error.value = '';
    loadouts.value = next.loadouts;
    favorites.value = next.favorites;
    effective.value = next.effective;
  }
  return {
    loadouts, favorites, effective, error,
    favoriteLevel, setFavorite, saveLoadout, update, adoptPreferred,
    removeConfigurations, removeCharacter, replaceLoadouts,
    effectiveStats, setEffectiveStats, loadSnapshot,
  };
});
