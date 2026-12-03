<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import type { RollTierMode } from '@leyline/engine';
import { createTalentRankReader, findBuildHit, type DamageCalculatorDocument } from '@leyline/schema';
import { useCalculatorEvaluation } from '../composables/use-calculator-evaluation';
import { useDamageAnalysis } from '../composables/use-damage-analysis';
import { teamArtifactEntries } from '../domain/account/team-members';
import { calculatorBuffChoices } from '../domain/calculator/buffs';
import { calculatorIntervals } from '../domain/calculator/conditions';
import { emptyDamageRequest } from '../domain/calculator/document';
import { buildDamageFormulaTree, damageNumber } from '../domain/calculator/factors';
import { calculatorHitChoices } from '../domain/calculator/hits';
import { formatCritical, formatExpected } from '../domain/calculator/presentation';
import { damageFamilyLabel, realElementLabel } from '../domain/shared/workbench-labels';
import { loadSavedDamage } from '../platform/saved-damage';
import { useAccountStore } from '../stores/account';
import { useCalculatorSessionStore } from '../stores/calculator-session';
import BuffContributionPanel from '../components/analysis/BuffContributionPanel.vue';
import MultiplierDiffPanel from '../components/analysis/MultiplierDiffPanel.vue';
import StatGainPanel from '../components/analysis/StatGainPanel.vue';
import ArtifactSetSummary from '../components/ArtifactSetSummary.vue';
import ChoiceGroup from '../components/ChoiceGroup.vue';
import LibraryCornerOrnaments from '../components/LibraryCornerOrnaments.vue';
import LibraryEmptyState from '../components/LibraryEmptyState.vue';

const SavedDamageList = defineAsyncComponent(() => import('../components/SavedDamageList.vue'));

type AnalysisViewMode = 'visualization' | 'optimizer';
type OptimizerSetMode = 'set4' | 'set22';

const emit = defineEmits<{ 'navigate-calculator': [] }>();

const account = useAccountStore();
const calculatorSession = useCalculatorSessionStore();
const {
  working: localWorking,
  criticalResult: localCriticalResult,
  expectedResult: localExpectedResult,
  disposeWorker,
  invalidate,
  evaluate,
} = useCalculatorEvaluation();
const {
  loading: analysisLoading,
  error: analysisError,
  result: analysisResult,
  analyze: runVisualization,
  invalidate: invalidateVisualization,
  dispose: disposeVisualization,
} = useDamageAnalysis();

const viewMode = ref<AnalysisViewMode>('visualization');
const viewOptions = [
  { value: 'visualization', label: '伤害可视化' },
  { value: 'optimizer', label: '圣遗物优化' },
];
const rollTier = ref<RollTierMode>('average');
const analysisCritMode = ref<'expected' | 'critical'>('expected');

const optimizerSetMode = ref<OptimizerSetMode>('set4');
const optimizerSetOptions = [
  { value: 'set4', label: '指定 4 件' },
  { value: 'set22', label: '多组 2+2' },
];

const savedPickerOpen = ref(false);
const loadedSaved = shallowRef<{ id: string; document: DamageCalculatorDocument }>();
const loadingSaved = ref(false);
const loadError = ref('');
let loadRequest = 0;
let lastAnalyzedKey = '';

onBeforeUnmount(() => {
  disposeWorker();
  disposeVisualization();
});

const liveSnapshot = computed(() => {
  const snap = calculatorSession.snapshot;
  if (!snap) return undefined;
  if (snap.accountId && snap.accountId !== account.account.id) return undefined;
  return snap;
});

const isViewingSaved = computed(() => Boolean(loadedSaved.value));
const activeDocument = computed(() => loadedSaved.value?.document ?? liveSnapshot.value?.document);

const activeRecord = computed(() => {
  const doc = activeDocument.value;
  if (!doc?.recordId) return undefined;
  return doc.project.timeline.find(entry => entry.id === doc.recordId);
});

const activeActor = computed(() => {
  const doc = activeDocument.value;
  if (!doc) return undefined;
  return doc.project.candidate.actors.find(entry => entry.id === doc.actorId);
});

const activeHitOwner = computed(() => {
  const doc = activeDocument.value;
  if (!doc) return undefined;
  const record = activeRecord.value;
  return record ? doc.project.candidate.actors.find(entry => entry.id === record.actor) : activeActor.value;
});

const savedDerivedContext = computed(() => {
  const doc = loadedSaved.value?.document;
  if (!doc) return undefined;
  const record = activeRecord.value;
  const owner = activeHitOwner.value;
  const queryCharacter = owner?.build?.character;
  const standalone = !record?.damage?.hit.hitId ? record?.reactionEvent : undefined;
  let selectedLabel = '';
  if (standalone) {
    selectedLabel = damageFamilyLabel(standalone.family);
  } else if (record?.damage?.hit.hitId && queryCharacter) {
    const choices = calculatorHitChoices(
      queryCharacter,
      owner?.build,
      createTalentRankReader(doc.project.candidate.actors),
      queryCharacter.metadata.calculator,
      doc.project.candidate.actors,
      owner?.id,
    );
    const matched = choices.find(choice =>
      choice.ref.definition.group === record.damage!.hit.definition.group
      && choice.ref.definition.namespace === record.damage!.hit.definition.namespace
      && choice.ref.definition.id === record.damage!.hit.definition.id
      && choice.hitId === record.damage!.hit.hitId,
    );
    if (matched) {
      const name = matched.alias && matched.alias !== matched.name ? `${matched.alias}（${matched.name}）` : matched.name;
      selectedLabel = `${matched.code} ${name}`;
    } else {
      selectedLabel = findBuildHit(owner?.build, record.damage.hit)?.hit.name ?? '';
    }
  }
  const roleName = queryCharacter?.identity.name
    ?? owner?.name
    ?? activeActor.value?.build?.character.identity.name
    ?? activeActor.value?.name;
  return {
    selectedLabel,
    roleName,
    teamName: doc.team?.name,
    standalone,
  };
});

const activeSelectedLabel = computed(() =>
  loadedSaved.value ? (savedDerivedContext.value?.selectedLabel ?? '') : (liveSnapshot.value?.selectedLabel ?? ''),
);
const activeRoleName = computed(() =>
  loadedSaved.value ? savedDerivedContext.value?.roleName : liveSnapshot.value?.roleName,
);
const activeTeamName = computed(() =>
  loadedSaved.value ? savedDerivedContext.value?.teamName : liveSnapshot.value?.teamName,
);
const activeStandalone = computed(() =>
  loadedSaved.value ? savedDerivedContext.value?.standalone : liveSnapshot.value?.standalone,
);
const standaloneElementLabel = computed(() =>
  activeStandalone.value?.family === 'swirl' ? realElementLabel(activeStandalone.value.element) : undefined,
);

const activeWorking = computed(() =>
  loadedSaved.value ? (loadingSaved.value || localWorking.value) : (liveSnapshot.value?.working ?? false),
);

const activeCriticalPoint = computed(() => {
  if (loadedSaved.value) {
    const recordId = loadedSaved.value.document.recordId;
    return recordId ? localCriticalResult.value?.points.find(entry => entry.id === recordId) : undefined;
  }
  return liveSnapshot.value?.criticalPoint;
});

const activeExpectedPoint = computed(() => {
  if (loadedSaved.value) {
    const recordId = loadedSaved.value.document.recordId;
    return recordId ? localExpectedResult.value?.points.find(entry => entry.id === recordId) : undefined;
  }
  return liveSnapshot.value?.expectedPoint;
});

const entries = computed(() => teamArtifactEntries(activeActor.value?.build, account.account));
const artifacts = computed(() => entries.value.flatMap(entry => entry.item ? [entry.item] : []));

const savedBuffs = computed(() => {
  const doc = loadedSaved.value?.document;
  const owner = activeHitOwner.value;
  const record = activeRecord.value;
  if (!doc || !owner) return [];
  const request = record?.damage ?? emptyDamageRequest();
  const timeMs = record?.timeMs ?? 0;
  const intervals = calculatorIntervals(doc.project, owner.id, timeMs, record?.id);
  return calculatorBuffChoices(doc.project, owner.id, request, timeMs, record?.id, intervals);
});

const activeBuffs = computed(() =>
  loadedSaved.value ? savedBuffs.value : (liveSnapshot.value?.buffs ?? []),
);

const activeDamageRequest = computed(() => activeRecord.value?.damage ?? emptyDamageRequest());
const activeGuaranteedCrit = computed(() =>
  !activeStandalone.value && findBuildHit(activeHitOwner.value?.build, activeDamageRequest.value.hit)?.hit.critical === 'always',
);

const formulaTree = computed(() => {
  const real = activeCriticalPoint.value?.real ?? activeExpectedPoint.value?.real;
  const doc = activeDocument.value;
  if (!real || !doc) return null;
  return buildDamageFormulaTree({
    real,
    expected: activeExpectedPoint.value?.real,
    damage: activeDamageRequest.value,
    buffs: [...activeBuffs.value],
    guaranteedCrit: activeGuaranteedCrit.value,
    build: activeHitOwner.value?.build,
    actors: doc.project.candidate.actors,
  });
});

watch(
  [viewMode, activeDocument, activeSelectedLabel, rollTier, analysisCritMode],
  ([mode, doc, label, tier, critMode]) => {
    if (!doc?.recordId || !label) {
      lastAnalyzedKey = '';
      invalidateVisualization();
      return;
    }
    if (mode !== 'visualization') return;
    const key = JSON.stringify({ doc, tier, critMode });
    if (key === lastAnalyzedKey && (analysisResult.value || analysisLoading.value)) return;
    lastAnalyzedKey = key;
    runVisualization(doc, { tier, critMode });
  },
  { immediate: true },
);

const detectedSets = computed(() => {
  const build = activeActor.value?.build;
  if (!build) {
    return {
      defaultMode: 'set4' as OptimizerSetMode,
      set4Label: '待选 4 件套',
      set22Label: '待选多组 2+2',
    };
  }
  const counts = new Map<string, { id: string; name: string; count: number }>();
  for (const piece of build.artifacts) {
    if (!piece.setId || piece.setId === 'none') continue;
    const existing = counts.get(piece.setId);
    if (existing) {
      existing.count++;
    } else {
      const name = build.sets.find(set => set.id === piece.setId)?.name ?? piece.setId;
      counts.set(piece.setId, { id: piece.setId, name, count: 1 });
    }
  }
  const sorted = [...counts.values()].sort((a, b) => b.count - a.count);
  const four = sorted.find(entry => entry.count >= 4);
  const pairs = sorted.filter(entry => entry.count >= 2).slice(0, 2);
  const defaultMode: OptimizerSetMode = !four && pairs.length >= 2 ? 'set22' : 'set4';
  const set4Label = four ? `${four.name}（4 件）` : pairs[0] ? `${pairs[0].name}（待选 4 件）` : '待选 4 件套';
  const set22Label = pairs.length >= 2
    ? `${pairs[0].name} + ${pairs[1].name}`
    : pairs.length === 1
      ? `${pairs[0].name} + 待选 2 件`
      : '待选多组 2+2';
  return { defaultMode, set4Label, set22Label };
});

watch(
  () => [activeDocument.value?.actorId, detectedSets.value.defaultMode] as const,
  ([, mode]) => {
    optimizerSetMode.value = mode;
  },
  { immediate: true },
);

function syncWithCalculator() {
  loadRequest++;
  loadingSaved.value = false;
  loadedSaved.value = undefined;
  loadError.value = '';
  lastAnalyzedKey = '';
  invalidate();
  invalidateVisualization();
}

watch(() => account.account.id, () => {
  savedPickerOpen.value = false;
  syncWithCalculator();
});

async function openSavedDamage(id: string) {
  savedPickerOpen.value = false;
  const token = ++loadRequest;
  loadingSaved.value = true;
  loadError.value = '';
  try {
    const doc = await loadSavedDamage(id);
    if (token !== loadRequest) return;
    invalidate();
    loadedSaved.value = { id, document: doc };
    if (doc.recordId) {
      await evaluate(doc, {
        onMissingPresets: () => undefined,
        onError: message => {
          if (token === loadRequest) loadError.value = message;
        },
        onException: cause => {
          if (token === loadRequest) loadError.value = cause instanceof Error ? cause.message : '伤害计算未完成。';
        },
      });
    }
  } catch (cause) {
    if (token === loadRequest) {
      loadError.value = cause instanceof Error ? cause.message : '无法读取已保存的伤害。';
    }
  } finally {
    if (token === loadRequest) loadingSaved.value = false;
  }
}

function onSavedDeleted(id: string) {
  if (loadedSaved.value?.id === id) syncWithCalculator();
}
</script>

<template>
  <section class="damage-analysis panel library-page" aria-label="伤害分析">
    <LibraryCornerOrnaments />
    <header class="library-page-toolbar analysis-toolbar">
      <span v-if="isViewingSaved" class="library-page-status">已存伤害快照</span>
      <div class="library-page-actions">
        <button
          v-if="isViewingSaved && liveSnapshot"
          type="button"
          class="ui-action soft"
          data-accent="anemo"
          @click="syncWithCalculator"
        >同步计算器</button>
        <button
          type="button"
          class="ui-action soft"
          data-accent="hydro"
          aria-haspopup="dialog"
          @click="savedPickerOpen = true"
        >已存伤害</button>
        <button
          type="button"
          class="ui-action"
          data-accent="anemo"
          @click="emit('navigate-calculator')"
        >前往伤害计算</button>
      </div>
    </header>

    <p v-if="loadError" class="analysis-alert" role="alert">{{ loadError }}</p>
    <p v-if="analysisError" class="analysis-alert" role="alert">{{ analysisError }}</p>

    <p v-if="loadingSaved && !activeDocument" class="library-page-status" role="status">正在读取…</p>
    <LibraryEmptyState
      v-else-if="!activeDocument || !activeSelectedLabel"
      :title="activeDocument ? '请先选择伤害目标' : '暂无可分析的伤害'"
      action="前往伤害计算"
      @action="emit('navigate-calculator')"
    />

    <template v-else>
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
              <h2 class="context-role">{{ activeRoleName || '未命名角色' }}</h2>
              <span v-if="activeTeamName" class="context-team">{{ activeTeamName }}</span>
              <span v-if="activeWorking" class="library-page-status" role="status">计算中</span>
            </div>
            <p class="context-target">
              {{ activeSelectedLabel }}<template v-if="standaloneElementLabel">（{{ standaloneElementLabel }}）</template>
            </p>
          </div>
        </div>
        <dl class="context-damages">
          <div class="damage-stat critical-stat">
            <dt>暴击伤害</dt>
            <dd
              :title="activeCriticalPoint?.value != null ? '精确值：' + damageNumber(activeCriticalPoint.value) : undefined"
            >{{ formatCritical(activeCriticalPoint?.value) }}</dd>
          </div>
          <div class="damage-stat expected-stat">
            <dt>期望伤害</dt>
            <dd
              :title="activeExpectedPoint?.value != null ? '精确值：' + damageNumber(activeExpectedPoint.value) : undefined"
            >{{ formatExpected(activeExpectedPoint?.value) }}</dd>
          </div>
        </dl>
      </section>

      <div class="analysis-switcher">
        <ChoiceGroup
          joined
          label="分析视角"
          tone="hydro"
          :model-value="viewMode"
          :options="viewOptions"
          @update:model-value="viewMode = $event as AnalysisViewMode"
        />
      </div>

      <div v-if="viewMode === 'visualization'" class="analysis-visualizations">
        <StatGainPanel
          v-model:tier="rollTier"
          v-model:crit-mode="analysisCritMode"
          :result="analysisResult?.marginal"
          :loading="analysisLoading"
        />
        <BuffContributionPanel
          :result="analysisResult?.attributions"
          :loading="analysisLoading"
        />
        <MultiplierDiffPanel
          :crit-balance="analysisResult?.critBalance"
          :diff="analysisResult?.multiplierDiff"
          :formula-tree="formulaTree"
          :loading="analysisLoading"
        />
      </div>

      <section v-else class="library-section analysis-optimizer" aria-label="圣遗物优化">
        <header class="optimizer-head">
          <h2>圣遗物优化</h2>
          <button type="button" class="ui-action" data-accent="anemo" disabled>即将上线</button>
        </header>
        <dl class="optimizer-constraints">
          <div class="constraint-item">
            <dt>优化目标</dt>
            <dd><span class="constraint-pill">期望伤害</span></dd>
          </div>
          <div class="constraint-item">
            <dt>套装限定</dt>
            <dd class="constraint-set-control">
              <ChoiceGroup
                joined
                label="套装限定模式"
                tone="anemo"
                :model-value="optimizerSetMode"
                :options="optimizerSetOptions"
                @update:model-value="optimizerSetMode = $event as OptimizerSetMode"
              />
              <span class="constraint-detected">{{ optimizerSetMode === 'set4' ? detectedSets.set4Label : detectedSets.set22Label }}</span>
            </dd>
          </div>
        </dl>
      </section>
    </template>

    <SavedDamageList
      v-if="savedPickerOpen"
      :account-id="account.account.id"
      @close="savedPickerOpen = false"
      @open="openSavedDamage"
      @deleted="onSavedDeleted"
    />
  </section>
</template>

<style scoped>
.damage-analysis {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
  min-width: 0;
}

.analysis-alert {
  padding: 10px 12px;
  border: 1px solid color-mix(in srgb, var(--element-pyro-primary) 40%, var(--line));
  border-radius: var(--control-radius);
  background: var(--element-pyro-light);
  color: var(--element-pyro-deep);
  font-size: var(--font-body);
  overflow-wrap: anywhere;
}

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
}

.damage-stat dt {
  color: var(--muted);
  font-size: var(--font-body);
}

.damage-stat dd {
  margin: 0;
  font-size: var(--font-dialog);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}

.critical-stat dd {
  color: var(--element-pyro-deep);
}

.expected-stat dd {
  color: var(--element-anemo-deep);
}

.analysis-switcher {
  width: min(100%, 320px);
  min-width: 0;
}

.analysis-visualizations {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
  min-width: 0;
}

.analysis-card-head,
.optimizer-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  min-width: 0;
}

.optimizer-head h2 {
  margin: 0;
  font-size: var(--font-control);
  font-weight: 700;
}

.constraint-pill,
.constraint-detected {
  display: inline-flex;
  align-items: center;
  min-height: 24px;
  padding: 0 8px;
  border-radius: var(--control-radius);
  font-size: var(--font-body);
  overflow-wrap: anywhere;
}

.analysis-optimizer {
  display: grid;
  gap: 12px;
  min-width: 0;
}

.optimizer-constraints {
  display: grid;
  gap: 12px;
  margin: 0;
  padding-top: 12px;
  border-top: 1px solid var(--line);
}

.constraint-item {
  display: grid;
  grid-template-columns: 88px minmax(0, 1fr);
  align-items: center;
  gap: 8px 16px;
  min-width: 0;
}

.constraint-item dt {
  color: var(--muted);
  font-size: var(--font-body);
  font-weight: 700;
}

.constraint-item dd {
  margin: 0;
  min-width: 0;
}

.constraint-pill {
  background: var(--element-anemo-light);
  color: var(--element-anemo-deep);
  font-weight: 700;
}

.constraint-set-control {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
}

.constraint-set-control :deep(.choice-group) {
  flex: 0 1 240px;
  min-width: min(100%, 220px);
}

.constraint-detected {
  background: var(--surface);
  border: 1px solid var(--line);
  color: var(--ink);
  font-weight: 500;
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

  .analysis-switcher {
    width: 100%;
  }

  .constraint-item {
    grid-template-columns: minmax(0, 1fr);
    gap: 6px;
  }

  .constraint-set-control :deep(.choice-group) {
    flex: 1 1 100%;
    width: 100%;
  }
}
</style>
