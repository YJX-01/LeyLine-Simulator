import { computed, type Ref, type ShallowRef } from 'vue';
import {
  calculatorApplicableHitInputs,
  calculatorIntervals,
  calculatorMainPageFactKeys,
  resolveEquipmentPanel,
  selectionFacts,
} from '@leyline/engine';
import {
  createTalentRankReader,
  findBuildHit,
  type AttributePanel,
  type AxisResponse,
  type Build,
  type DamageCalculatorDocument,
  type DamageRequest,
  type Enemy,
} from '@leyline/schema';
import type { AccountCharacter } from '../../entities/account/model/account';
import { buildRollBasis } from '../../entities/account/model/artifacts';
import { teamArtifactEntries } from '../../entities/account/model/team-members';
import {
  buffDisplayName,
  buffOriginTone,
  buildCalculatorFactFields,
  calculatorBuffChoices,
  calculatorBuffReadouts,
  calculatorHitChoices,
  formatCalculatorUnavailable,
  type CalculatorBuff,
} from '../../entities/combat';
import { stripRichText } from '../../shared/lib/rich-text';
import { damageFamilyLabel } from '../../shared/lib/workbench-labels';
import type { useAccountStore } from '../../entities/account/stores/account';
import type { useCalculatorEvaluation } from '../../entities/combat/ui/use-calculator-evaluation';
import type { CalculatorPicker } from '../../entities/project/ui/use-calculator-sources';

export interface CalculatorDraftRefs {
  document: ShallowRef<DamageCalculatorDocument | undefined>;
  damage: Ref<DamageRequest>;
  enemy: Ref<Enemy>;
  hitTime: Ref<number>;
  error: Ref<string>;
  unreadDocument: Ref<string>;
  picker: Ref<CalculatorPicker | undefined>;
}

/** Derive actor, hit binding, buff, evaluation point, panel, and artifact state for DamageCalculator. */
export function useCalculatorState(options: {
  account: ReturnType<typeof useAccountStore>;
  draft: Pick<CalculatorDraftRefs, 'document' | 'damage' | 'hitTime'>;
  evaluation: Pick<
    ReturnType<typeof useCalculatorEvaluation>,
    'criticalResult' | 'expectedResult' | 'baselineCriticalResult' | 'baselineExpectedResult'
  >;
}) {
  const { account } = options;
  const { document, damage, hitTime } = options.draft;
  const {
    criticalResult,
    expectedResult,
    baselineCriticalResult,
    baselineExpectedResult,
  } = options.evaluation;

  const actor = computed(() => document.value?.project.candidate.actors.find(entry => entry.id === document.value!.actorId));
  const hitOwner = computed(() => {
    const record = document.value?.project.timeline.find(entry => entry.id === document.value?.recordId);
    return record ? document.value?.project.candidate.actors.find(entry => entry.id === record.actor) : actor.value;
  });
  const character = computed<AccountCharacter | undefined>(() => actor.value?.build ? {
    id: actor.value.id,
    name: actor.value.build.character.identity.name,
    attack: 0,
    weapon: actor.value.build.weapon?.name ?? '',
    equipment: {},
    build: actor.value.build,
  } : undefined);
  const queryCharacter = computed(() => hitOwner.value?.build?.character);
  const roleName = computed(() => queryCharacter.value?.identity.name);
  const activeCalculatorDisplay = computed(() => queryCharacter.value?.metadata.calculator);

  const skill = computed(() => findBuildHit(hitOwner.value?.build, damage.value.hit)?.talent);
  const selectedBinding = computed(() => findBuildHit(hitOwner.value?.build, damage.value.hit));
  const selectedHit = computed(() => selectedBinding.value?.hit);
  const hitInputs = computed(() => calculatorApplicableHitInputs(selectedBinding.value, hitOwner.value?.build));
  const selectedOutput = computed(() => Object.values(selectedHit.value?.damage ?? {})[0]);
  const hitFacts = computed(() => selectedBinding.value
    ? selectionFacts(selectedOutput.value?.predicate, selectedBinding.value.entity.calculation.bundle)
    : []);
  const hitChoices = computed(() => queryCharacter.value && document.value ? calculatorHitChoices(
    queryCharacter.value,
    hitOwner.value?.build,
    createTalentRankReader(document.value.project.candidate.actors),
    activeCalculatorDisplay.value,
    document.value.project.candidate.actors,
    hitOwner.value?.id,
  ) : []);
  const selectedChoice = computed(() => hitChoices.value.find(choice => choice.ref.definition.group === damage.value.hit.definition.group
    && choice.ref.definition.namespace === damage.value.hit.definition.namespace
    && choice.ref.definition.id === damage.value.hit.definition.id && choice.ref.hitId === damage.value.hit.hitId));
  const standalone = computed(() => !damage.value.hit.hitId
    ? document.value?.project.timeline.find(row => row.id === document.value?.recordId)?.reactionEvent
    : undefined);
  const hasDamageCard = computed(() => Boolean(selectedChoice.value || standalone.value));
  const editableStandaloneCrit = computed(() => standalone.value?.contributors.length === 1 && !standalone.value.jointCrit);
  const selectedLabel = computed(() => {
    if (standalone.value) return damageFamilyLabel(standalone.value.family);
    const row = selectedChoice.value;
    if (!row) return '';
    const name = row.alias && row.alias !== row.name ? row.alias + '（' + row.name + '）' : row.name;
    return row.code + ' ' + name;
  });

  const criticalPoint = computed(() => criticalResult.value?.points.find(entry => entry.id === document.value?.recordId));
  const expectedPoint = computed(() => expectedResult.value?.points.find(entry => entry.id === document.value?.recordId));
  const point = computed(() => criticalPoint.value ?? expectedPoint.value);
  const baselineCriticalPoint = computed(() => baselineCriticalResult.value?.points.find(entry => entry.id === document.value?.recordId));
  const baselineExpectedPoint = computed(() => baselineExpectedResult.value?.points.find(entry => entry.id === document.value?.recordId));
  const criticalDelta = computed(() => criticalPoint.value?.value != null && baselineCriticalPoint.value?.value != null
    ? criticalPoint.value.value - baselineCriticalPoint.value.value : undefined);
  const expectedDelta = computed(() => expectedPoint.value?.value != null && baselineExpectedPoint.value?.value != null
    ? expectedPoint.value.value - baselineExpectedPoint.value.value : undefined);

  const intervals = computed(() => document.value && hitOwner.value
    ? calculatorIntervals(document.value.project, hitOwner.value.id, Math.round(hitTime.value * 1000), document.value.recordId)
    : {});
  const actorNames = computed(() => {
    const map = new Map<string, string>();
    for (const member of document.value?.project.candidate.actors ?? []) {
      map.set(member.id, member.build?.character.identity.name ?? member.name ?? member.id);
    }
    return map;
  });
  const buffs = computed<CalculatorBuff[]>(() => document.value && hitOwner.value ? calculatorBuffChoices(
    document.value.project,
    hitOwner.value.id,
    damage.value,
    Math.round(hitTime.value * 1000),
    document.value.recordId,
    intervals.value,
  ) : []);
  const buffIcons = computed(() => {
    const values = calculatorBuffReadouts(point.value?.real, buffs.value);
    return buffs.value.filter(buff => buff.checked).map(buff => {
      const detailText = buff.intro || buff.autoNote || buff.description;
      return {
        id: buff.id,
        icon: buff.icon,
        tone: buffOriginTone(buff),
        label: [buffDisplayName(buff), buff.source, detailText ? stripRichText(detailText) : ''].filter(Boolean).join(' '),
        rows: values.get(buff.id) ?? [],
      };
    });
  });
  const mainPageFactKeys = computed(() => calculatorMainPageFactKeys(selectedBinding.value, hitOwner.value?.build?.constellation ?? 0));
  const factFields = computed(() => buildCalculatorFactFields({
    project: document.value?.project,
    selectedBinding: selectedBinding.value,
    hitOwner: hitOwner.value,
    damage: damage.value,
    hitTimeMs: Math.round(hitTime.value * 1000),
    recordId: document.value?.recordId,
    buffs: buffs.value,
    mainPageFactKeys: mainPageFactKeys.value,
  }));

  const candidateBuild = computed(() => actor.value?.build);
  const equipmentPanel = computed(() => candidateBuild.value && resolveEquipmentPanel(candidateBuild.value));
  const candidatePanel = computed(() => {
    if (hitOwner.value?.id === actor.value?.id && point.value?.real) return point.value.real.panel;
    return equipmentPanel.value;
  });
  const actorPanels = computed(() => {
    const map = new Map<string, AttributePanel>();
    for (const entry of document.value?.project.candidate.actors ?? []) {
      if (entry.id === hitOwner.value?.id && point.value?.real?.panel) {
        map.set(entry.id, point.value.real.panel);
      } else if (entry.id === actor.value?.id && equipmentPanel.value) {
        map.set(entry.id, equipmentPanel.value);
      } else if (entry.build) {
        map.set(entry.id, resolveEquipmentPanel(entry.build));
      }
    }
    return map;
  });
  const buildsByActorId = computed(() => {
    const map = new Map<string, Build>();
    for (const entry of document.value?.project.candidate.actors ?? []) {
      if (entry.build) map.set(entry.id, entry.build);
    }
    return map;
  });
  const unavailable = (assessment: AxisResponse['result'] | undefined, record: typeof point.value) =>
    formatCalculatorUnavailable(assessment, record, {
      actors: document.value?.project.candidate.actors ?? [],
      factFields: factFields.value,
    });

  const artifactEntries = computed(() => teamArtifactEntries(actor.value?.build, account.account));
  const basis = computed(() => buildRollBasis(actor.value?.build));

  return {
    actor,
    hitOwner,
    character,
    queryCharacter,
    roleName,
    activeCalculatorDisplay,
    skill,
    selectedBinding,
    selectedHit,
    hitInputs,
    hitFacts,
    hitChoices,
    selectedChoice,
    standalone,
    hasDamageCard,
    editableStandaloneCrit,
    selectedLabel,
    criticalPoint,
    expectedPoint,
    point,
    baselineCriticalPoint,
    baselineExpectedPoint,
    criticalDelta,
    expectedDelta,
    intervals,
    actorNames,
    buffs,
    buffIcons,
    mainPageFactKeys,
    factFields,
    candidateBuild,
    equipmentPanel,
    candidatePanel,
    actorPanels,
    buildsByActorId,
    unavailable,
    artifactEntries,
    basis,
  };
}
