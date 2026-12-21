import { computed, ref, shallowRef, type ComputedRef, type Ref, type ShallowRef } from 'vue';
import type { AxisResponse, DamageCalculatorDocument, DamageRequest, Enemy, Project, ProjectReaction } from '@leyline/schema';
import {
  calculatorRequest,
  openDamageCalculatorFile,
} from '../../domain/calculator';
import { packDocument } from '../../domain/shared/content-document';
import { downloadJson } from '../../domain/shared/download';
import { realElementLabel } from '../../domain/shared/workbench-labels';
import { loadSavedDamage, saveDamageSnapshot } from '../../platform/saved-damage';
import { useUnsavedChanges } from '../ui/use-unsaved-changes';

type EvaluationPoint = AxisResponse['result']['points'][number];

export interface UseCalculatorPersistenceOptions {
  accountId: ComputedRef<string>;
  document: ShallowRef<DamageCalculatorDocument | undefined>;
  damage: Ref<DamageRequest>;
  enemy: Ref<Enemy>;
  hitTime: Ref<number>;
  actor: ComputedRef<Project['candidate']['actors'][number] | undefined>;
  roleName: ComputedRef<string | undefined>;
  selectedLabel: ComputedRef<string>;
  standalone: ComputedRef<ProjectReaction | undefined>;
  result: ComputedRef<AxisResponse['result'] | undefined>;
  criticalPoint: ComputedRef<EvaluationPoint | undefined>;
  expectedPoint: ComputedRef<EvaluationPoint | undefined>;
  error: Ref<string>;
  prepareDocument: () => DamageCalculatorDocument | undefined;
  install: (next: DamageCalculatorDocument, saved?: boolean) => void;
  calculate: () => Promise<void>;
  waitForCalculation: () => Promise<void>;
  isCalculating: () => boolean;
  showError: (cause: unknown) => void;
  closePicker: () => void;
}

/** Manage calculator document signatures, dirty checks, file/snapshot persistence, and content updates. */
export function useCalculatorPersistence(options: UseCalculatorPersistenceOptions) {
  const {
    accountId,
    document,
    damage,
    enemy,
    hitTime,
    actor,
    roleName,
    selectedLabel,
    standalone,
    result,
    criticalPoint,
    expectedPoint,
    error,
    prepareDocument,
    install,
    calculate,
    waitForCalculation,
    isCalculating,
    showError,
    closePicker,
  } = options;

  const savedSignature = ref('');
  const listed = shallowRef<{ id: string; accountId: string; signature: string }>();
  const savingDamage = ref(false);
  let sourceRead = 0;

  const documentSignature = computed(() => JSON.stringify(document.value ?? null));
  const signature = () => documentSignature.value + '\n' + JSON.stringify([damage.value, enemy.value, hitTime.value]);
  const dirty = computed(() => !!document.value && signature() !== savedSignature.value);
  const unsaved = useUnsavedChanges(dirty);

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
    if (listed.value?.id === id) listed.value = undefined;
  }

  async function save() {
    error.value = '';
    try {
      await waitForCalculation();
      const next = prepareDocument();
      if (!next) return false;
      calculatorRequest(next, 0);
      if (JSON.stringify(document.value) !== JSON.stringify(next)) document.value = next;
      downloadJson(packDocument('damage-calculator', next), '伤害计算.json');
      savedSignature.value = signature();
      return true;
    } catch (cause) {
      showError(cause);
      return false;
    }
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
      return true;
    } catch (cause) {
      error.value = cause instanceof DOMException && cause.name === 'QuotaExceededError'
        ? '本机存储空间不足，可导出计算文件。'
        : '伤害未能保存。' + (cause instanceof Error ? cause.message : '');
      return false;
    } finally {
      savingDamage.value = false;
    }
  }

  function reopenDamage(id: string) {
    closePicker();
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
      } catch (cause) {
        if (read === sourceRead) showError(cause);
      }
    });
  }

  async function openFile(event: Event) {
    const input = event.target as HTMLInputElement;
    const selected = input.files?.[0];
    input.value = '';
    if (!selected) return;
    const read = bumpSourceRead();
    try {
      if (selected.size > 8 * 1024 * 1024) throw new Error('计算文件超过8 MiB。');
      const opened = await openDamageCalculatorFile(await selected.text());
      if (read !== sourceRead) return;
      install(opened, true);
      if (document.value?.recordId) void calculate();
      savedSignature.value = signature();
    } catch (cause) {
      if (read === sourceRead) showError(cause);
    }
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
    save,
    saveDamage,
    reopenDamage,
    openFile,
  };
}
