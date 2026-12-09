import {
  findBuildHit,
  partyInfusionFact,
  type CalculationAssumption,
  type DamagePoint,
  type DamageRequest,
  type EffectInstance,
  type FactSubject,
  type Project,
  type Value,
} from '@leyline/schema';
import { ordinaryReactions } from '@leyline/schema/hit-bindings';
import {
  buffFactNames,
  buffShortName,
  buffTargetLabel,
  entityFactLabel,
  inputNames,
  nullSourceInstanceId,
  reactionNames,
  type CalculatorBuff,
} from '../../calculator';
import { damageNumber } from '../../shared/formula-tree';
import { actorLabel, definitionLabel, realElementLabel } from '../../shared/workbench-labels';
import { stripSeparatorDot } from '../nle/layers';
import {
  getHitTarget,
  resolveEffectInstanceTarget,
  resolveSubjectFromScope,
  type InspectorAssumptionEntry,
  type InspectorAssumptionOverrideAction,
  type InspectorCaptureSpec,
  type InspectorExplicitApplicationEntry,
  type InspectorTalentInputEntry,
  type TimelineDamageDiagnosis,
  type TimelineRecord,
} from './shared';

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

export function buildAssumptionEntries(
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
