import { computed, ref, toValue, watch, type ComputedRef, type MaybeRefOrGetter, type Ref, type WatchSource } from 'vue';

interface LibraryPaginationOptions<T> {
  items: MaybeRefOrGetter<readonly T[]>;
  pageSize: Ref<number>;
  page?: Ref<number>;
  resetOn?: readonly WatchSource<unknown>[];
  syncOffsetOnResize?: boolean;
  accountId?: () => string;
}

interface LibraryPaginationState<T> {
  page: ComputedRef<number> & { value: number };
  pages: ComputedRef<number>;
  total: ComputedRef<number>;
  offset: ComputedRef<number>;
  visible: ComputedRef<T[]>;
  resetPage: () => void;
}

function clampPage(value: number, pages: number): number {
  const normalized = Number.isFinite(value) ? Math.floor(value) : 1;
  return Math.max(1, Math.min(normalized, Math.max(1, pages)));
}

/**
 * Unify library pagination bounds, page clamping after deletion, filter-reset behavior,
 * offset preservation on grid resize, and visible item slicing.
 */
export function useLibraryPagination<T>(options: LibraryPaginationOptions<T>): LibraryPaginationState<T> {
  const storedPage = options.page ?? ref(1);
  const total = computed(() => toValue(options.items).length);
  const pages = computed(() => {
    const size = Math.max(1, Math.floor(options.pageSize.value) || 1);
    return Math.max(1, Math.ceil(total.value / size));
  });

  const page = computed({
    get: () => clampPage(storedPage.value, pages.value),
    set: (value: number) => {
      storedPage.value = clampPage(value, pages.value);
    },
  });

  const offset = computed(() => {
    const size = Math.max(1, Math.floor(options.pageSize.value) || 1);
    return (page.value - 1) * size;
  });

  const visible = computed(() => {
    const size = Math.max(1, Math.floor(options.pageSize.value) || 1);
    const start = (page.value - 1) * size;
    return toValue(options.items).slice(start, start + size);
  });

  const resetPage = () => {
    storedPage.value = 1;
  };

  let lastAccountId = options.accountId?.();
  if (options.resetOn?.length) {
    watch(options.resetOn, () => {
      if (options.accountId && options.accountId() !== lastAccountId) {
        return;
      }
      resetPage();
    }, { deep: true });
  }
  if (options.accountId) {
    watch(options.accountId, next => {
      lastAccountId = next;
    }, { flush: 'post' });
  }

  if (options.syncOffsetOnResize !== false) {
    watch(
      options.pageSize,
      (next, previous) => {
        if (!previous || !next || next === previous) return;
        const nextPage = Math.floor(((storedPage.value - 1) * previous) / next) + 1;
        storedPage.value = clampPage(nextPage, pages.value);
      },
      { flush: 'sync' },
    );
  }

  watch(
    [storedPage, pages],
    () => {
      const clamped = clampPage(storedPage.value, pages.value);
      if (storedPage.value !== clamped) storedPage.value = clamped;
    },
    { immediate: true },
  );

  return {
    page,
    pages,
    total,
    offset,
    visible,
    resetPage,
  };
}

type CardDensity = 'relaxed' | 'compact';

export function useGridPageSize(
  grid: Ref<HTMLElement | undefined>,
  density: Readonly<Ref<CardDensity>>,
  rows: MaybeRefOrGetter<Readonly<Record<CardDensity, number>>>,
  size: Ref<number> = ref(toValue(rows)[density.value]),
) {
  watch([grid, density, () => toValue(rows)[density.value]], ([element, , rowCount], _previous, onCleanup) => {
    if (!element) return;
    const measure = () => {
      if (!element.clientWidth) return;
      const columns = getComputedStyle(element).gridTemplateColumns.trim().split(/\s+/).length;
      size.value = rowCount * columns;
    };
    let frame = 0;
    let width: number | undefined;
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width === width) return;
      width = entry.contentRect.width;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    observer.observe(element);
    measure();
    onCleanup(() => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    });
  }, { flush: 'post' });
  return size;
}
