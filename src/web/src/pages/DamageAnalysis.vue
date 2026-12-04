<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, ref, shallowRef, toRaw, watch } from 'vue';
import type { RollTierMode } from '@leyline/engine';
import { createTalentRankReader, findBuildHit, type Build, type DamageCalculatorDocument, type StatKey } from '@leyline/schema';
import { useCalculatorEvaluation } from '../composables/use-calculator-evaluation';
import { useDamageAnalysis } from '../composables/use-damage-analysis';
import type { AccountCharacter } from '../domain/account/account';
import { calculationArtifact, resolveBuildEquipment } from '../domain/account/build-snapshot';
import { teamArtifactEntries } from '../domain/account/team-members';
import type { OptimizationCandidateView } from '../domain/analysis/types';
import { calculatorBuffChoices } from '../domain/calculator/buffs';
import { calculatorIntervals } from '../domain/calculator/conditions';
import { emptyDamageRequest } from '../domain/calculator/document';
import { buildDamageFormulaTree, damageNumber } from '../domain/calculator/factors';
import { calculatorHitChoices } from '../domain/calculator/hits';
import { formatCritical, formatExpected } from '../domain/calculator/presentation';
import { damageFamilyLabel, realElementLabel } from '../domain/shared/workbench-labels';
import { loadSavedDamage } from '../platform/saved-damage';
import { useAccountStore } from '../stores/account';
import { useArtifactCombinationsStore } from '../stores/artifact-combinations';
import { useArtifactFavoritesStore } from '../stores/artifact-favorites';
import { useCalculatorSessionStore } from '../stores/calculator-session';
import { useCharacterLoadoutsStore } from '../stores/character-loadouts';
import ArtifactOptimizerPanel from '../components/analysis/ArtifactOptimizerPanel.vue';
import BuffContributionPanel from '../components/analysis/BuffContributionPanel.vue';
import MultiplierDiffPanel from '../components/analysis/MultiplierDiffPanel.vue';
import StatGainPanel from '../components/analysis/StatGainPanel.vue';
import ArtifactSetSummary from '../components/ArtifactSetSummary.vue';
import ChoiceGroup from '../components/ChoiceGroup.vue';
import LibraryCornerOrnaments from '../components/LibraryCornerOrnaments.vue';
import LibraryEmptyState from '../components/LibraryEmptyState.vue';

const SavedDamageList = defineAsyncComponent(() => import('../components/SavedDamageList.vue'));

type AnalysisViewMode = 'visualization' | 'optimizer';

interface PreviewCandidateState {
  candidate: OptimizationCandidateView;
  document: DamageCalculatorDocument;
}

const emit = defineEmits<{ 'navigate-calculator': [] }>();

const account = useAccountStore();
const artifactCombinations = useArtifactCombinationsStore();
const artifactFavorites = useArtifactFavoritesStore();
const calculatorSession = useCalculatorSessionStore();
const characterLoadouts = useCharacterLoadoutsStore();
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

const previewCandidate = shallowRef<PreviewCandidateState>();
const actionFeedback = ref<{ kind: 'success' | 'error'; text: string }>();

const savedPickerOpen = ref(false);
const loadedSaved = shallowRef<{ id: string; document: DamageCalculatorDocument }>();
const loadingSaved = ref(false);
const loadError = ref('');
let loadRequest = 0;
let previewRequest = 0;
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
const effectiveDisplayDocument = computed(() => previewCandidate.value?.document ?? activeDocument.value);

const activeRecord = computed(() => {
  const doc = effectiveDisplayDocument.value;
  if (!doc?.recordId) return undefined;
  return doc.project.timeline.find(entry => entry.id === doc.recordId);
});

const activeActor = computed(() => {
  const doc = effectiveDisplayDocument.value;
  if (!doc) return undefined;
  return doc.project.candidate.actors.find(entry => entry.id === doc.actorId);
});

const activeHitOwner = computed(() => {
  const doc = effectiveDisplayDocument.value;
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
  previewCandidate.value || loadedSaved.value
    ? (loadingSaved.value || localWorking.value)
    : (liveSnapshot.value?.working ?? false),
);

const activeCriticalPoint = computed(() => {
  if (previewCandidate.value) {
    const recordId = previewCandidate.value.document.recordId;
    return recordId ? localCriticalResult.value?.points.find(entry => entry.id === recordId) : undefined;
  }
  if (loadedSaved.value) {
    const recordId = loadedSaved.value.document.recordId;
    return recordId ? localCriticalResult.value?.points.find(entry => entry.id === recordId) : undefined;
  }
  return liveSnapshot.value?.criticalPoint;
});

const activeExpectedPoint = computed(() => {
  if (previewCandidate.value) {
    const recordId = previewCandidate.value.document.recordId;
    return recordId ? localExpectedResult.value?.points.find(entry => entry.id === recordId) : undefined;
  }
  if (loadedSaved.value) {
    const recordId = loadedSaved.value.document.recordId;
    return recordId ? localExpectedResult.value?.points.find(entry => entry.id === recordId) : undefined;
  }
  return liveSnapshot.value?.expectedPoint;
});

const activeExpectedDisplayValue = computed(() =>
  activeExpectedPoint.value?.value ?? previewCandidate.value?.candidate.expectedDamage ?? null,
);

const baselineExpectedDamage = computed(() => {
  const doc = loadedSaved.value?.document;
  if (doc?.recordId) {
    return localExpectedResult.value?.points.find(entry => entry.id === doc.recordId)?.value ?? null;
  }
  return liveSnapshot.value?.expectedPoint?.value ?? null;
});

const entries = computed(() => teamArtifactEntries(activeActor.value?.build, account.account));
const artifacts = computed(() => {
  if (previewCandidate.value) return [...previewCandidate.value.candidate.pieces];
  return entries.value.flatMap(entry => entry.item ? [entry.item] : []);
});

const documentBuffs = computed(() => {
  const doc = effectiveDisplayDocument.value;
  const owner = activeHitOwner.value;
  const record = activeRecord.value;
  if (!doc || !owner) return [];
  const request = record?.damage ?? emptyDamageRequest();
  const timeMs = record?.timeMs ?? 0;
  const intervals = calculatorIntervals(doc.project, owner.id, timeMs, record?.id);
  return calculatorBuffChoices(doc.project, owner.id, request, timeMs, record?.id, intervals);
});

const activeBuffs = computed(() =>
  previewCandidate.value || loadedSaved.value
    ? documentBuffs.value
    : (liveSnapshot.value?.buffs ?? []),
);

const activeDamageRequest = computed(() => activeRecord.value?.damage ?? emptyDamageRequest());
const activeGuaranteedCrit = computed(() =>
  !activeStandalone.value && findBuildHit(activeHitOwner.value?.build, activeDamageRequest.value.hit)?.hit.critical === 'always',
);

const formulaTree = computed(() => {
  const real = activeCriticalPoint.value?.real ?? activeExpectedPoint.value?.real;
  const doc = effectiveDisplayDocument.value;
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
  [viewMode, effectiveDisplayDocument, activeSelectedLabel, rollTier, analysisCritMode],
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

const baseActor = computed(() => {
  const doc = activeDocument.value;
  if (!doc) return undefined;
  return doc.project.candidate.actors.find(entry => entry.id === doc.actorId);
});

const activeAccountCharacter = computed<AccountCharacter | undefined>(() => {
  const chars = account.account.characters;
  const linkedId = !loadedSaved.value ? liveSnapshot.value?.linkedConfiguration?.characterId : undefined;
  if (linkedId) {
    const linked = chars.find(entry => entry.id === linkedId);
    if (linked) return linked;
  }
  const charId = baseActor.value?.build?.character.id;
  if (charId) {
    const matched = chars.find(entry => (entry.build?.character.id ?? entry.showcase?.build.character.id ?? entry.id) === charId);
    if (matched) return matched;
  }
  const role = activeRoleName.value;
  if (role) return chars.find(entry => entry.name === role);
  return undefined;
});

const equippedByOthersIds = computed(() => {
  const selfId = activeAccountCharacter.value?.id;
  const selfCharId = baseActor.value?.build?.character.id;
  const ids = new Set<string>();
  for (const character of account.account.characters) {
    const entryCharId = character.build?.character.id ?? character.showcase?.build.character.id ?? character.id;
    if ((selfId && character.id === selfId) || (selfCharId && entryCharId === selfCharId)) continue;
    for (const artifactId of Object.values(character.equipment)) {
      if (artifactId) ids.add(artifactId);
    }
  }
  return [...ids];
});

const favoriteLevelsMap = computed<Record<string, number>>(() => {
  const map: Record<string, number> = {};
  const accountId = account.account.id;
  for (const item of account.account.artifacts) {
    const level = artifactFavorites.level(accountId, item.id);
    if (level > 0) map[item.id] = level;
  }
  return map;
});

const favoriteIds = computed(() => Object.keys(favoriteLevelsMap.value));

function cloneRawDocument(doc: DamageCalculatorDocument): DamageCalculatorDocument {
  return JSON.parse(JSON.stringify(toRaw(doc))) as DamageCalculatorDocument;
}

async function buildCandidateBuild(
  baseBuild: Build,
  pieces: OptimizationCandidateView['pieces'],
): Promise<Build> {
  const rawBase = JSON.parse(JSON.stringify(toRaw(baseBuild))) as Build;
  const accountId = account.account.id;
  const calcArtifacts: Build['artifacts'] = [];
  for (const piece of pieces) {
    if (!piece.real) throw new Error('候选取件缺少数值属性记录。');
    const source = account.account.artifacts.find(entry => entry.id === piece.id) ?? piece;
    calcArtifacts.push(calculationArtifact(toRaw(source.real!), accountId));
  }
  const resolved = await resolveBuildEquipment(calcArtifacts, { sets: rawBase.sets });
  const nextBuild: Build = {
    ...rawBase,
    artifacts: resolved.artifacts,
    sets: resolved.sets,
  };
  delete nextBuild.theoreticalSetSlots;
  return nextBuild;
}

async function compareCandidate(candidate: OptimizationCandidateView) {
  const doc = activeDocument.value;
  const targetBuild = baseActor.value?.build;
  if (!doc || !targetBuild) return;
  const token = ++previewRequest;
  actionFeedback.value = undefined;
  try {
    const nextBuild = await buildCandidateBuild(targetBuild, candidate.pieces);
    if (token !== previewRequest) return;
    const rawDoc = cloneRawDocument(doc);
    const baselineProject = cloneRawDocument(doc).project;
    const candidateDoc: DamageCalculatorDocument = {
      ...rawDoc,
      project: {
        ...rawDoc.project,
        candidate: {
          ...rawDoc.project.candidate,
          actors: rawDoc.project.candidate.actors.map(actor =>
            actor.id === doc.actorId ? { ...actor, build: nextBuild } : actor,
          ),
        },
      },
      baseline: baselineProject,
    };
    previewCandidate.value = { candidate, document: candidateDoc };
    lastAnalyzedKey = '';
    viewMode.value = 'visualization';
    if (candidateDoc.recordId) {
      await evaluate(candidateDoc, {
        onMissingPresets: () => undefined,
        onError: message => {
          if (token === previewRequest) actionFeedback.value = { kind: 'error', text: message };
        },
        onException: cause => {
          if (token === previewRequest) {
            actionFeedback.value = {
              kind: 'error',
              text: cause instanceof Error ? cause.message : '候选方案评估失败。',
            };
          }
        },
      });
    }
  } catch (cause) {
    if (token === previewRequest) {
      actionFeedback.value = {
        kind: 'error',
        text: cause instanceof Error ? cause.message : '无法加载候选对比。',
      };
    }
  }
}

async function exitPreviewComparison() {
  previewRequest++;
  previewCandidate.value = undefined;
  lastAnalyzedKey = '';
  const savedDoc = loadedSaved.value?.document;
  if (savedDoc?.recordId) {
    await evaluate(savedDoc, {
      onMissingPresets: () => undefined,
      onError: message => { loadError.value = message; },
      onException: cause => { loadError.value = cause instanceof Error ? cause.message : '伤害计算未完成。'; },
    });
  } else {
    invalidate();
  }
}

async function applyCandidate(candidate: OptimizationCandidateView) {
  const snapshot = liveSnapshot.value;
  const targetBuild = baseActor.value?.build;
  if (!targetBuild) return;
  if (!snapshot?.applyBuild) {
    actionFeedback.value = { kind: 'error', text: '请先前往伤害计算页初始化配装后再应用方案。' };
    return;
  }
  const liveActorCharId = snapshot.document.project.candidate.actors.find(a => a.id === snapshot.document.actorId)?.build?.character.id;
  if (isViewingSaved.value && liveActorCharId !== targetBuild.character.id) {
    actionFeedback.value = { kind: 'error', text: '当前查看的已存快照与计算器角色不一致，请先同步计算器后再应用。' };
    return;
  }
  try {
    const nextBuild = await buildCandidateBuild(targetBuild, candidate.pieces);
    snapshot.applyBuild(nextBuild);
    if (isViewingSaved.value) {
      syncWithCalculator();
    } else {
      previewRequest++;
      previewCandidate.value = undefined;
      lastAnalyzedKey = '';
      invalidate();
    }
    actionFeedback.value = { kind: 'success', text: `已将第 ${candidate.rank} 名方案应用到伤害计算器` };
  } catch (cause) {
    actionFeedback.value = {
      kind: 'error',
      text: cause instanceof Error ? cause.message : '应用到伤害计算器失败。',
    };
  }
}

function saveCandidateCombination(candidate: OptimizationCandidateView) {
  try {
    const items = candidate.pieces.filter(item => Boolean(item.real));
    const configured = liveSnapshot.value?.effectiveStats;
    const stats: StatKey[] = configured?.length
      ? [...configured]
      : ['critRate', 'critDamage', 'attackPercent', 'elementalMastery', 'energyRecharge'];
    const refName = activeRoleName.value || baseActor.value?.build?.character.identity.name || '';
    const saved = artifactCombinations.save(account.account, items, stats, refName);
    actionFeedback.value = {
      kind: 'success',
      text: saved.duplicate ? '账号组合库中已存在相同的 5 件圣遗物组合' : `已保存第 ${candidate.rank} 名圣遗物组合到账号`,
    };
  } catch (cause) {
    actionFeedback.value = {
      kind: 'error',
      text: cause instanceof Error ? cause.message : '保存圣遗物组合失败。',
    };
  }
}

function saveCandidateLoadout(candidate: OptimizationCandidateView) {
  const matched = activeAccountCharacter.value;
  if (!matched) {
    actionFeedback.value = { kind: 'error', text: '当前账号角色列表中尚未添加该角色，请先在账号页收录角色后再保存角色配置。' };
    return;
  }
  try {
    const equipment: AccountCharacter['equipment'] = { ...matched.equipment };
    for (const piece of candidate.pieces) {
      equipment[piece.slot] = piece.id;
    }
    const updatedCharacter: AccountCharacter = {
      ...matched,
      equipment,
    };
    const roleLabel = activeRoleName.value || matched.name;
    const baseName = `${roleLabel} 优化第${candidate.rank}名`;
    const existingNames = new Set(
      characterLoadouts.loadouts
        .filter(entry => entry.accountId === account.account.id && entry.characterId === matched.id)
        .map(entry => entry.name),
    );
    let finalName = baseName;
    let suffix = 2;
    while (existingNames.has(finalName)) {
      finalName = `${baseName} (${suffix++})`;
    }
    characterLoadouts.save(finalName, account.account, updatedCharacter);
    actionFeedback.value = { kind: 'success', text: `已保存为角色配置「${finalName}」` };
  } catch (cause) {
    actionFeedback.value = {
      kind: 'error',
      text: cause instanceof Error ? cause.message : '保存角色配置失败。',
    };
  }
}

function formatPreviewDelta(candidate: OptimizationCandidateView): string {
  if (candidate.delta == null || candidate.deltaPercent == null) return '';
  const sign = candidate.delta > 0 ? '+' : '';
  const pct = candidate.deltaPercent * 100;
  const normalized = Math.abs(pct) < 0.005 ? 0 : pct;
  return `${sign}${formatExpected(candidate.delta)}（${sign}${normalized.toFixed(2)}%）`;
}

watch(
  [() => activeDocument.value?.actorId, () => activeDocument.value?.recordId],
  ([actorId, recordId], [prevActorId, prevRecordId]) => {
    if (actorId === prevActorId && recordId === prevRecordId) return;
    previewRequest++;
    previewCandidate.value = undefined;
    actionFeedback.value = undefined;
    lastAnalyzedKey = '';
  },
);

function syncWithCalculator() {
  loadRequest++;
  previewRequest++;
  loadingSaved.value = false;
  loadedSaved.value = undefined;
  previewCandidate.value = undefined;
  actionFeedback.value = undefined;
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
  previewRequest++;
  previewCandidate.value = undefined;
  actionFeedback.value = undefined;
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
    <p
      v-if="actionFeedback"
      :class="actionFeedback.kind === 'error' ? 'analysis-alert' : 'analysis-notice'"
      :role="actionFeedback.kind === 'error' ? 'alert' : 'status'"
    >{{ actionFeedback.text }}</p>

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
              :title="activeExpectedDisplayValue != null ? '精确值：' + damageNumber(activeExpectedDisplayValue) : undefined"
            >{{ formatExpected(activeExpectedDisplayValue) }}</dd>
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
        <section v-if="previewCandidate" class="library-section preview-banner" aria-label="候选方案对比">
          <div class="preview-meta">
            <strong class="preview-title">正在对比第 {{ previewCandidate.candidate.rank }} 名候选方案</strong>
            <span class="preview-stat">
              期望伤害 {{ formatExpected(previewCandidate.candidate.expectedDamage) }}
              <template v-if="formatPreviewDelta(previewCandidate.candidate)">
                {{ ' ' }}{{ formatPreviewDelta(previewCandidate.candidate) }}
              </template>
            </span>
          </div>
          <div class="preview-actions">
            <button
              type="button"
              class="ui-action soft"
              data-accent="anemo"
              data-size="md"
              @click="applyCandidate(previewCandidate.candidate)"
            >应用到计算器</button>
            <button
              type="button"
              class="ui-action soft"
              data-accent="hydro"
              data-size="md"
              @click="exitPreviewComparison"
            >退出对比</button>
          </div>
        </section>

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
          :diff="analysisResult?.multiplierDiff ?? previewCandidate?.candidate.multiplierDiff"
          :formula-tree="formulaTree"
          :loading="analysisLoading"
        />
      </div>

      <ArtifactOptimizerPanel
        v-show="viewMode === 'optimizer'"
        :key="`${account.account.id}:${loadedSaved?.id ?? 'live'}`"
        :document="activeDocument"
        :inventory="account.account.artifacts"
        :actor-id="activeDocument?.actorId"
        :equipped-by-others-ids="equippedByOthersIds"
        :favorite-ids="favoriteIds"
        :favorite-levels="favoriteLevelsMap"
        :artifact-main="baseActor?.build?.artifactMain"
        :baseline-expected-damage="baselineExpectedDamage"
        @compare="compareCandidate"
        @apply="applyCandidate"
        @save-combination="saveCandidateCombination"
        @save-loadout="saveCandidateLoadout"
      />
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

.analysis-notice {
  padding: 10px 12px;
  border: 1px solid color-mix(in srgb, var(--element-anemo-primary) 40%, var(--line));
  border-radius: var(--control-radius);
  background: var(--element-anemo-light);
  color: var(--element-anemo-deep);
  font-size: var(--font-body);
  overflow-wrap: anywhere;
}

.preview-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 16px;
  border-color: color-mix(in srgb, var(--element-hydro-primary) 45%, var(--line));
  background: color-mix(in srgb, var(--element-hydro-light) 55%, var(--surface-raised));
}

.preview-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 14px;
  min-width: 0;
}

.preview-title {
  color: var(--element-hydro-deep);
  font-size: var(--font-control);
}

.preview-stat {
  color: var(--ink);
  font-size: var(--font-body);
  font-variant-numeric: tabular-nums;
}

.preview-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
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
}
</style>
