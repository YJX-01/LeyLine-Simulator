<script setup lang="ts">
import { computed } from 'vue';
import type { EffectAttributionResult } from '@leyline/engine';
import { damageNumber } from '../../shared/lib/formula-tree';
import type { UiCategory } from '../../shared/ui/ui-types';
import UiBadge from '../../shared/ui/UiBadge.vue';
import UiBanner from '../../shared/ui/UiBanner.vue';
import UiPanel from '../../shared/ui/UiPanel.vue';

const props = withDefaults(defineProps<{
  result?: EffectAttributionResult | null;
  loading?: boolean;
}>(), {
  result: null,
  loading: false,
});

const elementToCategory: Record<string, UiCategory> = {
  anemo: 'cat-1',
  hydro: 'cat-2',
  pyro: 'cat-3',
  electro: 'cat-4',
  geo: 'cat-5',
  dendro: 'cat-6',
  cryo: 'cat-7',
};

const formulaToCategory: Record<string, UiCategory> = {
  base: 'cat-1',
  defense: 'cat-2',
  bonus: 'cat-3',
  reaction: 'cat-4',
  crit: 'cat-5',
  elevation: 'cat-6',
  resistance: 'cat-7',
};

const sourceToCategory: Record<string, UiCategory> = {
  weapon: 'cat-5',
  artifact: 'cat-6',
  resonance: 'cat-1',
  gleam: 'cat-1',
  scene: 'cat-1',
  character: 'cat-2',
};

function resolveEntryCategory(entry: EffectAttributionResult['entries'][number]): UiCategory | undefined {
  if (entry.tone) {
    if (Object.hasOwn(elementToCategory, entry.tone)) return elementToCategory[entry.tone];
    if (Object.hasOwn(formulaToCategory, entry.tone)) return formulaToCategory[entry.tone];
  }
  if (entry.category && Object.hasOwn(sourceToCategory, entry.category)) {
    return sourceToCategory[entry.category];
  }
  return undefined;
}

type AttributionEntry = EffectAttributionResult['entries'][number];

function isFullContribution(entry: AttributionEntry): boolean {
  return entry.withoutDamage <= 0 && entry.damageDelta > 0;
}

const sortedEntries = computed(() => {
  const entries = props.result?.entries ?? [];
  return [...entries].sort(
    (a, b) => b.damageDelta - a.damageDelta || b.shareRatio - a.shareRatio || b.gainRatio - a.gainRatio,
  );
});

const hasFullContribution = computed(() => sortedEntries.value.some(isFullContribution));

const maxPositiveGain = computed(() => {
  let max = 0;
  for (const entry of sortedEntries.value) {
    if (Number.isFinite(entry.gainRatio) && entry.gainRatio > max) {
      max = entry.gainRatio;
    }
  }
  return max;
});

const maxPositiveShare = computed(() => {
  let max = 0;
  for (const entry of sortedEntries.value) {
    if (Number.isFinite(entry.shareRatio) && entry.shareRatio > max) {
      max = entry.shareRatio;
    }
  }
  return max;
});

function barWidth(entry: AttributionEntry): string {
  if (isFullContribution(entry)) return '100%';
  if (hasFullContribution.value) {
    if (!Number.isFinite(entry.shareRatio) || entry.shareRatio <= 0 || maxPositiveShare.value <= 0) return '0%';
    return `${Math.max(0, Math.min(100, (entry.shareRatio / maxPositiveShare.value) * 100))}%`;
  }
  if (!Number.isFinite(entry.gainRatio) || entry.gainRatio <= 0 || maxPositiveGain.value <= 0) return '0%';
  return `${Math.max(0, Math.min(100, (entry.gainRatio / maxPositiveGain.value) * 100))}%`;
}

function formatGainLabel(entry: AttributionEntry): string {
  if (isFullContribution(entry)) return '100% 占比';
  if (!Number.isFinite(entry.gainRatio)) return '—';
  const pct = entry.gainRatio * 100;
  const normalized = Math.abs(pct) < 0.005 ? 0 : pct;
  const sign = normalized >= 0 ? '+' : '';
  return `${sign}${normalized.toFixed(2)}%`;
}

const isMultiRecord = computed(() => (props.result?.recordCount ?? 1) > 1);

function coverageText(entry: EffectAttributionResult['entries'][number]): string {
  if (!isMultiRecord.value || entry.affectedRecordCount == null || entry.totalRecordCount == null) return '';
  return `覆盖 ${entry.affectedRecordCount}/${entry.totalRecordCount} 段`;
}

function entryTooltip(entry: EffectAttributionResult['entries'][number]): string {
  const deltaSign = entry.damageDelta >= 0 ? '+' : '';
  const cov = coverageText(entry);
  return `撤除后伤害：${damageNumber(entry.withoutDamage)} / 贡献：${deltaSign}${damageNumber(entry.damageDelta)}${cov ? ` / ${cov}` : ''}`;
}
</script>

<template>
  <UiPanel title="增益边际贡献" class="an-panel" aria-label="增益边际贡献">
    <template #actions>
      <span v-if="loading" class="library-page-status" role="status">计算中</span>
      <UiBadge v-else-if="sortedEntries.length">{{ sortedEntries.length }} 项生效</UiBadge>
    </template>

    <UiBanner v-if="!sortedEntries.length" variant="empty" as="p" class="an-empty" :role="loading ? 'status' : undefined">
      {{ loading ? '正在计算…' : (isMultiRecord ? '当前选区无额外增益' : '当前命中无额外增益') }}
    </UiBanner>

    <ul v-else class="ui-plain-list buff-list">
      <li
        v-for="entry in sortedEntries"
        :key="entry.id"
        class="buff-row"
        data-testid="buff-contribution-row"
        :data-category="resolveEntryCategory(entry)"
        :data-tone="resolveEntryCategory(entry) ? undefined : 'neutral'"
        :title="entryTooltip(entry)"
      >
        <div class="ui-cluster buff-meta" data-gap="sm">
          <span class="buff-label">{{ entry.label }}</span>
          <UiBadge
            v-if="entry.source"
            variant="outline"
            :category="resolveEntryCategory(entry)"
            :tone="resolveEntryCategory(entry) ? undefined : 'neutral'"
            class="source-pill"
          >{{ entry.source }}</UiBadge>
          <UiBadge v-if="coverageText(entry)">{{ coverageText(entry) }}</UiBadge>
        </div>
        <span class="buff-track" aria-hidden="true">
          <i :style="{ width: barWidth(entry) }" />
        </span>
        <strong
          class="ui-tabular buff-gain"
          :class="{ 'is-negative': entry.damageDelta < 0 }"
        >{{ formatGainLabel(entry) }}</strong>
      </li>
    </ul>
  </UiPanel>
</template>
