import {
  findBuildHit,
  type AttributePanel,
  type Build,
  type CharacterDefinition,
  type CombatConditions,
  type DamagePoint,
  type DamageRequest,
  type Element,
  type Enemy,
  type EvaluationResult,
  type PartyInfusionElement,
  type Project,
  type ProjectReaction,
  type QuantityUnit,
  type Talent,
  type Value,
} from '@leyline/schema';
import type {
  CalculatorAbsorbedElementSpec,
  CalculatorFactField,
  CalculatorFactSetting,
  CalculatorMainPageEventField,
  CalculatorPersonalInfusionSpec,
  CalculatorRadianceSpec,
} from '@leyline/engine';
import type {
  CalculatorBuff,
  CardTone,
  reactionNames,
} from '../../calculator';
import { damageNumber, formatPercent, type FormulaNode } from '../../shared/formula-tree';
import { stripSeparatorDot } from '../nle/layers';

export type TimelineRecord = Project['timeline'][number];

export type InspectorTalentInputEntry = {
  id: string;
  label: string;
  min: number;
  max: number;
  integer: boolean;
  unit: QuantityUnit;
  value: number | null | undefined;
  isCounterCharge?: boolean;
};

export type InspectorCaptureSpec = {
  sourceSkillId: string;
  sourceKind: 'action-or-capture' | 'capture-only';
  recordId: string | null | undefined;
  phase: 'before' | 'after' | null | undefined;
  candidates: { id: string; timeMs: number; label: string; kind: 'action' | 'capture' }[];
};

export type InspectorBuffIconSummary = {
  id: string;
  icon: CalculatorBuff['icon'];
  tone?: CardTone;
  label: string;
  rows: readonly (readonly [string, string])[];
};

export interface TimelineDamageDiagnosis {
  criticalDamage: number | null;
  expectedDamage: number | null;
  formulaTree: FormulaNode | null;
  activeBuffIcons: InspectorBuffIconSummary[];
  buffs: CalculatorBuff[];
  damageRequest: DamageRequest | null;
  blockingErrors: string[];
  talentInputs: InspectorTalentInputEntry[];
  standalone?: ProjectReaction;
  hitElement?: Element;
  effectiveEnemy: Enemy;
  context: {
    intervals: CombatConditions;
    factFields: (CalculatorFactField & { label: string })[];
    hitFacts: CalculatorFactSetting[];
    mainPageFactKeys: Set<string>;
    actorNames: ReadonlyMap<string, string>;
    actorPanels: ReadonlyMap<string, AttributePanel>;
    buildsByActorId: ReadonlyMap<string, Build>;
    coordinatedDealerId: string;
    constellation: number;
  };
  controls: {
    hitInputs: NonNullable<Talent['inputs']>;
    queryFacts?: CharacterDefinition['metadata']['facts'];
    reactionChoices: (keyof typeof reactionNames)[];
    hitOrdinalSpec?: { repetitions: number; value?: number };
    partyInfusionSpec?: { options: [PartyInfusionElement, string[]][]; value: string };
    personalInfusionSpec?: {
      spec: CalculatorPersonalInfusionSpec;
      key: string;
      element: string;
      label: string;
      value: boolean;
    };
    absorbedElementSpec?: { spec: CalculatorAbsorbedElementSpec; value: string };
    radianceSpec?: { spec: CalculatorRadianceSpec; options: readonly string[]; value: string };
    extraEventFields: (CalculatorMainPageEventField & { label: string; value: Value | null | undefined })[];
    captureSpec?: InspectorCaptureSpec;
  };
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

export function formatContributionAmount(targetId: string, value: number | null, unit?: string): string {
  const target = targetId.replace(/^attribute\./, '');
  const isMultiplier = target.endsWith('baseMultiplier') || target.endsWith('elevationFactor')
    || target === 'lohenWillGainMultiplier' || target === 'incomingPoiseDamageMultiplier';
  if (target === 'aimChargeInstant' && value === 1) return '免蓄力';
  if (unit === 'milliseconds' && value != null) return `${damageNumber(value / 1000)} 秒`;
  if (value == null || !Number.isFinite(value)) return '—';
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
