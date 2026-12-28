<script lang="ts">
/** Group descriptor for `GroupedPickerDialog`; omit `expanded` to use internal toggle state. */
export interface GroupedPickerGroup<TItem = unknown> {
  id: string;
  label: string;
  items: readonly TItem[];
  count?: number;
  expanded?: boolean;
  tone?: string;
}
</script>

<script setup lang="ts" generic="TItem = unknown, TGroup extends GroupedPickerGroup<TItem> = GroupedPickerGroup<TItem>">
/**
 * Grouped browse/search picker supporting either modal (`OverlayDialog`) or `inline` rendering.
 *
 * Collapse state is resolved per group: controlled when `group.expanded` is defined,
 * otherwise tracked internally relative to `defaultCollapsed` (`internalExpanded` vs
 * `internalCollapsed`). Callers implementing search-driven expansion control it through
 * `group.expanded` and `@toggle-group`.
 *
 * In modal mode, supplying a `#filters` slot enables a nested filter `OverlayDialog`
 * whose open state can be controlled via `filterOpen`. Setting `clearEmptyManaged`
 * delegates empty-state reset handling to the parent instead of auto-clearing search/filters.
 */
import { computed, ref, useId, useSlots } from 'vue';
import LibraryEmptyState from './LibraryEmptyState.vue';
import LibraryToolbar from './LibraryToolbar.vue';
import FilterActions from './FilterActions.vue';
import OverlayDialog from '../overlays/OverlayDialog.vue';

const props = withDefaults(defineProps<{
  open?: boolean;
  inline?: boolean;
  title?: string;
  subtitle?: string;
  centerTitle?: boolean;
  stickyFooter?: boolean;
  wide?: boolean;
  compact?: boolean;
  dialogClass?: string | string[] | Record<string, boolean>;
  rootClass?: string | string[] | Record<string, boolean>;
  shortcutsClass?: string | string[] | Record<string, boolean>;
  shortcutsLabel?: string;
  groupClass?: string;
  gridClass?: string;
  search?: string;
  searchLabel?: string;
  searchPlaceholder?: string;
  hideSearch?: boolean;
  searchOnly?: boolean;
  hideSort?: boolean;
  showFilterToggle?: boolean;
  filterCount?: number;
  filterOpen?: boolean;
  filterTitle?: string;
  filterResetLabel?: string;
  groups: readonly TGroup[];
  defaultCollapsed?: boolean;
  itemKey?: (item: TItem, index: number, group: TGroup) => string | number;
  emptyTitle?: string;
  emptyFilteredTitle?: string;
  emptyDescription?: string;
  emptyClearLabel?: string;
  hasActiveFilter?: boolean;
  clearEmptyManaged?: boolean;
}>(), {
  open: true,
  inline: false,
  title: '',
  centerTitle: true,
  stickyFooter: undefined,
  wide: false,
  compact: false,
  shortcutsLabel: '快捷筛选',
  search: '',
  searchLabel: '搜索',
  searchPlaceholder: '搜索…',
  hideSearch: false,
  searchOnly: undefined,
  hideSort: true,
  showFilterToggle: false,
  filterCount: 0,
  filterOpen: undefined,
  filterTitle: '筛选',
  filterResetLabel: '重置筛选',
  defaultCollapsed: false,
  emptyTitle: '暂无可选项',
  emptyFilteredTitle: '没有匹配项',
  hasActiveFilter: false,
  clearEmptyManaged: false,
});

const emit = defineEmits<{
  close: [];
  'update:search': [value: string];
  'update:filterOpen': [open: boolean];
  filter: [];
  'reset-filters': [];
  'clear-empty': [];
  'toggle-group': [groupId: string, currentlyExpanded: boolean];
}>();

const slots = useSlots();
const panelId = useId();
const internalCollapsed = ref(new Set<string>());
const internalExpanded = ref(new Set<string>());
const internalFilterOpen = ref(false);

const hasFiltersSlot = computed(() => Boolean(slots.filters));
const effectiveStickyFooter = computed(() => props.stickyFooter ?? Boolean(slots.footer));
const effectiveSearchOnly = computed(() =>
  props.searchOnly ?? (props.inline || (!props.showFilterToggle && !hasFiltersSlot.value)),
);
const isFilterDialogOpen = computed(() =>
  props.filterOpen !== undefined ? props.filterOpen : internalFilterOpen.value,
);
const totalVisibleCount = computed(() =>
  props.groups.reduce((sum, group) => sum + (group.count ?? group.items.length), 0),
);
const isFilteredEmpty = computed(() =>
  props.hasActiveFilter || Boolean(props.search.trim()) || props.filterCount > 0,
);

const shellProps = computed(() => {
  if (props.inline) {
    return { class: ['ui-picker-inline-shell', props.dialogClass] };
  }
  return {
    title: props.title,
    centerTitle: props.centerTitle,
    stickyFooter: effectiveStickyFooter.value,
    editor: props.wide,
    compact: props.compact,
    class: [props.wide ? 'ui-picker-dialog--wide' : undefined, props.dialogClass],
  };
});

const shellEvents = computed(() => (props.inline ? {} : { close: () => emit('close') }));

function setFilterDialogOpen(next: boolean) {
  if (props.filterOpen === undefined) {
    internalFilterOpen.value = next;
  }
  emit('update:filterOpen', next);
}

function handleToolbarFilter() {
  if (hasFiltersSlot.value) {
    setFilterDialogOpen(true);
  }
  emit('filter');
}

function isGroupExpanded(group: TGroup): boolean {
  if (group.expanded !== undefined) return group.expanded;
  if (props.defaultCollapsed) return internalExpanded.value.has(group.id);
  return !internalCollapsed.value.has(group.id);
}

function toggleGroup(group: TGroup) {
  const expanded = isGroupExpanded(group);
  if (group.expanded === undefined) {
    if (props.defaultCollapsed) {
      const next = new Set(internalExpanded.value);
      if (expanded) next.delete(group.id);
      else next.add(group.id);
      internalExpanded.value = next;
    } else {
      const next = new Set(internalCollapsed.value);
      if (expanded) next.add(group.id);
      else next.delete(group.id);
      internalCollapsed.value = next;
    }
  }
  emit('toggle-group', group.id, expanded);
}

function resolveItemKey(item: TItem, index: number, group: TGroup): string | number {
  return props.itemKey ? props.itemKey(item, index, group) : index;
}

function handleClearEmpty() {
  emit('clear-empty');
  if (props.clearEmptyManaged) return;
  emit('update:search', '');
  emit('reset-filters');
}
</script>

<template>
  <template v-if="open">
    <component :is="inline ? 'div' : OverlayDialog" v-bind="shellProps" v-on="shellEvents">
      <template v-if="!inline && $slots['header-leading']" #header-leading>
        <slot name="header-leading" />
      </template>
      <template v-if="!inline && $slots['header-trailing']" #header-trailing>
        <slot name="header-trailing" />
      </template>

      <div class="ui-picker-body" :class="[rootClass, { 'is-inline': inline }]">
        <p v-if="subtitle" class="ui-picker-subtitle">{{ subtitle }}</p>

        <LibraryToolbar
          v-if="!hideSearch"
          :model-value="search"
          :search-only="effectiveSearchOnly"
          :hide-sort="hideSort"
          :filter-count="filterCount"
          :label="searchLabel"
          :placeholder="searchPlaceholder"
          @update:model-value="emit('update:search', $event)"
          @filter="handleToolbarFilter"
          @reset="emit('reset-filters')"
        >
          <template v-if="$slots['toolbar-actions']" #actions>
            <slot name="toolbar-actions" />
          </template>
        </LibraryToolbar>

        <div
          v-if="$slots.shortcuts"
          class="ui-picker-shortcuts"
          :class="shortcutsClass"
          role="group"
          :aria-label="shortcutsLabel"
        >
          <slot name="shortcuts" />
        </div>

        <section
          v-for="group in groups"
          :key="group.id"
          :aria-label="group.label"
          class="ui-picker-group"
          :class="groupClass"
          :data-tone="group.tone"
        >
          <h3>
            <button
              class="ui-picker-group-toggle group-toggle"
              type="button"
              :aria-expanded="isGroupExpanded(group)"
              :aria-controls="`${panelId}-${group.id}`"
              @click="toggleGroup(group)"
            >
              <span class="chevron" aria-hidden="true" />
              <slot
                name="group-header"
                :group="group"
                :expanded="isGroupExpanded(group)"
                :count="group.count ?? group.items.length"
                :toggle="() => toggleGroup(group)"
              >
                {{ group.label }}
                <span class="count">{{ group.count ?? group.items.length }}</span>
              </slot>
            </button>
          </h3>
          <div
            v-show="isGroupExpanded(group)"
            :id="`${panelId}-${group.id}`"
            class="ui-picker-card-grid"
            :class="gridClass"
          >
            <slot name="group-body" :group="group" :panel-id="panelId" :expanded="isGroupExpanded(group)">
              <template v-for="(item, index) in group.items" :key="resolveItemKey(item, index, group)">
                <slot name="item" :item="item" :group="group" :index="index" :panel-id="panelId" />
              </template>
            </slot>
          </div>
        </section>

        <template v-if="!totalVisibleCount">
          <slot name="empty">
            <LibraryEmptyState
              :title="emptyTitle"
              :filtered-title="emptyFilteredTitle"
              :description="emptyDescription"
              :clear-label="emptyClearLabel"
              :filtered="isFilteredEmpty"
              @clear="handleClearEmpty"
            />
          </slot>
        </template>
      </div>

      <template v-if="!inline && $slots.footer" #footer>
        <slot name="footer" />
      </template>
    </component>

    <OverlayDialog
      v-if="!inline && hasFiltersSlot && isFilterDialogOpen"
      :title="filterTitle"
      size="filter"
      @close="setFilterDialogOpen(false)"
    >
      <div class="filter-panel">
        <slot name="filters" :close="() => setFilterDialogOpen(false)" />
      </div>
      <template #footer>
        <slot name="filter-footer" :close="() => setFilterDialogOpen(false)">
          <FilterActions
            flush
            :reset-label="filterResetLabel"
            @reset="emit('reset-filters')"
            @confirm="setFilterDialogOpen(false)"
          />
        </slot>
      </template>
    </OverlayDialog>
  </template>
</template>
