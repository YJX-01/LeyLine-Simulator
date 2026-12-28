<script setup lang="ts">
import { computed, inject, ref, watch } from 'vue';
import type {
  ElixirAnalysisResult,
  ElixirOptionResult,
} from '@leyline/engine';
import type { ProjectionTaskFor } from './types';
import EChartCanvas from '../../shared/charts/EChartCanvas.vue';
import { formatSharePct } from '../../shared/charts/echarts-theme';
import SingleSelectPicker from '../../shared/workbench/SingleSelectPicker.vue';
import UiBadge from '../../shared/ui/UiBadge.vue';
import UiBanner from '../../shared/ui/UiBanner.vue';
import UiButton from '../../shared/ui/UiButton.vue';
import UiCard from '../../shared/ui/UiCard.vue';
import UiField from '../../shared/ui/UiField.vue';
import UiTable from '../../shared/ui/UiTable.vue';
import {
  buildGainHistogramOption,
  formatSignedDamage,
  formatSignedGainPct,
} from './projection-charts';
import {
  PROJECTION_REROLL_CONTEXT_KEY,
  buildTeamActorsPayload,
  formatProjectionSlot,
  formatSetConstraintText,
  formatSubstatPair,
  handleInteractiveRowKeydown,
  shortProjectionStat,
} from './projection-options';

const props = defineProps<{
  elixirResult: ElixirAnalysisResult | null;
  teamElixirResult?: ElixirAnalysisResult | null;
}>();

const ctx = inject(PROJECTION_REROLL_CONTEXT_KEY);
if (!ctx) throw new Error('ProjectionElixirPanel must be rendered inside ProjectionRerollPanel.');
const { sets, defaultSetId, running, canRun, isTeamMode, teamActors } = ctx;
const setNameMap = computed(() => new Map(sets.value.map(item => [item.id, item.name])));

const emit = defineEmits<{
  'run-elixir': [options: Omit<ProjectionTaskFor<'elixir'>, 'subkind' | 'document' | 'target' | 'actorId' | 'candidateSets'>];
  'run-team-elixir': [options: Omit<ProjectionTaskFor<'team-elixir'>, 'subkind' | 'document' | 'target' | 'actorId' | 'candidateSets'>];
  cancel: [];
}>();

const elixirSetId = ref('');
const selectedElixirIndex = ref(0);

const fiveStarSetOptions = computed(() => {
  const filtered = sets.value.filter(item => item.rarities.includes(5));
  return (filtered.length ? filtered : sets.value).map(item => ({ id: item.id, name: item.name, icon: item.id }));
});

watch(
  [defaultSetId, fiveStarSetOptions],
  ([defaultId, options]) => {
    if (!options.length) {
      elixirSetId.value = '';
      return;
    }
    if (!elixirSetId.value || !options.some(opt => opt.id === elixirSetId.value)) {
      elixirSetId.value = (options.find(opt => opt.id === defaultId) ?? options[0]).id;
    }
  },
  { immediate: true },
);

const activeElixirResult = computed(() => isTeamMode.value ? (props.teamElixirResult ?? null) : props.elixirResult);
watch(activeElixirResult, () => {
  selectedElixirIndex.value = 0;
});

const selectedElixirEntry = computed<ElixirOptionResult | null>(() => {
  const entries = activeElixirResult.value?.entries ?? [];
  return entries.length ? (entries[selectedElixirIndex.value] ?? entries[0]) : null;
});

const elixirHistogramOption = computed(() =>
  (activeElixirResult.value && selectedElixirEntry.value)
    ? buildGainHistogramOption(selectedElixirEntry.value.gainHistogram, activeElixirResult.value.baseDamage, 'electro')
    : null,
);

function runElixir() {
  if (!canRun.value) return;
  if (isTeamMode.value) {
    const actors = buildTeamActorsPayload(teamActors.value);
    if (!actors.length) return;
    emit('run-team-elixir', { actors });
    return;
  }
  if (!elixirSetId.value) return;
  emit('run-elixir', { targetSetId: elixirSetId.value });
}
</script>

<template>
  <div class="ui-stack" data-gap="lg">
    <UiCard role="region" aria-label="祝圣之霜配置">
      <div v-if="isTeamMode" class="ui-cluster" data-align="end" data-gap="lg">
        <UiField class="grow-field" label="全队定制总榜（各角色目标套装）" label-title="全队定制总榜按各队员当前配装推断的目标套装分别评估五个部位，并按全队每颗霜提伤统一排行">
          <div v-if="teamActors?.length" class="ui-cluster" data-gap="md">
            <UiBadge
              v-for="actor in teamActors"
              :key="actor.actorId"
              variant="outline"
              tone="neutral"
              :title="`${actor.actorName} 将按 ${formatSetConstraintText(actor.defaultSetConstraint, setNameMap)} 评估祝圣之霜合成收益`"
            >
              <strong>{{ actor.actorName }}</strong>
              <span>{{ formatSetConstraintText(actor.defaultSetConstraint, setNameMap) }}</span>
            </UiBadge>
          </div>
          <UiBanner v-else variant="empty">暂无可评估的队伍角色</UiBanner>
        </UiField>
        <div class="action-cell">
          <UiButton
            v-if="running"
            tone="danger"
            variant="solid"
            title="中止当前全队祝圣之霜评估"
            @click="emit('cancel')"
          >停止计算</UiButton>
          <UiButton
            v-else
            tone="primary"
            variant="solid"
            title="遍历全队角色与五个部位，找出每颗祝圣之霜换取全队总伤提升最高的定制方案"
            :disabled="!canRun || !teamActors?.length"
            @click="runElixir"
          >评估全队各部位收益</UiButton>
        </div>
      </div>

      <div v-else class="ui-cluster" data-align="end" data-gap="lg">
        <UiField class="grow-field" label="目标套装" label-title="选择在圣言自明机定制时产出的五星圣遗物套装">
          <SingleSelectPicker
            :model-value="elixirSetId"
            :options="fiveStarSetOptions"
            label="选择祝圣之霜目标套装"
            image-kind="artifacts"
            @update:model-value="elixirSetId = $event"
          />
        </UiField>
        <div class="action-cell">
          <UiButton
            v-if="running"
            tone="danger"
            variant="solid"
            title="中止当前祝圣之霜收益评估"
            @click="emit('cancel')"
          >停止计算</UiButton>
          <UiButton
            v-else
            tone="primary"
            variant="solid"
            title="评估目标套装五个部位与热门主词条组合的祝圣之霜定制性价比"
            :disabled="!canRun || !elixirSetId"
            @click="runElixir"
          >评估各部位收益</UiButton>
        </div>
      </div>
    </UiCard>

    <div v-if="activeElixirResult" class="ui-stack" data-gap="lg">
      <div class="ui-split">
        <h3 :title="isTeamMode ? '跨全队所有角色对比祝圣之霜定制收益，按全队每颗霜提伤从高到低排列' : '对比五个部位定制圣遗物的性价比，按每颗霜提伤从高到低排列'">
          {{ isTeamMode ? '全队定制总榜（按每颗霜提伤排序）' : '各部位定向合成收益排行' }}
        </h3>
        <UiBadge v-if="!isTeamMode && elixirResult?.targetSetId" tone="neutral">
          {{ setNameMap.get(elixirResult.targetSetId) ?? elixirResult.targetSetId }}
        </UiBadge>
        <UiBadge v-else tone="neutral" title="已综合对比全队角色各部位定制方案">共 {{ activeElixirResult.entries.length }} 项推荐</UiBadge>
      </div>

      <UiBanner v-if="!activeElixirResult.entries.length" variant="empty">暂无可评估的祝圣之霜部位方案</UiBanner>

      <template v-else>
        <UiTable :label="isTeamMode ? '全队祝圣之霜定制总榜' : '祝圣之霜各部位收益对比'">
          <thead>
            <tr>
              <th v-if="isTeamMode" title="由该角色穿戴定制产出的新圣遗物">角色</th>
              <th title="拟定向合成的圣遗物部位">部位</th>
              <th v-if="isTeamMode" title="该角色对应的定制目标套装">套装</th>
              <th title="定制时指定的主词条">主词条</th>
              <th title="保底至少合计命中 2 次的自选 2 条副词条">推荐双副词条</th>
              <th class="num" title="花羽 1 颗、沙 2 颗、冠 3 颗、杯 4 颗">消耗霜数</th>
              <th class="num" :title="isTeamMode ? '定制替换后预期给全队带来的总伤提升及比例' : '定制替换后预期带来的伤害提升及比例'">期望提升</th>
              <th class="num" title="按花羽 1 颗、沙 2 颗、冠 3 颗、杯 4 颗折算，平均每用 1 颗祝圣之霜换来的期望提伤">每颗霜提伤</th>
              <th class="num" title="定制成品强于当前该部位装备的概率">变强概率</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="(entry, index) in activeElixirResult.entries"
              :key="isTeamMode ? `${entry.actorName}-${entry.slot}-${entry.mainStat}-${index}` : `${entry.slot}-${entry.mainStat}`"
              tabindex="0"
              class="is-clickable"
              :class="{ 'is-selected': index === selectedElixirIndex }"
              :aria-selected="index === selectedElixirIndex"
              @click="selectedElixirIndex = index"
              @keydown="handleInteractiveRowKeydown($event, () => { selectedElixirIndex = index; })"
            >
              <td v-if="isTeamMode"><strong>{{ entry.actorName }}</strong></td>
              <td>{{ formatProjectionSlot(entry.slot) }}</td>
              <td v-if="isTeamMode">{{ setNameMap.get(entry.setId) ?? entry.setId }}</td>
              <td>{{ shortProjectionStat(entry.mainStat) }}</td>
              <td><strong>{{ formatSubstatPair(entry.selectedSubstats) }}</strong></td>
              <td class="num">{{ entry.elixirCost }}</td>
              <td class="num">{{ formatSignedDamage(entry.expectedGain) }} ({{ formatSignedGainPct(entry.expectedGainRatio) }})</td>
              <td class="num is-accent">{{ formatSignedGainPct(entry.gainRatioPerElixir) }}</td>
              <td class="num">{{ formatSharePct(entry.improveProbability) }}</td>
            </tr>
          </tbody>
        </UiTable>

        <div v-if="elixirHistogramOption && selectedElixirEntry" class="ui-stack" data-gap="md">
          <div class="ui-split">
            <h3 class="ui-field-label" title="展示当前选中定制方案强满至 +20 后的伤害提升概率分布">合成收益分布直方图</h3>
            <UiBadge tone="neutral">
              <template v-if="isTeamMode">{{ selectedElixirEntry.actorName }} </template>
              {{ formatProjectionSlot(selectedElixirEntry.slot) }} {{ shortProjectionStat(selectedElixirEntry.mainStat) }}
              ({{ formatSubstatPair(selectedElixirEntry.selectedSubstats) }})
            </UiBadge>
          </div>
          <EChartCanvas :option="elixirHistogramOption" :height="260" label="祝圣之霜合成收益分布" />
        </div>
      </template>
    </div>
  </div>
</template>
