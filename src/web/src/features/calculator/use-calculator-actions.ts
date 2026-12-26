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
} from '@leyline/schema';
import {
  applyCalculatorBuffs,
  defaultTransformativeElement,
  emptyDamageRequest,
  prepareCalculatorDocument,
  syncCalculatorDocumentDraft,
  type CalculatorHitChoice,
} from '../../entities/combat';
import { DocumentReadError } from '../../shared/lib/content-document';
import { addSingleContributorReaction } from '../../entities/combat/project/mutations';
import type { CalculatorEvaluationHooks, useCalculatorEvaluation } from '../../entities/combat/ui/use-calculator-evaluation';
import type { useCalculatorHitConditions } from './use-calculator-hit-conditions';
import type { useCalculatorPersistence } from './use-calculator-persistence';
import type { CalculatorDraftRefs, useCalculatorState } from './use-calculator-state';

/** Coordinate document lifecycle, hit/reaction/buff selection, evaluation, and baseline comparison actions. */
export function useCalculatorActions(options: {
  draft: CalculatorDraftRefs;
  state: Pick<
    ReturnType<typeof useCalculatorState>,
    'actor' | 'hitOwner' | 'skill' | 'hitInputs' | 'selectedChoice' | 'standalone' | 'selectedLabel' | 'buffs' | 'factFields' | 'point'
  >;
  reaction: Pick<ReturnType<typeof useCalculatorHitConditions>, 'reactionType' | 'reactionChoices'>;
  evaluation: Pick<
    ReturnType<typeof useCalculatorEvaluation>,
    'working' | 'result' | 'disposeWorker' | 'invalidate' | 'evaluate'
  >;
  persistence: Pick<
    ReturnType<typeof useCalculatorPersistence>,
    'documentSignature' | 'signature' | 'requestLeave' | 'markReset' | 'markSaved'
  >;
  sources: { clearActorLink: () => void; clearPendingTeam: () => void; clearSourceState: () => void };
}) {
  const { document, damage, enemy, hitTime, error, unreadDocument, picker } = options.draft;
  const { actor, hitOwner, skill, hitInputs, selectedChoice, standalone, selectedLabel, buffs, factFields, point } = options.state;
  const { reactionType, reactionChoices } = options.reaction;
  const { working, result, disposeWorker, invalidate, evaluate } = options.evaluation;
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
    enemy.value = parsed.project.enemy ? clonePlain(parsed.project.enemy) : createDefaultEnemy(100);
    error.value = '';
    markSaved(saved);
  }

  function clearCalculation() {
    markReset(false);
    invalidate();
    clearSourceState();
    document.value = undefined;
    damage.value = emptyDamageRequest();
    enemy.value = createDefaultEnemy(100);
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
      : family === 'stellar-swirl' ? 'anemo' : SINGLE_CONTRIBUTOR_LUNAR_ELEMENTS[family];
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
      const hooks: CalculatorEvaluationHooks = {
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
      };
      await evaluate(next, hooks);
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
