import { computed, onBeforeUnmount, onDeactivated, ref, shallowRef, watch } from 'vue';
import type { RollTierMode } from '@leyline/engine';
import { findBuildHit, type DamageCalculatorDocument, type StatKey } from '@leyline/schema';
import { useCalculatorEvaluation } from '../../composables/use-calculator-evaluation';
import { useDamageAnalysis } from '../../composables/use-damage-analysis';
import type { AccountCharacter } from '../../domain/account/account';
import { teamArtifactEntries } from '../../domain/account/team-members';
import type { OptimizationCandidateView } from '../../domain/analysis/types';
import { calculatorBuffChoices } from '../../domain/calculator/buffs';
import {
  calculatorHitElement,
  calculatorIntervals,
  calculatorOnFieldActor,
  emptyDamageRequest,
  resolveDamagePresentation,
} from '../../domain/calculator';
import { buildDamageFormulaTree } from '../../domain/calculator/factors';
import { realElementLabel } from '../../domain/shared/workbench-labels';
import { loadSavedDamage } from '../../platform/saved-damage';
import { useAccountStore } from '../../stores/account';
import { useArtifactCombinationsStore } from '../../stores/artifact-combinations';
import { useArtifactFavoritesStore } from '../../stores/artifact-favorites';
import { useCalculatorSessionStore } from '../../stores/calculator-session';
import { useCharacterLoadoutsStore } from '../../stores/character-loadouts';
import {
  buildCandidateBuild,
  collectEquippedByOthersIds,
  createCandidateComparisonDocument,
  deriveSavedDamageContext,
  nextUniqueLoadoutName,
  resolveActiveAccountCharacter,
} from './damage-analysis-helpers';

export type AnalysisViewMode = 'visualization' | 'optimizer';

export interface PreviewCandidateState {
  candidate: OptimizationCandidateView;
  document: DamageCalculatorDocument;
}

export interface ActionFeedback {
  kind: 'success' | 'error';
  text: string;
}

export interface UseDamageAnalysisPageOptions {
  initialMode?: AnalysisViewMode;
  onShowVisualization?: () => void;
}

/** Coordinate live calculator bridge, saved snapshot loading, visualization worker, and optimizer writeback actions. */
export function useDamageAnalysisPage(scopedAccountId?: string, options?: UseDamageAnalysisPageOptions) {
  const account = useAccountStore();
  const ownerAccountId = scopedAccountId || account.account.id;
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

  const viewMode = ref<AnalysisViewMode>(options?.initialMode ?? 'visualization');
  const rollTier = ref<RollTierMode>('average');
  const analysisCritMode = ref<'expected' | 'critical'>('expected');

  const previewCandidate = shallowRef<PreviewCandidateState>();
  const actionFeedback = ref<ActionFeedback>();

  const savedPickerOpen = ref(false);
  const loadedSaved = shallowRef<{ id: string; document: DamageCalculatorDocument }>();
  const loadingSaved = ref(false);
  const loadError = ref('');

  let loadRequest = 0;
  let previewRequest = 0;
  let lastAnalyzedKey = '';

  onDeactivated(() => {
    savedPickerOpen.value = false;
  });

  onBeforeUnmount(() => {
    disposeWorker();
    disposeVisualization();
  });

  const liveSnapshot = computed(() => calculatorSession.snapshotFor(ownerAccountId));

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
    return doc ? deriveSavedDamageContext(doc, activeRecord.value, activeHitOwner.value, activeActor.value) : undefined;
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
    const localDoc = previewCandidate.value?.document ?? loadedSaved.value?.document;
    if (localDoc) {
      return localDoc.recordId
        ? localCriticalResult.value?.points.find(entry => entry.id === localDoc.recordId)
        : undefined;
    }
    return liveSnapshot.value?.criticalPoint;
  });

  const activeExpectedPoint = computed(() => {
    const localDoc = previewCandidate.value?.document ?? loadedSaved.value?.document;
    if (localDoc) {
      return localDoc.recordId
        ? localExpectedResult.value?.points.find(entry => entry.id === localDoc.recordId)
        : undefined;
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
  const activeSelectedBinding = computed(() =>
    !activeStandalone.value ? findBuildHit(activeHitOwner.value?.build, activeDamageRequest.value.hit) : undefined,
  );
  const activeGuaranteedCrit = computed(() =>
    !activeStandalone.value && activeSelectedBinding.value?.hit.critical === 'always',
  );
  const activeDamageVisual = computed(() => {
    const doc = effectiveDisplayDocument.value;
    const record = activeRecord.value;
    const owner = activeHitOwner.value;
    const selected = activeSelectedBinding.value;
    let resolvedElement = activeStandalone.value?.element ?? selected?.hit.element;
    if (!activeStandalone.value && selected && doc && owner) {
      const timeMs = record?.timeMs ?? 0;
      if (selected.hit.coordinated) {
        const dealer = calculatorOnFieldActor(doc.project, activeDamageRequest.value, timeMs, record?.id);
        resolvedElement = dealer?.build?.character.identity.element ?? dealer?.element ?? resolvedElement;
      } else {
        resolvedElement = calculatorHitElement(
          doc.project,
          activeDamageRequest.value,
          selected,
          owner.id,
          timeMs,
          record?.id,
        ) ?? resolvedElement;
      }
    }
    return resolveDamagePresentation({
      element: resolvedElement,
      reaction: activeDamageRequest.value.reaction,
      real: activeCriticalPoint.value?.real ?? activeExpectedPoint.value?.real,
      standalone: activeStandalone.value,
    });
  });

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
      if (account.account.id !== ownerAccountId) return;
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

  const activeAccountCharacter = computed(() =>
    resolveActiveAccountCharacter(
      account.account.characters,
      !loadedSaved.value ? liveSnapshot.value?.linkedConfiguration?.characterId : undefined,
      baseActor.value?.build?.character.id,
      activeRoleName.value,
    ),
  );

  const equippedByOthersIds = computed(() =>
    collectEquippedByOthersIds(
      account.account.characters,
      activeAccountCharacter.value?.id,
      baseActor.value?.build?.character.id,
    ),
  );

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

  async function compareCandidate(candidate: OptimizationCandidateView) {
    const doc = activeDocument.value;
    const targetBuild = baseActor.value?.build;
    if (!doc || !targetBuild) return;
    const token = ++previewRequest;
    actionFeedback.value = undefined;
    try {
      const nextBuild = await buildCandidateBuild(targetBuild, candidate.pieces, account.account.artifacts, account.account.id);
      if (token !== previewRequest) return;
      const candidateDoc = createCandidateComparisonDocument(doc, nextBuild);
      previewCandidate.value = { candidate, document: candidateDoc };
      lastAnalyzedKey = '';
      viewMode.value = 'visualization';
      options?.onShowVisualization?.();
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
      const nextBuild = await buildCandidateBuild(targetBuild, candidate.pieces, account.account.artifacts, account.account.id);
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
      const updatedCharacter: AccountCharacter = { ...matched, equipment };
      const roleLabel = activeRoleName.value || matched.name;
      const existingNames = new Set(
        characterLoadouts.loadouts
          .filter(entry => entry.accountId === account.account.id && entry.characterId === matched.id)
          .map(entry => entry.name),
      );
      const finalName = nextUniqueLoadoutName(`${roleLabel} 优化第${candidate.rank}名`, existingNames);
      characterLoadouts.save(finalName, account.account, updatedCharacter);
      actionFeedback.value = { kind: 'success', text: `已保存为角色配置「${finalName}」` };
    } catch (cause) {
      actionFeedback.value = {
        kind: 'error',
        text: cause instanceof Error ? cause.message : '保存角色配置失败。',
      };
    }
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

  return {
    account,
    viewMode,
    rollTier,
    analysisCritMode,
    analysisLoading,
    analysisError,
    analysisResult,
    previewCandidate,
    actionFeedback,
    savedPickerOpen,
    loadedSaved,
    loadingSaved,
    loadError,
    liveSnapshot,
    isViewingSaved,
    activeDocument,
    activeSelectedLabel,
    activeRoleName,
    activeTeamName,
    standaloneElementLabel,
    activeWorking,
    activeCriticalPoint,
    activeExpectedDisplayValue,
    activeDamageVisual,
    baselineExpectedDamage,
    artifacts,
    formulaTree,
    baseActor,
    equippedByOthersIds,
    favoriteLevelsMap,
    favoriteIds,
    compareCandidate,
    exitPreviewComparison,
    applyCandidate,
    saveCandidateCombination,
    saveCandidateLoadout,
    syncWithCalculator,
    openSavedDamage,
    onSavedDeleted,
  };
}
