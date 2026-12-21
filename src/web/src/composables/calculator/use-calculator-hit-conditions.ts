import { computed, type ComputedRef, type Ref } from 'vue';
import { stellarSwirlCoefficients } from '@leyline/game-data';
import {
  findBuildHit,
  isTransformative,
  partyInfusionFact,
  putHitFact,
  subjectFacts,
  talentInputMaximum,
  transformativeElements,
  type DamageCalculatorDocument,
  type DamageRequest,
  type Project,
  type ProjectReaction,
  type Talent,
} from '@leyline/schema';
import { hitOrdinaryReactions } from '@leyline/schema/hit-bindings';
import {
  calculatorAbsorbedElementSpec,
  calculatorHitElement,
  calculatorHitRadiance,
  calculatorMainPageEventFields,
  calculatorOnFieldActor,
  calculatorPartyInfusionOptions,
  calculatorPersonalInfusion,
  calculatorSelectableRadiance,
  readCalculatorPersonalInfusion,
  readCalculatorRadiance,
  writeCalculatorPersonalInfusion,
  writeCalculatorRadiance,
} from '../../domain/calculator';
import type { CalculatorHitChoice } from '../../domain/calculator';
import { stellarStages } from '../../domain/calculator';

export interface UseCalculatorHitConditionsOptions {
  document: Ref<DamageCalculatorDocument | undefined>;
  damage: Ref<DamageRequest>;
  hitTime: Ref<number>;
  hitOwner: ComputedRef<Project['candidate']['actors'][number] | undefined>;
  selectedBinding: ComputedRef<ReturnType<typeof findBuildHit>>;
  selectedHit: ComputedRef<NonNullable<ReturnType<typeof findBuildHit>>['hit'] | undefined>;
  selectedChoice: ComputedRef<CalculatorHitChoice | undefined>;
  hitInputs: ComputedRef<NonNullable<Talent['inputs']>>;
  standalone: ComputedRef<ProjectReaction | undefined>;
  onCalculate: () => void;
}

/** Manage hit-level condition controls (reactions, infusions, radiance, inputs, and special event parameters). */
export function useCalculatorHitConditions(options: UseCalculatorHitConditionsOptions) {
  const {
    document,
    damage,
    hitTime,
    hitOwner,
    selectedBinding,
    selectedHit,
    selectedChoice,
    hitInputs,
    standalone,
    onCalculate,
  } = options;

  const hitElement = computed(() => {
    const selected = selectedBinding.value;
    if (!selected || !document.value || !hitOwner.value) return selected?.hit.element;
    const { project, recordId } = document.value;
    const timeMs = Math.round(hitTime.value * 1000);
    if (selected.hit.coordinated) {
      const dealer = calculatorOnFieldActor(project, damage.value, timeMs, recordId);
      return dealer?.build?.character.identity.element ?? dealer?.element;
    }
    return calculatorHitElement(project, damage.value, selected, hitOwner.value.id, timeMs, recordId);
  });

  const reactionChoices = computed(() => [
    'none' as const,
    ...hitOrdinaryReactions(selectedHit.value, hitElement.value),
  ]);

  const reactionType = computed({
    get: () => damage.value.reaction === null ? '' : damage.value.reaction === 'none' ? 'none' : damage.value.reaction.type,
    set: (value: string) => {
      damage.value.reaction = !value ? null : value === 'none' ? 'none' : {
        type: value as 'melt' | 'vaporize' | 'aggravate' | 'spread',
        trigger: 'record-owner',
      };
      onCalculate();
    },
  });

  const infusionChoices = computed(() => {
    if (!document.value || !selectedBinding.value || !hitOwner.value) return [];
    return [...calculatorPartyInfusionOptions(
      document.value.project,
      damage.value,
      selectedBinding.value,
      hitOwner.value.id,
      Math.round(hitTime.value * 1000),
      document.value.recordId,
    )];
  });

  const partyInfusion = computed({
    get: () => {
      const source = document.value?.project.timeline.find(record => record.id === document.value?.recordId);
      const value = (subjectFacts(damage.value.facts, { kind: 'event' })?.[partyInfusionFact] ?? source?.facts?.[partyInfusionFact])?.value;
      return value?.kind === 'enum' && infusionChoices.value.some(([element]) => element === value.value) ? value.value : 'none';
    },
    set: (value: string) => {
      putHitFact(damage.value.facts ??= [], { kind: 'event' }, partyInfusionFact, { kind: 'enum', value });
      if (reactionType.value && !reactionChoices.value.some(choice => choice === reactionType.value)) damage.value.reaction = 'none';
      onCalculate();
    },
  });

  const personalInfusionSpec = computed(() => {
    const spec = calculatorPersonalInfusion(selectedBinding.value, hitOwner.value?.build?.constellation ?? 0, hitOwner.value?.id);
    // When the hit itself already requires this infusion, it is implied and does not need a manual toggle.
    return spec && !spec.defaultValue ? spec : undefined;
  });

  const personalInfusion = computed({
    get: () => {
      const spec = personalInfusionSpec.value;
      if (!spec || !hitOwner.value) return false;
      return readCalculatorPersonalInfusion(damage.value, hitOwner.value.id, spec.key) ?? spec.defaultValue;
    },
    set: (value: boolean) => {
      const spec = personalInfusionSpec.value;
      if (!spec || !hitOwner.value) return;
      writeCalculatorPersonalInfusion(damage.value, hitOwner.value.id, spec.key, value);
      if (reactionType.value && !reactionChoices.value.some(kind => kind === reactionType.value)) damage.value.reaction = 'none';
      onCalculate();
    },
  });

  const radianceSpec = computed(() => calculatorHitRadiance(selectedBinding.value));
  const selectableRadianceSpec = computed(() => calculatorSelectableRadiance(selectedBinding.value, hitOwner.value?.build));

  const radianceMode = computed({
    get: () => {
      const spec = selectableRadianceSpec.value ?? radianceSpec.value;
      if (!spec || !hitOwner.value) return '';
      const current = readCalculatorRadiance(damage.value, hitOwner.value.id);
      return current && spec.validOptions.includes(current) ? current : spec.defaultValue;
    },
    set: (value: string) => {
      if (!hitOwner.value) return;
      writeCalculatorRadiance(damage.value, hitOwner.value.id, value);
      onCalculate();
    },
  });

  const absorbedElementSpec = computed(() =>
    calculatorAbsorbedElementSpec(selectedBinding.value, document.value?.project.candidate.actors, hitOwner.value?.id));

  const absorbedElement = computed({
    get: () => {
      const record = document.value?.project.timeline.find(row => row.id === document.value?.recordId);
      const value = (subjectFacts(damage.value.facts, { kind: 'event' })?.absorbedElement ?? record?.facts?.absorbedElement)?.value;
      if (value?.kind === 'enum') {
        const spec = absorbedElementSpec.value;
        if (!spec || spec.allowNone && value.value === 'none' || spec.options.includes(value.value as (typeof spec.options)[number])) {
          return value.value;
        }
      }
      return absorbedElementSpec.value?.allowNone === false ? (absorbedElementSpec.value.options[0] ?? 'none') : 'none';
    },
    set: (value: string) => {
      putHitFact(damage.value.facts ??= [], { kind: 'event' }, 'absorbedElement', { kind: 'enum', value });
      if (reactionType.value && !reactionChoices.value.some(kind => kind === reactionType.value)) damage.value.reaction = 'none';
      onCalculate();
    },
  });

  const stellarStage = computed(() => stellarStages.find(stage => stage.element === standalone.value?.element
    && stellarSwirlCoefficients[stage.id] === standalone.value.coefficient));

  const extraEventFields = computed(() => hitOwner.value
    ? calculatorMainPageEventFields(selectedBinding.value, hitOwner.value.id, hitOwner.value.build?.constellation ?? 0)
    : []);

  const coordinatedDealerId = computed(() => {
    if (!selectedHit.value?.coordinated || !document.value) return '';
    return calculatorOnFieldActor(document.value.project, damage.value, Math.round(hitTime.value * 1000), document.value.recordId)?.id ?? '';
  });

  const hasCoordinatedDealer = computed(() => Boolean(
    selectedHit.value?.coordinated && (document.value?.project.candidate.actors.length ?? 0) > 1,
  ));

  const hasHitConditions = computed(() => Boolean(
    document.value && (
      infusionChoices.value.length > 0
      || personalInfusionSpec.value
      || absorbedElementSpec.value
      || selectableRadianceSpec.value
      || standalone.value?.family === 'swirl'
      || standalone.value?.family === 'stellar-swirl'
      || (selectedChoice.value && !standalone.value && reactionChoices.value.length > 1)
      || hitInputs.value.length > 0
      || extraEventFields.value.length > 0
      || hasCoordinatedDealer.value
    ),
  ));

  function setReactionElement(elementValue: string) {
    const current = document.value;
    const reaction = standalone.value;
    const element = elementValue as ProjectReaction['element'];
    if (!current || current.baseline || !reaction || !isTransformative(reaction.family) || !transformativeElements[reaction.family].includes(element)) return;
    const timeline = current.project.timeline.map(record => record.id === current.recordId
      ? { ...record, reactionEvent: { ...reaction, element } }
      : record);
    document.value = { ...current, project: { ...current.project, timeline } };
    onCalculate();
  }

  function setStellarStage(stageId: string) {
    const stage = stellarStages.find(candidate => candidate.id === stageId);
    const current = document.value;
    const reaction = standalone.value;
    if (!stage || !current || current.baseline || reaction?.family !== 'stellar-swirl') return;
    const timeline = current.project.timeline.map(record => record.id === current.recordId
      ? { ...record, reactionEvent: { ...reaction, element: stage.element, coefficient: stellarSwirlCoefficients[stage.id] } }
      : record);
    document.value = { ...current, project: { ...current.project, timeline } };
    onCalculate();
  }

  function setInput(id: string, rawValue: number) {
    const input = hitInputs.value.find(candidate => candidate.id === id);
    if (!input || !Number.isFinite(rawValue)) return;
    const max = talentInputMaximum(input, hitOwner.value?.build?.constellation ?? 0);
    let value = Math.max(input.min, Math.min(max, rawValue));
    if (input.integer) value = Math.round(value);
    putHitFact(damage.value.facts ??= [], { kind: 'event' }, id, { ...input.type, value });
    onCalculate();
  }

  function setExtraEventField(id: string, rawValue: string | number) {
    const field = extraEventFields.value.find(candidate => candidate.key === id);
    if (!field) return;
    if (field.type.kind === 'enum') {
      putHitFact(damage.value.facts ??= [], { kind: 'event' }, id, { kind: 'enum', value: String(rawValue) });
      onCalculate();
      return;
    }
    if (field.type.kind === 'quantity') {
      const numeric = Number(rawValue);
      if (!Number.isFinite(numeric)) return;
      let value = numeric;
      if (field.integer) value = Math.round(value);
      if (field.min !== undefined) value = Math.max(field.min, value);
      if (field.max !== undefined) value = Math.min(field.max, value);
      putHitFact(damage.value.facts ??= [], { kind: 'event' }, id, { ...field.type, value });
      onCalculate();
    }
  }

  function setCoordinatedDealer(actorId: string) {
    if (!document.value || !actorId) return;
    for (const member of document.value.project.candidate.actors) {
      putHitFact(damage.value.facts ??= [], { kind: 'actor', id: member.id }, 'onField', { kind: 'boolean', value: member.id === actorId });
    }
    onCalculate();
  }

  return {
    reactionType,
    infusionChoices,
    partyInfusion,
    personalInfusionSpec,
    personalInfusion,
    radianceSpec,
    selectableRadianceSpec,
    radianceMode,
    absorbedElementSpec,
    absorbedElement,
    hitElement,
    reactionChoices,
    extraEventFields,
    hasCoordinatedDealer,
    coordinatedDealerId,
    hasHitConditions,
    stellarStage,
    setReactionElement,
    setStellarStage,
    setInput,
    setExtraEventField,
    setCoordinatedDealer,
  };
}
