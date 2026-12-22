<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, useId, watch } from 'vue';
import { damageGroupNames, hitChoiceOrder, hitSearchText, type CalculatorHitChoice } from '../../domain/calculator';
import { damageFamilyLabel, realElementLabel } from '../../domain/shared/workbench-labels';
import { singleContributorLunarElements, type SingleContributorReaction } from '../../domain/workbench/project-mutations';
import { calculatorDamageGroups, definitionKey, type ProjectReaction, transformativeElements, transformativeFamilies, type CharacterMetadata, type CalculatorDamageGroup, type CalculationBundle } from '@leyline/schema';
import { getReactionCalculationBundle } from '@leyline/game-data';
import CalculatorDamageCard from './CalculatorDamageCard.vue';
import LibraryEmptyState from '../library/LibraryEmptyState.vue';
import LibraryToolbar from '../library/LibraryToolbar.vue';
import ChoiceGroup from '../ui/ChoiceGroup.vue';
import FilterActions from '../ui/FilterActions.vue';
import FilterPanel from '../ui/FilterPanel.vue';
import SingleSelectPicker from '../ui/SingleSelectPicker.vue';
import WorkbenchDialog from '../ui/WorkbenchDialog.vue';

export interface DamagePickerActorOption {
  id: string;
  name: string;
  portraitId?: string;
}

const props = defineProps<{
  choices: CalculatorHitChoice[];
  selected?: CalculatorHitChoice;
  groupSettings?: NonNullable<CharacterMetadata['calculator']>['groups'];
  swirlElement?: ProjectReaction['element'];
  selectedReaction?: string;
  reactionRules?: CalculationBundle;
  actors?: readonly DamagePickerActorOption[];
  activeActorId?: string;
}>();

const emit = defineEmits<{
  select: [choice: CalculatorHitChoice];
  reaction: [family: SingleContributorReaction];
  'select-actor': [actorId: string];
  close: [];
}>();

const query = ref('');
const term = computed(() => query.value.trim().toLowerCase());
const panelId = useId();
const filterOpen = ref(false);

type Group = CalculatorDamageGroup | 'common' | 'lunar-reaction' | 'stellar-reaction';
type DamageOrigin = 'character' | 'weapon' | 'set' | 'reaction';

const lunarFamilies = Object.keys(singleContributorLunarElements) as (keyof typeof singleContributorLunarElements)[];
const groupNames: Record<Group, string> = { ...damageGroupNames, 'lunar-reaction': '月曜反应', 'stellar-reaction': '星烁反应' };

const selectedGroups = ref<Group[]>([]);
const selectedOrigins = ref<DamageOrigin[]>([]);
const selectedElements = ref<string[]>([]);
const availabilityFilter = ref<'all' | 'available'>('all');

const browsing = ref(new Map<Group, boolean>());
const searching = ref(new Map<Group, boolean>());
const filteredExpanded = ref(new Map<Group, boolean>());
watch(term, () => searching.value.clear());

const defaultRules = shallowRef<CalculationBundle>();
onMounted(async () => {
  if (!props.reactionRules) defaultRules.value = await getReactionCalculationBundle();
});

const originOptions: { value: DamageOrigin; label: string }[] = [
  { value: 'character', label: '角色技能' },
  { value: 'weapon', label: '武器效果' },
  { value: 'set', label: '圣遗物效果' },
  { value: 'reaction', label: '独立反应' },
];

const availabilityOptions: { value: 'all' | 'available'; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'available', label: '仅已解锁' },
];

const actorPickerOptions = computed(() =>
  (props.actors ?? []).map(actor => ({
    id: actor.id,
    name: actor.name,
    icon: actor.portraitId,
  })),
);

function choiceOrigin(choice: CalculatorHitChoice): DamageOrigin {
  if (choice.ref.definition.group === 'weapons') return 'weapon';
  if (choice.ref.definition.group === 'sets') return 'set';
  return 'character';
}

function reactionElementOf(family: SingleContributorReaction): string | undefined {
  if (family === 'lunar-charged' || family === 'lunar-crystallize') return singleContributorLunarElements[family];
  if (family === 'stellar-swirl') return 'anemo';
  if (family === 'swirl') return props.swirlElement ?? 'anemo';
  return transformativeElements[family]?.[0];
}

const elementOrder = ['pyro', 'hydro', 'anemo', 'electro', 'dendro', 'cryo', 'geo', 'physical'];

const elementOptions = computed(() => {
  const present = new Set<string>();
  for (const choice of props.choices) {
    if (choice.element) present.add(choice.element);
  }
  for (const family of [...transformativeFamilies, ...lunarFamilies, 'stellar-swirl' as const]) {
    const el = reactionElementOf(family);
    if (el) present.add(el);
  }
  return elementOrder
    .filter(el => present.has(el))
    .map(el => ({ value: el, label: realElementLabel(el) }));
});

const groupOrder = computed(() => {
  const configured = props.groupSettings ?? [];
  const order: Group[] = ['common', ...new Set([...configured.map(group => group.type), ...calculatorDamageGroups].filter(id => id !== 'scene'))];
  order.splice(order.indexOf('reaction') + 1, 0, 'lunar-reaction', 'stellar-reaction');
  return order;
});

const shortcuts = computed(() => {
  const available = new Set<Group>(['reaction', 'lunar-reaction', 'stellar-reaction']);
  for (const choice of props.choices) {
    if (choice.common) available.add('common');
    available.add(choice.group);
  }
  return groupOrder.value.filter(id => available.has(id));
});

const groupFilterOptions = computed(() =>
  shortcuts.value.map(id => ({ value: id, label: groupNames[id] })),
);

const filterCount = computed(() =>
  selectedGroups.value.length
  + selectedOrigins.value.length
  + selectedElements.value.length
  + Number(availabilityFilter.value !== 'all'),
);

const hasActiveFilter = computed(() => Boolean(term.value) || filterCount.value > 0);

function matchesReactionFilter(family: SingleContributorReaction, searchLabel: string): boolean {
  if (selectedOrigins.value.length && !selectedOrigins.value.includes('reaction')) return false;
  if (selectedElements.value.length) {
    const el = reactionElementOf(family);
    if (!el || !selectedElements.value.includes(el)) return false;
  }
  if (term.value && !searchLabel.toLowerCase().includes(term.value)) return false;
  return true;
}

const reactions = computed(() => transformativeFamilies.filter(family =>
  matchesReactionFilter(family, '剧变反应 ' + damageFamilyLabel(family) + ' ' + family)));
const lunarReactions = computed(() => lunarFamilies.filter(family =>
  matchesReactionFilter(family, '月曜反应 ' + damageFamilyLabel(family) + ' ' + family)));
const stellarReactions = computed<SingleContributorReaction[]>(() =>
  matchesReactionFilter('stellar-swirl', '星烁反应 星扩散 stellar-swirl') ? ['stellar-swirl'] : []);

const groups = computed(() => {
  const configured = props.groupSettings ?? [];
  const hits = new Map<Group, CalculatorHitChoice[]>();
  for (const choice of props.choices) {
    if (availabilityFilter.value === 'available' && !choice.available) continue;
    if (selectedOrigins.value.length && !selectedOrigins.value.includes(choiceOrigin(choice))) continue;
    if (selectedElements.value.length && !selectedElements.value.includes(choice.element)) continue;
    if (term.value && !hitSearchText(choice).includes(term.value)) continue;
    if (choice.common) {
      const commonRows = hits.get('common') ?? [];
      commonRows.push(choice);
      hits.set('common', commonRows);
    }
    const rows = hits.get(choice.group) ?? [];
    rows.push(choice);
    hits.set(choice.group, rows);
  }
  for (const [id, rows] of hits) {
    if (id !== 'common') rows.sort((a, b) => hitChoiceOrder(a) - hitChoiceOrder(b));
  }
  const activeFilter = filterCount.value > 0;
  const visible = groupOrder.value
    .filter(id => !selectedGroups.value.length || selectedGroups.value.includes(id))
    .map(id => {
      const rows = hits.get(id) ?? [];
      const familyChoices: SingleContributorReaction[] = id === 'reaction' ? reactions.value : id === 'lunar-reaction' ? lunarReactions.value
        : id === 'stellar-reaction' ? stellarReactions.value : [];
      const count = rows.length + familyChoices.length;
      return { id, rows, count, familyChoices };
    }).filter(group => group.count);
  const firstType = visible.find(group => group.id !== 'common')?.id;
  return visible.map(group => {
    const initial = group.id === 'common' || (configured.length ? configured.some(g => g.type === group.id && g.expanded) : group.id === firstType);
    const expanded = activeFilter ? (filteredExpanded.value.get(group.id) ?? true)
      : term.value ? (searching.value.get(group.id) ?? true) : (browsing.value.get(group.id) ?? initial);
    return { ...group, expanded };
  });
});

function selectAllGroups() {
  selectedGroups.value = [];
}

function toggleShortcut(id: Group) {
  if (selectedGroups.value.includes(id)) {
    selectedGroups.value = selectedGroups.value.filter(group => group !== id);
    return;
  }
  selectedGroups.value = [...selectedGroups.value, id];
  filteredExpanded.value.set(id, true);
}

function toggle(group: Group, expanded: boolean) {
  (filterCount.value ? filteredExpanded.value : term.value ? searching.value : browsing.value).set(group, !expanded);
}

function resetFilters() {
  selectedGroups.value = [];
  selectedOrigins.value = [];
  selectedElements.value = [];
  availabilityFilter.value = 'all';
  filteredExpanded.value.clear();
}
</script>
<template>
  <WorkbenchDialog title="选择伤害" center-title @close="emit('close')">
    <template v-if="$slots['header-leading']" #header-leading><slot name="header-leading" /></template>
    <div class="damage-picker">
      <LibraryToolbar
        v-model="query"
        hide-sort
        :filter-count="filterCount"
        label="搜索伤害"
        placeholder="搜索编号、伤害名称或别名…"
        @filter="filterOpen = true"
        @reset="resetFilters"
      />
      <div class="damage-shortcuts" role="group" aria-label="快捷定位伤害类型">
        <button type="button" :aria-pressed="!selectedGroups.length" @click="selectAllGroups">全部</button>
        <button v-for="id in shortcuts" :key="id" type="button" :data-group="id" :aria-pressed="selectedGroups.includes(id)" @click="toggleShortcut(id)">
          <span v-if="id === 'common'" class="pin" aria-hidden="true">★</span>{{ groupNames[id] }}
        </button>
      </div>
      <section v-for="group in groups" :key="group.id" :aria-label="groupNames[group.id]">
        <h3><button class="group-toggle" type="button" :aria-expanded="group.expanded" :aria-controls="panelId + '-' + group.id"
          @click="toggle(group.id, group.expanded)">
          <span class="chevron" aria-hidden="true"></span>
          <span v-if="group.id === 'common'" class="pin" aria-hidden="true">★</span>
          {{ groupNames[group.id] }} <span class="count">{{ group.count }}</span>
        </button></h3>
        <div v-show="group.expanded" :id="panelId + '-' + group.id" class="hit-options">
          <button v-for="row in group.rows" :key="definitionKey(row.ref.definition) + '/' + row.ref.hitId" type="button" data-card-action="select" :disabled="!row.available"
            :data-hit-id="row.ref.hitId" :data-skill-id="row.skillId" :aria-pressed="row.available && selected === row" @click="emit('select',row)">
            <CalculatorDamageCard :hit="row" />
          </button>
          <button v-for="family in group.familyChoices" :key="family" type="button" data-card-action="select" :data-reaction="family"
            :aria-pressed="selectedReaction === family" @click="emit('reaction', family)">
            <CalculatorDamageCard :family="family" :element="family === 'swirl' ? swirlElement : undefined" :rules="reactionRules ?? defaultRules" :single-contributor="true" />
          </button>
        </div>
      </section>
      <LibraryEmptyState
        v-if="!groups.length"
        title="没有可选伤害"
        filtered-title="没有符合条件的伤害"
        :clear-label="filterCount ? '查看全部伤害' : '清除搜索与筛选'"
        :filtered="hasActiveFilter"
        @clear="filterCount ? resetFilters() : (query = '')"
      />
    </div>
  </WorkbenchDialog>

  <WorkbenchDialog v-if="filterOpen" title="筛选伤害" size="filter" @close="filterOpen = false">
    <FilterPanel>
      <section v-if="actorPickerOptions.length > 1">
        <h3>归属角色</h3>
        <SingleSelectPicker
          class="picker-filter-select"
          :model-value="activeActorId"
          label="归属角色"
          empty-label="选择角色"
          image-kind="characters"
          :options="actorPickerOptions"
          @update:model-value="emit('select-actor', $event)"
        />
      </section>
      <section>
        <h3>伤害类型</h3>
        <ChoiceGroup
          :model-value="selectedGroups"
          :options="groupFilterOptions"
          label="筛选伤害类型"
          @update:model-value="selectedGroups = $event as Group[]"
        />
      </section>
      <section>
        <h3>伤害来源</h3>
        <ChoiceGroup
          :model-value="selectedOrigins"
          :options="originOptions"
          label="筛选伤害来源"
          tone="hydro"
          @update:model-value="selectedOrigins = $event as DamageOrigin[]"
        />
      </section>
      <section v-if="elementOptions.length > 1">
        <h3>元素属性</h3>
        <ChoiceGroup
          :model-value="selectedElements"
          :options="elementOptions"
          label="筛选元素属性"
          tone="electro"
          @update:model-value="selectedElements = $event as string[]"
        />
      </section>
      <section>
        <h3>解锁状态</h3>
        <ChoiceGroup
          joined
          :model-value="availabilityFilter"
          :options="availabilityOptions"
          label="筛选解锁状态"
          @update:model-value="availabilityFilter = $event as 'all' | 'available'"
        />
      </section>
    </FilterPanel>
    <template #footer><FilterActions flush @reset="resetFilters" @confirm="filterOpen = false" /></template>
  </WorkbenchDialog>
</template>
<style scoped>
.damage-picker { display:grid; gap:10px; }
.damage-shortcuts {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}
.damage-shortcuts button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: var(--control-height-md);
  min-height: var(--control-height-md);
  padding: 0 10px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface-raised);
  color: var(--muted);
  font-size: var(--font-control);
  font-weight: 700;
  white-space: nowrap;
}
.damage-shortcuts button[aria-pressed=true] {
  color: var(--element-anemo-deep);
  background: var(--element-anemo-light);
  border-color: var(--element-anemo-primary);
}
h3 { margin:0; }
.group-toggle {
  width: 100%;
  display: flex;
  justify-content: flex-start;
  align-items: center;
  gap: 9px;
  padding: 8px 4px;
  min-height: 42px;
  border: 0;
  background: transparent;
  color: var(--ink);
  font-size: 18px;
  font-weight: 650;
  text-align: left;
}
.chevron {
  display: inline-block;
  width: 8px;
  height: 8px;
  border: solid currentColor;
  border-width: 0 2px 2px 0;
  transform: rotate(-45deg);
  margin: 0 4px;
}
[aria-expanded=true] .chevron { transform:rotate(45deg); }
.count {
  color: var(--muted);
  font-size: 15px;
  font-variant-numeric: tabular-nums;
}
.pin { color:var(--element-anemo-deep); }
.hit-options {
  display: grid;
  grid-template-columns: repeat(auto-fill,minmax(min(100%,300px),1fr));
  align-items: stretch;
  gap: 10px;
  padding: 4px 0 10px;
}
.hit-options button {
  display: grid;
  align-content: stretch;
  text-align: left;
  height: 100%;
  min-width: 0;
  padding: 12px;
  background: var(--surface-raised);
  color: var(--ink);
}
.hit-options button[aria-pressed=true] { background:var(--surface-raised); --card-rest-edge:var(--element-hydro-primary); }
.picker-filter-select :deep(.picker-menu) {
  position: static;
  margin-top: 5px;
  min-width: 0;
}
</style>
