<script setup lang="ts">
import { computed } from 'vue';
import type { EffectAttributionResult } from '@leyline/engine';
import { damageNumber } from '../../domain/calculator/factors';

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

const sortedEntries = computed(() => {
  const entries = props.result?.entries ?? [];
  return [...entries].sort((a, b) => b.gainRatio - a.gainRatio);
});

const maxPositiveGain = computed(() => {
  let max = 0;
  for (const entry of sortedEntries.value) {
    if (Number.isFinite(entry.gainRatio) && entry.gainRatio > max) {
      max = entry.gainRatio;
    }
  }
  return max;
});

function barWidth(gainRatio: number): string {
  if (!Number.isFinite(gainRatio) || gainRatio <= 0 || maxPositiveGain.value <= 0) return '0%';
  return `${Math.max(0, Math.min(100, (gainRatio / maxPositiveGain.value) * 100))}%`;
}

function formatGainRatio(value: number): string {
  if (!Number.isFinite(value)) return '—';
  const pct = value * 100;
  const normalized = Math.abs(pct) < 0.005 ? 0 : pct;
  const sign = normalized >= 0 ? '+' : '';
  return `${sign}${normalized.toFixed(2)}%`;
}

function entryTooltip(entry: EffectAttributionResult['entries'][number]): string {
  const deltaSign = entry.damageDelta >= 0 ? '+' : '';
  return `撤除后伤害：${damageNumber(entry.withoutDamage)} / 贡献：${deltaSign}${damageNumber(entry.damageDelta)}`;
}
</script>

<template>
  <section class="library-section analysis-panel" aria-label="增益边际贡献">
    <header class="analysis-panel-head">
      <h2>增益边际贡献</h2>
      <span v-if="loading" class="library-page-status" role="status">计算中</span>
      <span v-else-if="sortedEntries.length" class="analysis-badge">{{ sortedEntries.length }} 项生效</span>
    </header>

    <p v-if="!sortedEntries.length" class="analysis-empty" :role="loading ? 'status' : undefined">
      {{ loading ? '正在计算…' : '当前命中无额外增益' }}
    </p>

    <ul v-else class="buff-list">
      <li
        v-for="entry in sortedEntries"
        :key="entry.id"
        class="buff-row"
        :class="`tone-${resolveEntryTone(entry)}`"
        :title="entryTooltip(entry)"
      >
        <div class="buff-meta">
          <span class="buff-label">{{ entry.label }}</span>
          <span v-if="entry.source" class="source-pill">{{ entry.source }}</span>
        </div>
        <span class="buff-track" aria-hidden="true">
          <i :style="{ width: barWidth(entry.gainRatio) }" />
        </span>
        <strong
          class="buff-gain"
          :class="{ 'is-negative': entry.gainRatio < 0 }"
        >{{ formatGainRatio(entry.gainRatio) }}</strong>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.analysis-panel {
  display: grid;
  gap: 12px;
  align-content: start;
  min-width: 0;
  --tone-primary: var(--element-anemo-primary);
  --tone-light: var(--element-anemo-light);
  --tone-deep: var(--element-anemo-deep);
}

.tone-anemo { --tone-primary: var(--element-anemo-primary); --tone-light: var(--element-anemo-light); --tone-deep: var(--element-anemo-deep); }
.tone-geo { --tone-primary: var(--element-geo-primary); --tone-light: var(--element-geo-light); --tone-deep: var(--element-geo-deep); }
.tone-electro { --tone-primary: var(--element-electro-primary); --tone-light: var(--element-electro-light); --tone-deep: var(--element-electro-deep); }
.tone-dendro { --tone-primary: var(--element-dendro-primary); --tone-light: var(--element-dendro-light); --tone-deep: var(--element-dendro-deep); }
.tone-hydro { --tone-primary: var(--element-hydro-primary); --tone-light: var(--element-hydro-light); --tone-deep: var(--element-hydro-deep); }
.tone-pyro { --tone-primary: var(--element-pyro-primary); --tone-light: var(--element-pyro-light); --tone-deep: var(--element-pyro-deep); }
.tone-cryo { --tone-primary: var(--element-cryo-primary); --tone-light: var(--element-cryo-light); --tone-deep: var(--element-cryo-deep); }
.tone-neutral { --tone-primary: var(--muted); --tone-light: var(--surface-subtle); --tone-deep: var(--ink); }

.analysis-panel-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  min-width: 0;
}

.analysis-panel-head h2 {
  margin: 0;
  font-size: var(--font-control);
  font-weight: 700;
}

.analysis-badge {
  display: inline-flex;
  align-items: center;
  min-height: 24px;
  padding: 0 8px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface);
  color: var(--muted);
  font-size: var(--font-body);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.analysis-empty {
  margin: 0;
  padding: 16px;
  border: 1px dashed var(--line);
  border-radius: var(--control-radius);
  background: var(--surface);
  color: var(--muted);
  font-size: var(--font-body);
  text-align: center;
}

.buff-list {
  display: grid;
  gap: 8px;
  margin: 0;
  padding: 12px 0 0;
  border-top: 1px solid var(--line);
  list-style: none;
  min-width: 0;
}

.buff-row {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(90px, 1fr) auto;
  align-items: center;
  gap: 8px 12px;
  min-width: 0;
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface);
}

.buff-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 8px;
  min-width: 0;
}

.buff-label {
  font-size: var(--font-body);
  font-weight: 600;
  color: var(--ink);
  overflow-wrap: anywhere;
}

.source-pill {
  display: inline-flex;
  align-items: center;
  min-height: 24px;
  padding: 0 8px;
  border: 1px solid color-mix(in srgb, var(--tone-primary) 45%, var(--line));
  border-radius: var(--control-radius);
  background: var(--tone-light);
  color: var(--tone-deep);
  font-size: var(--font-body);
  font-weight: 600;
  overflow-wrap: anywhere;
}

.buff-track {
  height: 10px;
  min-width: 0;
  border-radius: 5px;
  background: var(--tone-light);
  overflow: hidden;
}

.buff-track > i {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--tone-primary);
  transition: width 160ms ease;
}

.buff-gain {
  min-width: 72px;
  color: var(--tone-deep);
  font-size: var(--font-body);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  text-align: right;
  white-space: nowrap;
}

.buff-gain.is-negative {
  color: var(--element-pyro-deep);
}

@media (max-width: 640px) {
  .buff-row {
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 6px 8px;
  }

  .buff-track {
    grid-column: 1 / -1;
    grid-row: 2;
  }
}

@media (prefers-reduced-motion: reduce) {
  .buff-track > i {
    transition: none;
  }
}
</style>
