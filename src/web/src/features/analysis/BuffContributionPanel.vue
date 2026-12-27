<script setup lang="ts">
import { computed } from 'vue';
import type { EffectAttributionResult } from '@leyline/engine';
import { damageNumber } from '../../shared/lib/formula-tree';

type PaletteTone = 'anemo' | 'geo' | 'electro' | 'dendro' | 'hydro' | 'pyro' | 'cryo' | 'neutral';

const props = withDefaults(defineProps<{
  result?: EffectAttributionResult | null;
  loading?: boolean;
}>(), {
  result: null,
  loading: false,
});

const elementToneSet = new Set<PaletteTone>(['anemo', 'geo', 'electro', 'dendro', 'hydro', 'pyro', 'cryo']);

const formulaToElementTone: Record<string, PaletteTone> = {
  base: 'anemo',
  bonus: 'pyro',
  crit: 'geo',
  defense: 'hydro',
  resistance: 'cryo',
  reaction: 'electro',
  elevation: 'dendro',
};

const categoryToElementTone: Record<string, PaletteTone> = {
  weapon: 'geo',
  artifact: 'dendro',
  resonance: 'anemo',
  gleam: 'anemo',
  scene: 'anemo',
  character: 'hydro',
};

function resolveEntryTone(entry: EffectAttributionResult['entries'][number]): PaletteTone {
  if (entry.tone) {
    if (elementToneSet.has(entry.tone as PaletteTone)) return entry.tone as PaletteTone;
    if (Object.hasOwn(formulaToElementTone, entry.tone)) return formulaToElementTone[entry.tone];
  }
  if (entry.category && Object.hasOwn(categoryToElementTone, entry.category)) {
    return categoryToElementTone[entry.category];
  }
  return 'neutral';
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
  <section class="library-section an-panel" aria-label="增益边际贡献">
    <header class="analysis-panel-head">
      <h2>增益边际贡献</h2>
      <span v-if="loading" class="library-page-status" role="status">计算中</span>
      <span v-else-if="sortedEntries.length" class="ui-meta-pill analysis-badge">{{ sortedEntries.length }} 项生效</span>
    </header>

    <p v-if="!sortedEntries.length" class="ui-empty-banner analysis-empty" :role="loading ? 'status' : undefined">
      {{ loading ? '正在计算…' : (isMultiRecord ? '当前选区无额外增益' : '当前命中无额外增益') }}
    </p>

    <ul v-else class="ui-plain-list buff-list">
      <li
        v-for="entry in sortedEntries"
        :key="entry.id"
        class="buff-row"
        :class="`tone-${resolveEntryTone(entry)}`"
        data-testid="buff-contribution-row"
        :data-tone="resolveEntryTone(entry)"
        :title="entryTooltip(entry)"
      >
        <div class="ui-control-row buff-meta">
          <span class="buff-label">{{ entry.label }}</span>
          <span v-if="entry.source" class="source-pill">{{ entry.source }}</span>
          <span v-if="coverageText(entry)" class="ui-meta-pill coverage-pill">{{ coverageText(entry) }}</span>
        </div>
        <span class="buff-track" aria-hidden="true">
          <i :style="{ width: barWidth(entry) }" />
        </span>
        <strong
          class="buff-gain"
          :class="{ 'is-negative': entry.damageDelta < 0 }"
        >{{ formatGainLabel(entry) }}</strong>
      </li>
    </ul>
  </section>
</template>
