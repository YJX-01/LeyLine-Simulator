import { createPinia, disposePinia, setActivePinia } from 'pinia';
import { computed, isReactive } from 'vue';
import { afterEach, expect, it } from 'vitest';
import { useLibraryPreferencesStore } from '../../../../src/web/src/stores/library/library-preferences';

const pinia = createPinia();
afterEach(() => disposePinia(pinia));

it('returns reactive navigation state on the first visit and isolates accounts', () => {
  setActivePinia(pinia);
  const views = useLibraryPreferencesStore();
  const first = views.forAccount('first');
  const offset = computed(() => first.characterOffset);
  expect(isReactive(first)).toBe(true);
  expect(offset.value).toBe(0);
  first.characterOffset = 10;
  expect(offset.value).toBe(10);
  expect(views.forAccount('first')).toBe(first);
  expect(views.forAccount('second').characterOffset).toBe(0);

  first.characterQuery = '琴';
  first.inventorySlot.push('goblet');
  first.inventoryPage = 3;
  expect(first.characterQuery).toBe('琴');
  expect(views.forAccount('second').characterQuery).toBe('');
  expect(views.forAccount('second').inventorySlot).toEqual([]);
  expect(views.forAccount('second').inventoryPage).toBe(1);

  views.resetFiltersForAccount('first');
  expect(first.characterQuery).toBe('');
  expect(first.inventorySlot).toEqual([]);
  expect(first.inventoryPage).toBe(1);
  expect(views.forAccount('second').characterQuery).toBe('');
});
