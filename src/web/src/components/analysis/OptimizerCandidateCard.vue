<script setup lang="ts">
import type { Build } from '@leyline/schema';
import { accountSlotLabels } from '../../domain/account/account';
import { formatGameStat } from '../../domain/account/account-presentation';
import type { OptimizationCandidateView } from '../../domain/analysis/types';
import { formatExpected } from '../../domain/calculator';
import ArtifactPortrait from '../account/ArtifactPortrait.vue';
import ArtifactSetSummary from '../account/ArtifactSetSummary.vue';
import StatLabel from '../ui/StatLabel.vue';
import {
  deltaToneClass,
  exactDamageTooltip,
  exactDeltaTooltip,
  exactStatTooltip,
  formatCandidateSetSummary,
  formatSignedDelta,
  formatSignedPercent,
  orderedPieces,
  panelStatOrder,
  pieceMainText,
  pieceMainTooltip,
  pieceSubTooltip,
} from './optimizer-helpers';

defineProps<{
  candidate: OptimizationCandidateView;
  setNameMap: ReadonlyMap<string, string>;
  artifactMain?: Build['artifactMain'];
  favoriteLevels?: Readonly<Record<string, number>>;
}>();

const emit = defineEmits<{
  compare: [candidate: OptimizationCandidateView];
  apply: [candidate: OptimizationCandidateView];
  'save-combination': [candidate: OptimizationCandidateView];
  'save-loadout': [candidate: OptimizationCandidateView];
}>();
</script>

<template>
  <li
    class="candidate-card"
    :class="{ 'is-top1': candidate.rank === 1 }"
  >
    <header class="candidate-header">
      <div class="candidate-identity">
        <span class="rank-badge" :class="{ 'is-top1': candidate.rank === 1 }">第 {{ candidate.rank }} 名</span>
        <ArtifactSetSummary :artifacts="candidate.pieces" :size="48" />
        <div class="candidate-set-meta">
          <strong class="candidate-set-name">{{ formatCandidateSetSummary(candidate.setCounts, setNameMap) }}</strong>
        </div>
      </div>

      <div class="candidate-damage-group">
        <div class="damage-readout">
          <span class="readout-label">期望伤害</span>
          <strong
            class="candidate-damage"
            :title="exactDamageTooltip(candidate.expectedDamage)"
          >{{ formatExpected(candidate.expectedDamage) }}</strong>
        </div>
        <div v-if="candidate.delta !== null && candidate.deltaPercent !== null" class="damage-readout">
          <span class="readout-label">较当前基准</span>
          <strong
            class="candidate-delta"
            :class="deltaToneClass(candidate.delta)"
            :title="exactDeltaTooltip(candidate)"
          >{{ formatSignedDelta(candidate.delta) }}（{{ formatSignedPercent(candidate.deltaPercent) }}）</strong>
        </div>
      </div>
    </header>

    <dl class="candidate-panel-stats" aria-label="关键面板摘要">
      <div
        v-for="statItem in panelStatOrder"
        :key="statItem.key"
        class="panel-stat-cell"
        :title="exactStatTooltip(statItem.stat, candidate.panel[statItem.key])"
      >
        <dt>
          <StatLabel :stat="statItem.stat" icon-only :size="16" />
          <span>{{ statItem.label }}</span>
        </dt>
        <dd>{{ formatGameStat(statItem.stat, candidate.panel[statItem.key], false) }}</dd>
      </div>
    </dl>

    <ul class="candidate-pieces" aria-label="五件圣遗物详情">
      <li
        v-for="piece in orderedPieces(candidate.pieces)"
        :key="piece.id"
        class="piece-item"
      >
        <div class="piece-top">
          <ArtifactPortrait
            :item="piece"
            :size="56"
            main
            :favorite="favoriteLevels?.[piece.id] ?? 0"
            transparent-badges
          />
          <div class="piece-main-info">
            <span class="piece-slot-name">{{ accountSlotLabels[piece.slot] }}</span>
            <div v-if="piece.real" class="piece-main-stat">
              <StatLabel :stat="piece.real.mainStat" short />
              <strong :title="pieceMainTooltip(piece, artifactMain)">{{ pieceMainText(piece, artifactMain) }}</strong>
            </div>
          </div>
        </div>
        <ul v-if="piece.real?.substats.length" class="piece-substats">
          <li
            v-for="sub in piece.real.substats"
            :key="sub.stat"
            class="piece-sub-row"
            :title="pieceSubTooltip(sub)"
          >
            <StatLabel :stat="sub.stat" short />
            <span>{{ formatGameStat(sub.stat, sub.value, false) }}</span>
          </li>
        </ul>
      </li>
    </ul>

    <footer class="candidate-actions">
      <button
        type="button"
        class="ui-action soft"
        data-accent="hydro"
        data-size="md"
        @click="emit('compare', candidate)"
      >归因对比</button>
      <button
        type="button"
        class="ui-action"
        data-accent="anemo"
        data-size="md"
        @click="emit('apply', candidate)"
      >应用到计算器</button>
      <button
        type="button"
        class="ui-action soft"
        data-accent="anemo"
        data-size="md"
        @click="emit('save-combination', candidate)"
      >存为圣遗物组合</button>
      <button
        type="button"
        class="ui-action soft"
        data-accent="electro"
        data-size="md"
        @click="emit('save-loadout', candidate)"
      >存为角色配置</button>
    </footer>
  </li>
</template>

<style scoped>
.candidate-card {
  display: grid;
  gap: 12px;
  padding: 12px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--surface);
  min-width: 0;
}

.candidate-card.is-top1 {
  border-color: var(--element-anemo-primary);
  box-shadow: inset 0 2px 0 var(--element-anemo-primary);
}

.candidate-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 16px;
  min-width: 0;
}

.candidate-identity {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.rank-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: var(--control-height-sm);
  padding: 0 8px;
  border-radius: var(--control-radius);
  border: 1px solid var(--line);
  background: var(--surface-raised);
  color: var(--ink);
  font-size: var(--font-body);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.rank-badge.is-top1 {
  border-color: var(--element-anemo-primary);
  background: var(--element-anemo-light);
  color: var(--element-anemo-deep);
}

.candidate-set-meta {
  display: grid;
  gap: 2px;
  min-width: 0;
}

.candidate-set-name {
  font-size: var(--font-control);
  font-weight: 700;
  color: var(--ink);
  overflow-wrap: anywhere;
}

.candidate-damage-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 18px;
  min-width: 0;
}

.damage-readout {
  display: grid;
  gap: 2px;
  min-width: 0;
}

.readout-label {
  color: var(--muted);
  font-size: var(--font-body);
}

.candidate-damage {
  color: var(--element-anemo-deep);
  font-size: var(--font-dialog);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.candidate-delta {
  font-size: var(--font-body);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.candidate-delta.is-positive {
  color: var(--element-anemo-deep);
}

.candidate-delta.is-negative {
  color: var(--element-pyro-deep);
}

.candidate-delta.is-neutral {
  color: var(--muted);
}

.candidate-panel-stats {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 8px;
  margin: 0;
  padding: 8px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface-raised);
  min-width: 0;
}

.panel-stat-cell {
  display: grid;
  gap: 2px;
  min-width: 0;
}

.panel-stat-cell dt {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--muted);
  font-size: var(--font-body);
  white-space: nowrap;
}

.panel-stat-cell dd {
  margin: 0;
  color: var(--ink);
  font-size: var(--font-body);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.candidate-pieces {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
  min-width: 0;
}

.piece-item {
  display: grid;
  align-content: start;
  gap: 8px;
  padding: 8px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface-raised);
  min-width: 0;
}

.piece-top {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.piece-main-info {
  display: grid;
  gap: 2px;
  min-width: 0;
}

.piece-slot-name {
  color: var(--muted);
  font-size: var(--font-body);
}

.piece-main-stat {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  color: var(--element-geo-deep);
  font-size: var(--font-body);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.piece-substats {
  display: grid;
  gap: 3px;
  margin: 0;
  padding: 6px 0 0;
  border-top: 1px solid var(--line);
  list-style: none;
  min-width: 0;
}

.piece-sub-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  color: var(--ink);
  font-size: var(--font-body);
  font-variant-numeric: tabular-nums;
  min-width: 0;
}

.piece-sub-row span:last-child {
  font-weight: 700;
  white-space: nowrap;
}

.candidate-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
  min-width: 0;
}

@media (max-width: 1080px) {
  .candidate-panel-stats {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }

  .candidate-pieces {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}

@media (max-width: 720px) {
  .candidate-panel-stats {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .candidate-pieces {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 480px) {
  .candidate-pieces {
    grid-template-columns: minmax(0, 1fr);
  }

  .candidate-actions {
    justify-content: stretch;
  }

  .candidate-actions .ui-action {
    flex: 1 1 136px;
  }
}
</style>
