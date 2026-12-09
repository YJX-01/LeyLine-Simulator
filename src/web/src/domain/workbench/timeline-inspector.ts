import {
  buildRecipientIdentity,
  calculatorHitFactFields,
  calculatorHitRadiance,
  calculatorPersonalInfusion,
  effectRecipientMatches,
  grantedBuildEffects,
  hitMatches,
  inferActionKind,
  listActionCandidateHits,
} from '@leyline/engine';
import {
  createTalentRankReader,
  definitionKey,
  findBuildHit,
  isTransformative,
  partyInfusionFact,
  subjectFacts,
  talentInputMaximum,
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
  type RequiredInput,
  type Value,
  type ValueType,
} from '@leyline/schema';
import { authoredHit, ordinaryReactions } from '@leyline/schema/hit-bindings';
import { calculatorBuffChoices } from '../calculator/buffs/choices';
import { nullSourceInstanceId } from '../calculator/buffs/controls';
import { describeBuffEffectPart, formatMergedEffectParts } from '../calculator/buffs/describe';
import { buffFactNames, buffShortName, buffTargetLabel } from '../calculator/buffs/labels';
import type { CalculatorBuff } from '../calculator/buffs/types';
import {
  calculatorMainPageEventFields,
  calculatorMainPageFactKeys,
  calculatorPartyInfusionOptions,
  type CalculatorMainPageEventField,
} from '../calculator/conditions';
import { buildDamageFormulaTree, reactionNames } from '../calculator/factors';
import {
  entityFactLabel,
  formatCalculatorDiagnostic,
  inputNames,
} from '../calculator/presentation';
import { damageNumber, formatPercent, type FormulaNode } from '../shared/formula-tree';
import { actorLabel, definitionLabel, effectLabel, formatRecordLabel, realElementLabel } from '../shared/workbench-labels';
import { stripSeparatorDot } from './timeline-nle';
import type { ProjectedBuffBar } from './timeline-projection';
import { resolveBuildBuffDisplayName } from './timeline-quick-options';
import { resolveTimelineBuff, type TimelineRecordEdit } from './timeline-record-edit';

type TimelineRecord = Project['timeline'][number];
type BuildGrant = ReturnType<typeof grantedBuildEffects>[number];

function getHitTarget(record: TimelineRecord) {
  if (record.kind !== 'damage') return undefined;
  return record.damage ?? record.reactionEvent;
}

function getHitRecipientActorIds(record: TimelineRecord): string[] {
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

function isRecordEligibleForBuffGrant(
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

export interface TimelineDamageDiagnosis {
  formulaTree: FormulaNode | null;
  activeBuffs: InspectorActiveBuffEntry[];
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

export interface ActionGroupDerivedHit {
  id: string;
  timeMs: number;
  offsetMs: number;
  hitId: string;
  hitName: string;
  damageValue: number | null;
}

export interface ActionGroupDerivedParticle {
  id: string;
  timeMs: number;
  offsetMs: number;
  label: string;
}

export interface ActionGroupChildBuff {
  id: string;
  startMs: number;
  endMs: number;
  label: string;
  disabled: boolean;
}

export interface ActionGroupCandidateHit {
  skillId: string;
  hitId: string;
  name: string;
  category: string;
  defaultOffsetMs: number;
  isDefaultPrimary: boolean;
}

export interface ActionGroupInspection {
  actionId: string;
  derivedHits: ActionGroupDerivedHit[];
  derivedParticles: ActionGroupDerivedParticle[];
  childBuffs: ActionGroupChildBuff[];
  candidateHits: ActionGroupCandidateHit[];
}

export interface TimelineBuffInspection {
  bar: ProjectedBuffBar;
  label: string;
  sourceLabel: string;
  originTag: string;
  recipientSummary: string;
  startMs: number;
  endMs: number;
  durationMs: number;
  maxDurationMs?: number;
  contributions: { label: string; value: string }[];
  ruleDescription: string;
  disabled: boolean;
  canToggleDisable: boolean;
  isConfirmedRecord: boolean;
  parentRecordId?: string;
  parentRecordLabel?: string;
  triggerRecordId?: string;
  triggerRecordLabel?: string;
  stackSpec?: { key: string; label: string; max: number; value: number };
  counterSpec?: { key: string; label: string; cap: number; value: number | undefined };
  handoffSpec?: { recipientId: string; candidates: { id: string; name: string }[] };
  revisionSpec?: { instanceId: string; unit: QuantityUnit; currentValue: number | undefined };
}

function formatContributionAmount(targetId: string, value: number | null, unit?: string): string {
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

function collectPointEffectValues(point: DamagePoint | undefined) {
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

function resolveEffectInstanceTarget(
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

function resolveSubjectFromScope(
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

function syntheticDamageForReaction(record: TimelineRecord): DamageRequest | null {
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

const ASSUMPTION_CATEGORY_LABELS: Record<CalculationAssumption['category'], string> = {
  'hit-setup': '命中设置',
  'actor-state': '角色状态',
  'hit-premise': '命中前提',
  'buff-fallback': '增益回退',
};

const ASSUMPTION_KEY_LABELS: Record<string, string> = {
  critMode: '暴击口径',
  reactionMode: '元素反应',
  enemy: '目标敌人',
  onField: '角色站位',
  hpRatio: '生命比例',
  shielded: '护盾状态',
  nightsoul: '夜魂加持',
  nearbyEnemies: '周边目标数',
  targetHpRatio: '目标生命比例',
  targetsHit: '命中目标数',
  targetsDamaged: '受伤目标数',
  absorbedElement: '转化元素',
  [partyInfusionFact]: '队伍附魔',
  strikingHand: '攻击手位',
  partyPriorityElement: '队伍优先元素',
  predicate: '命中前提门控',
};

const ASSUMPTION_ENUM_LABELS: Record<string, string> = {
  none: '无',
  left: '左手',
  right: '右手',
  skill: '元素战技',
  burst: '元素爆发',
  'stellar-conduct': '星超导',
  'stellar-swirl': '星扩散',
  'four-winds': '四风将起',
  'azure-fang': '苍噬',
};

function resolveAssumptionSubject(
  project: Project,
  record: TimelineRecord,
  subject: string,
  primaryActorId: string,
): FactSubject | undefined {
  if (subject === 'event' || subject === 'query' || subject.endsWith(':query') || subject.startsWith('event:')) {
    return { kind: 'event' };
  }
  if (subject === 'target' || subject.endsWith(':target')) {
    return { kind: 'target', id: 'target' };
  }
  if (subject === 'team' || subject.endsWith(':team')) {
    return { kind: 'team' };
  }
  if (subject.startsWith('actor:')) {
    const actorId = subject.slice('actor:'.length);
    return actorId ? { kind: 'actor', id: actorId } : undefined;
  }
  return resolveSubjectFromScope(project, record, subject, primaryActorId);
}

function formatAssumptionValue(key: string, value: Value | null, rawLabel?: string): string {
  if (key === 'critMode') {
    const mode = value?.kind === 'enum' ? value.value : 'expected';
    if (mode === 'critical') return '明确暴击';
    if (mode === 'noncritical') return '明确不暴击';
    return '静态暴击期望';
  }
  if (key === 'reactionMode') {
    const mode = value?.kind === 'enum' ? value.value : 'none';
    if (mode === 'none') return '无反应';
    return (reactionNames as Record<string, string>)[mode] ?? mode;
  }
  if (key === 'enemy') {
    if (rawLabel) {
      const cleaned = stripSeparatorDot(rawLabel)
        .replace(/^默认敌人/, '')
        .replace(/^[（(]|[）)]$/g, '')
        .replace(/、/g, ' ')
        .trim();
      if (cleaned) return cleaned;
    }
    return '100级 全抗性 10%';
  }
  if (key === 'onField') {
    return value?.kind === 'boolean' && !value.value ? '后台' : '站场';
  }
  if (key === 'shielded') {
    return value?.kind === 'boolean' && value.value ? '有护盾' : '无护盾';
  }
  if (key === 'nightsoul') {
    return value?.kind === 'boolean' && value.value ? '夜魂加持' : '非夜魂加持';
  }
  if (value === null) {
    return stripSeparatorDot(rawLabel ?? '默认回退');
  }
  if (value.kind === 'boolean') {
    return value.value ? '是' : '否';
  }
  if (value.kind === 'enum') {
    if (value.value in ASSUMPTION_ENUM_LABELS) return ASSUMPTION_ENUM_LABELS[value.value];
    const elementText = realElementLabel(value.value);
    return elementText !== '未知元素' ? elementText : value.value;
  }
  if (key === 'hpRatio' || key === 'targetHpRatio') {
    return `${Math.round(value.value * 100)}%`;
  }
  return damageNumber(value.value);
}

function collectRawAssumptions(
  point: DamagePoint | undefined,
  talentInputs: readonly InspectorTalentInputEntry[],
): CalculationAssumption[] {
  const merged: CalculationAssumption[] = [];
  const seen = new Set<string>();
  const add = (entry: CalculationAssumption) => {
    const key = JSON.stringify([entry.category, entry.subject, entry.key]);
    if (seen.has(key)) return;
    seen.add(key);
    merged.push(entry);
  };

  for (const entry of point?.real?.assumptions ?? []) add(entry);
  for (const entry of point?.real?.structured?.assumptions ?? []) add(entry);

  // Surface preset talent input defaults (e.g. counterCharge = 0) when traced as preset
  const trace = point?.real?.structured?.trace ?? [];
  if (trace.length && talentInputs.length) {
    const existingKeys = new Set(merged.map(item => item.key));
    for (const input of talentInputs) {
      if (input.value !== undefined || existingKeys.has(input.id)) continue;
      const presetNode = trace.find(node => node.nodeId === input.id && node.provenance === 'preset');
      if (!presetNode) continue;
      add({
        category: 'hit-premise',
        subject: 'event',
        key: input.id,
        value: presetNode.value ?? { kind: 'quantity', unit: input.unit, value: input.min },
        label: `${input.label}按默认下限计算`,
      });
    }
  }

  return merged;
}

function buildAssumptionEntries(
  project: Project,
  record: TimelineRecord,
  point: DamagePoint | undefined,
  primaryActorId: string,
  actor: Project['candidate']['actors'][number] | undefined,
  selected: ReturnType<typeof findBuildHit>,
  effectInstancesById: ReadonlyMap<string, EffectInstance>,
  buffsById: ReadonlyMap<string, CalculatorBuff>,
  talentInputs: readonly InspectorTalentInputEntry[],
  explicitApplications: readonly InspectorExplicitApplicationEntry[],
  captureSpec: InspectorCaptureSpec | undefined,
  personalInfusionSpec: TimelineDamageDiagnosis['personalInfusionSpec'],
): InspectorAssumptionEntry[] {
  const hitTarget = getHitTarget(record);
  const rawList = collectRawAssumptions(point, talentInputs);
  const entries: InspectorAssumptionEntry[] = [];

  for (const assumption of rawList) {
    const id = `${assumption.category}|${assumption.subject}|${assumption.key}`;
    const categoryLabel = ASSUMPTION_CATEGORY_LABELS[assumption.category] ?? '推定假设';

    if (assumption.key === 'critMode') {
      const critVal = assumption.value?.kind === 'enum'
        && (assumption.value.value === 'critical' || assumption.value.value === 'noncritical' || assumption.value.value === 'expected')
        ? assumption.value.value
        : 'expected';
      entries.push({
        id,
        category: assumption.category,
        categoryLabel,
        subject: assumption.subject,
        key: assumption.key,
        label: '暴击口径',
        valueText: formatAssumptionValue('critMode', { kind: 'enum', value: critVal }),
        ...(record.damage ? {
          actionLabel: '固定覆写',
          overrideAction: { kind: 'record-edit', edit: { field: 'crit', value: critVal } },
        } : {}),
      });
      continue;
    }

    if (assumption.key === 'reactionMode') {
      const allowedReactions = ordinaryReactions(actor?.build?.character.identity.element ?? actor?.element);
      const rawMode = assumption.value?.kind === 'enum' ? assumption.value.value : 'none';
      const matchedReaction = allowedReactions.find(item => item === rawMode);
      const nextReaction: DamageRequest['reaction'] = matchedReaction
        ? { type: matchedReaction, trigger: 'record-owner' }
        : 'none';
      entries.push({
        id,
        category: assumption.category,
        categoryLabel,
        subject: assumption.subject,
        key: assumption.key,
        label: '元素反应',
        valueText: formatAssumptionValue('reactionMode', { kind: 'enum', value: matchedReaction ?? 'none' }),
        ...(record.damage ? {
          actionLabel: '固定覆写',
          overrideAction: { kind: 'record-edit', edit: { field: 'reaction', value: nextReaction } },
        } : {}),
      });
      continue;
    }

    if (assumption.key === 'enemy') {
      entries.push({
        id,
        category: assumption.category,
        categoryLabel,
        subject: assumption.subject,
        key: assumption.key,
        label: '目标敌人',
        valueText: formatAssumptionValue('enemy', assumption.value, assumption.label),
        actionLabel: '调整目标',
        overrideAction: { kind: 'open-target' },
      });
      continue;
    }

    if (assumption.subject.startsWith('capture:') || assumption.key === 'snapshot') {
      let actionLabel: string | undefined;
      let overrideAction: InspectorAssumptionOverrideAction | undefined;
      if (record.damage && captureSpec) {
        if (captureSpec.candidates.length > 0) {
          actionLabel = '绑定最近施放';
          overrideAction = {
            kind: 'record-edit',
            edit: { field: 'capture', recordId: captureSpec.candidates[0].id, phase: 'after' },
          };
        } else {
          actionLabel = '新建并绑定捕获点';
          overrideAction = { kind: 'record-edit', edit: { field: 'createAndBindCapture' } };
        }
      }
      entries.push({
        id,
        category: assumption.category,
        categoryLabel,
        subject: assumption.subject,
        key: assumption.key,
        label: '属性捕获来源',
        valueText: stripSeparatorDot(assumption.label ?? '按本击时刻即时锁面板'),
        ...(overrideAction ? { actionLabel, overrideAction } : {}),
      });
      continue;
    }

    if (assumption.key === 'onField') {
      const subjectActorId = assumption.subject.startsWith('actor:')
        ? assumption.subject.slice('actor:'.length)
        : primaryActorId;
      const isOnField = assumption.value?.kind === 'boolean' ? assumption.value.value : true;
      const label = subjectActorId === primaryActorId
        ? '角色站位'
        : `${actorLabel(project, subjectActorId)} 站位`;
      entries.push({
        id,
        category: assumption.category,
        categoryLabel,
        subject: assumption.subject,
        key: assumption.key,
        label,
        valueText: isOnField ? '站场' : '后台',
        ...(hitTarget ? {
          actionLabel: isOnField ? '固定站场' : '固定后台',
          overrideAction: {
            kind: 'record-edit',
            edit: {
              field: 'hitFact',
              subject: { kind: 'actor', id: subjectActorId },
              key: 'onField',
              value: { kind: 'boolean', value: isOnField },
            },
          },
        } : {}),
      });
      continue;
    }

    if (assumption.key === 'targetsHit') {
      const count = assumption.value?.kind === 'quantity' ? Math.max(0, Math.round(assumption.value.value)) : 1;
      entries.push({
        id,
        category: assumption.category,
        categoryLabel,
        subject: assumption.subject,
        key: assumption.key,
        label: '命中目标数',
        valueText: `${count}`,
        ...(record.damage ? {
          actionLabel: '固定覆写',
          overrideAction: { kind: 'record-edit', edit: { field: 'targetsHit', value: count } },
        } : hitTarget ? {
          actionLabel: '固定覆写',
          overrideAction: {
            kind: 'record-edit',
            edit: { field: 'hitFact', subject: { kind: 'event' }, key: 'targetsHit', value: { kind: 'quantity', unit: 'count', value: count } },
          },
        } : {}),
      });
      continue;
    }

    if (assumption.subject.startsWith('effect:')) {
      const instanceId = assumption.subject.slice('effect:'.length);
      const inst = effectInstancesById.get(instanceId);
      const fallbackId = nullSourceInstanceId(instanceId);
      const buffCard = buffsById.get(instanceId) ?? (fallbackId ? buffsById.get(fallbackId) : undefined);
      const resolvedTarget = resolveEffectInstanceTarget(project, effectInstancesById, instanceId, assumption.key);
      const explicitApp = explicitApplications.find(item => item.instanceId === instanceId);
      const label = stripSeparatorDot(
        buffCard
          ? buffShortName(buffCard)
          : resolvedTarget?.label
            ?? explicitApp?.label
            ?? (inst ? definitionLabel(project, inst.definition) : assumption.key),
      );
      const isExplicit = Boolean(inst?.requiresApplication || explicitApp);
      entries.push({
        id,
        category: assumption.category,
        categoryLabel,
        subject: assumption.subject,
        key: assumption.key,
        label,
        valueText: stripSeparatorDot(assumption.label ?? '默认未激活'),
        ...(hitTarget && isExplicit ? {
          actionLabel: '本击设为适用',
          overrideAction: { kind: 'record-edit', edit: { field: 'effectApplication', instanceId, active: true } },
        } : {}),
      });
      continue;
    }

    if (assumption.key === 'predicate') {
      entries.push({
        id,
        category: assumption.category,
        categoryLabel,
        subject: assumption.subject,
        key: assumption.key,
        label: '命中前提门控',
        valueText: stripSeparatorDot(assumption.label ?? '已放行未明前提'),
        ...(record.damage && selected?.hit.confirmedProc ? {
          actionLabel: '确认已触发',
          overrideAction: { kind: 'record-edit', edit: { field: 'confirmedProc', value: true } },
        } : {}),
      });
      continue;
    }

    if (
      assumption.subject.startsWith('stacking:')
      || assumption.subject.startsWith('replacement:')
      || assumption.subject.startsWith('attribute:')
    ) {
      entries.push({
        id,
        category: assumption.category,
        categoryLabel,
        subject: assumption.subject,
        key: assumption.key,
        label: stripSeparatorDot(buffTargetLabel(assumption.key) || assumption.key),
        valueText: stripSeparatorDot(assumption.label ?? '按默认策略裁决'),
      });
      continue;
    }

    // General fact / talent input / infusion / element branch fallback
    const factSubject = resolveAssumptionSubject(project, record, assumption.subject, primaryActorId);
    const talentInput = talentInputs.find(item => item.id === assumption.key);
    const isPersonalInfusion = personalInfusionSpec?.key === assumption.key;
    const baseLabel = stripSeparatorDot(
      ASSUMPTION_KEY_LABELS[assumption.key]
      ?? (isPersonalInfusion ? personalInfusionSpec.label : undefined)
      ?? talentInput?.label
      ?? entityFactLabel(project.candidate.actors, assumption.key, actor)
      ?? buffFactNames[assumption.key]
      ?? inputNames[assumption.key]
      ?? assumption.label
      ?? assumption.key,
    );
    const subjectPrefix = factSubject?.kind === 'actor' && factSubject.id !== primaryActorId
      ? actorLabel(project, factSubject.id)
      : '';
    const label = subjectPrefix && !baseLabel.startsWith(subjectPrefix)
      ? `${subjectPrefix} ${baseLabel}`
      : baseLabel;
    const valueText = formatAssumptionValue(assumption.key, assumption.value, assumption.label);

    entries.push({
      id,
      category: assumption.category,
      categoryLabel,
      subject: assumption.subject,
      key: assumption.key,
      label,
      valueText,
      ...(hitTarget && factSubject && assumption.value !== null ? {
        actionLabel: '固定覆写',
        overrideAction: {
          kind: 'record-edit',
          edit: { field: 'hitFact', subject: factSubject, key: assumption.key, value: assumption.value },
        },
      } : {}),
    });
  }

  return entries;
}

function buildBlockingErrors(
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

export function buildTimelineDamageDiagnosis(
  project: Project,
  result: EvaluationResult | undefined,
  record: TimelineRecord,
  point: DamagePoint | undefined,
): TimelineDamageDiagnosis {
  const hitTarget = getHitTarget(record);
  const primaryActorId = getHitRecipientActorIds(record)[0] ?? record.actor;
  const actor = project.candidate.actors.find(entry => entry.id === primaryActorId);
  const build = actor?.build;
  const damageReq = syntheticDamageForReaction(record);
  const selected = record.damage ? findBuildHit(build, record.damage.hit) : undefined;
  const effectInstances = result?.effectInstances ?? [];
  const effectInstancesById = new Map(effectInstances.map(entry => [entry.id, entry]));

  const buffChoices: CalculatorBuff[] = damageReq
    ? calculatorBuffChoices(project, primaryActorId, damageReq, record.timeMs, record.id)
    : [];

  const formulaTree = point?.real && damageReq
    ? buildDamageFormulaTree({
        real: point.real,
        damage: damageReq,
        buffs: buffChoices,
        build,
        actors: project.candidate.actors,
      })
    : null;

  // Map actual evaluated effect contributions for this hit
  const pointEffects = collectPointEffectValues(point);
  const buffsById = new Map(buffChoices.map(buff => [buff.id, buff]));
  const readoutsByBuffId = new Map<string, string[]>();
  const matchedInstanceIds = new Set<string>();

  for (const entry of pointEffects) {
    const exact = buffsById.get(entry.instanceId);
    const fallbackKey = exact ? undefined : nullSourceInstanceId(entry.instanceId);
    const candidate = fallbackKey ? buffsById.get(fallbackKey) : undefined;
    const buff = exact ?? candidate;
    if (buff) {
      const modifier = buff.modifiers.find(m => m.id === entry.modifierId);
      const targetLabel = modifier ? buffTargetLabel(modifier.target) : buffTargetLabel(entry.modifierId);
      const formatted = formatContributionAmount(modifier?.target ?? entry.modifierId, entry.value, entry.unit);
      const list = readoutsByBuffId.get(buff.id) ?? [];
      const text = `${targetLabel} ${formatted}`;
      if (!list.includes(text)) list.push(text);
      readoutsByBuffId.set(buff.id, list);
      matchedInstanceIds.add(entry.instanceId);
    }
  }

  const requiredInputs: RequiredInput[] = (point?.real?.structured?.requiredInputs ?? []).filter(item => item.requiredBy.length > 0);
  const missingFactKeys = new Set(requiredInputs.map(item => item.key));
  const applicationsById = new Map((hitTarget?.effectApplications ?? []).map(entry => [entry.instanceId, entry.active]));

  const activeBuffs: InspectorActiveBuffEntry[] = [];
  const inactiveBuffs: InspectorInactiveBuffEntry[] = [];
  const seenActiveIds = new Set<string>();

  for (const buff of buffChoices) {
    const readouts = readoutsByBuffId.get(buff.id) ?? [];
    const hasEngineInstance = effectInstancesById.has(buff.id);
    const label = stripSeparatorDot(buffShortName(buff));
    const sourceLabel = stripSeparatorDot([buff.source, buff.originTag].filter(Boolean).join(' '));
    const appState = applicationsById.get(buff.id);

    if (!buff.disabled && (readouts.length > 0 || buff.checked)) {
      seenActiveIds.add(buff.id);
      activeBuffs.push({
        id: buff.id,
        instanceId: hasEngineInstance ? buff.id : undefined,
        label,
        sourceLabel,
        readouts: readouts.length ? readouts : (buff.description ? [stripSeparatorDot(buff.description)] : []),
        canDisable: hasEngineInstance,
        explicit: buff.explicit,
        applicationState: appState,
      });
    } else if (buff.relevant) {
      let reason: InspectorInactiveBuffEntry['reason'] = 'untriggered';
      let reasonLabel = '未触发或未满足条件';
      if (buff.disabled) {
        reason = 'disabled';
        reasonLabel = '已禁用';
      } else if (buff.explicit && appState !== true) {
        reason = 'explicit';
        reasonLabel = appState === false ? '本击已设不适用' : '需显式确认适用';
      } else if (buff.fields.some(f => missingFactKeys.has(f.key)) || buff.requirements.some(r => missingFactKeys.has(r.key))) {
        reason = 'missing-input';
        reasonLabel = '缺少必要条件';
      } else if (buff.triggerSkill || buff.confirmTrigger) {
        reason = 'untriggered';
        reasonLabel = '时间轴内未触发';
      }
      inactiveBuffs.push({
        id: buff.id,
        instanceId: hasEngineInstance ? buff.id : undefined,
        label,
        sourceLabel,
        reason,
        reasonLabel,
        canEnableRevision: buff.disabled && hasEngineInstance,
        explicit: buff.explicit,
        applicationState: appState,
      });
    }
  }

  // Include any remaining engine effectValues not matched to a CalculatorBuff card (e.g. direct/custom effects)
  for (const entry of pointEffects) {
    if (matchedInstanceIds.has(entry.instanceId) || seenActiveIds.has(entry.instanceId)) continue;
    const resolved = resolveEffectInstanceTarget(project, effectInstancesById, entry.instanceId, entry.modifierId);
    if (!resolved) continue;
    seenActiveIds.add(entry.instanceId);
    activeBuffs.push({
      id: entry.instanceId,
      instanceId: entry.instanceId,
      label: resolved.label,
      sourceLabel: resolved.sourceLabel,
      readouts: [`${buffTargetLabel(resolved.targetId)} ${formatContributionAmount(resolved.targetId, entry.value, entry.unit)}`],
      canDisable: true,
      explicit: Boolean(effectInstancesById.get(entry.instanceId)?.requiresApplication),
      applicationState: applicationsById.get(entry.instanceId),
    });
  }

  // Include custom formula effects (non-structured definitions)
  for (const source of point?.formula.effects ?? []) {
    const id = `${source.definition}/${source.effect}/${source.action ?? ''}`;
    if (seenActiveIds.has(id)) continue;
    seenActiveIds.add(id);
    activeBuffs.push({
      id,
      label: stripSeparatorDot(effectLabel(project, source.definition, source.effect)),
      sourceLabel: stripSeparatorDot(definitionLabel(project, source.definition)),
      readouts: [],
      canDisable: false,
      explicit: false,
    });
  }

  // Talent inputs & hit condition controls
  const constellation = build?.constellation ?? 0;
  const talentInputs: InspectorTalentInputEntry[] = [];
  if (record.damage && selected?.talent?.inputs) {
    const eventFacts = subjectFacts(record.damage.facts, { kind: 'event' });
    for (const input of selected.talent.inputs) {
      if (input.usage === 'healing') continue;
      const raw = eventFacts?.[input.id]?.value;
      talentInputs.push({
        id: input.id,
        label: stripSeparatorDot(inputNames[input.id] ?? selected.entity.metadata.facts?.[input.id]?.label ?? buffFactNames[input.id] ?? input.id),
        min: input.min,
        max: talentInputMaximum(input, constellation),
        integer: Boolean(input.integer || input.type.unit === 'count'),
        unit: input.type.unit,
        value: raw?.kind === 'quantity' ? raw.value : raw === null ? null : undefined,
        isCounterCharge: input.id === 'counterCharge',
      });
    }
  }

  const hitOrdinalSpec = record.damage && selected?.hit.selection?.repetitions
    ? { repetitions: selected.hit.selection.repetitions, value: record.damage.hitOrdinal }
    : undefined;

  const partyInfusions = record.damage && selected
    ? [...calculatorPartyInfusionOptions(project, record.damage, selected, record.actor, record.timeMs, record.id).entries()]
    : [];
  const partyInfusionVal = record.damage ? subjectFacts(record.damage.facts, { kind: 'event' })?.[partyInfusionFact]?.value : undefined;
  const partyInfusionSpec = partyInfusions.length
    ? {
        options: partyInfusions,
        value: partyInfusionVal?.kind === 'enum' ? partyInfusionVal.value : 'none',
      }
    : undefined;

  const personalInfusion = record.damage && selected
    ? calculatorPersonalInfusion(selected, constellation, record.actor)
    : undefined;
  const personalInfusionVal = personalInfusion && record.damage
    ? subjectFacts(record.damage.facts, { kind: 'actor', id: record.actor })?.[personalInfusion.key]?.value
    : undefined;
  const personalInfusionSpec = personalInfusion
    ? {
        key: personalInfusion.key,
        element: personalInfusion.element,
        label: stripSeparatorDot(personalInfusion.label),
        value: personalInfusionVal?.kind === 'boolean' ? personalInfusionVal.value : personalInfusion.defaultValue,
      }
    : undefined;

  const absorbedVal = record.damage && selected?.hit.elementBy === 'absorbedElement'
    ? subjectFacts(record.damage.facts, { kind: 'event' })?.absorbedElement?.value
    : undefined;
  const absorbedElementSpec = record.damage && selected?.hit.elementBy === 'absorbedElement'
    ? { value: absorbedVal?.kind === 'enum' ? absorbedVal.value : 'none' }
    : undefined;

  const radiance = record.damage && selected ? calculatorHitRadiance(selected) : undefined;
  const radianceVal = radiance && record.damage
    ? subjectFacts(record.damage.facts, { kind: 'actor', id: record.actor })?.radiance?.value
    : undefined;
  const radianceSpec = radiance
    ? {
        options: radiance.validOptions,
        value: radianceVal?.kind === 'enum' ? radianceVal.value : radiance.defaultValue,
      }
    : undefined;

  const extraEventFields = record.damage && selected
    ? calculatorMainPageEventFields(selected, record.actor, constellation).map(field => ({
        ...field,
        label: stripSeparatorDot(field.label ?? selected.entity.metadata.facts?.[field.key]?.label ?? buffFactNames[field.key] ?? field.key),
        value: subjectFacts(record.damage!.facts, { kind: 'event' })?.[field.key]?.value,
      }))
    : [];

  // Capture source spec (for snapshotting hits)
  let captureSpec: InspectorCaptureSpec | undefined;
  if (record.damage && selected?.hit.snapshot) {
    const snap = selected.hit.snapshot;
    const candidates: InspectorCaptureSpec['candidates'] = [];
    for (const candidate of project.timeline) {
      if (candidate.actor !== record.actor || candidate.id === record.id) continue;
      if (candidate.timeMs > record.timeMs || (candidate.timeMs === record.timeMs && candidate.order >= record.order)) continue;
      const validKind = snap.sourceKind === 'capture-only'
        ? candidate.kind === 'capture'
        : (candidate.kind === 'capture' || candidate.kind === 'action');
      if (!validKind || candidate.skillId !== snap.sourceSkillId) continue;
      candidates.push({
        id: candidate.id,
        timeMs: candidate.timeMs,
        kind: candidate.kind as 'action' | 'capture',
        label: stripSeparatorDot(formatRecordLabel(project, candidate)),
      });
    }
    candidates.sort((a, b) => b.timeMs - a.timeMs);
    captureSpec = {
      sourceSkillId: snap.sourceSkillId,
      sourceKind: snap.sourceKind ?? 'action-or-capture',
      recordId: record.damage.capture?.recordId,
      phase: record.damage.capture?.phase,
      candidates,
    };
  }

  // Explicit effectApplications list
  const explicitApplications: InspectorExplicitApplicationEntry[] = [];
  const seenAppIds = new Set<string>();
  if (hitTarget) {
    const recipientIds = getHitRecipientActorIds(record);
    for (const inst of effectInstances) {
      if (!inst.requiresApplication || inst.disabled) continue;
      if (!inst.permanent && (record.timeMs < inst.startMs || record.timeMs >= inst.endMs)) continue;
      const owner = project.candidate.actors.find(a => a.id === inst.owner);
      const grant = owner?.build
        ? grantedBuildEffects(owner.build).find(g =>
            g.effect.identity.id === (inst.content?.rule ?? inst.effect)
            || g.effect.buff?.id === (inst.content?.rule ?? inst.effect),
          )
        : undefined;
      if (grant) {
        if (!isRecordEligibleForBuffGrant(project, inst.owner, grant, record)) continue;
      } else if (
        inst.recipient !== 'team'
        && inst.recipient !== 'target'
        && !recipientIds.includes(inst.recipient)
        && !(inst.recipient === 'self' && recipientIds.includes(inst.owner))
      ) {
        continue;
      }
      if (seenAppIds.has(inst.id)) continue;
      seenAppIds.add(inst.id);
      const ownerName = actorLabel(project, inst.owner);
      const label = grant
        ? stripSeparatorDot(resolveBuildBuffDisplayName(grant, ownerName).label)
        : stripSeparatorDot(definitionLabel(project, inst.definition));
      explicitApplications.push({
        instanceId: inst.id,
        label,
        sourceLabel: ownerName,
        active: applicationsById.get(inst.id),
      });
    }
    for (const entry of hitTarget.effectApplications ?? []) {
      if (seenAppIds.has(entry.instanceId)) continue;
      seenAppIds.add(entry.instanceId);
      const inst = effectInstancesById.get(entry.instanceId);
      explicitApplications.push({
        instanceId: entry.instanceId,
        label: inst ? stripSeparatorDot(definitionLabel(project, inst.definition)) : entry.instanceId,
        sourceLabel: inst ? actorLabel(project, inst.owner) : '已记录效果',
        active: entry.active,
      });
    }
  }

  // Custom editable facts (from hit, buffs, and already-recorded facts)
  const mainKeys = calculatorMainPageFactKeys(selected, constellation);
  mainKeys.add('targetsHit');
  if (selected?.hit.confirmedProc) mainKeys.add(selected.hit.confirmedProc.confirmedFact);
  const customFactMap = new Map<string, InspectorFactFieldEntry>();

  const registerFactField = (
    subject: FactSubject,
    key: string,
    type: ValueType,
    rawLabel?: string,
    max?: number,
    isMissing = false,
  ) => {
    const onOwnerOrEvent = subject.kind === 'event' || (subject.kind === 'actor' && subject.id === primaryActorId);
    if (onOwnerOrEvent && mainKeys.has(key)) return;
    if (key === 'onField') return;
    const id = JSON.stringify([subject, key]);
    const existing = customFactMap.get(id);
    if (existing) {
      if (isMissing) existing.isMissing = true;
      if (max !== undefined && (existing.max === undefined || max > existing.max)) existing.max = max;
      return;
    }
    const recordedFact = hitTarget ? subjectFacts(hitTarget.facts, subject)?.[key] : undefined;
    const subjectPrefix = subject.kind === 'actor'
      ? (subject.id === primaryActorId ? '' : actorLabel(project, subject.id))
      : subject.kind === 'target' ? '目标' : subject.kind === 'team' ? '队伍' : '';
    const baseLabel = stripSeparatorDot(
      rawLabel
      ?? entityFactLabel(project.candidate.actors, key, actor)
      ?? buffFactNames[key]
      ?? inputNames[key]
      ?? key,
    );
    const label = subjectPrefix && !baseLabel.startsWith(subjectPrefix) ? `${subjectPrefix} ${baseLabel}` : baseLabel;
    customFactMap.set(id, {
      id,
      subject,
      key,
      label,
      type,
      value: recordedFact?.value,
      provenance: recordedFact?.provenance,
      ...(max !== undefined ? { max } : {}),
      ...(isMissing ? { isMissing: true } : {}),
    });
  };

  if (hitTarget) {
    if (record.damage && selected) {
      for (const field of calculatorHitFactFields(selected, record.actor, record.actor, constellation)) {
        if (field.subject) registerFactField(field.subject, field.key, field.type, field.label);
      }
    }
    for (const buff of buffChoices) {
      for (const field of buff.fields) {
        if (field.fromTrigger || !field.subject) continue;
        const max = buff.fieldMaxes?.[JSON.stringify([field.subject, field.key])]
          ?? (buff.stacks?.key === field.key ? buff.stacks.max : undefined);
        registerFactField(field.subject, field.key, field.type, field.label, max);
      }
    }
    for (const row of hitTarget.facts ?? []) {
      for (const [key, fact] of Object.entries(row.values)) {
        if (fact.provenance === 'preset' || !fact.value) continue;
        const inferredType: ValueType = fact.value.kind === 'boolean'
          ? { kind: 'boolean' }
          : fact.value.kind === 'enum'
            ? { kind: 'enum', values: [fact.value.value] }
            : { kind: 'quantity', unit: fact.value.unit };
        registerFactField(row.subject, key, inferredType);
      }
    }
  }

  const hasNumericValue = point?.value !== null && point?.value !== undefined && Number.isFinite(point.value);
  const blockingErrors = buildBlockingErrors(result, record, point, build, selected, hasNumericValue);
  const assumptions = buildAssumptionEntries(
    project,
    record,
    point,
    primaryActorId,
    actor,
    selected,
    effectInstancesById,
    buffsById,
    talentInputs,
    explicitApplications,
    captureSpec,
    personalInfusionSpec,
  );

  // Build missingInputs list only when damage failed to produce a numeric value
  const missingInputs: InspectorMissingInputEntry[] = [];
  const seenMissing = new Set<string>();
  const allFields = [...customFactMap.values()];

  if (!hasNumericValue) {
    for (const req of requiredInputs) {
      const dedup = `${req.scope}|${req.key}`;
      if (seenMissing.has(dedup)) continue;
      seenMissing.add(dedup);

      if (req.key === 'critMode') {
        missingInputs.push({ id: dedup, key: req.key, label: '暴击口径', kind: 'crit' });
        continue;
      }
      if (req.key === 'reactionMode') {
        missingInputs.push({ id: dedup, key: req.key, label: '元素反应', kind: 'reaction' });
        continue;
      }
      if (req.scope === 'capture') {
        missingInputs.push({ id: dedup, key: req.key, label: '属性捕获来源', kind: 'capture' });
        continue;
      }
      if (req.scope === 'effect-applicability') {
        const app = explicitApplications.find(a => a.instanceId === req.key);
        missingInputs.push({
          id: dedup,
          key: req.key,
          label: app ? `${app.label} 适用确认` : '显式增益适用确认',
          kind: 'effect-application',
          instanceId: req.key,
        });
        continue;
      }
      if (req.scope === 'target' && (req.key === 'level' || req.key.startsWith('resistance.') || req.key === 'defenseReduction')) {
        missingInputs.push({ id: dedup, key: req.key, label: '目标等级与抗性配置', kind: 'enemy' });
        continue;
      }

      const subject = resolveSubjectFromScope(project, record, req.scope, primaryActorId);
      if (!subject) continue;
      const talentInput = subject.kind === 'event' ? talentInputs.find(t => t.id === req.key) : undefined;
      const label = stripSeparatorDot(
        formatCalculatorDiagnostic(`计算事实尚未明确：${req.key}`, {
          actors: project.candidate.actors,
          factFields: allFields,
          requiredInputs,
        }).replace(/^需填写/, ''),
      );
      const recordedFact = hitTarget ? subjectFacts(hitTarget.facts, subject)?.[req.key] : undefined;
      registerFactField(subject, req.key, req.type, label, talentInput?.max, true);
      missingInputs.push({
        id: dedup,
        key: req.key,
        label,
        kind: 'fact',
        subject,
        valueType: req.type,
        currentValue: recordedFact?.value,
        min: talentInput?.min,
        max: talentInput?.max ?? customFactMap.get(JSON.stringify([subject, req.key]))?.max,
        integer: talentInput?.integer ?? (req.type.kind === 'quantity' && (req.type.unit === 'count' || req.type.integer)),
      });
    }
  }

  // Sort customFactFields: missing first, then recorded explicit, then rest
  const customFactFields = [...customFactMap.values()].sort((a, b) => {
    const score = (item: InspectorFactFieldEntry) => (item.isMissing ? 3 : item.provenance === 'explicit' ? 2 : item.provenance === 'recorded' ? 1 : 0);
    return score(b) - score(a) || a.label.localeCompare(b.label, 'zh-CN');
  });

  return {
    formulaTree,
    activeBuffs,
    inactiveBuffs,
    missingInputs,
    blockingErrors,
    assumptions,
    talentInputs,
    hitOrdinalSpec,
    partyInfusionSpec,
    personalInfusionSpec,
    absorbedElementSpec,
    radianceSpec,
    extraEventFields,
    customFactFields,
    explicitApplications,
    captureSpec,
  };
}

export function buildActionGroupInspection(
  project: Project,
  actionRecord: TimelineRecord,
  result?: EvaluationResult,
): ActionGroupInspection {
  const actor = project.candidate.actors.find(entry => entry.id === actionRecord.actor);
  const build = actor?.build;
  const pointsById = new Map((result?.points ?? []).map(point => [point.id, point]));

  const derivedHits: ActionGroupDerivedHit[] = project.timeline
    .filter(entry => entry.kind === 'damage' && entry.derivedFrom?.actionRecordId === actionRecord.id)
    .sort((a, b) => a.timeMs - b.timeMs || a.order - b.order || a.id.localeCompare(b.id))
    .map(entry => {
      const hitId = entry.damage?.hit.hitId ?? '';
      const found = entry.damage ? findBuildHit(build, entry.damage.hit) : undefined;
      const hitName = stripSeparatorDot(found?.hit.name ?? formatRecordLabel(project, entry));
      return {
        id: entry.id,
        timeMs: entry.timeMs,
        offsetMs: entry.timeMs - actionRecord.timeMs,
        hitId,
        hitName,
        damageValue: pointsById.get(entry.id)?.value ?? null,
      };
    });

  const derivedParticles: ActionGroupDerivedParticle[] = project.timeline
    .filter(entry =>
      entry.derivedFrom?.actionRecordId === actionRecord.id
      && Boolean(entry.derivedParticle || entry.particleSource),
    )
    .sort((a, b) => a.timeMs - b.timeMs || a.order - b.order || a.id.localeCompare(b.id))
    .map(entry => {
      let label: string;
      if (entry.derivedParticle) {
        const dp = entry.derivedParticle;
        const elem = dp.element ? `${realElementLabel(dp.element)}元素微粒` : '无元素微粒';
        const countText = dp.countMin !== dp.countMax
          ? `${dp.countMin}~${dp.countMax}（期望 ${damageNumber(dp.expectedCount)}）`
          : `×${damageNumber(dp.expectedCount)}`;
        label = `${elem} ${countText}`;
      } else {
        label = stripSeparatorDot(formatRecordLabel(project, entry));
      }
      return {
        id: entry.id,
        timeMs: entry.timeMs,
        offsetMs: entry.timeMs - actionRecord.timeMs,
        label,
      };
    });

  const childBuffs: ActionGroupChildBuff[] = (project.buffs ?? [])
    .filter(buff => buff.parentId === actionRecord.id)
    .sort((a, b) => a.startMs - b.startMs || a.id.localeCompare(b.id))
    .map(buff => {
      const resolved = resolveTimelineBuff(project, buff);
      const buffOwner = project.candidate.actors.find(entry => entry.id === buff.actorId);
      const ownerName = buffOwner?.name ?? buffOwner?.build?.character.identity.name ?? actorLabel(project, buff.actorId);
      const label = resolved?.grants[0]
        ? stripSeparatorDot(resolveBuildBuffDisplayName(resolved.grants[0], ownerName).label)
        : stripSeparatorDot(definitionLabel(project, buff.buff.id));
      return {
        id: buff.id,
        startMs: buff.startMs,
        endMs: buff.endMs,
        label,
        disabled: Boolean(resolved?.disabled ?? buff.disabled),
      };
    });

  let candidateHits: ActionGroupCandidateHit[] = [];
  if (build) {
    const talent = build.character.talents.find(entry => entry.id === actionRecord.skillId);
    const actionKind = inferActionKind({
      actionKind: actionRecord.actionKind,
      actionVariant: actionRecord.actionVariant,
      fieldSwitch: Boolean(actionRecord.fieldSwitch),
      talentCategory: talent?.category,
    });
    candidateHits = listActionCandidateHits(build, actionRecord.skillId, actionKind).map(item => ({
      skillId: item.skillId,
      hitId: item.hitId,
      name: stripSeparatorDot(item.name),
      category: item.category,
      defaultOffsetMs: item.defaultOffsetMs,
      isDefaultPrimary: item.isDefaultPrimary,
    }));
  }

  return {
    actionId: actionRecord.id,
    derivedHits,
    derivedParticles,
    childBuffs,
    candidateHits,
  };
}

export function buildTimelineBuffInspection(
  project: Project,
  result: EvaluationResult | undefined,
  bar: ProjectedBuffBar,
): TimelineBuffInspection {
  const owner = project.candidate.actors.find(actor => actor.id === bar.ownerId);
  const ownerName = owner?.name ?? owner?.build?.character.identity.name ?? bar.ownerName;
  const buffEntry = bar.recordId
    ? project.buffs?.find(entry => entry.id === bar.recordId)
    : undefined;
  const parentRecord = buffEntry?.parentId
    ? project.timeline.find(entry => entry.id === buffEntry.parentId)
    : undefined;
  const sourceRecord = !buffEntry && bar.recordId
    ? project.timeline.find(entry => entry.id === bar.recordId)
    : undefined;
  const resolvedBuff = buffEntry ? resolveTimelineBuff(project, buffEntry) : null;
  const rank = createTalentRankReader(project.candidate.actors);

  let originTag = bar.category === 'weapon'
    ? '武器'
    : bar.category === 'artifact'
      ? '圣遗物'
      : bar.category === 'scene'
        ? '场景'
        : '角色';
  let sourceLabel = ownerName;
  let ruleDescription = '';
  let maxDurationMs = resolvedBuff?.maxDurationMs;

  const matchedGrants = resolvedBuff?.grants ?? (owner?.build
    ? grantedBuildEffects(owner.build).filter(grant => {
        const ref = grant.effect.buff ?? grant.effect.identity;
        return (bar.effectRef && definitionKey(ref) === definitionKey(bar.effectRef))
          || bar.instanceIds.some(id => id.includes(JSON.stringify(ref.id)));
      })
    : []);

  if (matchedGrants.length && owner?.build) {
    const display = resolveBuildBuffDisplayName(matchedGrants[0], ownerName);
    originTag = display.originTag;
    sourceLabel = display.originLabel === ownerName ? `${ownerName} ${display.originTag}` : `${ownerName} ${display.originLabel}`;
    const parts = matchedGrants.map(g => describeBuffEffectPart(g.effect, owner.build!, g.entity, rank));
    ruleDescription = stripSeparatorDot(formatMergedEffectParts(parts));
    if (maxDurationMs === undefined) {
      const durations = matchedGrants.flatMap(g => g.effect.lifetime.kind === 'interval' ? [g.effect.lifetime.durationMs] : []);
      if (durations.length) maxDurationMs = Math.max(...durations);
    }
  }

  // Recipient summary
  let recipientSummary = actorLabel(project, bar.recipientId);
  if (resolvedBuff?.recipientId) {
    recipientSummary = actorLabel(project, resolvedBuff.recipientId);
  } else if (bar.scope === 'target') {
    recipientSummary = '目标（减益）';
  } else if (bar.scope === 'team') {
    const eligible = project.candidate.actors.filter(actor => {
      if (!matchedGrants.length) return true;
      return matchedGrants.some(g =>
        effectRecipientMatches(g.effect.recipient, bar.ownerId, actor.id, buildRecipientIdentity(actor.build)) !== false,
      );
    });
    recipientSummary = eligible.length === project.candidate.actors.length
      ? '全队'
      : eligible.map(a => actorLabel(project, a.id)).join('、') || '全队';
  } else {
    recipientSummary = `自身（${ownerName}）`;
  }

  // Collect actual evaluated numeric contributions across damage points covered by this buff
  const targetInstanceIds = new Set(bar.instanceIds);
  const contributionMap = new Map<string, { label: string; value: string }>();
  const effectInstancesById = new Map((result?.effectInstances ?? []).map(entry => [entry.id, entry]));

  for (const point of result?.points ?? []) {
    const hitRecord = project.timeline.find(entry => entry.id === point.id);
    if (!hitRecord || hitRecord.timeMs < bar.startMs || hitRecord.timeMs > bar.endMs) continue;
    for (const entry of collectPointEffectValues(point)) {
      if (!targetInstanceIds.has(entry.instanceId)) continue;
      const grant = matchedGrants.find(g => g.effect.identity.id === entry.modifierId);
      const targetId = grant
        ? (grant.effect.target.kind === 'attribute' ? grant.effect.target.attribute.id : grant.effect.target.port)
        : effectInstancesById.get(entry.instanceId)?.modifiers?.find(m => m.definition === entry.modifierId)?.attribute
          ?? effectInstancesById.get(entry.instanceId)?.attribute
          ?? entry.modifierId;
      const key = `${targetId}`;
      if (!contributionMap.has(key)) {
        contributionMap.set(key, {
          label: buffTargetLabel(targetId),
          value: formatContributionAmount(targetId, entry.value, entry.unit),
        });
      }
    }
  }

  // Stack / counter / handoff controls for project.buffs entries
  let stackSpec: TimelineBuffInspection['stackSpec'];
  if (resolvedBuff?.stackControl && buffEntry) {
    const raw = buffEntry.facts?.[resolvedBuff.stackControl.key];
    const val = raw?.kind === 'quantity' ? raw.value : resolvedBuff.stackControl.max;
    stackSpec = {
      key: resolvedBuff.stackControl.key,
      label: stripSeparatorDot(entityFactLabel(project.candidate.actors, resolvedBuff.stackControl.key, owner) ?? buffFactNames[resolvedBuff.stackControl.key] ?? '层数'),
      max: resolvedBuff.stackControl.max,
      value: val,
    };
  }

  let counterSpec: TimelineBuffInspection['counterSpec'];
  if (resolvedBuff?.counterSpec && buffEntry) {
    const raw = buffEntry.facts?.[resolvedBuff.counterSpec.fact];
    counterSpec = {
      key: resolvedBuff.counterSpec.fact,
      label: stripSeparatorDot(entityFactLabel(project.candidate.actors, resolvedBuff.counterSpec.fact, owner) ?? buffFactNames[resolvedBuff.counterSpec.fact] ?? '计数'),
      cap: resolvedBuff.counterSpec.cap,
      value: raw?.kind === 'quantity' ? raw.value : undefined,
    };
  }

  let handoffSpec: TimelineBuffInspection['handoffSpec'];
  if (resolvedBuff?.isHandoff && buffEntry) {
    const candidates = project.candidate.actors
      .filter(actor => actor.id !== bar.ownerId)
      .map(actor => ({ id: actor.id, name: actorLabel(project, actor.id) }));
    const recipientId = buffEntry.recipientId ?? candidates[0]?.id ?? '';
    if (candidates.length) {
      handoffSpec = { recipientId, candidates };
    }
  }

  // Revision override (only when single engine instance with single numeric modifier)
  let revisionSpec: TimelineBuffInspection['revisionSpec'];
  const primaryEngineInst = bar.instanceIds.map(id => effectInstancesById.get(id)).find(Boolean);
  if (primaryEngineInst && (!primaryEngineInst.modifiers || primaryEngineInst.modifiers.length === 1)) {
    const rev = project.effectRevisions?.find(entry => entry.instanceId === primaryEngineInst.id);
    revisionSpec = {
      instanceId: primaryEngineInst.id,
      unit: primaryEngineInst.modifiers?.[0]?.unit ?? primaryEngineInst.unit,
      currentValue: rev?.value?.value,
    };
  }

  const triggerRecord = parentRecord ?? sourceRecord;
  const parentRecordLabel = parentRecord ? stripSeparatorDot(formatRecordLabel(project, parentRecord)) : undefined;
  const canToggleDisable = Boolean(buffEntry || bar.instanceIds.some(id => effectInstancesById.has(id)));

  return {
    bar,
    label: bar.label,
    sourceLabel,
    originTag,
    recipientSummary,
    startMs: bar.startMs,
    endMs: bar.endMs,
    durationMs: Math.max(0, bar.endMs - bar.startMs),
    maxDurationMs,
    contributions: [...contributionMap.values()],
    ruleDescription,
    disabled: bar.disabled,
    canToggleDisable,
    isConfirmedRecord: Boolean(buffEntry),
    parentRecordId: parentRecord?.id,
    parentRecordLabel,
    triggerRecordId: triggerRecord?.id,
    triggerRecordLabel: triggerRecord ? stripSeparatorDot(formatRecordLabel(project, triggerRecord)) : undefined,
    stackSpec,
    counterSpec,
    handoffSpec,
    revisionSpec,
  };
}
