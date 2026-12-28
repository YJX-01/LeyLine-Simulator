<script setup lang="ts">
import { computed } from 'vue';
import type { ProjectionProgress } from '@leyline/engine';
import { formatExpected } from '../../entities/combat';
import { formatCompactDamage, formatExactInteger } from '../../shared/charts/echarts-theme';
import UiBadge from '../../shared/ui/UiBadge.vue';
import UiBanner from '../../shared/ui/UiBanner.vue';
import UiButton from '../../shared/ui/UiButton.vue';
import UiCard from '../../shared/ui/UiCard.vue';
import UiPanel from '../../shared/ui/UiPanel.vue';

const props = withDefaults(defineProps<{
  title: string;
  ariaLabel?: string;
  hint?: string;
  mode?: 'panel' | 'card';
  baseDamage?: number | null;
  baseDamageLabel?: string;
  baseDamageFormat?: 'compact' | 'expected';
  running?: boolean;
  progress?: ProjectionProgress | null;
  progressPhaseLabel?: string;
  progressLabel?: string;
  progressVariant?: 'card' | 'banner';
  error?: string;
  stale?: boolean;
  staleMessage?: string;
  showClear?: boolean;
  canRun?: boolean;
  runLabel?: string;
  runTitle?: string;
  cancelTitle?: string;
  clearTitle?: string;
  hideActionButtons?: boolean;
}>(), {
  mode: 'panel',
  baseDamage: null,
  baseDamageLabel: '当前基准',
  baseDamageFormat: 'compact',
  running: false,
  progress: null,
  progressPhaseLabel: '推演计算中',
  progressLabel: '推演计算进度',
  progressVariant: 'card',
  error: '',
  stale: false,
  staleMessage: '参数已修改，当前展示为上次推演结果，重新计算即可更新。',
  showClear: false,
  canRun: false,
  runLabel: '开始推演',
  cancelTitle: '中止正在进行的推演计算',
  clearTitle: '清除当前展示的推演结果',
  hideActionButtons: false,
});

const emit = defineEmits<{
  run: [];
  cancel: [];
  clear: [];
}>();

const formattedBaseDamage = computed(() => {
  if (props.baseDamage === null) return '';
  return props.baseDamageFormat === 'expected'
    ? formatExpected(props.baseDamage)
    : formatCompactDamage(props.baseDamage);
});

const progressPercent = computed(() => {
  const ratio = props.progress?.ratio ?? 0;
  return Number.isFinite(ratio) ? Math.max(0, Math.min(100, Math.round(ratio * 100))) : 0;
});
</script>

<template>
  <UiPanel v-if="mode === 'panel'" :title="title" divided :aria-label="ariaLabel ?? title">
    <template #title-extra>
      <UiBadge
        v-if="baseDamage !== null"
        tone="neutral"
        :title="`当前精确基准值：${formatExactInteger(baseDamage)}`"
      >{{ baseDamageLabel }} {{ formattedBaseDamage }}</UiBadge>
      <slot name="title-extra" />
    </template>
    <template v-if="$slots.actions || !hideActionButtons" #actions>
      <slot v-if="$slots.actions" name="actions" />
      <template v-else>
        <UiButton
          v-if="showClear && !running"
          tone="info"
          variant="soft"
          size="md"
          :title="clearTitle"
          @click="emit('clear')"
        >清空结果</UiButton>
        <UiButton
          v-if="running"
          tone="danger"
          variant="solid"
          :title="cancelTitle"
          @click="emit('cancel')"
        >停止计算</UiButton>
        <UiButton
          v-else
          tone="primary"
          variant="solid"
          :disabled="!canRun"
          :title="runTitle"
          @click="emit('run')"
        >{{ runLabel }}</UiButton>
      </template>
    </template>

    <UiBanner v-if="running" tone="info" variant="status" as="section" :aria-label="progressLabel">
      <div class="ui-stack progress-body" data-gap="md">
        <div class="ui-split" data-gap="md">
          <strong role="status">{{ progressPhaseLabel }}</strong>
          <strong class="ui-tabular ui-cluster" data-gap="md">
            <template v-if="progressVariant === 'banner'">
              <span v-if="progress && progress.total > 0">{{ progress.completed }} / {{ progress.total }}</span>
              <span>{{ progressPercent }}%</span>
            </template>
            <template v-else>
              <span>{{ progressPercent }}%</span>
              <span v-if="progress && progress.total > 0">{{ progress.completed }}/{{ progress.total }}</span>
            </template>
          </strong>
        </div>
        <div class="progress-track" role="progressbar" :aria-valuenow="progressPercent" aria-valuemin="0" aria-valuemax="100">
          <i :style="{ width: `${progressPercent}%` }" />
        </div>
      </div>
    </UiBanner>
    <UiBanner v-if="error && !running" tone="danger" variant="status" role="alert">
      {{ error }}
    </UiBanner>
    <UiBanner v-if="stale && !running" tone="warning" variant="status" role="status">
      {{ staleMessage }}
    </UiBanner>
    <slot />
  </UiPanel>

  <UiCard v-else role="region" :aria-label="ariaLabel ?? title">
    <div class="ui-split" data-gap="md">
      <div class="ui-cluster" data-gap="md">
        <h3>{{ title }}</h3>
        <span v-if="hint" class="panel-hint">{{ hint }}</span>
        <slot name="title-extra" />
      </div>
      <div v-if="$slots.actions || !hideActionButtons" class="ui-cluster" data-gap="sm">
        <slot v-if="$slots.actions" name="actions" />
        <template v-else>
          <UiButton
            v-if="showClear && !running"
            tone="info"
            variant="soft"
            size="md"
            :title="clearTitle"
            @click="emit('clear')"
          >清空结果</UiButton>
          <UiButton
            v-if="running"
            tone="danger"
            variant="solid"
            :title="cancelTitle"
            @click="emit('cancel')"
          >停止计算</UiButton>
          <UiButton
            v-else
            tone="primary"
            variant="solid"
            :disabled="!canRun"
            :title="runTitle"
            @click="emit('run')"
          >{{ runLabel }}</UiButton>
        </template>
      </div>
    </div>

    <UiBanner v-if="error && !running" tone="danger" variant="status" role="alert">
      {{ error }}
    </UiBanner>
    <UiBanner v-if="stale && !running" tone="warning" variant="status" role="status">
      {{ staleMessage }}
    </UiBanner>
    <slot />
  </UiCard>
</template>
