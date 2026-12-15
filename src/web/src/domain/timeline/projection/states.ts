import {
  definitionKey,
  resolveStateOverrideSpans,
  type ActionStateSegment,
  type ActionStateVariableInfo,
  type EvaluationResult,
  type Project,
  type Value,
  type ValueType,
} from '@leyline/schema';
import { clampTimeMs } from '../actions/timeline-scale';

export interface ActorStateVariableOption {
  key: string;
  label: string;
  kind: 'value' | 'stacked';
  type: ValueType;
  capacity: number | null;
  isRatio: boolean;
  defaultDurationMs?: number;
}

export interface ProjectedStateItem {
  id: string;
  kind: 'derived' | 'override';
  actorId: string;
  stateKey: string;
  stateLabel: string;
  label: string;
  valueText: string;
  value: Value | null;
  valueType: ValueType;
  capacity: number | null;
  isRatio: boolean;
  defaultDurationMs?: number;
  startMs: number;
  endMs: number;
  openEnded?: boolean;
  row: number;
  overrideId?: string;
}

function isBoilerplateActiveKey(key: string, label: string | undefined): boolean {
  return !label && key.endsWith('.active');
}

export function isRatioStateKey(key: string, type: ValueType): boolean {
  if (type.kind !== 'quantity' || type.unit !== 'scalar') return false;
  const lower = key.toLowerCase();
  return lower.includes('ratio') || lower.includes('bondoflife');
}

function fallbackStateLabel(key: string): string {
  const suffix = key.includes('.') ? key.slice(key.lastIndexOf('.') + 1) : key;
  const known: Record<string, string> = {
    resolve: '愿力',
    chiselLightMirrorCount: '琢光镜',
    chiselLightMirror: '草元素附魔',
    directiveMarked: '血偿勒令',
    masqueRedDeath: '红死之宴',
    bondOfLifeRatio: '生命之契',
    eyeActive: '雷罚恶曜之眼',
    musouIsshin: '梦想一心',
    universalRevelry: '普世欢腾',
    nightVigil: '夜巡',
    ancientName: '死生之炉',
    crystallineInfusion: '岩附魔',
    artillerySupport: '金花礼炮',
  };
  return known[suffix] ?? suffix;
}

export function formatStateValueText(
  value: Value | null,
  type: ValueType,
  capacity: number | null,
  isRatio: boolean,
): string {
  if (value === null) return '—';
  if (value.kind === 'boolean') return value.value ? '开启' : '关闭';
  if (value.kind === 'enum') return value.value;
  if (isRatio) {
    const pct = Number((value.value * 100).toFixed(1));
    return `${pct}%`;
  }
  const num = Number(value.value.toFixed(2));
  if (capacity !== null) {
    const cap = Number(capacity.toFixed(2));
    return `${num}/${cap}`;
  }
  return `${num}`;
}

function stateBarLabel(stateLabel: string, value: Value | null, valueText: string): string {
  if (value?.kind === 'boolean') {
    return value.value ? stateLabel : `${stateLabel} 关闭`;
  }
  return `${stateLabel} ${valueText}`;
}

export function defaultOverrideValueForVariable(variable: ActorStateVariableOption): Value {
  if (variable.type.kind === 'boolean') {
    return { kind: 'boolean', value: true };
  }
  if (variable.type.kind === 'enum') {
    return { kind: 'enum', value: variable.type.values[0] ?? 'default' };
  }
  if (variable.isRatio) {
    const cap = variable.capacity ?? 1;
    if (variable.key.toLowerCase().includes('bondoflife') && cap >= 1.3) {
      return { kind: 'quantity', unit: variable.type.unit, value: 1.3 };
    }
    return { kind: 'quantity', unit: variable.type.unit, value: Math.min(1, cap) };
  }
  const defaultNum = variable.capacity !== null ? variable.capacity : 1;
  return { kind: 'quantity', unit: variable.type.unit, value: defaultNum };
}

export interface StateQuickPreset {
  label: string;
  value: Value;
}

/** Build concise commonly-used preset buttons for a state variable (ratio / stack / enum). */
export function stateValueQuickPresets(
  variable: Pick<ActorStateVariableOption, 'key' | 'type' | 'capacity' | 'isRatio'>,
): StateQuickPreset[] {
  const { type, capacity, isRatio } = variable;
  if (type.kind === 'enum') {
    return type.values.map(val => ({ label: val, value: { kind: 'enum', value: val } }));
  }
  if (type.kind !== 'quantity') return [];
  const unit = type.unit;
  if (isRatio) {
    const cap = capacity ?? 1;
    const candidates = variable.key.toLowerCase().includes('bondoflife')
      ? [0.3, 0.65, 1.3, 1.45, cap]
      : [0, 0.3, 0.5, 1, cap];
    const unique = candidates.filter((v, idx, arr) => v >= 0 && v <= cap + 1e-9 && arr.findIndex(x => Math.abs(x - v) < 1e-6) === idx);
    return unique.map(v => ({
      label: Math.abs(v - cap) < 1e-6 && cap > 0 ? `满 ${Math.round(v * 100)}%` : `${Math.round(v * 100)}%`,
      value: { kind: 'quantity', unit, value: v },
    }));
  }
  if (capacity !== null && capacity > 0) {
    const candidates = capacity <= 4
      ? Array.from({ length: capacity + 1 }, (_, i) => i)
      : capacity >= 60
        ? [0, Math.round(capacity / 3), Math.round((capacity * 2) / 3), capacity]
        : [0, Math.round(capacity / 2), capacity];
    const unique = [...new Set(candidates)];
    return unique.map(v => ({
      label: v === capacity ? `满 ${v}` : `${v}`,
      value: { kind: 'quantity', unit, value: v },
    }));
  }
  return [];
}

export function stateValuesEqual(a: Value | null | undefined, b: Value | null | undefined): boolean {
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind === 'quantity' && b.kind === 'quantity') {
    return a.unit === b.unit && Math.abs(a.value - b.value) < 1e-6;
  }
  return a.value === b.value;
}

/** Collect all meaningful mechanism state variables declared for an actor. */
export function listActorStateVariables(
  project: Project,
  result: EvaluationResult | undefined,
  actorId: string,
): ActorStateVariableOption[] {
  const actor = project.candidate.actors.find(entry => entry.id === actorId);
  const charFacts = actor?.build?.character.metadata.facts ?? {};
  const actionState = project.actionStates?.find(entry => entry.actorId === actorId);
  const run = result?.actionStateRuns?.find(entry => entry.actorId === actorId);

  const rawVariables: ActionStateVariableInfo[] = [];
  if (run?.variables?.length) {
    rawVariables.push(...run.variables);
  } else if (actionState) {
    const smKey = definitionKey(actionState.actions.calculation.stateMachine);
    const sm = actionState.actions.calculation.bundle.stateMachines.find(
      entry => definitionKey(entry.identity) === smKey,
    );
    for (const state of sm?.states ?? []) {
      const defaultDurationMs = state.duration?.kind === 'literal'
        && state.duration.value.kind === 'quantity'
        && state.duration.value.unit === 'milliseconds'
        && state.duration.value.value > 0
        ? state.duration.value.value
        : undefined;
      rawVariables.push({
        key: state.key,
        ...(state.label ? { label: state.label } : {}),
        kind: state.kind,
        type: state.type,
        capacity: state.capacity,
        ...(defaultDurationMs !== undefined ? { defaultDurationMs } : {}),
      });
    }
  }

  const options: ActorStateVariableOption[] = [];
  const seen = new Set<string>();
  for (const variable of rawVariables) {
    if (seen.has(variable.key) || isBoilerplateActiveKey(variable.key, variable.label)) continue;
    seen.add(variable.key);
    const factLabel = charFacts[variable.key]?.label;
    const label = variable.label ?? (factLabel && factLabel.length <= 16 ? factLabel : undefined) ?? fallbackStateLabel(variable.key);
    options.push({
      key: variable.key,
      label,
      kind: variable.kind,
      type: variable.type,
      capacity: variable.capacity,
      isRatio: isRatioStateKey(variable.key, variable.type),
      ...(variable.defaultDurationMs !== undefined ? { defaultDurationMs: variable.defaultDurationMs } : {}),
    });
  }

  // Also include any actor manual stateOverrides whose key isn't in the state machine.
  for (const override of project.stateOverrides ?? []) {
    if (override.actor !== actorId || seen.has(override.stateKey)) continue;
    seen.add(override.stateKey);
    const valueType: ValueType = override.value.kind === 'boolean'
      ? { kind: 'boolean' }
      : override.value.kind === 'enum'
        ? { kind: 'enum', values: [override.value.value] }
        : { kind: 'quantity', unit: override.value.unit };
    const factLabel = charFacts[override.stateKey]?.label;
    options.push({
      key: override.stateKey,
      label: (factLabel && factLabel.length <= 16 ? factLabel : undefined) ?? fallbackStateLabel(override.stateKey),
      kind: 'value',
      type: valueType,
      capacity: null,
      isRatio: isRatioStateKey(override.stateKey, valueType),
    });
  }

  return options;
}

/** Subtract override spans `[s, e)` from a derived segment `[startMs, endMs)` so they never visually stack. */
function clipDerivedRange(
  startMs: number,
  endMs: number,
  cuts: readonly { startMs: number; endMs: number }[],
): { startMs: number; endMs: number }[] {
  let pieces = [{ startMs, endMs }];
  for (const cut of cuts) {
    const next: { startMs: number; endMs: number }[] = [];
    for (const piece of pieces) {
      if (cut.endMs <= piece.startMs || cut.startMs >= piece.endMs) {
        next.push(piece);
        continue;
      }
      if (cut.startMs > piece.startMs) next.push({ startMs: piece.startMs, endMs: cut.startMs });
      if (cut.endMs < piece.endMs) next.push({ startMs: cut.endMs, endMs: piece.endMs });
    }
    pieces = next;
    if (!pieces.length) break;
  }
  return pieces.filter(piece => piece.endMs > piece.startMs);
}

/**
 * Project an actor's mechanism state machine segments + manual state overrides into multi-row track items.
 * Each state variable stays on its own consistent row so stepped stack changes align cleanly.
 */
export function projectActorStates(
  project: Project,
  result: EvaluationResult,
  actorId: string,
  durationMs: number,
): { items: ProjectedStateItem[]; rowCount: number } {
  const variables = listActorStateVariables(project, result, actorId);
  const variableByKey = new Map(variables.map(entry => [entry.key, entry]));
  const run = result.actionStateRuns?.find(entry => entry.actorId === actorId);

  const actorOverrides = (project.stateOverrides ?? []).filter(entry => entry.actor === actorId);
  const resolvedOverrides = resolveStateOverrideSpans(actorOverrides, durationMs);
  const cutsByKey = new Map<string, { startMs: number; endMs: number }[]>();
  for (const span of resolvedOverrides) {
    const list = cutsByKey.get(span.override.stateKey) ?? [];
    list.push({ startMs: span.startMs, endMs: span.endMs });
    cutsByKey.set(span.override.stateKey, list);
  }

  const derivedByKey = new Map<string, ActionStateSegment[]>();
  for (const segment of run?.segments ?? []) {
    const info = variableByKey.get(segment.stateKey);
    if (!info && isBoilerplateActiveKey(segment.stateKey, undefined)) continue;
    const list = derivedByKey.get(segment.stateKey) ?? [];
    list.push(segment);
    derivedByKey.set(segment.stateKey, list);
  }

  // Row order follows declared variable order, keeping only keys that actually have visible items.
  const activeKeyOrder: string[] = [];
  for (const variable of variables) {
    if ((derivedByKey.get(variable.key)?.length ?? 0) > 0 || (cutsByKey.get(variable.key)?.length ?? 0) > 0) {
      activeKeyOrder.push(variable.key);
    }
  }
  for (const key of derivedByKey.keys()) {
    if (!activeKeyOrder.includes(key)) activeKeyOrder.push(key);
  }
  for (const key of cutsByKey.keys()) {
    if (!activeKeyOrder.includes(key)) activeKeyOrder.push(key);
  }

  const rowByKey = new Map(activeKeyOrder.map((key, index) => [key, index]));
  const items: ProjectedStateItem[] = [];

  for (const [stateKey, segments] of derivedByKey.entries()) {
    const info = variableByKey.get(stateKey);
    const stateLabel = info?.label ?? fallbackStateLabel(stateKey);
    const valueType: ValueType = info?.type ?? { kind: 'boolean' };
    const capacity = info?.capacity ?? null;
    const isRatio = info?.isRatio ?? isRatioStateKey(stateKey, valueType);
    const row = rowByKey.get(stateKey) ?? 0;
    const cuts = cutsByKey.get(stateKey) ?? [];

    segments.forEach((seg, segIndex) => {
      if (seg.value === null) return;
      const openEnded = seg.endMs === null;
      const rawStart = clampTimeMs(seg.startMs);
      const rawEnd = clampTimeMs(seg.endMs ?? Math.max(durationMs, rawStart + 1000));
      if (rawEnd <= rawStart) return;
      const pieces = cuts.length ? clipDerivedRange(rawStart, rawEnd, cuts) : [{ startMs: rawStart, endMs: rawEnd }];
      const valueText = formatStateValueText(seg.value, valueType, capacity, isRatio);
      const label = stateBarLabel(stateLabel, seg.value, valueText);

      pieces.forEach((piece, pieceIndex) => {
        items.push({
          id: `state-derived:${actorId}:${stateKey}:${segIndex}:${pieceIndex}`,
          kind: 'derived',
          actorId,
          stateKey,
          stateLabel,
          label,
          valueText,
          value: seg.value,
          valueType,
          capacity,
          isRatio,
          ...(info?.defaultDurationMs !== undefined ? { defaultDurationMs: info.defaultDurationMs } : {}),
          startMs: piece.startMs,
          endMs: piece.endMs,
          openEnded: openEnded && piece.endMs === rawEnd,
          row,
        });
      });
    });
  }

  for (const span of resolvedOverrides) {
    const { override } = span;
    const info = variableByKey.get(override.stateKey);
    const stateLabel = info?.label ?? fallbackStateLabel(override.stateKey);
    const valueType: ValueType = info?.type ?? (
      override.value.kind === 'boolean'
        ? { kind: 'boolean' }
        : override.value.kind === 'enum'
          ? { kind: 'enum', values: [override.value.value] }
          : { kind: 'quantity', unit: override.value.unit }
    );
    const capacity = info?.capacity ?? null;
    const isRatio = info?.isRatio ?? isRatioStateKey(override.stateKey, valueType);
    const row = rowByKey.get(override.stateKey) ?? 0;
    const valueText = formatStateValueText(override.value, valueType, capacity, isRatio);
    const label = stateBarLabel(stateLabel, override.value, valueText);
    const startMs = clampTimeMs(span.startMs);
    const endMs = clampTimeMs(Math.max(startMs + 1, span.endMs));

    items.push({
      id: `state-override:${override.id}`,
      kind: 'override',
      actorId,
      stateKey: override.stateKey,
      stateLabel,
      label,
      valueText,
      value: override.value,
      valueType,
      capacity,
      isRatio,
      ...(info?.defaultDurationMs !== undefined ? { defaultDurationMs: info.defaultDurationMs } : {}),
      startMs,
      endMs,
      openEnded: span.openEnded,
      row,
      overrideId: override.id,
    });
  }

  items.sort((a, b) => a.row - b.row || a.startMs - b.startMs || (a.kind === 'override' ? 1 : 0) - (b.kind === 'override' ? 1 : 0));
  return { items, rowCount: Math.max(1, activeKeyOrder.length) };
}
