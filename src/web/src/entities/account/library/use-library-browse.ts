import {
  computed,
  ref,
  toValue,
  watch,
  type MaybeRefOrGetter,
  type Ref,
  type WatchSource,
} from 'vue';
import { useLibraryPagination } from './use-library-pagination';

interface LibrarySortDefault {
  readonly key: string;
  readonly direction: 'asc' | 'desc';
}

interface LibraryBrowseOptions<T> {
  items: MaybeRefOrGetter<readonly T[]>;
  pageSize: Ref<number>;
  page?: Ref<number>;
  query: Ref<string>;
  sort: Ref<string>;
  direction: Ref<'asc' | 'desc'>;
  defaultSort: LibrarySortDefault;
  filterCount: MaybeRefOrGetter<number>;
  resetFilters: () => void;
  resetOn?: readonly WatchSource<unknown>[];
  syncOffsetOnResize?: boolean;
  accountId?: () => string;
  anchor?: MaybeRefOrGetter<HTMLElement | undefined>;
}

/**
 * Unify library browse lifecycle across panels: filter/sort dialog state,
 * active condition tracking, reset helpers, pagination, and scroll anchoring.
 */
export function useLibraryBrowse<T>(options: LibraryBrowseOptions<T>) {
  const filterOpen = ref(false);
  const sortOpen = ref(false);

  const filterCount = computed(() => toValue(options.filterCount));
  const hasActiveFilters = computed(() => filterCount.value > 0);
  const isSorted = computed(() =>
    options.sort.value !== options.defaultSort.key
    || options.direction.value !== options.defaultSort.direction,
  );

  function openFilters() {
    filterOpen.value = true;
  }

  function closeFilters() {
    filterOpen.value = false;
  }

  function openSort() {
    sortOpen.value = true;
  }

  function closeSort() {
    sortOpen.value = false;
  }

  function closeDialogs() {
    filterOpen.value = false;
    sortOpen.value = false;
  }

  function clearFilters() {
    options.resetFilters();
  }

  function clearSearchAndFilters() {
    options.query.value = '';
    options.resetFilters();
  }

  function resetSort() {
    options.sort.value = options.defaultSort.key;
    options.direction.value = options.defaultSort.direction;
  }

  function clearConditions() {
    options.query.value = '';
    options.resetFilters();
    resetSort();
  }

  const pagination = useLibraryPagination({
    items: options.items,
    pageSize: options.pageSize,
    page: options.page,
    resetOn: options.resetOn,
    syncOffsetOnResize: options.syncOffsetOnResize,
    accountId: options.accountId,
  });

  if (options.accountId) {
    watch(options.accountId, closeDialogs);
  }

  if (options.anchor) {
    watch(
      pagination.page,
      (next, previous) => {
        if (next === previous) return;
        const target = toValue(options.anchor);
        if (!target?.isConnected || typeof target.scrollIntoView !== 'function') return;
        if (target.getBoundingClientRect().top < 0) {
          target.scrollIntoView({ block: 'start' });
        }
      },
      { flush: 'post' },
    );
  }

  return {
    filterOpen,
    sortOpen,
    openFilters,
    closeFilters,
    openSort,
    closeSort,
    closeDialogs,
    filterCount,
    hasActiveFilters,
    isSorted,
    clearFilters,
    clearSearchAndFilters,
    resetSort,
    clearConditions,
    pagination,
  };
}
