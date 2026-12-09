<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, useId, watch } from 'vue';
import { damageGroupNames, hitSearchText, type CalculatorHitChoice } from '../../domain/calculator';
import { damageFamilyLabel } from '../../domain/shared/workbench-labels';
import { singleContributorLunarElements, type SingleContributorReaction } from '../../domain/workbench/real-project';
import { calculatorDamageGroups, definitionKey, type ProjectReaction, transformativeFamilies, type CharacterMetadata, type CalculatorDamageGroup, type CalculationBundle } from '@leyline/schema';
import { getReactionCalculationBundle } from '@leyline/game-data';
import CalculatorDamageCard from './CalculatorDamageCard.vue';
import LibraryToolbar from '../library/LibraryToolbar.vue';
import WorkbenchDialog from '../ui/WorkbenchDialog.vue';

const props = defineProps<{ choices: CalculatorHitChoice[]; selected?: CalculatorHitChoice;
  groupSettings?: NonNullable<CharacterMetadata['calculator']>['groups']; swirlElement?: ProjectReaction['element']; selectedReaction?: string; reactionRules?: CalculationBundle }>();
const emit = defineEmits<{ select: [choice: CalculatorHitChoice]; reaction: [family: SingleContributorReaction]; close: [] }>();
const query = ref('');
const term = computed(() => query.value.trim().toLowerCase());
const panelId = useId();
type Group = CalculatorDamageGroup | 'common' | 'lunar-reaction' | 'stellar-reaction';
const lunarFamilies = Object.keys(singleContributorLunarElements) as (keyof typeof singleContributorLunarElements)[];
const groupNames = { ...damageGroupNames, 'lunar-reaction': '月曜反应', 'stellar-reaction': '星烁反应' };
const selectedGroups = ref<Group[]>([]);
const browsing = ref(new Map<Group, boolean>());
const searching = ref(new Map<Group, boolean>());
const filteredExpanded = ref(new Map<Group, boolean>());
watch(term, () => searching.value.clear());
const defaultRules = shallowRef<CalculationBundle>();
onMounted(async () => {
  if (!props.reactionRules) defaultRules.value = await getReactionCalculationBundle();
});
const reactions = computed(() => transformativeFamilies.filter(family =>
  ('剧变反应 ' + damageFamilyLabel(family) + ' ' + family).toLowerCase().includes(term.value)));
const lunarReactions = computed(() => lunarFamilies.filter(family =>
  ('月曜反应 ' + damageFamilyLabel(family) + ' ' + family).toLowerCase().includes(term.value)));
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
const groups = computed(() => {
  const configured = props.groupSettings ?? [];
  const hits = new Map<Group, CalculatorHitChoice[]>();
  for (const choice of props.choices) {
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
    if (id !== 'common') rows.sort((a, b) => a.order - b.order);
  }
  const activeFilter = selectedGroups.value.length > 0;
  const visible = groupOrder.value
    .filter(id => !activeFilter || selectedGroups.value.includes(id))
    .map(id => {
      const rows = hits.get(id) ?? [];
      const familyChoices: SingleContributorReaction[] = id === 'reaction' ? reactions.value : id === 'lunar-reaction' ? lunarReactions.value
        : id === 'stellar-reaction' && '星烁反应 星扩散 stellar-swirl'.includes(term.value) ? ['stellar-swirl'] : [];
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
  (selectedGroups.value.length ? filteredExpanded.value : term.value ? searching.value : browsing.value).set(group, !expanded);
}
</script>
<template>
  <WorkbenchDialog title="选择伤害" center-title @close="emit('close')">
    <div class="damage-picker">
      <LibraryToolbar v-model="query" label="搜索伤害" placeholder="搜索编号、伤害名称或别名…" search-only />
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
          <button v-for="row in group.rows" :key="definitionKey(row.ref.definition) + '/' + row.hitId" type="button" data-card-action="select" :disabled="!row.available"
            :data-hit-id="row.hitId" :data-skill-id="row.skillId" :aria-pressed="row.available && selected === row" @click="emit('select',row)">
            <CalculatorDamageCard :hit="row" />
          </button>
          <button v-for="family in group.familyChoices" :key="family" type="button" data-card-action="select" :data-reaction="family"
            :aria-pressed="selectedReaction === family" @click="emit('reaction', family)">
            <CalculatorDamageCard :family="family" :element="family === 'swirl' ? swirlElement : undefined" :rules="reactionRules ?? defaultRules" :single-contributor="true" />
          </button>
        </div>
      </section>
      <div v-if="!groups.length" class="empty-state">
        <p class="empty">没有符合条件的伤害</p>
        <button v-if="selectedGroups.length" type="button" class="ui-action soft" data-size="md" @click="selectAllGroups">查看全部伤害</button>
      </div>
    </div>
  </WorkbenchDialog>
</template>
<style scoped>
.damage-picker { display:grid; gap:10px; }
.damage-shortcuts { display:flex; flex-wrap:wrap; gap:8px; min-width:0; }
.damage-shortcuts button { display:inline-flex; align-items:center; justify-content:center; gap:5px; height:var(--control-height-md); min-height:var(--control-height-md); padding:0 10px; border:1px solid var(--line); border-radius:var(--control-radius); background:var(--surface-raised); color:var(--muted); font-size:var(--font-control); font-weight:700; white-space:nowrap; }
.damage-shortcuts button[aria-pressed=true] { color:var(--element-anemo-deep); background:var(--element-anemo-light); border-color:var(--element-anemo-primary); }
h3 { margin:0; }
.group-toggle { width:100%; display:flex; justify-content:flex-start; align-items:center; gap:9px; padding:8px 4px; min-height:42px; border:0; background:transparent; color:var(--ink); font-size:18px; font-weight:650; text-align:left; }
.chevron { display:inline-block; width:8px; height:8px; border:solid currentColor; border-width:0 2px 2px 0; transform:rotate(-45deg); margin:0 4px; }
[aria-expanded=true] .chevron { transform:rotate(45deg); }
.count { color:var(--muted); font-size:15px; font-variant-numeric:tabular-nums; }
.pin { color:var(--element-anemo-deep); }
.hit-options { display:grid; grid-template-columns:repeat(auto-fill,minmax(min(100%,300px),1fr)); align-items:stretch; gap:10px; padding:4px 0 10px; }
.hit-options button { display:grid; align-content:stretch; text-align:left; height:100%; min-width:0; padding:12px; background:var(--surface-raised); color:var(--ink); }
.hit-options button[aria-pressed=true] { background:var(--surface-raised); --card-rest-edge:var(--element-hydro-primary); }
.empty-state { display:flex; flex-wrap:wrap; align-items:center; gap:10px; }
.empty { color:var(--muted); }
</style>
