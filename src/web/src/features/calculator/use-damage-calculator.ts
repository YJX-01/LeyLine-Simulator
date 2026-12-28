import {
  SINGLE_CONTRIBUTOR_LUNAR_ELEMENTS,
  clonePlain,
  createDefaultEnemy,
  missingCalculatorPresets,
  reconcileCalculatorHitState,
  type SingleContributorReaction,
} from '@leyline/engine';
import { getReactionCalculationBundle, stellarSwirlCoefficients } from '@leyline/game-data';
import {
  canonicalJson as fileSignature,
  damageCalculatorSchema,
  definitionKey,
  findBuildHit,
  isTransformative,
  putHitFact,
  subjectFacts,
  type DamageCalculatorDocument,
  type DamageRequest,
  type Project,
} from '@leyline/schema';
import { computed, onActivated, onBeforeUnmount, ref, shallowRef, watch, watchEffect, type ShallowRef } from 'vue';
import { equipmentConfigurationLabel } from '../../entities/account/model/loadouts';
import { useAccountStore } from '../../entities/account/stores/account';
import { useAccountSessionGuard } from '../../entities/account/stores/account-lifecycle';
import { useCharacterLoadoutsStore } from '../../entities/account/stores/character-loadouts';
import {
  applyCalculatorBuffs,
  defaultTransformativeElement,
  emptyDamageRequest,
  resolveDamagePresentation,
  syncCalculatorDocumentDraft,
  type CalculatorHitChoice,
} from '../../entities/combat';
import { addSingleContributorReaction } from '../../entities/combat/project/mutations';
import { useCalculatorEvaluation, type CalculatorEvaluationHooks } from '../../entities/combat/ui/use-calculator-evaluation';
import { useCalculatorSessionStore } from '../../entities/project/stores/calculator-session';
import { useCalculatorSources, type CalculatorPicker } from '../../entities/project/ui/use-calculator-sources';
import { DocumentReadError } from '../../shared/lib/content-document';
import { downloadJsonText } from '../../shared/lib/download';
import { useErrorToast } from '../../shared/overlays/use-error-toast';
import { useCalculatorHitConditions } from './use-calculator-hit-conditions';
import { useCalculatorPersistence } from './use-calculator-persistence';
import { useCalculatorState, type CalculatorDraftRefs } from './use-calculator-state';

function prepareSessionDraft(
  current: DamageCalculatorDocument | undefined,
  damage: DamageRequest,
  enemy: Project['enemy'],
  hitTimeSec: number,
): DamageCalculatorDocument | undefined {
  if (!current || !enemy) return undefined;
  const cloned: DamageCalculatorDocument = {
    ...current,
    project: { ...current.project, timeline: current.project.timeline.map(entry => ({ ...entry })) },
  };
  return syncCalculatorDocumentDraft({ document: cloned, damage: clonePlain(damage), enemy: clonePlain(enemy), hitTimeSec });
}

function resolveMissingPresetDraft(
  damage: DamageRequest,
  factFields: ReturnType<typeof useCalculatorState>['factFields']['value'],
  missing: Parameters<typeof missingCalculatorPresets>[2],
  ownerId: string,
): DamageRequest | undefined {
  const presets = missingCalculatorPresets(damage.facts, factFields, missing, ownerId);
  if (!presets.length) return undefined;
  const nextDraft: DamageRequest = clonePlain(damage);
  for (const preset of presets) putHitFact(nextDraft.facts ??= [], preset.subject, preset.key, preset.value, 'preset');
  return nextDraft;
}

function parseInstalledDocument(
  next: DamageCalculatorDocument,
  saved: boolean,
  previous: DamageCalculatorDocument | undefined,
  previousBuild: Project['candidate']['actors'][number]['build'],
) {
  let parsed = damageCalculatorSchema.parse(next);
  let record = parsed.project.timeline.find(entry => entry.id === parsed.recordId);
  if (!parsed.baseline && record?.damage) {
    const reconciled = reconcileCalculatorHitState(parsed.project, record.actor, record.damage, record.timeMs, record.id);
    parsed = { ...parsed, project: reconciled.project };
    record = parsed.project.timeline.find(entry => entry.id === parsed.recordId);
  }
  const nextBuild = parsed.project.candidate.actors.find(member => member.id === parsed.actorId)?.build;
  const keepsActor = !saved && parsed.project.id === previous?.project.id && parsed.actorId === previous.actorId
    && fileSignature(nextBuild) === fileSignature(previousBuild);
  let damage = record?.damage ? clonePlain(record.damage) : emptyDamageRequest();
  if (record?.reactionEvent) {
    const reaction = clonePlain(record.reactionEvent);
    const contributor = reaction.contributors.length === 1 && !reaction.jointCrit ? reaction.contributors[0] : undefined;
    const crit = isTransformative(reaction.family) ? contributor?.crit ?? 'noncritical' : contributor?.crit ?? null;
    damage = { ...damage, crit, facts: reaction.facts, effectApplications: reaction.effectApplications };
  }
  return {
    parsed,
    keepsActor,
    damage,
    hitTimeSec: (record?.timeMs ?? 0) / 1000,
    enemy: parsed.project.enemy ? clonePlain(parsed.project.enemy) : createDefaultEnemy(100),
  };
}

function buildSelectedDamageDraft(
  current: DamageCalculatorDocument | undefined,
  owner: Project['candidate']['actors'][number] | undefined,
  damage: DamageRequest,
  hitTimeSec: number,
  choice: CalculatorHitChoice,
  standalone: boolean,
  previousSkillId: string | undefined,
  previousInputs: readonly { id: string }[],
): { damage: DamageRequest; project?: Project } {
  const nextDraft: DamageRequest = standalone ? emptyDamageRequest() : clonePlain(damage);
  nextDraft.hit = choice.ref;
  delete nextDraft.capture;
  delete nextDraft.hitOrdinal;
  if (previousSkillId !== choice.skillId) {
    const priorFacts = subjectFacts(nextDraft.facts, { kind: 'event' });
    if (priorFacts) for (const input of previousInputs) delete priorFacts[input.id];
  }
  if (current && owner && !current.baseline) {
    const nextHit = findBuildHit(owner.build, choice.ref);
    if (nextHit?.hit.critical === 'always') nextDraft.crit = 'critical';
    const reconciled = reconcileCalculatorHitState(current.project, owner.id, nextDraft, Math.round(hitTimeSec * 1000), current.recordId);
    return { damage: reconciled.damage, project: reconciled.project };
  }
  return { damage: nextDraft };
}

function bindCalculatorSessionSync(options: {
  stores: {
    account: ReturnType<typeof useAccountStore>;
    calculatorSession: ReturnType<typeof useCalculatorSessionStore>;
  };
  draft: {
    document: ShallowRef<DamageCalculatorDocument | undefined>;
    state: Pick<
      ReturnType<typeof useCalculatorState>,
      'selectedLabel' | 'roleName' | 'standalone' | 'buffs' | 'criticalPoint' | 'expectedPoint' | 'character'
    >;
    sources: Pick<ReturnType<typeof useCalculatorSources>, 'selectedTeam' | 'effectiveStats' | 'linkedConfiguration' | 'applyBuild'>;
  };
  lifecycle: {
    ownerAccountId: string;
    isCurrentSession: () => boolean;
    evaluation: Pick<ReturnType<typeof useCalculatorEvaluation>, 'working' | 'disposeWorker'>;
    persistence: Pick<ReturnType<typeof useCalculatorPersistence>, 'requestLeave'>;
  };
  actions: {
    prepareSessionDocument: () => DamageCalculatorDocument | undefined;
    install: (next: DamageCalculatorDocument, saved?: boolean) => void;
    clearCalculation: () => void;
    calculate: () => Promise<void>;
  };
}): void {
  const { account, calculatorSession } = options.stores;
  const { document, state, sources } = options.draft;
  const { ownerAccountId, isCurrentSession, evaluation, persistence } = options.lifecycle;
  const { prepareSessionDocument, install, clearCalculation, calculate } = options.actions;
  watchEffect(() => {
    if (!isCurrentSession() || account.account.id !== ownerAccountId) return;
    const current = document.value;
    if (!current) {
      calculatorSession.clearSnapshot(ownerAccountId);
      return;
    }
    let prepared = current;
    try {
      prepared = prepareSessionDocument() ?? current;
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
    clearCalculation();
    evaluation.disposeWorker();
  }, { flush: 'sync' });

  function applyPendingCalculatorImport() {
    if (!isCurrentSession()) return;
    const imported = calculatorSession.consumePendingImport(ownerAccountId);
    if (!imported) return;
    persistence.requestLeave(() => {
      if (!isCurrentSession()) return;
      install(imported, false);
      if (imported.recordId) void calculate();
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
}

/** Assemble calculator draft refs, evaluation, state, hit conditions, actions, persistence, sources, and session sync. */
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
  const conditions = useCalculatorHitConditions({ draft, state, onCalculate: () => { void calculate(); } });
  const damageVisual = computed(() => resolveDamagePresentation({
    element: conditions.hitElement.value,
    reaction: draft.damage.value.reaction,
    real: state.criticalPoint.value?.real ?? state.expectedPoint.value?.real,
    standalone: state.standalone.value,
  }));

  watch(draft.document, (next, prev) => {
    evaluation.invalidate({ preserveResults: Boolean(next?.recordId && prev?.recordId && next.actorId === prev.actorId) });
  }, { flush: 'sync' });
  watch([draft.damage, draft.enemy, draft.hitTime], () => {
    evaluation.invalidate({ preserveResults: Boolean(draft.document.value?.recordId) });
  }, { deep: true, flush: 'sync' });

  function showError(cause: unknown): void {
    draft.unreadDocument.value = cause instanceof DocumentReadError ? cause.original : '';
    draft.error.value = cause instanceof Error ? cause.message : '计算未完成。';
  }

  /** Validated document build for persistence/export/compare boundaries. */
  function prepareDocument(): DamageCalculatorDocument | undefined {
    const current = draft.document.value;
    if (!current) return undefined;
    return damageCalculatorSchema.parse(syncCalculatorDocumentDraft({
      document: current, damage: draft.damage.value, enemy: draft.enemy.value, hitTimeSec: draft.hitTime.value,
    }));
  }

  function install(next: DamageCalculatorDocument, saved = false): void {
    draft.unreadDocument.value = '';
    const prevDoc = draft.document.value;
    const prepared = parseInstalledDocument(next, saved, prevDoc, state.actor.value?.build);
    if (!prepared.keepsActor) sources.clearActorLink();
    persistence.markReset(false);
    evaluation.invalidate({ preserveResults: Boolean(prepared.keepsActor && prepared.parsed.recordId && prevDoc?.recordId) });
    sources.clearPendingTeam();
    draft.document.value = prepared.parsed;
    draft.damage.value = prepared.damage;
    draft.hitTime.value = prepared.hitTimeSec;
    draft.enemy.value = prepared.enemy;
    draft.error.value = '';
    persistence.markSaved(saved);
  }

  function clearCalculation(): void {
    persistence.markReset(false);
    evaluation.invalidate();
    sources.clearSourceState();
    draft.document.value = undefined;
    draft.damage.value = emptyDamageRequest();
    draft.enemy.value = createDefaultEnemy(100);
    draft.hitTime.value = 0;
    draft.error.value = '';
  }

  async function calculate(): Promise<void> {
    draft.error.value = '';
    try {
      const current = draft.document.value;
      if (!current) return;
      const next = syncCalculatorDocumentDraft({
        document: current, damage: clonePlain(draft.damage.value), enemy: clonePlain(draft.enemy.value), hitTimeSec: draft.hitTime.value,
      });
      if (!next.recordId) throw new Error('请选择伤害。');
      if (JSON.stringify(next) !== persistence.documentSignature.value) draft.document.value = next;
      const hooks: CalculatorEvaluationHooks = {
        onMissingPresets: missing => {
          const owner = state.hitOwner.value?.id;
          if (!owner || next.baseline) return undefined;
          const nextDraft = resolveMissingPresetDraft(draft.damage.value, state.factFields.value, missing, owner);
          if (!nextDraft) return undefined;
          draft.damage.value = nextDraft;
          return calculate();
        },
        onError: message => { draft.error.value = message; },
        onException: showError,
      };
      await evaluation.evaluate(next, hooks);
    } catch (cause) {
      evaluation.disposeWorker();
      showError(cause);
    }
  }

  const persistence = useCalculatorPersistence({
    accountId: computed(() => ownerAccountId), draft, state, evaluation,
    actions: { prepareDocument, install, calculate, showError },
  });

  const sources = useCalculatorSources({
    stores: { account, loadouts }, draft: { document: draft.document, damage: draft.damage, hitTime: draft.hitTime },
    feedback: { error: draft.error, picker: draft.picker }, target: state, persistence,
    actions: { prepareDocument, install, clearCalculation, calculate, showError },
  });

  function newCalculation() {
    persistence.requestLeave(clearCalculation);
  }

  function selectDamage(choice: CalculatorHitChoice) {
    if (!choice.available) return;
    draft.picker.value = undefined;
    const sameHit = definitionKey(draft.damage.value.hit.definition) === definitionKey(choice.ref.definition)
      && draft.damage.value.hit.hitId === choice.ref.hitId;
    if (sameHit && state.selectedChoice.value) {
      if (!evaluation.result.value && !evaluation.working.value) void calculate();
      return;
    }
    const previousReaction = conditions.reactionType.value;
    const current = draft.document.value;
    const next = buildSelectedDamageDraft(
      current, state.hitOwner.value, draft.damage.value, draft.hitTime.value,
      choice, Boolean(state.standalone.value), state.skill.value?.id, state.hitInputs.value,
    );
    draft.damage.value = next.damage;
    if (current && next.project) {
      draft.document.value = { ...current, project: next.project };
      if (previousReaction && !conditions.reactionChoices.value.some(kind => kind === previousReaction)) draft.damage.value.reaction = 'none';
    }
    void calculate();
  }

  async function selectReaction(family: SingleContributorReaction) {
    const current = draft.document.value;
    const owner = state.hitOwner.value?.id;
    if (!current || !owner || current.baseline) return;
    if (state.standalone.value?.family === family) {
      draft.picker.value = undefined;
      return;
    }
    const element = isTransformative(family)
      ? defaultTransformativeElement(current.project.candidate.actors, family)
      : family === 'stellar-swirl' ? 'anemo' : SINGLE_CONTRIBUTOR_LUNAR_ELEMENTS[family];
    try {
      const before = persistence.signature();
      const rules = current.project.reactionRules ?? await getReactionCalculationBundle();
      if (before !== persistence.signature()) return;
      const next = prepareDocument()!;
      const coeff = family === 'stellar-swirl' ? stellarSwirlCoefficients.initialAnemo : undefined;
      next.recordId = addSingleContributorReaction(next.project, owner, family, element, Math.round(draft.hitTime.value * 1000), rules, next.recordId, coeff);
      install(next);
      draft.picker.value = undefined;
      await calculate();
    } catch (cause) { showError(cause); }
  }

  function applyBuffs(changes: Map<string, boolean>, nextDraft: DamageRequest) {
    const current = draft.document.value;
    if (!current || current.baseline) return;
    try {
      const next = applyCalculatorBuffs(current.project, nextDraft, state.buffs.value, changes, Math.round(draft.hitTime.value * 1000), current.recordId);
      if (next.project !== current.project) draft.document.value = { ...current, project: next.project };
      draft.damage.value = { ...nextDraft, effectApplications: next.applications };
      draft.picker.value = undefined;
      if (state.selectedLabel.value) void calculate();
    } catch (cause) { showError(cause); }
  }

  async function pinBaseline() {
    if (!draft.document.value?.recordId || state.point.value?.value == null) return;
    try {
      const synced = prepareDocument();
      if (!synced?.recordId) return;
      draft.document.value = { ...synced, baseline: clonePlain(synced.project) };
      await calculate();
    } catch (cause) { showError(cause); }
  }

  function endComparison() {
    if (!draft.document.value) return;
    draft.document.value = { ...draft.document.value, baseline: undefined };
    if (draft.document.value.recordId) void calculate();
  }

  function switchActor(id: string) {
    draft.picker.value = undefined;
    if (draft.document.value && id !== draft.document.value.actorId) draft.document.value = { ...draft.document.value, actorId: id };
  }

  const actions = { newCalculation, selectDamage, selectReaction, applyBuffs, calculate, pinBaseline, endComparison, switchActor };
  const configurationName = computed(() => {
    const build = state.actor.value?.build;
    return build && equipmentConfigurationLabel(
      state.artifactEntries.value.flatMap(entry => entry.item ?? []),
      sources.effectiveStats(build.character.identity.name), build.sets, state.basis.value, build.weapon?.name ?? '未配武器',
    );
  });

  bindCalculatorSessionSync({
    stores: { account, calculatorSession },
    draft: { document: draft.document, state, sources },
    lifecycle: { ownerAccountId, isCurrentSession, evaluation, persistence },
    actions: {
      prepareSessionDocument: () => prepareSessionDraft(draft.document.value, draft.damage.value, draft.enemy.value, draft.hitTime.value),
      install,
      clearCalculation,
      calculate,
    },
  });

  return {
    document: draft.document, damage: draft.damage, enemy: draft.enemy, picker: draft.picker,
    evaluation, state, conditions, persistence, actions, sources, damageVisual, configurationName,
  };
}
