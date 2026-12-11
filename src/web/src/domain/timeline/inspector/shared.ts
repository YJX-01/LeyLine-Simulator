import {
  buildRecipientIdentity,
  effectRecipientMatches,
  grantedBuildEffects,
  hitMatches,
} from '@leyline/engine';
import {
  findBuildHit,
  isTransformative,
  type CalculationAssumption,
  type CombatFrame,
  type DamagePoint,
  type DamageRequest,
  type EffectInstance,
  type EvaluationResult,
  type FactSubject,
  type PartyInfusionElement,
  type Project,
  type QuantityUnit,
  type Value,
  type ValueType,
} from '@leyline/schema';
import { authoredHit } from '@leyline/schema/hit-bindings';
import type { CalculatorBuff, CalculatorMainPageEventField, CardTone } from '../../calculator';
import { damageNumber, formatPercent, type FormulaNode } from '../../shared/formula-tree';
import { definitionLabel } from '../../shared/workbench-labels';
import { resolveBuildBuffDisplayName } from '../actions/timeline-quick-options';
import type { TimelineRecordEdit } from '../editing/record-edit';
import { stripSeparatorDot } from '../nle/layers';

export type TimelineRecord = Project['timeline'][number];
export type BuildGrant = ReturnType<typeof grantedBuildEffects>[number];

export interface InspectorActiveBuffEntry {
  id: string;
  instanceId?: string;
  label: string;
  sourceLabel: string;
  readouts: string[];
  canDisable: boolean;
  explicit: boolean;
  applicationState?: boolean | null;
}

export interface InspectorInactiveBuffEntry {
  id: string;
  instanceId?: string;
  label: string;
  sourceLabel: string;
  reason: 'disabled' | 'explicit' | 'missing-input' | 'untriggered';
  reasonLabel: string;
  canEnableRevision: boolean;
  explicit: boolean;
  applicationState?: boolean | null;
}

export interface InspectorMissingInputEntry {
  id: string;
  label: string;
  kind: 'crit' | 'reaction' | 'capture' | 'effect-application' | 'fact' | 'enemy';
  key: string;
  subject?: FactSubject;
  valueType?: ValueType;
  currentValue?: Value | null;
  min?: number;
  max?: number;
  integer?: boolean;
  instanceId?: string;
}

export interface InspectorTalentInputEntry {
  id: string;
  label: string;
  min: number;
  max: number;
  integer: boolean;
  unit: QuantityUnit;
  value: number | null | undefined;
  isCounterCharge?: boolean;
}

export interface InspectorFactFieldEntry {
  id: string;
  subject: FactSubject;
  key: string;
  label: string;
  type: ValueType;
  value: Value | null | undefined;
  provenance?: string;
  max?: number;
  isMissing?: boolean;
}

export interface InspectorExplicitApplicationEntry {
  instanceId: string;
  label: string;
  sourceLabel: string;
  active: boolean | null | undefined;
}

export interface InspectorCaptureSpec {
  sourceSkillId: string;
  sourceKind: 'action-or-capture' | 'capture-only';
  recordId: string | null | undefined;
  phase: 'before' | 'after' | null | undefined;
  candidates: { id: string; timeMs: number; label: string; kind: 'action' | 'capture' }[];
}

export type InspectorAssumptionOverrideAction =
  | { kind: 'record-edit'; edit: TimelineRecordEdit }
  | { kind: 'open-target' };

export interface InspectorAssumptionEntry {
  id: string;
  category: CalculationAssumption['category'];
  categoryLabel: string;
  subject: string;
  key: string;
  label: string;
  valueText: string;
  actionLabel?: string;
  overrideAction?: InspectorAssumptionOverrideAction;
}

export interface InspectorBuffIconSummary {
  id: string;
  icon: CalculatorBuff['icon'];
  tone?: CardTone;
  label: string;
  rows: readonly (readonly [string, string])[];
}

export interface TimelineDamageDiagnosis {
  formulaTree: FormulaNode | null;
  activeBuffs: InspectorActiveBuffEntry[];
  activeBuffIcons: InspectorBuffIconSummary[];
  inactiveBuffs: InspectorInactiveBuffEntry[];
  missingInputs: InspectorMissingInputEntry[];
  blockingErrors: string[];
  assumptions: InspectorAssumptionEntry[];
  talentInputs: InspectorTalentInputEntry[];
  hitOrdinalSpec?: { repetitions: number; value?: number };
  partyInfusionSpec?: { options: [PartyInfusionElement, string[]][]; value: string };
  personalInfusionSpec?: { key: string; element: string; label: string; value: boolean };
  absorbedElementSpec?: { value: string };
  radianceSpec?: { options: readonly string[]; value: string };
  extraEventFields: (CalculatorMainPageEventField & { label: string; value: Value | null | undefined })[];
  customFactFields: InspectorFactFieldEntry[];
  explicitApplications: InspectorExplicitApplicationEntry[];
  captureSpec?: InspectorCaptureSpec;
}

export function getHitTarget(record: TimelineRecord) {
  if (record.kind !== 'damage') return undefined;
  return record.damage ?? record.reactionEvent;
}

export function getHitRecipientActorIds(record: TimelineRecord): string[] {
  if (record.damage) return [record.actor];
  if (record.reactionEvent) {
    if (record.reactionEvent.triggerActorId) return [record.reactionEvent.triggerActorId];
    const contributors = record.reactionEvent.contributors.map(entry => entry.actorId);
    return contributors.length ? contributors : [record.actor];
  }
  return [record.actor];
}

function buildHitFrameForRecord(project: Project, record: TimelineRecord): CombatFrame['hit'] {
  if (record.damage) {
    const actor = project.candidate.actors.find(entry => entry.id === record.actor);
    const build = actor?.build;
    const selected = findBuildHit(build, record.damage.hit);
    if (!selected) return null;
    const { talent, hit } = selected;
    const owner = build?.character;
    const selector = authoredHit(owner?.metadata, talent?.id, hit.id)?.family;
    const family = typeof selector === 'string' ? selector : Object.keys(hit.damage)[0] ?? 'ordinary';
    const reaction = record.damage.reaction;
    return {
      skillId: talent?.id ?? null,
      hitId: hit.id,
      category: hit.category,
      element: hit.element,
      family,
      origin: hit.origin,
      reactionId: reaction && reaction !== 'none' && reaction.trigger ? reaction.type : null,
    };
  }
  if (record.reactionEvent) {
    const family = record.reactionEvent.family;
    return {
      skillId: null,
      hitId: null,
      category: null,
      element: record.reactionEvent.element,
      family: isTransformative(family) ? 'transformative' : family,
      origin: 'reaction',
      reactionId: family,
    };
  }
  return null;
}

export function isRecordEligibleForBuffGrant(
  project: Project,
  ownerId: string,
  grant: BuildGrant,
  hitRecord: TimelineRecord,
): boolean {
  if (!getHitTarget(hitRecord)) return false;
  const recipientIds = getHitRecipientActorIds(hitRecord);
  const recipientOk = recipientIds.some(actorId => {
    const recipientActor = project.candidate.actors.find(actor => actor.id === actorId);
    return effectRecipientMatches(
      grant.effect.recipient,
      ownerId,
      actorId,
      buildRecipientIdentity(recipientActor?.build),
    ) !== false;
  });
  if (!recipientOk) return false;
  const frame = buildHitFrameForRecord(project, hitRecord);
  return hitMatches(grant.effect.appliesTo, frame) !== false;
}

export function formatContributionAmount(targetId: string, value: number | null, unit?: string): string {
  const target = targetId.replace(/^attribute\./, '');
  const isMultiplier = target.endsWith('baseMultiplier') || target.endsWith('elevationFactor')
    || target === 'lohenWillGainMultiplier' || target === 'incomingPoiseDamageMultiplier';
  if (target === 'aimChargeInstant' && value === 1) return '免蓄力';
  if (unit === 'milliseconds' && value != null) return `${damageNumber(value / 1000)} 秒`;
  if (value == null || !Number.isFinite(value)) return '待确认';
  if (isMultiplier) return `× ${damageNumber(value)}`;
  const sign = value > 0 ? '+' : '';
  if (unit === 'scalar' && !['actorEndureDelta', 'lohenWillLimit'].includes(target)) {
    return `${sign}${formatPercent(value)}`;
  }
  return `${sign}${damageNumber(value)}`;
}

export function collectPointEffectValues(point: DamagePoint | undefined) {
  const map = new Map<string, { instanceId: string; modifierId: string; value: number | null; unit?: string }>();
  for (const entry of point?.real?.panel.effectValues ?? []) {
    map.set(JSON.stringify([entry.instanceId, entry.modifierId]), entry);
  }
  for (const node of point?.real?.structured?.trace ?? []) {
    if (node.kind !== 'effect' || !node.context?.effectInstanceId) continue;
    const key = JSON.stringify([node.context.effectInstanceId, node.nodeId]);
    if (map.has(key)) continue;
    const quantity = node.value?.kind === 'quantity' ? node.value : undefined;
    map.set(key, {
      instanceId: node.context.effectInstanceId,
      modifierId: node.nodeId,
      value: quantity?.value ?? null,
      unit: quantity?.unit,
    });
  }
  return [...map.values()];
}

export function resolveEffectInstanceTarget(
  project: Project,
  effectInstancesById: ReadonlyMap<string, EffectInstance>,
  instanceId: string,
  modifierId: string,
): { targetId: string; label: string; sourceLabel: string } | null {
  const inst = effectInstancesById.get(instanceId);
  if (!inst) return null;
  const owner = project.candidate.actors.find(a => a.id === inst.owner);
  const ownerName = owner?.name ?? owner?.build?.character.identity.name ?? inst.owner;
  const mod = inst.modifiers?.find(m => m.definition === modifierId);
  const targetId = mod?.attribute ?? inst.attribute;
  if (owner?.build) {
    const grant = grantedBuildEffects(owner.build).find(g =>
      g.effect.identity.id === modifierId
      || g.effect.identity.id === (inst.content?.rule ?? inst.effect)
      || g.effect.buff?.id === (inst.content?.rule ?? inst.effect),
    );
    if (grant) {
      const display = resolveBuildBuffDisplayName(grant, ownerName);
      return {
        targetId,
        label: stripSeparatorDot(display.label),
        sourceLabel: `${ownerName} ${display.originTag}`,
      };
    }
  }
  return {
    targetId,
    label: stripSeparatorDot(definitionLabel(project, inst.definition)),
    sourceLabel: ownerName,
  };
}

export function resolveSubjectFromScope(
  project: Project,
  record: TimelineRecord,
  scope: string,
  primaryActorId = record.actor,
): FactSubject | undefined {
  if (scope === 'query' || scope.endsWith(':query')) return { kind: 'event' };
  if (scope === 'target' || scope.endsWith(':target')) return { kind: 'target', id: 'target' };
  if (scope === 'team' || scope.endsWith(':team')) return { kind: 'team' };
  if (scope === 'owner' || scope === 'recipient') return { kind: 'actor', id: primaryActorId };
  const matched = project.candidate.actors.find(member => member.id === scope || scope.endsWith(':' + member.id));
  if (matched) return { kind: 'actor', id: matched.id };
  return undefined;
}

export function syntheticDamageForReaction(record: TimelineRecord): DamageRequest | null {
  if (record.damage) return record.damage;
  if (!record.reactionEvent) return null;
  return {
    hit: { definition: { namespace: 'builtin', id: record.reactionEvent.family, group: 'characters' }, hitId: '' },
    crit: null,
    reaction: null,
    ...(record.reactionEvent.facts ? { facts: record.reactionEvent.facts } : {}),
    ...(record.reactionEvent.effectApplications ? { effectApplications: record.reactionEvent.effectApplications } : {}),
  };
}

export function buildBlockingErrors(
  result: EvaluationResult | undefined,
  record: TimelineRecord,
  point: DamagePoint | undefined,
  build: Project['candidate']['actors'][number]['build'],
  selected: ReturnType<typeof findBuildHit>,
  hasNumericValue: boolean,
): string[] {
  if (hasNumericValue) return [];

  const errors: string[] = [];
  const push = (message: string | undefined) => {
    if (!message) return;
    const clean = stripSeparatorDot(message.trim());
    if (clean && !errors.includes(clean)) errors.push(clean);
  };

  if (record.damage) {
    if (!build) {
      push('该队员缺少配装快照，无法计算真实伤害');
    } else if (!selected) {
      push('所选命中不属于当前角色配装');
    } else if (!Object.keys(selected.hit.damage).length) {
      push('该命中尚无可用伤害公式');
    }
  }

  if (point !== undefined) {
    for (const issue of point.real?.issues ?? []) push(issue.message);
    for (const message of point.real?.diagnostics ?? []) push(message);
    const recordPath = `timeline.${record.id}`;
    for (const diag of result?.diagnostics ?? []) {
      if (diag.code === 'unsupported') continue;
      if (diag.path === recordPath || diag.path.startsWith(`${recordPath}.`)) {
        push(diag.message);
      }
    }
  }

  return errors;
}
