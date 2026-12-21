import { createPinia, setActivePinia } from 'pinia';
import { expect, it } from 'vitest';
import { useCharacterLoadoutsStore } from '../../../../src/web/src/stores/library/character-loadouts';

it.each([[1, 3], [3, 1]])('unifies a legacy character rating of %i with a preferred rating of %i', (role, preferred) => {
  setActivePinia(createPinia());
  const store = useCharacterLoadoutsStore();
  store.loadSnapshot({
    loadouts: [],
    favorites: {
      'account/role': role,
      [JSON.stringify(['account', 'role', ''])]: preferred,
      [JSON.stringify(['account', 'role', 'alternate'])]: 2,
    },
    effective: {},
  });
  expect(store.favoriteLevel('account', 'role')).toBe(3);
  expect(store.favoriteLevel('account', 'role', '')).toBe(3);
  store.setFavorite('account', 'role', 1);
  expect(store.favoriteLevel('account', 'role', '')).toBe(1);
  store.setFavorite('account', 'role', 0, '');
  expect(store.favoriteLevel('account', 'role')).toBe(0);
  expect(store.favoriteLevel('account', 'role', 'alternate')).toBe(2);
});
