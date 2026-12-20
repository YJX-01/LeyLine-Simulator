import { isActionActivationUnlocked } from '@leyline/engine';
import type {
  ActionKind,
  ActionLayer,
  CharacterActionsDefinition,
  Project,
} from '@leyline/schema';
import type {
  ActorStanceOption,
  CharacterActionDef,
  PaletteActionChoice,
  PaletteKeySlot,
  QuickActionKind,
  SelectableActorAction,
  SelectableActorActionVariant,
} from './timeline-action-types';

type TimelineActor = Project['candidate']['actors'][number];

export interface StanceMatchResult {
  entries: CharacterActionDef[];
  isStanceModified: boolean;
}

export interface ActorStanceContext {
  stances: ActorStanceOption[];
  activeStanceId: string | null;
  stanceOf(entry: CharacterActionDef): string | null;
  pickForActiveStance(filterFn: (entry: CharacterActionDef) => boolean): StanceMatchResult;
}

const CONSTELLATION_ONLY_VARIANT_RE = /^(?:c[1-6](?:[-_]|$)|(?:a|n)\d+-c[1-6]$|(?:burst|skill|charged|aim|hold-1)-c[1-6]$|windfavored-c[1-6]|shunsuiken-c[1-6]|multi-aim-\d+-c[1-6]|overcharged-c[1-6]|recast-c[1-6]|impale-c[1-6]|equitable-judgment-c[1-6]|tonic-shot-hold-c[1-6]|scalespiker-cannon-c[1-6]|rings-c[1-6]|phantasm-c[1-6]|c[1-6]-)/i;
const CONSTELLATION_ONLY_ID_RE = /[._-]c[1-6](?:[._-]|$)/i;
const ENTRY_ACTION_RE = /(?:^|[._-])(swap-wave|swap-in|entry|nightsoul-transmission)(?:[._-]|$)/i;
const SPECIAL_SKILL_VARIANT_RE = /^(?:special-skill|recast|overcharged|impale(?:-tier-\d+)?|e[2-9]|special-\d+)$/i;
const SPECIAL_BURST_VARIANT_RE = /^(?:special-burst|burst-kick)$/i;
const HOLD_SKILL_VARIANT_RE = /^(?:short-)?hold(?:-\d+)?$/i;
const BASE_NORMAL_VARIANT_RE = /^[an](\d+)$/i;
const STANCE_STEP_RE = /(\d+)$/;

export function countNormalComboSteps(actor: TimelineActor | undefined): number {
  const normal = actor?.build?.character.talents.find(talent => talent.category === 'normal');
  if (!normal) return 4;
  const count = normal.hits.filter(hit => hit.category === 'normal').length;
  return Math.max(1, Math.min(6, count || 4));
}

export function inferKindFromAction(entry: CharacterActionDef): ActionKind {
  if (entry.kind) return entry.kind;
  const id = entry.id.toLowerCase();
  if (/\.normal\.\d+$/.test(id)) return 'normal';
  if (/\.charged(?:$|\.)/.test(id)) return 'charged';
  if (/\.aim(?:$|\.)/.test(id)) return 'aim';
  if (/\.plunge(?:$|\.)/.test(id)) return 'plunge';
  if (/\.burst(?:$|\.)/.test(id)) return 'burst';
  if (/\.skill(?:$|\.)|\.special\./.test(id)) return 'skill';
  if (/\.dash(?:$|\.)/.test(id)) return 'dash';
  if (/\.jump(?:$|\.)/.test(id)) return 'jump';
  return 'other';
}

function isConstellationNonKeyAction(entry: CharacterActionDef): boolean {
  if (entry.hiddenFromActionBar) return true;
  const hasConstellationGate = (entry.activation?.constellation ?? 0) > 0;
  if (!hasConstellationGate) return false;
  const v = entry.variant ?? '';
  if (CONSTELLATION_ONLY_VARIANT_RE.test(v) || CONSTELLATION_ONLY_ID_RE.test(entry.id)) {
    return true;
  }
  return false;
}

function isEntrySkillAction(entry: CharacterActionDef): boolean {
  if (entry.layer === 'L4') return true;
  const v = entry.variant ?? '';
  return ENTRY_ACTION_RE.test(entry.id) || ENTRY_ACTION_RE.test(v);
}

export function isHiddenPassiveOrTriggerAction(entry: CharacterActionDef): boolean {
  if (entry.hiddenFromActionBar) return true;
  if (entry.layer) return false;
  const kind = inferKindFromAction(entry);
  if (kind === 'other' && !isEntrySkillAction(entry)) return true;
  if (isConstellationNonKeyAction(entry)) return true;
  return false;
}

function isImplicitEnhancedNormal(entry: CharacterActionDef): boolean {
  const kind = inferKindFromAction(entry);
  if (kind !== 'normal') return false;
  if (isConstellationNonKeyAction(entry)) return false;
  const v = entry.variant ?? '';
  return Boolean(v) && !BASE_NORMAL_VARIANT_RE.test(v);
}

function extractComboStep(entry: CharacterActionDef, fallbackIndex: number): number {
  if (entry.comboStep !== undefined) return entry.comboStep;
  const v = entry.variant ?? '';
  const baseMatch = v.match(BASE_NORMAL_VARIANT_RE);
  if (baseMatch) return Number(baseMatch[1]);
  const tailMatch = v.match(STANCE_STEP_RE) ?? entry.id.match(/\.(\d+)$/);
  if (tailMatch) return Number(tailMatch[1]);
  return fallbackIndex;
}

export function inferActionLayer(entry: CharacterActionDef): ActionLayer {
  if (entry.layer) return entry.layer;
  const kind = inferKindFromAction(entry);
  if (isEntrySkillAction(entry)) return 'L4';
  if (kind === 'swap' || kind === 'dash' || kind === 'jump' || kind === 'walk') return 'L1';
  const v = (entry.variant ?? '').toLowerCase();
  if (kind === 'skill' && SPECIAL_SKILL_VARIANT_RE.test(v)) return 'L3';
  if (kind === 'burst' && SPECIAL_BURST_VARIANT_RE.test(v)) return 'L3';
  return 'L2';
}

function extractImplicitStancePrefixes(entries: readonly CharacterActionDef[]): string[] {
  const prefixes = new Set<string>();
  for (const entry of entries) {
    if (!isImplicitEnhancedNormal(entry)) continue;
    const v = (entry.variant ?? '').toLowerCase();
    const match = v.match(/^([a-z]+(?:-[a-z]+)*?)-(?:[an]?\d+|tap|bite|punch)$/);
    if (match?.[1]) prefixes.add(`${match[1]}-`);
  }
  return [...prefixes];
}

function inferImplicitStanceId(
  entry: CharacterActionDef,
  hasExplicitStances: boolean,
  hasImplicitEnhanced: boolean,
  implicitPrefixes: readonly string[],
): string | null {
  if (entry.stance) return entry.stance;
  if (hasExplicitStances || !hasImplicitEnhanced) return null;
  const kind = inferKindFromAction(entry);
  const v = (entry.variant ?? '').toLowerCase();
  if (kind === 'normal' && v && !BASE_NORMAL_VARIANT_RE.test(v)) return '__enhanced__';
  if ((kind === 'charged' || kind === 'plunge' || kind === 'dash' || kind === 'jump') && v) {
    if (implicitPrefixes.some(prefix => v.startsWith(prefix))) return '__enhanced__';
    if (v === 'nightsoul' || v.startsWith('surfing-')) return '__enhanced__';
  }
  return null;
}

function subKeyForIndex(primaryKey: string, index: number): string | undefined {
  if (index === 0) return primaryKey;
  if (index === 1) return 'K';
  if (index === 2) return 'L';
  return String(index + 1);
}

function genericSkillOptionLabel(entry: CharacterActionDef, index: number, total: number): string {
  const v = (entry.variant ?? '').toLowerCase();
  if (total === 1) return 'E';
  if (total === 2) {
    if (HOLD_SKILL_VARIANT_RE.test(v) || index === 1) return '长E';
    return '短E';
  }
  return `E${index + 1}`;
}

function genericChargedOptionLabel(entry: CharacterActionDef, index: number, total: number): string {
  if (total === 1) return '重击';
  if (entry.channel) return `重击${index + 1}`;
  return `重击${index + 1}`;
}

function genericPlungeOptionLabel(index: number, total: number): string {
  return total === 1 ? '下落' : `下落${index + 1}`;
}

function genericBurstOptionLabel(index: number, total: number): string {
  return total === 1 ? 'Q' : `Q${index + 1}`;
}

function sortBySlotOrder(entries: CharacterActionDef[]): CharacterActionDef[] {
  return [...entries].sort((a, b) => {
    const ao = a.slotOrder ?? (HOLD_SKILL_VARIANT_RE.test(a.variant ?? '') ? 2 : 1);
    const bo = b.slotOrder ?? (HOLD_SKILL_VARIANT_RE.test(b.variant ?? '') ? 2 : 1);
    return ao - bo;
  });
}

function formatHoldShort(holdDurationMs?: number): string {
  if (!holdDurationMs || holdDurationMs <= 0) return '';
  const sec = holdDurationMs / 1000;
  return ` ${Number(sec.toFixed(2))}s`;
}

export function formatActionDefinitionBadge(
  actionDef: CharacterActionDef | undefined,
  variant?: string,
  holdDurationMs?: number,
): string {
  const holdSuffix = formatHoldShort(holdDurationMs);
  if (actionDef) {
    const kind = inferKindFromAction(actionDef);
    const layer = inferActionLayer(actionDef);
    const isStance = Boolean(actionDef.stance || isImplicitEnhancedNormal(actionDef));
    if (layer === 'L4') return '出场';
    if (layer === 'L3') {
      if (kind === 'burst') return '特Q';
      return '特E';
    }
    if (kind === 'normal') {
      const step = extractComboStep(actionDef, 1);
      return `${isStance ? '特A' : 'A'}${step}`;
    }
    if (kind === 'charged' || kind === 'aim') return `重击${holdSuffix}`;
    if (kind === 'plunge') return '下落';
    if (kind === 'skill') {
      const v = (variant ?? actionDef.variant ?? '').toLowerCase();
      if (HOLD_SKILL_VARIANT_RE.test(v) || actionDef.id.includes('.hold')) return '长E';
      if (actionDef.slotOrder && actionDef.slotOrder > 1) return `E${actionDef.slotOrder}`;
      return 'E';
    }
    if (kind === 'burst') return 'Q';
    if (kind === 'dash') return '闪避';
    if (kind === 'jump') return '跳跃';
  }
  if (!variant) return holdSuffix ? `重击${holdSuffix}` : '';
  if (/^[an]\d+$/i.test(variant)) return `A${variant.slice(1)}`;
  const map: Record<string, string> = {
    charged: `重击${holdSuffix}`,
    aim: `重击${holdSuffix}`,
    plunge: '下落',
    tap: 'E',
    hold: '长E',
    'special-skill': '特E',
    burst: 'Q',
    'special-burst': '特Q',
    dash: '闪避',
    jump: '跳跃',
    entry: '出场',
    'swap-wave': '出场',
  };
  return map[variant] ?? '';
}

function buildGenericInspectorLabel(
  entry: CharacterActionDef,
  indexInGroup: number,
  groupTotal: number,
  stanceLabel: string | null,
): { label: string; shortLabel: string } {
  const kind = inferKindFromAction(entry);
  const layer = inferActionLayer(entry);
  const prefix = stanceLabel ? `${stanceLabel} ` : '';
  if (layer === 'L4') {
    const short = groupTotal > 1 ? `出场${indexInGroup + 1}` : '出场';
    return { label: `${prefix}${short}`, shortLabel: short };
  }
  if (layer === 'L3') {
    const base = kind === 'burst' ? '特Q' : '特E';
    const short = groupTotal > 1 ? `${base}${indexInGroup + 1}` : base;
    return { label: `${prefix}${short}`, shortLabel: short };
  }
  if (kind === 'normal') {
    const step = extractComboStep(entry, indexInGroup + 1);
    const short = `${stanceLabel ? '特A' : 'A'}${step}`;
    return { label: `${prefix}普攻 ${step} 段`, shortLabel: short };
  }
  if (kind === 'charged' || kind === 'aim') {
    const short = genericChargedOptionLabel(entry, indexInGroup, groupTotal);
    return { label: `${prefix}${short}`, shortLabel: short };
  }
  if (kind === 'plunge') {
    const short = genericPlungeOptionLabel(indexInGroup, groupTotal);
    return { label: `${prefix}${short}`, shortLabel: short };
  }
  if (kind === 'skill') {
    const short = genericSkillOptionLabel(entry, indexInGroup, groupTotal);
    return { label: `${prefix}${short}`, shortLabel: short };
  }
  if (kind === 'burst') {
    const short = genericBurstOptionLabel(indexInGroup, groupTotal);
    return { label: `${prefix}${short}`, shortLabel: short };
  }
  if (kind === 'dash') return { label: `${prefix}闪避`, shortLabel: '闪避' };
  if (kind === 'jump') return { label: `${prefix}跳跃`, shortLabel: '跳跃' };
  return { label: `${prefix}${entry.variant ?? entry.id}`, shortLabel: entry.variant ?? '动作' };
}

export function resolveActorStances(
  actionsDef: CharacterActionsDefinition | undefined,
  unlockedActions: readonly CharacterActionDef[],
  ascension: number | undefined,
  constellation: number | undefined,
  requestedStanceId: string | null,
): ActorStanceContext {
  const explicitStances = (actionsDef?.stances ?? []).filter(stance =>
    isActionActivationUnlocked(stance.activation, { ascension, constellation }),
  );
  const hasExplicitStances = explicitStances.length > 0;
  const hasImplicitEnhanced = !hasExplicitStances && unlockedActions.some(isImplicitEnhancedNormal);
  const implicitPrefixes = hasImplicitEnhanced ? extractImplicitStancePrefixes(unlockedActions) : [];

  const stances: ActorStanceOption[] = [];
  if (hasExplicitStances) {
    const hasAlt = explicitStances.some(s => s.role === 'alt');
    stances.push({
      id: '__base__',
      label: hasAlt ? '态1' : '常态',
      role: 'base',
      entersOnActionIds: [],
      exitsOnActionIds: [],
    });
    explicitStances.forEach((stance, idx) => {
      const label = stance.role === 'alt'
        ? `态${idx + 2}`
        : explicitStances.length > 1
          ? `强化态${idx + 1}`
          : '强化态';
      stances.push({
        id: stance.id,
        label,
        role: stance.role,
        entersOnActionIds: [...(stance.entersOnActionIds ?? [])],
        exitsOnActionIds: [...(stance.exitsOnActionIds ?? [])],
      });
    });
  } else if (hasImplicitEnhanced) {
    stances.push(
      { id: '__base__', label: '常态', role: 'base', entersOnActionIds: [], exitsOnActionIds: [] },
      { id: '__enhanced__', label: '强化态', role: 'enhanced', entersOnActionIds: [], exitsOnActionIds: [] },
    );
  }

  const validStanceIds = new Set(stances.filter(s => s.id !== '__base__').map(s => s.id));
  const activeStanceId = requestedStanceId && validStanceIds.has(requestedStanceId) ? requestedStanceId : null;

  const stanceOf = (entry: CharacterActionDef): string | null =>
    inferImplicitStanceId(entry, hasExplicitStances, hasImplicitEnhanced, implicitPrefixes);

  const pickForActiveStance = (filterFn: (entry: CharacterActionDef) => boolean): StanceMatchResult => {
    const matching = unlockedActions.filter(filterFn);
    if (activeStanceId) {
      const stanceSpecific = matching.filter(entry => stanceOf(entry) === activeStanceId);
      if (stanceSpecific.length > 0) {
        return { entries: stanceSpecific, isStanceModified: true };
      }
    }
    const baseEntries = matching.filter(entry => stanceOf(entry) === null);
    return { entries: baseEntries, isStanceModified: false };
  };

  return { stances, activeStanceId, stanceOf, pickForActiveStance };
}

function mapActionOptions(
  entries: CharacterActionDef[],
  primarySubKey: string,
  isStanceModified: boolean,
  buildMeta: (entry: CharacterActionDef, index: number, total: number) => {
    kind: ActionKind;
    quickKind: QuickActionKind;
    label: string;
  },
): PaletteActionChoice[] {
  const sorted = sortBySlotOrder(entries);
  return sorted.map((entry, idx, arr) => {
    const { kind, quickKind, label } = buildMeta(entry, idx, arr.length);
    return {
      key: entry.id,
      actionId: entry.id,
      variant: entry.variant,
      kind,
      quickKind,
      label,
      shortLabel: label,
      subKey: arr.length > 1 ? subKeyForIndex(primarySubKey, idx) : undefined,
      channel: entry.channel ?? null,
      isStanceModified,
    };
  });
}

export function buildL4EntrySlot(unlockedActions: readonly CharacterActionDef[]): PaletteKeySlot | null {
  const l4Entries = unlockedActions.filter(entry => inferActionLayer(entry) === 'L4');
  if (!l4Entries.length) return null;
  return {
    slotId: 'entry',
    layer: 'L4',
    shortcutId: 'actionEntry',
    label: '出场',
    tip: '特殊出场动作',
    isStanceModified: false,
    options: mapActionOptions(l4Entries, 'C', false, (entry, idx, total) => ({
      kind: inferKindFromAction(entry),
      quickKind: 'entry',
      label: total > 1 ? `出场${idx + 1}` : '出场',
    })),
  };
}

export function buildL3SpecialSlots(stanceCtx: ActorStanceContext): PaletteKeySlot[] {
  const l3Specials: PaletteKeySlot[] = [];
  const l3SkillRes = stanceCtx.pickForActiveStance(
    entry => inferActionLayer(entry) === 'L3' && inferKindFromAction(entry) === 'skill',
  );
  if (l3SkillRes.entries.length > 0) {
    l3Specials.push({
      slotId: 'special-skill',
      layer: 'L3',
      shortcutId: 'actionSpecialSkill',
      label: '特E',
      tip: '特殊战技',
      isStanceModified: l3SkillRes.isStanceModified,
      options: mapActionOptions(l3SkillRes.entries, 'E', l3SkillRes.isStanceModified, (_entry, idx, total) => ({
        kind: 'skill',
        quickKind: 'special-skill',
        label: total > 1 ? `特E${idx + 1}` : '特E',
      })),
    });
  }

  const l3BurstRes = stanceCtx.pickForActiveStance(
    entry => inferActionLayer(entry) === 'L3' && inferKindFromAction(entry) === 'burst',
  );
  if (l3BurstRes.entries.length > 0) {
    l3Specials.push({
      slotId: 'special-burst',
      layer: 'L3',
      shortcutId: 'actionSpecialBurst',
      label: '特Q',
      tip: '特殊爆发',
      isStanceModified: l3BurstRes.isStanceModified,
      options: mapActionOptions(l3BurstRes.entries, 'Q', l3BurstRes.isStanceModified, (_entry, idx, total) => ({
        kind: 'burst',
        quickKind: 'special-burst',
        label: total > 1 ? `特Q${idx + 1}` : '特Q',
      })),
    });
  }
  return l3Specials;
}

export function buildL2CoreSlots(
  actor: TimelineActor | undefined,
  stanceCtx: ActorStanceContext,
  comboStep: number,
): { l2Core: PaletteKeySlot[]; normalMaxSteps: number } {
  const normalRes = stanceCtx.pickForActiveStance(
    entry => inferActionLayer(entry) === 'L2' && inferKindFromAction(entry) === 'normal',
  );
  const sortedNormals = [...normalRes.entries].sort((a, b) => extractComboStep(a, 1) - extractComboStep(b, 1));
  const normalMaxSteps = sortedNormals.length > 0 ? sortedNormals.length : countNormalComboSteps(actor);
  const clampedStep = Math.max(1, Math.min(normalMaxSteps, Math.round(comboStep) || 1));
  const currentNormalDef = sortedNormals[clampedStep - 1];

  const normalSlot: PaletteKeySlot = {
    slotId: 'normal',
    layer: 'L2',
    shortcutId: 'actionNormal',
    label: '普攻',
    tip: `普攻第 ${clampedStep} 段（共 ${normalMaxSteps} 段，连按自动递进）`,
    isStanceModified: normalRes.isStanceModified,
    options: [
      {
        key: currentNormalDef?.id ?? `normal-${clampedStep}`,
        actionId: currentNormalDef?.id,
        variant: currentNormalDef?.variant ?? `a${clampedStep}`,
        kind: 'normal',
        quickKind: 'normal',
        label: `普攻 ${clampedStep} 段`,
        shortLabel: `${normalRes.isStanceModified ? '特A' : 'A'}${clampedStep}`,
        channel: currentNormalDef?.channel ?? null,
        isStanceModified: normalRes.isStanceModified,
      },
    ],
  };

  const chargedRes = stanceCtx.pickForActiveStance(entry => {
    if (inferActionLayer(entry) !== 'L2') return false;
    const k = inferKindFromAction(entry);
    return k === 'charged' || k === 'aim';
  });
  const chargedOptions: PaletteActionChoice[] = chargedRes.entries.length > 0
    ? mapActionOptions(chargedRes.entries, 'Z', chargedRes.isStanceModified, (entry, idx, total) => ({
        kind: inferKindFromAction(entry),
        quickKind: 'charged',
        label: genericChargedOptionLabel(entry, idx, total),
      }))
    : [{
        key: 'charged-default',
        kind: 'charged',
        quickKind: 'charged',
        label: '重击',
        shortLabel: '重击',
        channel: null,
        isStanceModified: false,
      }];
  const chargedSlot: PaletteKeySlot = {
    slotId: 'charged',
    layer: 'L2',
    shortcutId: 'actionCharged',
    label: '重击',
    tip: chargedOptions.length > 1 ? '重击（点击或按键展开子项）' : '重击（重置普攻连段）',
    isStanceModified: chargedRes.isStanceModified,
    options: chargedOptions,
  };

  const skillRes = stanceCtx.pickForActiveStance(
    entry => inferActionLayer(entry) === 'L2' && inferKindFromAction(entry) === 'skill',
  );
  const skillOptions: PaletteActionChoice[] = skillRes.entries.length > 0
    ? mapActionOptions(skillRes.entries, 'E', skillRes.isStanceModified, (entry, idx, total) => {
        const isHold = HOLD_SKILL_VARIANT_RE.test(entry.variant ?? '') || entry.id.includes('.hold');
        return {
          kind: 'skill',
          quickKind: isHold ? 'skill-hold' : 'skill',
          label: genericSkillOptionLabel(entry, idx, total),
        };
      })
    : [{
        key: 'skill-default',
        kind: 'skill',
        quickKind: 'skill',
        label: 'E',
        shortLabel: 'E',
        channel: null,
        isStanceModified: false,
      }];
  const skillSlot: PaletteKeySlot = {
    slotId: 'skill',
    layer: 'L2',
    shortcutId: 'actionSkill',
    label: '战技',
    tip: skillOptions.length > 1 ? '元素战技（有长短按，点击或按 E 选择）' : '元素战技',
    prime: true,
    isStanceModified: skillRes.isStanceModified,
    options: skillOptions,
  };

  const burstRes = stanceCtx.pickForActiveStance(
    entry => inferActionLayer(entry) === 'L2' && inferKindFromAction(entry) === 'burst',
  );
  const burstOptions: PaletteActionChoice[] = burstRes.entries.length > 0
    ? mapActionOptions(burstRes.entries, 'Q', burstRes.isStanceModified, (_entry, idx, total) => ({
        kind: 'burst',
        quickKind: 'burst',
        label: genericBurstOptionLabel(idx, total),
      }))
    : [{
        key: 'burst-default',
        kind: 'burst',
        quickKind: 'burst',
        label: 'Q',
        shortLabel: 'Q',
        channel: null,
        isStanceModified: false,
      }];
  const burstSlot: PaletteKeySlot = {
    slotId: 'burst',
    layer: 'L2',
    shortcutId: 'actionBurst',
    label: '爆发',
    tip: '元素爆发',
    prime: true,
    isStanceModified: burstRes.isStanceModified,
    options: burstOptions,
  };

  const plungeRes = stanceCtx.pickForActiveStance(
    entry => inferActionLayer(entry) === 'L2' && inferKindFromAction(entry) === 'plunge',
  );
  const plungeOptions: PaletteActionChoice[] = plungeRes.entries.length > 0
    ? mapActionOptions(plungeRes.entries, 'P', plungeRes.isStanceModified, (_entry, idx, total) => ({
        kind: 'plunge',
        quickKind: 'plunge',
        label: genericPlungeOptionLabel(idx, total),
      }))
    : [{
        key: 'plunge-default',
        kind: 'plunge',
        quickKind: 'plunge',
        label: '下落',
        shortLabel: '下落',
        channel: null,
        isStanceModified: false,
      }];
  const plungeSlot: PaletteKeySlot = {
    slotId: 'plunge',
    layer: 'L2',
    shortcutId: 'actionPlunge',
    label: '下落',
    tip: '下落攻击',
    isStanceModified: plungeRes.isStanceModified,
    options: plungeOptions,
  };

  return {
    l2Core: [normalSlot, chargedSlot, skillSlot, burstSlot, plungeSlot],
    normalMaxSteps,
  };
}

export function buildL1UtilitySlots(stanceCtx: ActorStanceContext): PaletteKeySlot[] {
  const dashRes = stanceCtx.pickForActiveStance(entry => inferKindFromAction(entry) === 'dash');
  const dashDef = dashRes.entries[0];
  const jumpRes = stanceCtx.pickForActiveStance(entry => inferKindFromAction(entry) === 'jump');
  const jumpDef = jumpRes.entries[0];

  return [
    {
      slotId: 'switch',
      layer: 'L1',
      shortcutId: 'actionSwitch',
      label: '切人',
      tip: '显式插入切人',
      isStanceModified: false,
      options: [{
        key: 'switch-default',
        kind: 'swap',
        quickKind: 'switch',
        label: '切人',
        shortLabel: '切人',
        channel: null,
        isStanceModified: false,
      }],
    },
    {
      slotId: 'dash',
      layer: 'L1',
      shortcutId: 'actionDash',
      label: '闪避',
      tip: '闪避取消',
      isStanceModified: dashRes.isStanceModified,
      options: [{
        key: dashDef?.id ?? 'dash-default',
        actionId: dashDef?.id,
        variant: dashDef?.variant ?? 'dash',
        kind: 'dash',
        quickKind: 'dash',
        label: '闪避',
        shortLabel: '闪避',
        channel: dashDef?.channel ?? null,
        isStanceModified: dashRes.isStanceModified,
      }],
    },
    {
      slotId: 'jump',
      layer: 'L1',
      shortcutId: 'actionJump',
      label: '跳跃',
      tip: '跳跃取消',
      isStanceModified: jumpRes.isStanceModified,
      options: [{
        key: jumpDef?.id ?? 'jump-default',
        actionId: jumpDef?.id,
        variant: jumpDef?.variant ?? 'jump',
        kind: 'jump',
        quickKind: 'jump',
        label: '跳跃',
        shortLabel: '跳跃',
        channel: jumpDef?.channel ?? null,
        isStanceModified: jumpRes.isStanceModified,
      }],
    },
  ];
}

export function buildSelectableActions(
  unlockedActions: readonly CharacterActionDef[],
  stanceCtx: ActorStanceContext,
): SelectableActorAction[] {
  const stanceLabelById = new Map(stanceCtx.stances.map(s => [s.id, s.id === '__base__' ? null : s.label]));
  const groupedForLabels = new Map<string, CharacterActionDef[]>();
  for (const entry of unlockedActions) {
    const key = `${stanceCtx.stanceOf(entry) ?? ''}|${inferActionLayer(entry)}|${inferKindFromAction(entry)}`;
    const list = groupedForLabels.get(key) ?? [];
    list.push(entry);
    groupedForLabels.set(key, list);
  }
  const selectableActions: SelectableActorAction[] = [];
  for (const entry of unlockedActions) {
    const stId = stanceCtx.stanceOf(entry);
    const layer = inferActionLayer(entry);
    const kind = inferKindFromAction(entry);
    const groupKey = `${stId ?? ''}|${layer}|${kind}`;
    const group = sortBySlotOrder(groupedForLabels.get(groupKey) ?? [entry]);
    const idx = Math.max(0, group.findIndex(item => item.id === entry.id));
    const stanceLabel = stId ? (stanceLabelById.get(stId) ?? '强化态') : null;
    const { label, shortLabel } = buildGenericInspectorLabel(entry, idx, group.length, stanceLabel);
    const variants: SelectableActorActionVariant[] = Object.keys(entry.variants ?? {}).map(vKey => ({
      key: vKey,
      label: vKey,
    }));
    selectableActions.push({
      actionId: entry.id,
      skillId: entry.skillId,
      kind,
      layer,
      label,
      shortLabel,
      stanceId: stId,
      defaultVariant: entry.variant,
      channel: entry.channel ?? null,
      variants,
    });
  }
  return selectableActions;
}
