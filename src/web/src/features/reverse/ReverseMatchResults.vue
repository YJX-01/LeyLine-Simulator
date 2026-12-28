<script setup lang="ts">
import { computed } from 'vue';
import type { ReverseSearchProgress } from '@leyline/engine';
import {
  isTransformative,
  type DamageCalculatorDocument,
  type Project,
} from '@leyline/schema';
import { formatAnalysisProgressPhase } from '../../entities/project/analysis/use-analysis-worker';
import type {
  ReverseDamageMatch,
  ReverseDamageResult,
} from './types';
import { damageNumber } from '../../shared/lib/formula-tree';
import {
  damageGroupNames,
  damageVisualAttrs,
  emptyDamageRequest,
  formatCritical,
  reactionNames,
  resolveDamagePresentation,
} from '../../entities/combat';
import { realElementLabel } from '../../shared/lib/workbench-labels';
import CalculatorFactorCards from '../../entities/combat/ui/CalculatorFactorCards.vue';
import CalculatorReactionIcon from '../../entities/combat/ui/CalculatorReactionIcon.vue';
import UiDisclosureHeading from '../../shared/ui/UiDisclosureHeading.vue';
import GameIcon from '../../shared/game/GameIcon.vue';
import type { UiTone } from '../../shared/ui/ui-types';
import UiBadge from '../../shared/ui/UiBadge.vue';
import UiBanner from '../../shared/ui/UiBanner.vue';
import UiButton from '../../shared/ui/UiButton.vue';
import UiCard from '../../shared/ui/UiCard.vue';
import UiPanel from '../../shared/ui/UiPanel.vue';

const props = defineProps<{
  running: boolean;
  progress: ReverseSearchProgress | null;
  result: ReverseDamageResult | null;
  targetDamage: number;
  expanded: boolean;
  alternativesExpanded: boolean;
  openMatchIds: ReadonlySet<string>;
  build?: Project['candidate']['actors'][number]['build'];
  actors?: Project['candidate']['actors'];
}>();

const emit = defineEmits<{
  toggle: [];
  'toggle-alternatives': [];
  'toggle-match': [id: string];
  'open-in-calculator': [document: DamageCalculatorDocument];
}>();

const bestMatch = computed(() => props.result?.matches[0]);
const alternativeMatches = computed(() => props.result?.matches.slice(1, 6) ?? []);
const displayedMatches = computed(() => {
  const list: { match: ReverseDamageMatch; isBest: boolean; rankText: string }[] = [];
  if (bestMatch.value) list.push({ match: bestMatch.value, isBest: true, rankText: '最佳' });
  return list;
});
const alternativeEntries = computed(() =>
  alternativeMatches.value.map((match, idx) => ({ match, isBest: false, rankText: String(idx + 1) })),
);

const progressPercent = computed(() => {
  const ratio = props.progress?.ratio ?? 0;
  return Number.isFinite(ratio) ? Math.max(0, Math.min(100, Math.round(ratio * 100))) : 0;
});
const progressPhaseLabel = computed(() =>
  formatAnalysisProgressPhase(props.progress?.phase, { fallback: '整理结果' }),
);
const progressStageMetric = computed(() => {
  const prog = props.progress;
  if (!prog || prog.phase === 'preparing') return { label: '候选分段', value: '准备中' };
  if (prog.phase === 'scanning-hits') return { label: '初筛分段', value: `${prog.stageDone} / ${prog.stageTotal}` };
  if (prog.phase === 'searching-buffs') return { label: '增益初排', value: `${prog.stageDone} / ${prog.stageTotal}` };
  if (prog.phase === 'refining-matches') return { label: '精搜分段', value: `${prog.stageDone} / ${prog.stageTotal}` };
  return { label: '已完成分段', value: `${prog.hitsTotal} / ${prog.hitsTotal}` };
});

function matchRecord(match: ReverseDamageMatch) {
  return match.document.project.timeline.find(entry => entry.id === match.document.recordId);
}

function matchStandalone(match: ReverseDamageMatch) {
  return matchRecord(match)?.reactionEvent;
}

function matchDamage(match: ReverseDamageMatch) {
  return matchRecord(match)?.damage ?? emptyDamageRequest();
}

function matchDelta(match: ReverseDamageMatch): number {
  return match.predictedDamage - props.targetDamage;
}

function formatDelta(delta: number): string {
  const rounded = Number(delta.toFixed(1));
  return Math.abs(rounded) < 0.05 ? '0' : `${rounded > 0 ? '+' : ''}${rounded}`;
}

function formatAbsDelta(absDelta?: number): string {
  if (absDelta === undefined || !Number.isFinite(absDelta)) return '--';
  const rounded = Number(absDelta.toFixed(1));
  return rounded < 0.05 ? '0' : `${rounded}`;
}

function matchVisual(match: ReverseDamageMatch) {
  return resolveDamagePresentation({
    element: match.element,
    reaction: match.reaction,
    real: match.real,
    standalone: matchStandalone(match),
  });
}

function matchSourceLabel(match: ReverseDamageMatch): string {
  if (match.hitChoice) {
    if (match.hitChoice.icon.kind === 'weapons') return '武器';
    if (match.hitChoice.icon.kind === 'artifacts') return '圣遗物';
    return damageGroupNames[match.hitChoice.group] ?? match.hitChoice.source;
  }
  const standalone = matchStandalone(match);
  return standalone && isTransformative(standalone.family) ? '剧变反应' : '独立反应';
}

interface MatchTag {
  text: string;
  tone?: UiTone;
  element?: ReverseDamageMatch['element'];
}

function matchTags(match: ReverseDamageMatch): MatchTag[] {
  const tags: MatchTag[] = [
    { text: matchSourceLabel(match), tone: 'neutral' },
    { text: realElementLabel(match.element), element: match.element },
    { text: match.crit === 'critical' ? '暴击' : '未暴击', tone: match.crit === 'critical' ? 'danger' : 'neutral' },
  ];
  if (match.reaction !== 'none') tags.push({ text: reactionNames[match.reaction], tone: 'primary' });
  if (match.infusionLabel) tags.push({ text: match.infusionLabel, tone: 'info' });
  if (match.hitInputSummary) tags.push({ text: match.hitInputSummary, tone: 'neutral' });
  return tags;
}
</script>

<template>
  <UiPanel aria-labelledby="reverse-results-title">
    <header class="workspace-page-section-head">
      <UiDisclosureHeading
        title="反推结果"
        title-id="reverse-results-title"
        controls="reverse-results-body"
        :expanded="expanded"
        @toggle="emit('toggle')"
      />
      <div v-if="result && !running" class="ui-cluster ui-tabular result-summary-bar" data-gap="md">
        <span>候选分段 {{ result.stats.candidateHits }}</span>
        <span>求值 {{ result.stats.evaluated.toLocaleString('zh-CN') }} 次</span>
        <span>耗时 {{ result.stats.elapsedMs }} ms</span>
      </div>
    </header>

    <div
      id="reverse-results-body"
      v-show="expanded"
      class="ui-stack"
      data-gap="md"
    >
      <UiBanner v-if="running" variant="preview" tone="info" as="section" class="an-progress" aria-label="伤害反推进度">
        <div class="ui-split progress-head">
          <div class="ui-cluster" data-gap="sm" role="status">
            <span class="progress-phase">{{ progressPhaseLabel }}</span>
            <span v-if="progress?.currentLabel" class="progress-detail">{{ progress.currentLabel }}</span>
          </div>
          <strong class="ui-tabular progress-percent">{{ progressPercent }}%</strong>
        </div>
        <div
          class="progress-track"
          role="progressbar"
          :aria-valuenow="progressPercent"
          aria-valuemin="0"
          aria-valuemax="100"
        >
          <i :style="{ width: `${progressPercent}%` }" />
        </div>
        <dl class="ui-auto-grid progress-metrics" data-gap="md">
          <UiCard surface="raised" padding="sm" class="progress-metric">
            <dt class="ui-kpi-label">{{ progressStageMetric.label }}</dt>
            <dd class="ui-kpi-value ui-tabular">{{ progressStageMetric.value }}</dd>
          </UiCard>
          <UiCard surface="raised" padding="sm" class="progress-metric">
            <dt class="ui-kpi-label">已求值 / 剪枝</dt>
            <dd class="ui-kpi-value ui-tabular">
              {{ (progress?.evaluated ?? 0).toLocaleString('zh-CN') }}
              /
              {{ (progress?.pruned ?? 0).toLocaleString('zh-CN') }}
            </dd>
          </UiCard>
          <UiCard surface="raised" padding="sm" class="progress-metric">
            <dt class="ui-kpi-label">当前最小差值</dt>
            <dd class="ui-kpi-value ui-tabular is-accent">{{ formatAbsDelta(progress?.bestAbsDelta) }}</dd>
          </UiCard>
        </dl>
      </UiBanner>

      <template v-else-if="result">
        <UiBanner v-if="result.message" variant="status" as="p" tone="warning" role="status">
          {{ result.message }}
        </UiBanner>
        <UiBanner v-if="!bestMatch" variant="empty" class="an-empty">
          当前条件下没有可计算的伤害分段，请检查角色或筛选条件。
        </UiBanner>
        <template v-else>
          <div class="ui-stack" data-gap="sm">
            <span class="workspace-page-label">最佳匹配</span>
            <UiCard
              v-for="item in displayedMatches"
              :key="item.match.id"
              as="article"
              surface="raised"
              padding="none"
              tone="primary"
              selected
              class="match-card is-best"
              data-testid="reverse-match-card"
              data-best="true"
            >
              <div class="ui-split match-header">
                <button
                  type="button"
                  class="match-main-trigger"
                  :aria-expanded="openMatchIds.has(item.match.id)"
                  @click="emit('toggle-match', item.match.id)"
                >
                  <span class="ui-tabular match-rank is-best">{{ item.rankText }}</span>
                  <span class="match-icon" aria-hidden="true">
                    <GameIcon
                      v-if="item.match.hitChoice"
                      :kind="item.match.hitChoice.icon.kind"
                      :id="item.match.hitChoice.icon.id"
                      :size="36"
                    >
                      <template #fallback><GameIcon kind="stats" id="attack" :size="28" /></template>
                    </GameIcon>
                    <CalculatorReactionIcon
                      v-else-if="matchStandalone(item.match)"
                      :family="matchStandalone(item.match)!.family"
                      :element="matchStandalone(item.match)!.element"
                    />
                  </span>
                  <div class="match-info">
                    <div class="match-title-row">
                      <UiBadge v-if="item.match.hitChoice?.code" tone="info" size="sm" class="hit-code">
                        {{ item.match.hitChoice.code }}
                      </UiBadge>
                      <strong class="hit-name">{{ item.match.label }}</strong>
                    </div>
                    <div class="ui-cluster" data-gap="sm">
                      <UiBadge
                        v-for="tag in matchTags(item.match)"
                        :key="tag.text"
                        size="sm"
                        :tone="tag.tone"
                        :element="tag.element"
                      >{{ tag.text }}</UiBadge>
                    </div>
                  </div>
                  <div class="ui-tabular match-damage">
                    <strong
                      class="predicted-value damage-number-styled"
                      data-testid="reverse-predicted-value"
                      v-bind="damageVisualAttrs(matchVisual(item.match))"
                      :title="`理论精确值：${damageNumber(item.match.predictedDamage)}`"
                    >{{ formatCritical(item.match.predictedDamage) }}</strong>
                    <span class="ui-kpi-meta delta-value" :class="{ exact: item.match.absDelta <= 0.5 }">
                      差值 {{ formatDelta(matchDelta(item.match)) }}
                    </span>
                  </div>
                </button>
                <UiButton
                  tone="primary"
                  size="md"
                  @click="emit('open-in-calculator', item.match.document)"
                >导入计算器</UiButton>
              </div>

              <div class="ui-cluster match-buffs">
                <span class="workspace-page-label">生效增益</span>
                <div v-if="item.match.activeBuffs.length" class="ui-cluster" data-gap="sm">
                  <span
                    v-for="buff in item.match.activeBuffs"
                    :key="buff.cardKey"
                    class="buff-chip"
                    :data-locked="buff.lockedOn || undefined"
                    :data-inherent="buff.inherent || undefined"
                    :title="`${buff.source} ${buff.title} ${buff.valueText}`"
                  >
                    <GameIcon
                      :kind="buff.icon.kind"
                      :id="buff.icon.id"
                      :monochrome="buff.icon.kind === 'constellations' || buff.icon.kind === 'buffs'"
                      :size="18"
                    >
                      <template #fallback><GameIcon kind="stats" id="elementalMastery" :size="16" /></template>
                    </GameIcon>
                    <span class="buff-chip-name">{{ buff.title }}</span>
                    <span v-if="buff.tierLabel || buff.stackSummary" class="ui-tabular buff-chip-meta">
                      {{ buff.tierLabel ?? buff.stackSummary }}
                    </span>
                  </span>
                </div>
                <span v-else class="buff-summary-empty">无额外增益</span>
              </div>

              <div v-if="openMatchIds.has(item.match.id)" class="match-factors">
                <CalculatorFactorCards
                  :real="item.match.real"
                  :guaranteed-crit="item.match.crit === 'critical'"
                  :damage="matchDamage(item.match)"
                  :buffs="item.match.buffs"
                  :build="build"
                  :actors="actors"
                />
              </div>
            </UiCard>
          </div>

          <div v-if="alternativeEntries.length" class="ui-stack" data-gap="sm">
            <UiButton
              variant="outline"
              tone="info"
              size="md"
              class="alternatives-toggle"
              :aria-expanded="alternativesExpanded"
              aria-controls="reverse-alternatives-list"
              @click="emit('toggle-alternatives')"
            >
              <span class="workspace-page-label">备选 Top {{ alternativeEntries.length }}</span>
              <span class="alternatives-toggle-hint">
                {{ alternativesExpanded ? '收起' : '展开' }}
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
              </span>
            </UiButton>

            <ol v-show="alternativesExpanded" id="reverse-alternatives-list" class="ui-plain-list ui-stack" data-gap="md">
              <UiCard
                v-for="item in alternativeEntries"
                :key="item.match.id"
                as="li"
                surface="raised"
                padding="none"
                class="match-card"
                data-testid="reverse-match-card"
              >
                <div class="ui-split match-header">
                  <button
                    type="button"
                    class="match-main-trigger"
                    :aria-expanded="openMatchIds.has(item.match.id)"
                    @click="emit('toggle-match', item.match.id)"
                  >
                    <span class="ui-tabular match-rank">{{ item.rankText }}</span>
                    <span class="match-icon" aria-hidden="true">
                      <GameIcon
                        v-if="item.match.hitChoice"
                        :kind="item.match.hitChoice.icon.kind"
                        :id="item.match.hitChoice.icon.id"
                        :size="36"
                      >
                        <template #fallback><GameIcon kind="stats" id="attack" :size="28" /></template>
                      </GameIcon>
                      <CalculatorReactionIcon
                        v-else-if="matchStandalone(item.match)"
                        :family="matchStandalone(item.match)!.family"
                        :element="matchStandalone(item.match)!.element"
                      />
                    </span>
                    <div class="match-info">
                      <div class="match-title-row">
                        <UiBadge v-if="item.match.hitChoice?.code" tone="info" size="sm" class="hit-code">
                          {{ item.match.hitChoice.code }}
                        </UiBadge>
                        <strong class="hit-name">{{ item.match.label }}</strong>
                      </div>
                      <div class="ui-cluster" data-gap="sm">
                        <UiBadge
                          v-for="tag in matchTags(item.match)"
                          :key="tag.text"
                          size="sm"
                          :tone="tag.tone"
                          :element="tag.element"
                        >{{ tag.text }}</UiBadge>
                      </div>
                    </div>
                    <div class="ui-tabular match-damage">
                      <strong
                        class="predicted-value damage-number-styled"
                        data-testid="reverse-predicted-value"
                        v-bind="damageVisualAttrs(matchVisual(item.match))"
                        :title="`理论精确值：${damageNumber(item.match.predictedDamage)}`"
                      >{{ formatCritical(item.match.predictedDamage) }}</strong>
                      <span class="ui-kpi-meta delta-value" :class="{ exact: item.match.absDelta <= 0.5 }">
                        差值 {{ formatDelta(matchDelta(item.match)) }}
                      </span>
                    </div>
                  </button>
                  <UiButton
                    variant="soft"
                    tone="primary"
                    size="md"
                    @click="emit('open-in-calculator', item.match.document)"
                  >导入计算器</UiButton>
                </div>

                <div class="ui-cluster match-buffs">
                  <span class="workspace-page-label">生效增益</span>
                  <div v-if="item.match.activeBuffs.length" class="ui-cluster" data-gap="sm">
                    <span
                      v-for="buff in item.match.activeBuffs"
                      :key="buff.cardKey"
                      class="buff-chip"
                      :data-locked="buff.lockedOn || undefined"
                      :data-inherent="buff.inherent || undefined"
                      :title="`${buff.source} ${buff.title} ${buff.valueText}`"
                    >
                      <GameIcon
                        :kind="buff.icon.kind"
                        :id="buff.icon.id"
                        :monochrome="buff.icon.kind === 'constellations' || buff.icon.kind === 'buffs'"
                        :size="18"
                      >
                        <template #fallback><GameIcon kind="stats" id="elementalMastery" :size="16" /></template>
                      </GameIcon>
                      <span class="buff-chip-name">{{ buff.title }}</span>
                      <span v-if="buff.tierLabel || buff.stackSummary" class="ui-tabular buff-chip-meta">
                        {{ buff.tierLabel ?? buff.stackSummary }}
                      </span>
                    </span>
                  </div>
                  <span v-else class="buff-summary-empty">无额外增益</span>
                </div>

                <div v-if="openMatchIds.has(item.match.id)" class="match-factors">
                  <CalculatorFactorCards
                    :real="item.match.real"
                    :guaranteed-crit="item.match.crit === 'critical'"
                    :damage="matchDamage(item.match)"
                    :buffs="item.match.buffs"
                    :build="build"
                    :actors="actors"
                  />
                </div>
              </UiCard>
            </ol>
          </div>
        </template>
      </template>
    </div>
  </UiPanel>
</template>
