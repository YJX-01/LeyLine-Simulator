import type { ComputedRef, Ref, ShallowRef, WritableComputedRef } from 'vue';
import { getReactionCalculationBundle, stellarSwirlCoefficients } from '@leyline/game-data';
import { clonePlain } from '../../domain/shared/clone';
import {
  damageCalculatorSchema,
  definitionKey,
  findBuildHit,
  isTransformative,
  putHitFact,
  subjectFacts,
  type AxisResponse,
  type DamageCalculatorDocument,
  type DamageRequest,
  type Enemy,
  type Project,
  type ProjectReaction,
} from '@leyline/schema';
import {
  applyCalculatorBuffs,
  defaultTransformativeElement,
  emptyDamageRequest,
  missingCalculatorPresets,
  prepareCalculatorDocument,
  reconcileCalculatorHitState,
  syncCalculatorDocumentDraft,
  type CalculatorBuff,
  type CalculatorFactField,
  type CalculatorHitChoice,
} from '../../domain/calculator';
import { DocumentReadError } from '../../domain/shared/content-document';
import { fileSignature } from '../../domain/shared/file-signature';
import {
  addSingleContributorReaction,
  defaultEnemy,
  singleContributorLunarElements,
  type SingleContributorReaction,
} from '../../domain/workbench/project-mutations';
import type { BeforeDialogClose } from '../ui/use-workbench-dialog-close';
import type { CalculatorEvaluationHooks } from './use-calculator-evaluation';

export type CalculatorPicker = 'team' | 'character' | 'candidate' | 'damage' | 'buff' | 'list';

/** Coordinate document lifecycle, hit/reaction/buff selection, evaluation, and baseline comparison actions. */
export function useCalculatorActions(options: {
  draft: { document: ShallowRef<DamageCalculatorDocument | undefined>; damage: Ref<DamageRequest>; enemy: Ref<Enemy>; hitTime: Ref<number> };
  feedback: { error: Ref<string>; unreadDocument: Ref<string>; picker: Ref<CalculatorPicker | undefined> };
  selection: {
    binding: {
      actor: ComputedRef<Project['candidate']['actors'][number] | undefined>;
      hitOwner: ComputedRef<Project['candidate']['actors'][number] | undefined>;
      skill: ComputedRef<NonNullable<ReturnType<typeof findBuildHit>>['talent'] | undefined>;
      hitInputs: ComputedRef<NonNullable<NonNullable<NonNullable<ReturnType<typeof findBuildHit>>['talent']>['inputs']>>;
      selectedChoice: ComputedRef<CalculatorHitChoice | undefined>;
    };
    modifiers: {
      standalone: ComputedRef<ProjectReaction | undefined>;
      selectedLabel: ComputedRef<string>;
      buffs: ComputedRef<CalculatorBuff[]>;
      factFields: ComputedRef<(CalculatorFactField & { label: string })[]>;
    };
    reaction: { reactionType: WritableComputedRef<string>; reactionChoices: ComputedRef<readonly string[]> };
  };
  evaluation: {
    working: Ref<boolean>;
    result: ComputedRef<AxisResponse['result'] | undefined>;
    point: ComputedRef<AxisResponse['result']['points'][number] | undefined>;
    disposeWorker: () => void;
    invalidate: (options?: { preserveResults?: boolean }) => void;
    evaluate: (next: DamageCalculatorDocument, hooks: CalculatorEvaluationHooks) => Promise<void>;
  };
  persistence: {
    documentSignature: ComputedRef<string>;
    signature: () => string;
    requestLeave: BeforeDialogClose;
    markReset: (saved?: boolean) => void;
    markSaved: (saved: boolean) => void;
  };
  sources: { clearActorLink: () => void; clearPendingTeam: () => void; clearSourceState: () => void };
}) {
  const { document, damage, enemy, hitTime } = options.draft;
  const { error, unreadDocument, picker } = options.feedback;
  const { actor, hitOwner, skill, hitInputs, selectedChoice } = options.selection.binding;
  const { standalone, selectedLabel, buffs, factFields } = options.selection.modifiers;
  const { reactionType, reactionChoices } = options.selection.reaction;
  const { working, result, point, disposeWorker, invalidate, evaluate } = options.evaluation;
  const { documentSignature, signature, requestLeave, markReset, markSaved } = options.persistence;
  const { clearActorLink, clearPendingTeam, clearSourceState } = options.sources;

  function showError(cause: unknown) {
    unreadDocument.value = cause instanceof DocumentReadError ? cause.original : '';
    error.value = cause instanceof Error ? cause.message : '计算未完成。';
  }

  /** Validated document build for persistence/export/compare boundaries. */
  function prepareDocument() {
    const current = document.value;
    if (!current) return undefined;
    return prepareCalculatorDocument({ document: current, damage: damage.value, enemy: enemy.value, hitTimeSec: hitTime.value });
  }

  /** Lightweight interactive draft sync without full Zod document re-parsing. */
  function prepareSessionDocument(): DamageCalculatorDocument | undefined {
    const current = document.value;
    if (!current) return undefined;
    const clonedDocument: DamageCalculatorDocument = {
      ...current,
      project: { ...current.project, timeline: current.project.timeline.map(entry => ({ ...entry })) },
    };
    return syncCalculatorDocumentDraft({
      document: clonedDocument,
      damage: clonePlain(damage.value),
      enemy: clonePlain(enemy.value),
      hitTimeSec: hitTime.value,
    });
  }

  function install(next: DamageCalculatorDocument, saved = false) {
    unreadDocument.value = '';
    let parsed = damageCalculatorSchema.parse(next);
    let record = parsed.project.timeline.find(entry => entry.id === parsed.recordId);
    if (!parsed.baseline && record?.damage) {
      const reconciled = reconcileCalculatorHitState(parsed.project, record.actor, record.damage, record.timeMs, record.id);
      parsed = { ...parsed, project: reconciled.project };
      record = parsed.project.timeline.find(entry => entry.id === parsed.recordId);
    }
    const keepsActor = !saved && parsed.project.id === document.value?.project.id && parsed.actorId === document.value.actorId
      && fileSignature(parsed.project.candidate.actors.find(member => member.id === parsed.actorId)?.build) === fileSignature(actor.value?.build);
    if (!keepsActor) clearActorLink();
    markReset(false);
    invalidate({ preserveResults: Boolean(keepsActor && parsed.recordId && document.value?.recordId) });
    clearPendingTeam();
    document.value = parsed;
    damage.value = record?.damage ? clonePlain(record.damage) : emptyDamageRequest();
    if (record?.reactionEvent) {
      const reaction = clonePlain(record.reactionEvent);
      const contributor = reaction.contributors.length === 1 && !reaction.jointCrit ? reaction.contributors[0] : undefined;
      const crit = isTransformative(reaction.family) ? contributor?.crit ?? 'noncritical' : contributor?.crit ?? null;
      damage.value = { ...damage.value, crit, facts: reaction.facts, effectApplications: reaction.effectApplications };
    }
    hitTime.value = (record?.timeMs ?? 0) / 1000;
    enemy.value = parsed.project.enemy ? clonePlain(parsed.project.enemy) : defaultEnemy(100);
    error.value = '';
    markSaved(saved);
  }

  function clearCalculation() {
    markReset(false);
    invalidate();
    clearSourceState();
    document.value = undefined;
    damage.value = emptyDamageRequest();
    enemy.value = defaultEnemy(100);
    hitTime.value = 0;
    error.value = '';
  }

  function newCalculation() {
    requestLeave(clearCalculation);
  }

  function selectDamage(choice: CalculatorHitChoice) {
    if (!choice.available) return;
    picker.value = undefined;
    const sameHit = definitionKey(damage.value.hit.definition) === definitionKey(choice.ref.definition)
      && damage.value.hit.hitId === choice.ref.hitId;
    if (sameHit && selectedChoice.value) {
      if (!result.value && !working.value) void calculate();
      return;
    }
    const previousInputs = hitInputs.value;
    const previousSkill = skill.value?.id;
    const previousReaction = reactionType.value;
    const draft: DamageRequest = standalone.value ? emptyDamageRequest() : clonePlain(damage.value);
    draft.hit = choice.ref;
    delete draft.capture;
    delete draft.hitOrdinal;
    if (previousSkill !== choice.skillId) {
      const priorFacts = subjectFacts(draft.facts, { kind: 'event' });
      if (priorFacts) for (const input of previousInputs) delete priorFacts[input.id];
    }
    const current = document.value;
    const owner = hitOwner.value;
    if (current && owner && !current.baseline) {
      const nextHit = findBuildHit(owner.build, choice.ref);
      if (nextHit?.hit.critical === 'always') draft.crit = 'critical';
      const reconciled = reconcileCalculatorHitState(current.project, owner.id, draft, Math.round(hitTime.value * 1000), current.recordId);
      damage.value = reconciled.damage;
      document.value = { ...current, project: reconciled.project };
      if (previousReaction && !reactionChoices.value.some(kind => kind === previousReaction)) damage.value.reaction = 'none';
    } else {
      damage.value = draft;
    }
    void calculate();
  }

  async function selectReaction(family: SingleContributorReaction) {
    const current = document.value;
    const owner = hitOwner.value?.id;
    if (!current || !owner || current.baseline) return;
    if (standalone.value?.family === family) {
      picker.value = undefined;
      return;
    }
    const element = isTransformative(family)
      ? defaultTransformativeElement(current.project.candidate.actors, family)
      : family === 'stellar-swirl' ? 'anemo' : singleContributorLunarElements[family];
    try {
      const before = signature();
      const rules = current.project.reactionRules ?? await getReactionCalculationBundle();
      if (before !== signature()) return;
      const next = prepareDocument()!;
      next.recordId = addSingleContributorReaction(
        next.project, owner, family, element, Math.round(hitTime.value * 1000), rules, next.recordId,
        family === 'stellar-swirl' ? stellarSwirlCoefficients.initialAnemo : undefined,
      );
      install(next);
      picker.value = undefined;
      await calculate();
    } catch (cause) { showError(cause); }
  }

  function applyBuffs(changes: Map<string, boolean>, draft: DamageRequest) {
    if (!document.value || document.value.baseline) return;
    try {
      const next = applyCalculatorBuffs(document.value.project, draft, buffs.value, changes, Math.round(hitTime.value * 1000), document.value.recordId);
      if (next.project !== document.value.project) document.value = { ...document.value, project: next.project };
      damage.value = { ...draft, effectApplications: next.applications };
      picker.value = undefined;
      if (selectedLabel.value) void calculate();
    } catch (cause) { showError(cause); }
  }

  async function calculate() {
    error.value = '';
    try {
      const current = document.value;
      if (!current) return;
      const next = syncCalculatorDocumentDraft({
        document: current,
        damage: clonePlain(damage.value),
        enemy: clonePlain(enemy.value),
        hitTimeSec: hitTime.value,
      });
      if (!next.recordId) throw new Error('请选择伤害。');
      if (JSON.stringify(next) !== documentSignature.value) document.value = next;
      await evaluate(next, {
        onMissingPresets: missing => {
          const owner = hitOwner.value?.id;
          if (!owner || next.baseline) return undefined;
          const presets = missingCalculatorPresets(damage.value.facts, factFields.value, missing, owner);
          if (!presets.length) return undefined;
          const draft: DamageRequest = clonePlain(damage.value);
          for (const preset of presets) putHitFact(draft.facts ??= [], preset.subject, preset.key, preset.value, 'preset');
          damage.value = draft;
          return calculate();
        },
        onError: message => { error.value = message; },
        onException: showError,
      });
    } catch (cause) {
      disposeWorker();
      showError(cause);
    }
  }

  async function pinBaseline() {
    if (!document.value?.recordId || point.value?.value == null) return;
    try {
      const synced = prepareDocument();
      if (!synced?.recordId) return;
      document.value = { ...synced, baseline: clonePlain(synced.project) };
      await calculate();
    } catch (cause) {
      showError(cause);
    }
  }

  function endComparison() {
    if (!document.value) return;
    document.value = { ...document.value, baseline: undefined };
    if (document.value.recordId) void calculate();
  }

  function switchActor(id: string) {
    picker.value = undefined;
    if (document.value && id !== document.value.actorId) document.value = { ...document.value, actorId: id };
  }

  return {
    showError, prepareDocument, prepareSessionDocument, install, clearCalculation, newCalculation,
    selectDamage, selectReaction, applyBuffs, calculate, pinBaseline, endComparison, switchActor,
  };
}
