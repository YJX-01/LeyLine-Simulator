import { computed, onBeforeUnmount, onDeactivated, ref, shallowRef, watch, type ComputedRef } from 'vue';
import type { DamageCalculatorDocument } from '@leyline/schema';
import { syncCalculatorDocumentBuiltins } from '../../entities/combat/project/hydration';
import { realElementLabel } from '../../shared/lib/workbench-labels';
import {
  deleteCalculatorDraft,
  getCalculatorDraft,
  hydrateAxisRecoveries,
  setCalculatorDraft,
} from '../../entities/account/storage/account-vault';
import {
  loadSavedDamage,
  packCalculatorDraftContent,
  parseCalculatorDraftContent,
  saveDamageSnapshot,
} from '../../entities/account/storage/saved-damage';
import { useUnsavedChanges } from '../../shared/overlays/use-unsaved-changes';
import type { useCalculatorEvaluation } from '../../entities/combat/ui/use-calculator-evaluation';
import type { CalculatorDraftRefs, useCalculatorState } from './use-calculator-state';

const STAGE_DEBOUNCE_MS = 400;

/** Manage calculator document signatures, dirty checks, auto-staging, and saved-list persistence. */
export function useCalculatorPersistence(options: {
  accountId: ComputedRef<string>;
  isCurrentSession: () => boolean;
  draft: CalculatorDraftRefs;
  state: Pick<
    ReturnType<typeof useCalculatorState>,
    'roleName' | 'selectedLabel' | 'standalone' | 'criticalPoint' | 'expectedPoint'
  >;
  evaluation: Pick<
    ReturnType<typeof useCalculatorEvaluation>,
    'result' | 'waitForCalculation' | 'isCalculating'
  >;
  actions: {
    prepareDocument: () => DamageCalculatorDocument | undefined;
    install: (next: DamageCalculatorDocument, saved?: boolean) => void;
    calculate: () => Promise<void>;
    showError: (cause: unknown) => void;
  };
}) {
  const { accountId, isCurrentSession } = options;
  const { document, damage, enemy, hitTime, error, picker } = options.draft;
  const { roleName, selectedLabel, standalone, criticalPoint, expectedPoint } = options.state;
  const { result, waitForCalculation, isCalculating } = options.evaluation;
  const { prepareDocument, install, calculate, showError } = options.actions;

  const savedSignature = ref('');
  const listed = shallowRef<{ id: string; accountId: string; signature: string }>();
  const savingDamage = ref(false);
  let sourceRead = 0;
  let stageTimer: ReturnType<typeof setTimeout> | undefined;
  let hydrated = false;
  let disposed = false;
  let lastStagedKey = '';

  const documentSignature = computed(() => JSON.stringify(document.value ?? null));
  const signature = () => documentSignature.value + '\n' + JSON.stringify([damage.value, enemy.value, hitTime.value]);
  const dirty = computed(() => !!document.value && signature() !== savedSignature.value);
  const unsaved = useUnsavedChanges(dirty);

  function computeStageKey(): string {
    return `${accountId.value}\n${listed.value?.id ?? ''}\n${dirty.value ? '1' : '0'}\n${signature()}`;
  }

  function clearStageTimer() {
    if (stageTimer !== undefined) {
      clearTimeout(stageTimer);
      stageTimer = undefined;
    }
  }

  function stageDraftNow() {
    clearStageTimer();
    if (disposed || !isCurrentSession() || !document.value) return;
    const key = computeStageKey();
    if (key === lastStagedKey) return;
    try {
      const next = prepareDocument();
      if (!next) return;
      const content = packCalculatorDraftContent({
        document: next,
        savedDamageId: listed.value?.id ?? null,
        saved: !dirty.value,
      });
      setCalculatorDraft(accountId.value, content);
      lastStagedKey = key;
    } catch {
      /* Ignore transient incomplete draft states during editing. */
    }
  }

  function scheduleStageDraft() {
    clearStageTimer();
    if (disposed || !hydrated || !isCurrentSession() || !document.value) return;
    stageTimer = setTimeout(() => {
      stageTimer = undefined;
      stageDraftNow();
    }, STAGE_DEBOUNCE_MS);
  }

  function clearStagedDraft() {
    clearStageTimer();
    lastStagedKey = '';
    if (isCurrentSession()) deleteCalculatorDraft(accountId.value);
  }

  async function restoreStagedDraft() {
    await hydrateAxisRecoveries();
    hydrated = true;
    if (disposed || !isCurrentSession()) return;
    if (document.value) {
      scheduleStageDraft();
      return;
    }
    const raw = getCalculatorDraft(accountId.value);
    if (!raw) return;
    try {
      const parsed = parseCalculatorDraftContent(raw);
      const { document: synced, updated } = await syncCalculatorDocumentBuiltins(parsed.document);
      if (disposed || !isCurrentSession() || document.value) return;
      install(synced, parsed.saved);
      if (parsed.savedDamageId && parsed.saved) {
        listed.value = { id: parsed.savedDamageId, accountId: accountId.value, signature: signature() };
      }
      lastStagedKey = updated ? '' : computeStageKey();
      if (updated) scheduleStageDraft();
      if (synced.recordId) void calculate();
    } catch {
      lastStagedKey = '';
      if (isCurrentSession()) deleteCalculatorDraft(accountId.value);
    }
  }

  watch([document, damage, enemy, hitTime, savedSignature], () => {
    scheduleStageDraft();
  }, { deep: true });

  const handleVisibilityChange = () => {
    if (typeof window !== 'undefined' && window.document?.visibilityState === 'hidden') stageDraftNow();
  };
  const handlePageUnload = () => {
    stageDraftNow();
  };
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('pagehide', handlePageUnload);
    window.addEventListener('beforeunload', handlePageUnload);
    window.document?.addEventListener('visibilitychange', handleVisibilityChange);
  }

  onDeactivated(() => {
    stageDraftNow();
  });

  onBeforeUnmount(() => {
    stageDraftNow();
    disposed = true;
    clearStageTimer();
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('pagehide', handlePageUnload);
      window.removeEventListener('beforeunload', handlePageUnload);
      window.document?.removeEventListener('visibilitychange', handleVisibilityChange);
    }
  });

  function markReset(saved = false) {
    sourceRead++;
    listed.value = undefined;
    savedSignature.value = saved ? signature() : '';
  }

  function markSaved(saved: boolean) {
    savedSignature.value = saved ? signature() : '';
  }

  function bumpSourceRead() {
    return ++sourceRead;
  }

  function getSourceRead() {
    return sourceRead;
  }

  function clearListedIfMatch(id: string) {
    if (listed.value?.id !== id) return;
    listed.value = undefined;
    savedSignature.value = '';
    stageDraftNow();
  }

  async function saveDamage() {
    if (!document.value || !selectedLabel.value || savingDamage.value) return false;
    savingDamage.value = true;
    error.value = '';
    try {
      if (isCalculating()) {
        await waitForCalculation();
      } else if (!result.value) {
        await calculate();
      }
      if (!result.value) return false;
      const next = prepareDocument()!;
      const before = signature();
      const ownerAccountId = accountId.value;
      if (before === listed.value?.signature && ownerAccountId === listed.value?.accountId) return true;
      const criticalValue = criticalPoint.value?.value ?? undefined;
      const expectedValue = expectedPoint.value?.value ?? undefined;
      const value = expectedValue ?? criticalValue;
      const id = await saveDamageSnapshot({
        accountId: ownerAccountId,
        name: [
          roleName.value,
          selectedLabel.value,
          ...(standalone.value?.family === 'swirl' ? [realElementLabel(standalone.value.element)] : []),
        ].join(' / '),
        team: next.team?.name,
        value,
        criticalValue,
        expectedValue,
      }, next);
      if (signature() !== before) return false;
      listed.value = { id, accountId: ownerAccountId, signature: before };
      savedSignature.value = before;
      stageDraftNow();
      return true;
    } catch (cause) {
      error.value = cause instanceof DOMException && cause.name === 'QuotaExceededError'
        ? '本机存储空间不足，请清理旧记录或通过账号页导出备份。'
        : '伤害未能保存。' + (cause instanceof Error ? cause.message : '');
      return false;
    } finally {
      savingDamage.value = false;
    }
  }

  function reopenDamage(id: string) {
    picker.value = undefined;
    unsaved.requestLeave(async () => {
      const read = bumpSourceRead();
      const before = signature();
      const ownerAccountId = accountId.value;
      try {
        const next = await loadSavedDamage(id);
        if (read !== sourceRead || signature() !== before) return;
        install(next, true);
        if (next.recordId) void calculate();
        savedSignature.value = signature();
        listed.value = { id, accountId: ownerAccountId, signature: savedSignature.value };
        stageDraftNow();
      } catch (cause) {
        if (read === sourceRead) showError(cause);
      }
    });
  }

  return {
    savedSignature,
    listed,
    savingDamage,
    documentSignature,
    signature,
    dirty,
    ...unsaved,
    markReset,
    markSaved,
    bumpSourceRead,
    getSourceRead,
    clearListedIfMatch,
    stageDraftNow,
    clearStagedDraft,
    restoreStagedDraft,
    saveDamage,
    reopenDamage,
  };
}
