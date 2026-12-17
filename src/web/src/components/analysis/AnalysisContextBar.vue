<script setup lang="ts">
import type { AccountArtifact } from '../../domain/account/account';
import { damageNumber } from '../../domain/calculator/factors';
import {
  damageVisualAttrs,
  formatCritical,
  formatExpected,
  type DamageNumberVisual,
} from '../../domain/calculator';
import ArtifactSetSummary from '../account/ArtifactSetSummary.vue';

defineProps<{
  artifacts: readonly AccountArtifact[];
  roleName?: string;
  teamName?: string;
  working: boolean;
  selectedLabel: string;
  standaloneElementLabel?: string;
  criticalValue?: number | null;
  expectedValue?: number | null;
  damageVisual?: DamageNumberVisual;
}>();
</script>

<template>
  <section class="library-section analysis-context" aria-label="分析对象">
    <div class="context-identity">
      <ArtifactSetSummary
        class="context-sets"
        :data-empty="!artifacts.length || undefined"
        :artifacts="artifacts"
        :size="48"
      />
      <div class="context-meta">
        <div class="context-heading">
          <h2 class="context-role">{{ roleName || '未命名角色' }}</h2>
          <span v-if="teamName" class="context-team">{{ teamName }}</span>
          <span v-if="working" class="library-page-status" role="status">计算中</span>
        </div>
        <p class="context-target">
          {{ selectedLabel }}<template v-if="standaloneElementLabel">（{{ standaloneElementLabel }}）</template>
        </p>
      </div>
    </div>
    <dl class="context-damages">
      <div class="damage-stat critical-stat">
        <dt class="damage-label-styled" :data-damage-element="damageVisual?.element">暴击伤害</dt>
        <dd
          :class="criticalValue != null ? 'damage-number-styled' : undefined"
          v-bind="criticalValue != null ? damageVisualAttrs(damageVisual) : {}"
          :title="criticalValue != null ? '精确值：' + damageNumber(criticalValue) : undefined"
        >{{ formatCritical(criticalValue) }}</dd>
      </div>
      <div class="damage-stat expected-stat">
        <dt>期望伤害</dt>
        <dd
          class="damage-expected-value"
          :title="expectedValue != null ? '精确值：' + damageNumber(expectedValue) : undefined"
        >{{ formatExpected(expectedValue) }}</dd>
      </div>
    </dl>
  </section>
</template>

<style scoped>
.analysis-context {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px 24px;
}

.context-identity {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.context-sets[data-empty] {
  border: 1px dashed var(--line);
  border-radius: var(--control-radius);
  background: var(--surface);
}

.context-meta {
  display: grid;
  gap: 4px;
  min-width: 0;
}

.context-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 10px;
  min-width: 0;
}

.context-role {
  margin: 0;
  font-size: var(--font-control);
  font-weight: 700;
  line-height: 1.3;
  overflow-wrap: anywhere;
}

.context-team {
  display: inline-flex;
  align-items: center;
  min-height: 24px;
  padding: 0 8px;
  border-radius: var(--control-radius);
  background: var(--element-hydro-light);
  color: var(--element-hydro-deep);
  font-size: var(--font-body);
  font-weight: 700;
  overflow-wrap: anywhere;
}

.context-target {
  margin: 0;
  color: var(--muted);
  font-size: var(--font-body);
  line-height: 1.4;
  overflow-wrap: anywhere;
}

.context-damages {
  display: flex;
  align-items: center;
  gap: 12px 24px;
  min-width: 0;
  margin: 0;
  padding-left: 20px;
  border-left: 1px solid var(--line);
  font-variant-numeric: tabular-nums;
}

.damage-stat {
  display: grid;
  gap: 2px;
  min-width: 0;
  justify-items: start;
}

.damage-stat dt {
  font-size: var(--font-body);
}

.expected-stat dt {
  color: var(--muted);
}

.damage-stat dd {
  margin: 0;
  font-size: var(--font-dialog);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}

.expected-stat dd {
  color: var(--ink);
}

@media (max-width: 700px) {
  .analysis-context {
    grid-template-columns: minmax(0, 1fr);
    gap: 12px;
  }

  .context-damages {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    padding-top: 12px;
    padding-left: 0;
    border-top: 1px solid var(--line);
    border-left: 0;
  }
}
</style>
