import { createDefaultEnemy } from '@leyline/engine';
import type { DamageCalculatorDocument, DamageRequest } from '@leyline/schema';
import { computed, onActivated, onBeforeUnmount, ref, shallowRef, watch, watchEffect } from 'vue';
import { equipmentConfigurationLabel } from '../../entities/account/model/loadouts';
import { emptyDamageRequest, resolveDamagePresentation } from '../../entities/combat';
import { downloadJsonText } from '../../shared/lib/download';
import { useAccountStore } from '../../entities/account/stores/account';
import { useAccountSessionGuard } from '../../entities/account/stores/account-lifecycle';
import { useCharacterLoadoutsStore } from '../../entities/account/stores/character-loadouts';
import { useCalculatorSessionStore } from '../../entities/project/stores/calculator-session';
import { useErrorToast } from '../../shared/ui/use-error-toast';
import { useCalculatorActions } from './use-calculator-actions';
import { useCalculatorEvaluation } from '../../entities/combat/ui/use-calculator-evaluation';
import { useCalculatorHitConditions } from './use-calculator-hit-conditions';
import { useCalculatorPersistence } from './use-calculator-persistence';
import { useCalculatorSources, type CalculatorPicker } from '../../entities/project/ui/use-calculator-sources';
import { useCalculatorState, type CalculatorDraftRefs } from './use-calculator-state';

/** Assemble calculator draft refs, evaluation, state, hit conditions, persistence, actions, sources, and session sync. */
export function useDamageCalculator(ownerAccountId: string) {
  const account = useAccountStore();
  const loadouts = useCharacterLoadoutsStore();
  const calculatorSession = useCalculatorSessionStore();
  const isCurrentSession = useAccountSessionGuard(ownerAccountId);
  const draft: CalculatorDraftRefs = {
    document: shallowRef<DamageCalculatorDocument>(),
    damage: ref<DamageRequest>(emptyDamageRequest()),
    enemy: ref(createDefaultEnemy(100)),
    hitTime: ref(0),
    error: ref(''),
    unreadDocument: ref(''),
    picker: ref<CalculatorPicker>(),
  };

  useErrorToast(draft.error, {
    action: () => draft.unreadDocument.value
      ? { label: '另存原文', run: () => downloadJsonText(draft.unreadDocument.value, '计算文件原文.json') }
      : undefined,
  });

  const evaluation = useCalculatorEvaluation();
  const state = useCalculatorState({ account, draft, evaluation });
  const conditions = useCalculatorHitConditions({
    draft,
    state,
    onCalculate: () => { void actions.calculate(); },
  });

  const damageVisual = computed(() =>
    resolveDamagePresentation({
      element: conditions.hitElement.value,
      reaction: draft.damage.value.reaction,
      real: state.criticalPoint.value?.real ?? state.expectedPoint.value?.real,
      standalone: state.standalone.value,
    }),
  );

  watch(draft.document, (next, prev) => {
    evaluation.invalidate({
      preserveResults: Boolean(next?.recordId && prev?.recordId && next.actorId === prev.actorId),
    });
  }, { flush: 'sync' });
  watch([draft.damage, draft.enemy, draft.hitTime], () => {
    evaluation.invalidate({ preserveResults: Boolean(draft.document.value?.recordId) });
  }, { deep: true, flush: 'sync' });

  const persistence = useCalculatorPersistence({
    accountId: computed(() => ownerAccountId),
    draft,
    state,
    evaluation,
    actions: {
      prepareDocument: () => actions.prepareDocument(),
      install: (next, saved) => actions.install(next, saved),
      calculate: () => actions.calculate(),
      showError: cause => actions.showError(cause),
    },
  });

  const actions = useCalculatorActions({
    draft,
    state,
    reaction: conditions,
    evaluation,
    persistence,
    sources: {
      clearActorLink: () => sources.clearActorLink(),
      clearPendingTeam: () => sources.clearPendingTeam(),
      clearSourceState: () => sources.clearSourceState(),
    },
  });

  const sources = useCalculatorSources({
    stores: { account, loadouts },
    draft: { document: draft.document, damage: draft.damage, hitTime: draft.hitTime },
    feedback: { error: draft.error, picker: draft.picker },
    target: state,
    persistence,
    actions,
  });

  const configurationName = computed(() => {
    const build = state.actor.value?.build;
    return build && equipmentConfigurationLabel(
      state.artifactEntries.value.flatMap(entry => entry.item ?? []),
      sources.effectiveStats(build.character.identity.name),
      build.sets,
      state.basis.value,
      build.weapon?.name ?? '未配武器',
    );
  });

  watchEffect(() => {
    if (!isCurrentSession() || account.account.id !== ownerAccountId) return;
    const current = draft.document.value;
    if (!current) {
      calculatorSession.clearSnapshot(ownerAccountId);
      return;
    }
    let prepared = current;
    try {
      prepared = actions.prepareSessionDocument() ?? current;
    } catch {
      /* keep latest valid document snapshot */
    }
    calculatorSession.publish({
      accountId: ownerAccountId,
      document: prepared,
      selectedLabel: state.selectedLabel.value,
      roleName: state.roleName.value,
      teamName: sources.selectedTeam.value?.name,
      standalone: state.standalone.value,
      buffs: state.buffs.value,
      criticalPoint: state.criticalPoint.value,
      expectedPoint: state.expectedPoint.value,
      working: evaluation.working.value,
      effectiveStats: sources.effectiveStats(state.character.value?.name ?? ''),
      linkedConfiguration: sources.linkedConfiguration.value,
    });
  });

  watch(isCurrentSession, active => {
    if (active) return;
    actions.clearCalculation();
    evaluation.disposeWorker();
  }, { flush: 'sync' });

  function applyPendingCalculatorImport() {
    if (!isCurrentSession()) return;
    const imported = calculatorSession.consumePendingImport(ownerAccountId);
    if (!imported) return;
    persistence.requestLeave(() => {
      if (!isCurrentSession()) return;
      actions.install(imported, false);
      if (imported.recordId) void actions.calculate();
    });
  }

  function applyPendingCalculatorBuild() {
    if (!isCurrentSession()) return;
    const build = calculatorSession.consumePendingBuild(ownerAccountId);
    if (build) sources.applyBuild(build);
  }

  watch(() => calculatorSession.pendingImport?.seq, applyPendingCalculatorImport, { immediate: true });
  onActivated(applyPendingCalculatorImport);

  watch(() => calculatorSession.pendingBuild?.seq, applyPendingCalculatorBuild, { immediate: true, flush: 'sync' });
  onActivated(applyPendingCalculatorBuild);

  onBeforeUnmount(() => {
    if (isCurrentSession()) calculatorSession.clearSnapshot(ownerAccountId);
  });

  return {
    document: draft.document,
    damage: draft.damage,
    enemy: draft.enemy,
    picker: draft.picker,
    evaluation,
    state,
    conditions,
    persistence,
    actions,
    sources,
    damageVisual,
    configurationName,
  };
}
