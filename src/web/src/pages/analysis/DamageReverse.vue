<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from 'vue';
import type { DamageCalculatorDocument, Element, PartyInfusionElement } from '@leyline/schema';
import {
  damageGroupNames,
  damageNumber,
  damageVisualAttrs,
  defaultTransformativeElement,
  formatCritical,
  reactionNames,
  resolveDamagePresentation,
} from '../../domain/calculator';
import type {
  ReverseCritFilter,
  ReverseDamageGroupFilter,
  ReverseDamageMatch,
  ReverseOrdinaryReaction,
} from '../../domain/analysis/types';
import { realElementLabel } from '../../domain/shared/workbench-labels';
import { useDamageReverse } from '../../composables/analysis/use-damage-reverse';
import { useErrorToast } from '../../composables/ui/use-error-toast';
import CharacterConfigurationCard from '../../components/account/characters/CharacterConfigurationCard.vue';
import TeamCard from '../../components/account/characters/TeamCard.vue';
import ReverseBuffPicker from '../../components/analysis/ReverseBuffPicker.vue';
import CalculatorDamageCard from '../../components/calculator/CalculatorDamageCard.vue';
import CalculatorDamagePicker from '../../components/calculator/CalculatorDamagePicker.vue';
import CalculatorEnemySettings from '../../components/calculator/CalculatorEnemySettings.vue';
import CalculatorFactorCards from '../../components/calculator/CalculatorFactorCards.vue';
import CalculatorHitConditions from '../../components/calculator/CalculatorHitConditions.vue';
import CalculatorReactionIcon from '../../components/calculator/CalculatorReactionIcon.vue';
import CharacterCatalogBrowser from '../../components/library/CharacterCatalogBrowser.vue';
import LibraryCornerOrnaments from '../../components/library/LibraryCornerOrnaments.vue';
import ChoiceGroup from '../../components/ui/ChoiceGroup.vue';
import DisclosureHeading from '../../components/ui/DisclosureHeading.vue';
import GameIcon from '../../components/ui/GameIcon.vue';
import SingleSelectPicker from '../../components/ui/SingleSelectPicker.vue';
import SlotPlaceholder from '../../components/ui/SlotPlaceholder.vue';
import WorkbenchDialog from '../../components/ui/WorkbenchDialog.vue';

const TeamLibrary = defineAsyncComponent(() => import('../teams/TeamLibrary.vue'));
const CharacterSelectionDialog = defineAsyncComponent(() => import('../../components/account/characters/CharacterSelectionDialog.vue'));
const CharacterDetailDialog = defineAsyncComponent(() => import('../characters/CharacterDetailDialog.vue'));

const props = defineProps<{ accountId?: string }>();
const emit = defineEmits<{ 'open-in-calculator': [document: DamageCalculatorDocument] }>();

const state = useDamageReverse(props.accountId);
const basicsExpanded = ref(true);
const constraintsExpanded = ref(false);
const resultsExpanded = ref(true);
const alternativesExpanded = ref(false);
const openMatchIds = ref(new Set<string>());

useErrorToast(state.error, { onDismiss: () => { state.error.value = ''; } });
useErrorToast(state.workerError, { onDismiss: () => { state.workerError.value = ''; } });

const critOptions: { value: ReverseCritFilter; label: string }[] = [
  { value: 'any', label: '不限' },
  { value: 'critical', label: '暴击' },
  { value: 'noncritical', label: '未暴击' },
];

const hasCharacter = computed(() => Boolean(state.character.value?.build));
const bestMatch = computed(() => state.result.value?.matches[0]);
const alternativeMatches = computed(() => state.result.value?.matches.slice(1, 6) ?? []);
const hasLockedHitCard = computed(() => Boolean(state.lockedHitChoice.value || state.lockedStandalone.value));
const hasLockedSubConditions = computed(() => Boolean(
  state.lockedHit.value && (
    state.lockedStandalone.value?.family === 'swirl'
    || state.lockedStandalone.value?.family === 'stellar-swirl'
    || state.selectableRadianceSpec.value
    || state.hitInputs.value.length > 0
    || state.extraEventFields.value.length > 0
  ),
));

const groupOptions = computed<{ value: ReverseDamageGroupFilter; label: string }[]>(() => [
  { value: 'normal', label: damageGroupNames.normal },
  { value: 'charged', label: damageGroupNames.charged },
  { value: 'plunge', label: damageGroupNames.plunge },
  { value: 'skill', label: damageGroupNames.skill },
  { value: 'burst', label: damageGroupNames.burst },
  { value: 'other', label: damageGroupNames.other },
  { value: 'weapon', label: damageGroupNames.weapon },
  { value: 'set', label: damageGroupNames.set },
  ...(state.includeStandaloneReactions.value
    ? [
      { value: 'reaction' as const, label: '剧变反应' },
      { value: 'lunar-reaction' as const, label: '月曜反应' },
      { value: 'stellar-reaction' as const, label: '星烁反应' },
    ]
    : []),
]);
const reactionOptions = computed(() => state.availableReactions.value.map(r => ({ value: r, label: reactionNames[r] })));
const elementOptions = computed(() => state.availableElements.value.map(el => ({ value: el, label: realElementLabel(el) })));
const partyInfusionOptions = computed(() => [
  { id: 'any', name: '不限' },
  { id: 'none', name: '无附魔' },
  ...state.availableInfusionOptions.value.party.map(([el, srcs]) => ({ id: el, name: `${realElementLabel(el)}（${srcs.join('、')}）`, icon: el })),
]);
const personalInfusionOptions = computed(() => (state.availableInfusionOptions.value.personal
  ? [
    { id: 'any', name: '不限' },
    { id: 'false', name: '未开启' },
    { id: 'true', name: `${realElementLabel(state.availableInfusionOptions.value.personal.element)}附魔`, icon: state.availableInfusionOptions.value.personal.element },
  ]
  : []));
const absorbedOptions = computed(() => {
  const spec = state.availableInfusionOptions.value.absorbed;
  if (!spec) return [];
  return [
    { id: 'any', name: '不限' },
    ...(spec.allowNone ? [{ id: 'none', name: '无转化' }] : []),
    ...spec.options.map(el => ({ id: el, name: realElementLabel(el), icon: el })),
  ];
});

const swirlPreviewElement = computed(() =>
  state.lockedStandalone.value?.family === 'swirl'
    ? state.lockedStandalone.value.element
    : defaultTransformativeElement(state.project.value?.candidate.actors ?? [], 'swirl'),
);
const estimateText = computed(() => {
  const c = state.searchEstimate.value.estimatedCombinations;
  return !hasCharacter.value ? '' : c >= 1_000_000 ? '预计组合 >100万' : `预计组合 ${c.toLocaleString('zh-CN')}`;
});
const estimateTone = computed(() => {
  const c = state.searchEstimate.value.estimatedCombinations;
  return c <= 500 ? 'anemo' : c <= 10_000 ? 'hydro' : 'geo';
});
const progressPercent = computed(() => {
  const ratio = state.progress.value?.ratio ?? 0;
  return Number.isFinite(ratio) ? Math.max(0, Math.min(100, Math.round(ratio * 100))) : 0;
});
const progressPhaseLabel = computed(() => {
  const p = state.progress.value?.phase;
  if (p === 'preparing') return '准备候选分段';
  if (p === 'scanning-hits') return '初筛分段区间';
  if (p === 'searching-buffs') return '估算增益组合';
  if (p === 'refining-matches') return '精搜最优匹配';
  return '整理结果';
});
const progressStageMetric = computed(() => {
  const prog = state.progress.value;
  if (!prog || prog.phase === 'preparing') return { label: '候选分段', value: '准备中' };
  if (prog.phase === 'scanning-hits') return { label: '初筛分段', value: `${prog.stageDone} / ${prog.stageTotal}` };
  if (prog.phase === 'searching-buffs') return { label: '增益初排', value: `${prog.stageDone} / ${prog.stageTotal}` };
  if (prog.phase === 'refining-matches') return { label: '精搜分段', value: `${prog.stageDone} / ${prog.stageTotal}` };
  return { label: '已完成分段', value: `${prog.hitsTotal} / ${prog.hitsTotal}` };
});

function toggleMatch(id: string) {
  const next = new Set(openMatchIds.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  openMatchIds.value = next;
}

function formatDelta(delta: number): string {
  const r = Number(delta.toFixed(1));
  return Math.abs(r) < 0.05 ? '0' : `${r > 0 ? '+' : ''}${r}`;
}

function formatAbsDelta(absDelta?: number): string {
  if (absDelta === undefined || !Number.isFinite(absDelta)) return '--';
  const r = Number(absDelta.toFixed(1));
  return r < 0.05 ? '0' : `${r}`;
}

function runSearch() {
  resultsExpanded.value = true;
  alternativesExpanded.value = false;
  openMatchIds.value = new Set();
  void state.startReverse();
}

function matchVisual(match: ReverseDamageMatch) {
  return resolveDamagePresentation({
    element: match.element,
    reaction: match.reaction,
    real: match.real,
    standalone: match.standalone,
  });
}

function matchTags(match: ReverseDamageMatch): { text: string; tone: string }[] {
  const tags: { text: string; tone: string }[] = [
    { text: match.sourceLabel, tone: 'neutral' },
    { text: realElementLabel(match.element), tone: match.element === 'physical' ? 'geo' : match.element },
    { text: match.crit === 'critical' ? '暴击' : '未暴击', tone: match.crit === 'critical' ? 'pyro' : 'neutral' },
  ];
  if (match.reactionLabel) tags.push({ text: match.reactionLabel, tone: 'anemo' });
  if (match.infusionLabel) tags.push({ text: match.infusionLabel, tone: 'hydro' });
  if (match.hitInputSummary) tags.push({ text: match.hitInputSummary, tone: 'neutral' });
  return tags;
}
</script>

<template>
  <section class="damage-reverse panel library-page" aria-label="伤害反推">
    <LibraryCornerOrnaments />

    <header class="library-page-toolbar reverse-toolbar">
      <div class="reverse-toolbar-left">
        <button v-if="state.liveCalculatorSnapshot.value" type="button" class="ui-action soft" data-accent="hydro" :disabled="state.running.value" @click="state.loadFromCalculator">从计算器载入</button>
      </div>
      <div class="library-page-actions">
        <button v-if="state.result.value && !state.running.value" type="button" class="ui-action soft" data-accent="hydro" @click="state.clearResult">清空结果</button>
        <button type="button" class="ui-action soft" :disabled="state.running.value" @click="state.resetAll">重置</button>
      </div>
    </header>

    <!-- 基础信息 -->
    <section class="library-section reverse-section" aria-labelledby="reverse-basics-title">
      <header class="section-heading">
        <DisclosureHeading title="基础信息" title-id="reverse-basics-title" controls="reverse-basics-body" :expanded="basicsExpanded" @toggle="basicsExpanded = !basicsExpanded" />
      </header>
      <div id="reverse-basics-body" v-show="basicsExpanded" class="section-body">
        <div class="slot-pair" aria-label="队伍、角色、伤害与增益选择">
          <TeamCard
            v-if="state.sources.selectedTeam.value && state.sources.teamProject.value"
            class="reverse-team equipment-slot-card"
            data-density="compact"
            action="replace"
            :name="state.sources.selectedTeam.value.name"
            :members="state.sources.teamProject.value.candidate.actors"
            :title="state.sources.selectedTeam.value.name"
            :style="{ '--member-count': state.sources.teamProject.value.candidate.actors.length || 1 }"
            aria-label="选择队伍"
            aria-haspopup="dialog"
            :disabled="state.running.value"
            @click="state.picker.value = 'team'"
          />
          <button v-else type="button" class="selection-tile primary-slot equipment-slot-card" data-density="compact" data-empty="true" data-card-action="select" aria-haspopup="dialog" :disabled="state.running.value" @click="state.picker.value = 'team'">
            <SlotPlaceholder label="选择队伍" />
          </button>

          <CharacterConfigurationCard
            v-if="state.character.value?.build"
            class="slot-configuration equipment-slot-card"
            data-density="compact"
            compact
            truncate-name
            :character-name="state.character.value.name"
            :configuration-name="state.configurationName.value"
            :build="state.character.value.build"
            :entries="state.entries.value"
            :basis="state.basis.value"
            :effective-stats="state.sources.effectiveStats(state.character.value.name)"
            :open-label="`查看${state.character.value.name}详情`"
            :replace-label="state.running.value ? undefined : `更换${state.character.value.name}`"
            @open="state.sources.openCharacterDetails"
            @replace="state.sources.openCharacters"
          />
          <button v-else type="button" class="selection-tile primary-slot equipment-slot-card" data-density="compact" data-empty="true" data-card-action="select" aria-haspopup="dialog" :disabled="state.running.value" @click="state.sources.openCharacters">
            <SlotPlaceholder label="选择角色" />
          </button>

          <button type="button" class="selection-tile damage-slot" data-density="compact" :data-empty="!hasLockedHitCard" :data-card-action="hasLockedHitCard ? undefined : 'select'" :class="{ 'equipment-slot-card': !hasLockedHitCard }" aria-label="选择伤害" aria-haspopup="dialog" :disabled="!hasCharacter || state.running.value" @click="state.picker.value = 'damage'">
            <CalculatorDamageCard v-if="hasLockedHitCard" class="equipment-slot-card" data-density="compact" :hit="state.lockedHitChoice.value" :family="state.lockedStandalone.value?.family" :element="state.lockedStandalone.value?.element" :coefficient="state.lockedStandalone.value?.coefficient" :rules="state.project.value?.reactionRules" single-contributor />
            <SlotPlaceholder v-else label="选择伤害（不限）" />
          </button>

          <button type="button" class="selection-tile buff-summary-slot equipment-slot-card" data-density="compact" data-card-action="select" aria-label="配置增益约束" aria-haspopup="dialog" :disabled="!hasCharacter || state.running.value" @click="state.picker.value = 'buff'">
            <div v-if="hasCharacter" class="buff-constraint-summary">
              <div class="buff-summary-counts">
                <span class="count-pill" data-tone="anemo">生效 {{ state.buffSummary.value.lockedOn }}</span>
                <span class="count-pill" data-tone="hydro">未知 {{ state.buffSummary.value.unknown }}</span>
                <span class="count-pill" data-tone="pyro">排除 {{ state.buffSummary.value.lockedOff }}</span>
              </div>
              <div v-if="state.buffSummary.value.lockedOnIcons.length" class="buff-icon-strip">
                <span v-for="item in state.buffSummary.value.lockedOnIcons.slice(0, 10)" :key="item.id" class="buff-mini-icon" :title="item.label">
                  <GameIcon :kind="item.icon.kind" :id="item.icon.id" :monochrome="item.icon.kind === 'constellations' || item.icon.kind === 'buffs'" :size="24">
                    <template #fallback><GameIcon kind="stats" id="elementalMastery" :size="20" /></template>
                  </GameIcon>
                </span>
                <span v-if="state.buffSummary.value.lockedOnIcons.length > 10" class="buff-more-count">+{{ state.buffSummary.value.lockedOnIcons.length - 10 }}</span>
              </div>
              <span v-else class="buff-summary-empty">点击设置增益生效或排除</span>
            </div>
            <SlotPlaceholder v-else label="增益约束" />
          </button>
        </div>

        <CalculatorHitConditions
          v-if="hasLockedSubConditions"
          :visible="true"
          :disabled="state.running.value"
          :damage="state.lockedHitDamage.value"
          :infusion-choices="[]"
          :radiance-spec="state.selectableRadianceSpec.value"
          :standalone="state.lockedStandalone.value"
          :stellar-stage="state.lockedStellarStage.value"
          :has-selected-choice="false"
          :reaction-choices="[]"
          :hit-inputs="state.hitInputs.value"
          :extra-event-fields="state.extraEventFields.value"
          :has-coordinated-dealer="false"
          coordinated-dealer-id=""
          :constellation="state.actor.value?.build?.constellation ?? 0"
          :query-facts="state.queryCharacter.value?.metadata.facts"
          party-infusion="none"
          :personal-infusion="false"
          absorbed-element="none"
          v-model:radiance-mode="state.lockedRadianceMode.value"
          reaction-type="none"
          @set-reaction-element="state.setLockedReactionElement"
          @set-stellar-stage="state.setLockedStellarStage"
          @set-input="state.setLockedInput"
          @set-extra-event-field="state.setLockedExtraEventField"
        />

        <div class="target-grid" role="group" aria-label="目标伤害设置">
          <label class="target-field">
            <span class="field-label">实测伤害值</span>
            <input v-model="state.targetDamageInput.value" type="text" inputmode="decimal" autocomplete="off" class="ui-control target-damage-input" placeholder="输入游戏内伤害数字" aria-label="实测伤害值" :disabled="state.running.value" @keydown.enter.prevent="state.canStart.value && runSearch()">
          </label>
          <div class="target-field">
            <span class="field-label">暴击状态</span>
            <ChoiceGroup joined tone="electro" label="暴击状态" :disabled="state.running.value" :model-value="state.critFilter.value" :options="critOptions" @update:model-value="state.critFilter.value = $event as ReverseCritFilter" />
          </div>
          <div class="target-action">
            <button v-if="state.running.value" type="button" class="ui-action start-reverse-btn" data-accent="pyro" @click="state.cancelReverse">停止计算</button>
            <button v-else type="button" class="ui-action start-reverse-btn" data-accent="anemo" :disabled="!state.canStart.value" @click="runSearch">开始反推</button>
          </div>
        </div>
      </div>
    </section>

    <!-- 反推结果 -->
    <section v-if="state.running.value || state.result.value" class="library-section reverse-section" aria-labelledby="reverse-results-title">
      <header class="section-heading">
        <DisclosureHeading title="反推结果" title-id="reverse-results-title" controls="reverse-results-body" :expanded="resultsExpanded" @toggle="resultsExpanded = !resultsExpanded" />
        <div v-if="state.result.value && !state.running.value" class="result-summary-bar">
          <span>候选分段 {{ state.result.value.stats.candidateHits }}</span>
          <span>求值 {{ state.result.value.stats.evaluated.toLocaleString('zh-CN') }} 次</span>
          <span>耗时 {{ state.result.value.stats.elapsedMs }} ms</span>
        </div>
      </header>

      <div id="reverse-results-body" v-show="resultsExpanded" class="section-body">
        <section v-if="state.running.value" class="reverse-progress" aria-label="伤害反推进度">
          <div class="progress-head">
            <div class="progress-status" role="status">
              <span class="progress-phase">{{ progressPhaseLabel }}</span>
              <span v-if="state.progress.value?.currentLabel" class="progress-detail">{{ state.progress.value.currentLabel }}</span>
            </div>
            <strong class="progress-percent">{{ progressPercent }}%</strong>
          </div>
          <div class="progress-track" role="progressbar" :aria-valuenow="progressPercent" aria-valuemin="0" aria-valuemax="100"><i :style="{ width: `${progressPercent}%` }" /></div>
          <dl class="progress-metrics">
            <div class="progress-metric"><dt>{{ progressStageMetric.label }}</dt><dd>{{ progressStageMetric.value }}</dd></div>
            <div class="progress-metric"><dt>已求值 / 剪枝</dt><dd>{{ (state.progress.value?.evaluated ?? 0).toLocaleString('zh-CN') }} / {{ (state.progress.value?.pruned ?? 0).toLocaleString('zh-CN') }}</dd></div>
            <div class="progress-metric"><dt>当前最小差值</dt><dd class="is-accent">{{ formatAbsDelta(state.progress.value?.bestAbsDelta) }}</dd></div>
          </dl>
        </section>

        <template v-else-if="state.result.value">
          <p v-if="state.result.value.message" class="result-warning" role="status">{{ state.result.value.message }}</p>
          <div v-if="!bestMatch" class="empty-matches">当前条件下没有可计算的伤害分段，请检查角色或筛选条件。</div>
          <template v-else>
            <div class="result-group">
              <span class="field-label">最佳匹配</span>
              <article class="match-card is-best">
                <div class="match-header">
                  <button type="button" class="match-main-trigger" :aria-expanded="openMatchIds.has(bestMatch.id)" @click="toggleMatch(bestMatch.id)">
                    <span class="match-rank is-best">最佳</span>
                    <span class="match-icon" aria-hidden="true">
                      <GameIcon v-if="bestMatch.hitKind === 'hit' && bestMatch.hitChoice" :kind="bestMatch.hitChoice.iconKind ?? 'skills'" :id="bestMatch.hitChoice.icon" :size="36">
                        <template #fallback><GameIcon kind="stats" id="attack" :size="28" /></template>
                      </GameIcon>
                      <CalculatorReactionIcon v-else-if="bestMatch.standalone" :family="bestMatch.standalone.family" :element="bestMatch.standalone.element" />
                    </span>
                    <div class="match-info">
                      <div class="match-title-row">
                        <span v-if="bestMatch.code" class="hit-code">{{ bestMatch.code }}</span>
                        <strong class="hit-name">{{ bestMatch.label }}</strong>
                      </div>
                      <div class="match-tags">
                        <span v-for="tag in matchTags(bestMatch)" :key="tag.text" class="match-tag" :data-tone="tag.tone">{{ tag.text }}</span>
                      </div>
                    </div>
                    <div class="match-damage">
                      <strong
                        class="predicted-value damage-number-styled"
                        v-bind="damageVisualAttrs(matchVisual(bestMatch))"
                        :title="`理论精确值：${damageNumber(bestMatch.predictedDamage)}`"
                      >{{ formatCritical(bestMatch.predictedDamage) }}</strong>
                      <span class="delta-value" :class="{ exact: bestMatch.absDelta <= 0.5 }">差值 {{ formatDelta(bestMatch.delta) }}</span>
                    </div>
                  </button>
                  <button type="button" class="ui-action" data-size="md" data-accent="anemo" @click="emit('open-in-calculator', bestMatch.document)">导入计算器</button>
                </div>
                <div class="match-buffs">
                  <span class="buffs-caption">生效增益</span>
                  <div v-if="bestMatch.activeBuffs.length" class="buff-chip-list">
                    <span v-for="buff in bestMatch.activeBuffs" :key="buff.cardKey" class="buff-chip" :data-locked="buff.lockedOn || undefined" :data-inherent="buff.inherent || undefined" :title="`${buff.source} ${buff.title} ${buff.valueText}`">
                      <GameIcon :kind="buff.icon.kind" :id="buff.icon.id" :monochrome="buff.icon.kind === 'constellations' || buff.icon.kind === 'buffs'" :size="18">
                        <template #fallback><GameIcon kind="stats" id="elementalMastery" :size="16" /></template>
                      </GameIcon>
                      <span class="buff-chip-name">{{ buff.title }}</span>
                      <span v-if="buff.tierLabel || buff.stackSummary" class="buff-chip-meta">{{ buff.tierLabel ?? buff.stackSummary }}</span>
                    </span>
                  </div>
                  <span v-else class="buff-summary-empty">无额外增益</span>
                </div>
                <div v-if="openMatchIds.has(bestMatch.id)" class="match-factors">
                  <CalculatorFactorCards :real="bestMatch.real" :guaranteed-crit="bestMatch.crit === 'critical'" :damage="bestMatch.damage" :buffs="bestMatch.buffs" :build="state.actor.value?.build" :actors="state.project.value?.candidate.actors" />
                </div>
              </article>
            </div>

            <div v-if="alternativeMatches.length" class="result-group">
              <button
                type="button"
                class="alternatives-toggle"
                :aria-expanded="alternativesExpanded"
                aria-controls="reverse-alternatives-list"
                @click="alternativesExpanded = !alternativesExpanded"
              >
                <span class="field-label">备选 Top {{ alternativeMatches.length }}</span>
                <span class="alternatives-toggle-hint">
                  {{ alternativesExpanded ? '收起' : '展开' }}
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
                </span>
              </button>
              <ol v-show="alternativesExpanded" id="reverse-alternatives-list" class="match-list">
                <li v-for="(match, index) in alternativeMatches" :key="match.id" class="match-card">
                  <div class="match-header">
                    <button type="button" class="match-main-trigger" :aria-expanded="openMatchIds.has(match.id)" @click="toggleMatch(match.id)">
                      <span class="match-rank">{{ index + 1 }}</span>
                      <span class="match-icon" aria-hidden="true">
                        <GameIcon v-if="match.hitKind === 'hit' && match.hitChoice" :kind="match.hitChoice.iconKind ?? 'skills'" :id="match.hitChoice.icon" :size="36">
                          <template #fallback><GameIcon kind="stats" id="attack" :size="28" /></template>
                        </GameIcon>
                        <CalculatorReactionIcon v-else-if="match.standalone" :family="match.standalone.family" :element="match.standalone.element" />
                      </span>
                      <div class="match-info">
                        <div class="match-title-row">
                          <span v-if="match.code" class="hit-code">{{ match.code }}</span>
                          <strong class="hit-name">{{ match.label }}</strong>
                        </div>
                        <div class="match-tags">
                          <span v-for="tag in matchTags(match)" :key="tag.text" class="match-tag" :data-tone="tag.tone">{{ tag.text }}</span>
                        </div>
                      </div>
                      <div class="match-damage">
                        <strong
                          class="predicted-value damage-number-styled"
                          v-bind="damageVisualAttrs(matchVisual(match))"
                          :title="`理论精确值：${damageNumber(match.predictedDamage)}`"
                        >{{ formatCritical(match.predictedDamage) }}</strong>
                        <span class="delta-value" :class="{ exact: match.absDelta <= 0.5 }">差值 {{ formatDelta(match.delta) }}</span>
                      </div>
                    </button>
                    <button type="button" class="ui-action soft" data-size="md" data-accent="anemo" @click="emit('open-in-calculator', match.document)">导入计算器</button>
                  </div>
                  <div class="match-buffs">
                    <span class="buffs-caption">生效增益</span>
                    <div v-if="match.activeBuffs.length" class="buff-chip-list">
                      <span v-for="buff in match.activeBuffs" :key="buff.cardKey" class="buff-chip" :data-locked="buff.lockedOn || undefined" :data-inherent="buff.inherent || undefined" :title="`${buff.source} ${buff.title} ${buff.valueText}`">
                        <GameIcon :kind="buff.icon.kind" :id="buff.icon.id" :monochrome="buff.icon.kind === 'constellations' || buff.icon.kind === 'buffs'" :size="18">
                          <template #fallback><GameIcon kind="stats" id="elementalMastery" :size="16" /></template>
                        </GameIcon>
                        <span class="buff-chip-name">{{ buff.title }}</span>
                        <span v-if="buff.tierLabel || buff.stackSummary" class="buff-chip-meta">{{ buff.tierLabel ?? buff.stackSummary }}</span>
                      </span>
                    </div>
                    <span v-else class="buff-summary-empty">无额外增益</span>
                  </div>
                  <div v-if="openMatchIds.has(match.id)" class="match-factors">
                    <CalculatorFactorCards :real="match.real" :guaranteed-crit="match.crit === 'critical'" :damage="match.damage" :buffs="match.buffs" :build="state.actor.value?.build" :actors="state.project.value?.candidate.actors" />
                  </div>
                </li>
              </ol>
            </div>
          </template>
        </template>
      </div>
    </section>

    <!-- 缩小范围 -->
    <section v-if="hasCharacter" class="library-section reverse-section" aria-labelledby="reverse-constraints-title">
      <header class="section-heading">
        <DisclosureHeading title="缩小范围" title-id="reverse-constraints-title" controls="reverse-constraints-body" :expanded="constraintsExpanded" @toggle="constraintsExpanded = !constraintsExpanded" />
        <div class="estimate-badges">
          <span class="meta-badge" data-tone="neutral">分段 {{ state.searchEstimate.value.candidateHits }}</span>
          <span class="meta-badge" data-tone="neutral">未知增益 {{ state.searchEstimate.value.unknownBuffCount }}</span>
          <span class="meta-badge" :data-tone="estimateTone">{{ estimateText }}</span>
        </div>
      </header>
      <div id="reverse-constraints-body" v-show="constraintsExpanded" class="section-body">
        <div class="constraint-rows">
          <div v-if="!state.lockedHit.value" class="constraint-row">
            <div class="row-head">
              <span class="field-label">伤害分组</span>
              <label class="inline-toggle"><input v-model="state.includeStandaloneReactions.value" type="checkbox" :disabled="state.running.value"><span>包含独立反应</span></label>
            </div>
            <ChoiceGroup small tone="hydro" label="限定伤害分组" :model-value="[...state.damageGroups.value]" :options="groupOptions" @update:model-value="state.damageGroups.value = $event as ReverseDamageGroupFilter[]" />
          </div>

          <div v-if="state.availableReactions.value.length > 1 && state.lockedHit.value?.kind !== 'reaction'" class="constraint-row">
            <span class="field-label">元素反应</span>
            <ChoiceGroup small tone="anemo" label="限定元素反应" :model-value="[...state.reactions.value]" :options="reactionOptions" @update:model-value="state.reactions.value = $event as ReverseOrdinaryReaction[]" />
          </div>

          <div v-if="state.availableElements.value.length > 1 && !state.lockedHit.value" class="constraint-row">
            <span class="field-label">伤害元素</span>
            <ChoiceGroup small tone="electro" label="限定伤害元素" :model-value="[...state.elements.value]" :options="elementOptions" @update:model-value="state.elements.value = $event as Element[]" />
          </div>

          <div v-if="state.availableInfusionOptions.value.party.length || state.availableInfusionOptions.value.personal || state.availableInfusionOptions.value.absorbed" class="infusion-grid">
            <div v-if="state.availableInfusionOptions.value.party.length" class="target-field">
              <span class="field-label">队伍附魔</span>
              <SingleSelectPicker label="队伍附魔" :model-value="state.partyInfusion.value" :options="partyInfusionOptions" :disabled="state.running.value" @update:model-value="state.partyInfusion.value = $event as 'any' | 'none' | PartyInfusionElement">
                <template #selected-icon="{ option }"><GameIcon v-if="option?.icon" kind="elements" :id="option.icon" :name="option.name" :size="20" /></template>
                <template #option-icon="{ option }"><GameIcon v-if="option.icon" kind="elements" :id="option.icon" :name="option.name" :size="20" /></template>
              </SingleSelectPicker>
            </div>
            <div v-if="state.availableInfusionOptions.value.personal" class="target-field">
              <span class="field-label">自身附魔</span>
              <SingleSelectPicker label="自身附魔" :model-value="state.personalInfusion.value" :options="personalInfusionOptions" :disabled="state.running.value" @update:model-value="state.personalInfusion.value = $event as 'any' | 'true' | 'false'">
                <template #selected-icon="{ option }"><GameIcon v-if="option?.icon" kind="elements" :id="option.icon" :name="option.name" :size="20" /></template>
                <template #option-icon="{ option }"><GameIcon v-if="option.icon" kind="elements" :id="option.icon" :name="option.name" :size="20" /></template>
              </SingleSelectPicker>
            </div>
            <div v-if="state.availableInfusionOptions.value.absorbed" class="target-field">
              <span class="field-label">转化元素</span>
              <SingleSelectPicker label="转化元素" :model-value="state.absorbedElement.value" :options="absorbedOptions" :disabled="state.running.value" @update:model-value="state.absorbedElement.value = $event as 'any' | 'none' | Element">
                <template #selected-icon="{ option }"><GameIcon v-if="option?.icon" kind="elements" :id="option.icon" :name="option.name" :size="20" /></template>
                <template #option-icon="{ option }"><GameIcon v-if="option.icon" kind="elements" :id="option.icon" :name="option.name" :size="20" /></template>
              </SingleSelectPicker>
            </div>
          </div>

          <label class="inline-toggle">
            <input v-model="state.enableBinarySearchStacks.value" type="checkbox" :disabled="state.running.value">
            <span>大范围层数增益二分反解精确层数</span>
          </label>
        </div>
      </div>
    </section>

    <CalculatorEnemySettings :enemy="state.enemy.value" :element="state.activeHighlightElement.value" :disabled="!state.project.value || state.running.value" @change="state.onEnemyChange" />

    <!-- 共用弹窗 -->
    <WorkbenchDialog v-if="state.picker.value === 'team'" title="选择队伍" center-title @close="state.picker.value = undefined">
      <template v-if="state.sources.selectedTeam.value" #header-leading><button type="button" class="ui-action soft" data-size="md" @click="state.sources.chooseTeam()">清除队伍</button></template>
      <TeamLibrary pick :selected-id="state.sources.selectedTeam.value?.id" @select="state.sources.chooseTeam" @inspect="(characterId, presetId) => { state.picker.value = undefined; state.sources.editor.value = { characterId, presetId, complete: true }; }" />
    </WorkbenchDialog>

    <CharacterSelectionDialog v-if="state.picker.value === 'character'" :members="state.sources.teamProject.value?.candidate.actors" :showcase-only="!state.sources.teamProject.value && state.sources.characterSource.value === 'showcase'" :selected-id="state.sources.teamProject.value ? state.actorId.value : state.sources.source.value.startsWith(state.sources.characterSource.value + ':') ? state.sources.source.value.slice(state.sources.characterSource.value.length + 1) : undefined" @close="state.picker.value = undefined" @select="state.sources.chooseCharacter">
      <template v-if="!state.sources.teamProject.value && state.account.account.characters.length > 0" #header-leading>
        <ChoiceGroup joined small label="角色资料来源" :tone="state.sources.characterSource.value === 'showcase' ? 'electro' : 'hydro'" :model-value="state.sources.characterSource.value" :options="state.sources.sourceChoices.value" @update:model-value="state.sources.characterSource.value = $event as 'local' | 'showcase' | 'catalog'" />
      </template>
      <template v-if="!state.sources.teamProject.value && state.sources.characterSource.value === 'catalog'" #browser>
        <CharacterCatalogBrowser :selected-id="state.queryCharacter.value?.id" @select="state.sources.chooseCatalogCharacter" />
        <CharacterDetailDialog v-if="state.sources.catalogSession.value" :key="state.sources.catalogSession.value.characterId" :character-id="state.sources.catalogSession.value.characterId" :catalog-character="state.sources.catalogSession.value.character" :detached="{ account: state.sources.catalogSession.value.snapshot, effectiveStats: state.sources.effectiveStats(state.sources.catalogSession.value.character.name), linked: state.sources.catalogSession.value.linked, apply: state.sources.saveCatalogSnapshotDraft }" @back="state.sources.catalogSession.value = undefined" @configuration-saved="(characterId, presetId) => state.sources.useSavedCatalogConfiguration(characterId, presetId)" @close="state.sources.catalogSession.value = undefined" />
      </template>
    </CharacterSelectionDialog>

    <CalculatorDamagePicker v-if="state.picker.value === 'damage'" :choices="state.hitChoices.value" :group-settings="state.queryCharacter.value?.metadata.calculator?.groups" :selected="state.lockedHitChoice.value" :swirl-element="swirlPreviewElement" :selected-reaction="state.lockedStandalone.value?.family" :reaction-rules="state.project.value?.reactionRules" @close="state.picker.value = undefined" @select="state.selectLockedHit" @reaction="state.selectLockedReaction">
      <template v-if="hasLockedHitCard" #header-leading><button type="button" class="ui-action soft" data-size="md" @click="state.clearLockedHit(); state.picker.value = undefined">不限分段</button></template>
    </CalculatorDamagePicker>
    <ReverseBuffPicker v-if="state.picker.value === 'buff' && state.actorId.value" :groups="state.buffCardsBundle.value.groups" :actor-id="state.actorId.value" :constraints="state.buffConstraints.value" @close="state.picker.value = undefined" @apply="state.applyBuffConstraints" />
    <CharacterDetailDialog v-if="state.sources.editor.value" :character-id="state.sources.editor.value.characterId" :preset-id="state.sources.editor.value.presetId" :complete="state.sources.editor.value.complete" :detached="state.sources.editor.value.snapshot && { account: state.sources.editor.value.snapshot, effectiveStats: state.sources.effectiveStats(state.character.value?.name ?? ''), linked: state.sources.editor.value.linked, apply: state.sources.saveSnapshotDraft }" @configuration-saved="(characterId, presetId) => state.sources.useSavedConfiguration(characterId, presetId)" @close="state.sources.editor.value = undefined" />
  </section>
</template>

<style scoped>
.damage-reverse { display: grid; grid-template-columns: minmax(0, 1fr); min-width: 0; gap: 12px; container: reverse / inline-size; }
.reverse-toolbar, .section-heading { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; }
.reverse-toolbar-left, .estimate-badges, .buff-summary-counts, .buff-icon-strip, .match-tags, .buff-chip-list { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; min-width: 0; }
.section-heading > :deep(.disclosure-heading):only-child { flex: 1; }
.reverse-section, .section-body, .constraint-rows, .constraint-row, .target-field, .result-group { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; min-width: 0; }
.constraint-row, .target-field, .result-group { gap: 6px; }
.slot-pair { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); grid-auto-rows: 140px; gap: 8px; }
.slot-pair > * { box-sizing: border-box; min-height: 0; }
.selection-tile { box-sizing: border-box; display: flex; align-items: center; min-width: 0; width: 100%; height: 100%; }
button.reverse-team { container-type: inline-size; grid-template-columns: minmax(0, 1fr) auto; align-content: center; gap: 4px; --portrait-limit: var(--team-portrait-size); }
.reverse-team :deep(strong) { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.reverse-team :deep(.team-row-members) { grid-row: 2; grid-column: 1 / -1; flex-wrap: nowrap; gap: 4px; --team-portrait-size: min(var(--portrait-limit), calc((100cqi + 4px) / var(--member-count) - 4px)); }
.reverse-team :deep(.team-row-trailing) { grid-row: 1; grid-column: 2; }
.target-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) auto; align-items: end; gap: 12px; padding-top: 12px; border-top: 1px solid var(--line); }
.target-action { display: flex; align-items: flex-end; }
.start-reverse-btn { min-width: 124px; height: var(--control-height-lg); min-height: var(--control-height-lg); padding: 0 20px; }
.field-label, .buffs-caption { font-size: var(--font-body); font-weight: 700; color: var(--muted); }
.target-damage-input { height: var(--control-height-lg); min-height: var(--control-height-lg); padding: 0 12px; font-size: 18px; font-weight: 700; font-variant-numeric: tabular-nums; }
.meta-badge, .count-pill { display: inline-flex; align-items: center; min-height: var(--control-height-sm); padding: 0 8px; border-radius: var(--control-radius); font-size: var(--font-body); font-weight: 700; font-variant-numeric: tabular-nums; white-space: nowrap; }
.meta-badge[data-tone='neutral'] { background: var(--surface); border: 1px solid var(--line); color: var(--muted); }
.meta-badge[data-tone='anemo'], .count-pill[data-tone='anemo'], .match-tag[data-tone='anemo'] { background: var(--element-anemo-light); color: var(--element-anemo-deep); }
.meta-badge[data-tone='hydro'], .count-pill[data-tone='hydro'], .match-tag[data-tone='hydro'] { background: var(--element-hydro-light); color: var(--element-hydro-deep); }
.meta-badge[data-tone='geo'], .match-tag[data-tone='geo'] { background: var(--element-geo-light); color: var(--element-geo-deep); }
.count-pill[data-tone='pyro'], .match-tag[data-tone='pyro'] { background: var(--element-pyro-light); color: var(--element-pyro-deep); }
.match-tag[data-tone='electro'] { background: var(--element-electro-light); color: var(--element-electro-deep); }
.match-tag[data-tone='dendro'] { background: var(--element-dendro-light); color: var(--element-dendro-deep); }
.match-tag[data-tone='cryo'] { background: var(--element-cryo-light); color: var(--element-cryo-deep); }
.damage-slot[data-empty=false] { display: grid; grid-template-rows: minmax(0, 1fr); align-items: stretch; padding: 0; border: 0 solid transparent; border-radius: 10px; background: transparent; }
.damage-slot :deep(.choice-card.equipment-slot-card) { box-sizing: border-box; min-height: 0; padding: 12px; }
.buff-summary-slot { flex-direction: column; align-items: stretch; justify-content: center; padding: 12px; text-align: left; }
.buff-constraint-summary { display: grid; gap: 10px; width: 100%; min-width: 0; }
.buff-mini-icon { display: grid; place-items: center; width: 32px; height: 32px; border-radius: var(--control-radius); border: 1px solid var(--line); background: var(--surface); }
.buff-more-count, .buff-summary-empty { font-size: var(--font-body); color: var(--muted); }
.constraint-rows { padding-top: 4px; }
.row-head { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; }
.inline-toggle { display: inline-flex; align-items: center; gap: 8px; min-height: var(--control-height-sm); font-size: var(--font-body); font-weight: 600; color: var(--ink); cursor: pointer; }
.infusion-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 220px), 1fr)); gap: 10px 12px; }
.reverse-progress { display: grid; gap: 10px; padding: 12px; border: 1px solid var(--element-hydro-primary); border-radius: var(--control-radius); background: var(--element-hydro-light); }
.progress-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; color: var(--element-hydro-deep); }
.progress-status { display: flex; align-items: baseline; flex-wrap: wrap; gap: 6px 10px; min-width: 0; }
.progress-phase { font-weight: 700; flex-shrink: 0; }
.progress-detail { font-size: var(--font-body); font-weight: 600; opacity: 0.88; overflow-wrap: anywhere; }
.alternatives-toggle { display: flex; align-items: center; justify-content: space-between; gap: 8px; width: 100%; min-height: var(--control-height-md); padding: 4px 10px; border: 1px solid var(--line); border-radius: var(--control-radius); background: var(--surface); color: var(--ink); cursor: pointer; text-align: left; }
.alternatives-toggle:hover { border-color: var(--element-hydro-primary); background: var(--surface-raised); }
.alternatives-toggle-hint { display: inline-flex; align-items: center; gap: 4px; font-size: var(--font-body); font-weight: 600; color: var(--muted); }
.alternatives-toggle-hint svg { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 1.8; transition: transform 150ms ease; }
.alternatives-toggle[aria-expanded='true'] .alternatives-toggle-hint svg { transform: rotate(180deg); }
.progress-percent { font-size: var(--font-control); font-weight: 700; font-variant-numeric: tabular-nums; }
.progress-track { height: 10px; border-radius: 5px; background: var(--surface-raised); overflow: hidden; }
.progress-track > i { display: block; height: 100%; border-radius: inherit; background: var(--element-hydro-primary); transition: width 140ms ease; }
.progress-metrics { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; margin: 0; }
.progress-metric { display: grid; gap: 2px; padding: 6px 8px; border-radius: var(--control-radius); background: var(--surface-raised); }
.progress-metric dt { color: var(--muted); font-size: var(--font-body); }
.progress-metric dd { margin: 0; font-size: var(--font-control); font-weight: 700; font-variant-numeric: tabular-nums; }
.progress-metric dd.is-accent { color: var(--element-anemo-deep); }
.result-summary-bar { display: flex; flex-wrap: wrap; gap: 8px 16px; font-weight: 600; color: var(--muted); font-variant-numeric: tabular-nums; }
.result-warning { margin: 0; padding: 10px 12px; border: 1px solid var(--element-geo-primary); border-radius: var(--control-radius); background: var(--element-geo-light); color: var(--element-geo-deep); }
.empty-matches { padding: 16px; border: 1px dashed var(--line); border-radius: var(--control-radius); color: var(--muted); text-align: center; }
.match-list { display: grid; gap: 10px; margin: 0; padding: 0; list-style: none; }
.match-card { display: grid; border: 1px solid var(--line); border-radius: 10px; background: var(--surface-raised); overflow: hidden; }
.match-card.is-best { border-color: var(--element-anemo-primary); box-shadow: 0 0 0 1px var(--element-anemo-light); }
.match-header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 12px; padding: 10px 12px; }
.match-main-trigger { flex: 1 1 320px; display: flex; align-items: center; gap: 12px; min-width: 0; padding: 4px; border: 0; border-radius: var(--control-radius); background: transparent; color: inherit; text-align: left; cursor: pointer; }
.match-main-trigger:hover { background: var(--surface-subtle); }
.match-rank { display: inline-grid; place-items: center; min-width: 26px; height: 26px; padding: 0 6px; flex-shrink: 0; border-radius: 999px; background: var(--surface); border: 1px solid var(--line); color: var(--muted); font-size: var(--font-body); font-weight: 700; font-variant-numeric: tabular-nums; }
.match-rank.is-best { border-color: var(--element-anemo-primary); background: var(--element-anemo-light); color: var(--element-anemo-deep); }
.match-icon { display: grid; place-items: center; width: 40px; height: 40px; flex-shrink: 0; border-radius: var(--control-radius); background: var(--surface); border: 1px solid var(--line); }
.match-info { flex: 1; display: grid; gap: 4px; min-width: 0; }
.match-title-row { display: flex; align-items: center; gap: 6px; min-width: 0; }
.hit-code, .match-tag { display: inline-flex; align-items: center; min-height: 22px; padding: 0 6px; border-radius: 5px; font-size: var(--font-body); font-weight: 600; }
.hit-code { background: var(--element-hydro-light); color: var(--element-hydro-deep); font-weight: 700; flex-shrink: 0; }
.match-tag { background: var(--surface); color: var(--muted); }
.hit-name { font-size: var(--font-control); font-weight: 700; overflow-wrap: anywhere; }
.match-damage { display: grid; justify-items: end; gap: 2px; flex-shrink: 0; font-variant-numeric: tabular-nums; }
.predicted-value { font-size: 20px; font-weight: 700; }
.delta-value { font-weight: 600; color: var(--muted); }
.delta-value.exact { color: var(--element-anemo-deep); }
.match-buffs { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 8px 12px; border-top: 1px solid var(--line); background: var(--surface); }
.buff-chip { display: inline-flex; align-items: center; gap: 5px; min-height: 26px; padding: 2px 8px; border: 1px solid var(--line); border-radius: var(--control-radius); background: var(--surface-raised); }
.buff-chip[data-locked='true'] { border-color: var(--element-anemo-primary); background: var(--element-anemo-light); color: var(--element-anemo-deep); }
.buff-chip[data-inherent='true'] { opacity: 0.82; }
.buff-chip-name { font-weight: 600; }
.buff-chip-meta { font-weight: 700; color: var(--element-hydro-deep); font-variant-numeric: tabular-nums; }
.match-factors { padding: 12px; border-top: 1px solid var(--line); background: var(--surface-raised); }
@container reverse (max-width: 820px) {
  .target-grid { grid-template-columns: minmax(0, 1fr); }
  .slot-pair :deep(.configuration-body > .effective-roll-summary.inline.readonly.stacked) { display: none; }
}
@media (max-width: 680px) {
  .slot-pair, .progress-metrics { grid-template-columns: minmax(0, 1fr); }
  .slot-pair { grid-auto-rows: 114px; }
}
@media (prefers-reduced-motion: reduce) { .progress-track > i { transition: none; } }
</style>
