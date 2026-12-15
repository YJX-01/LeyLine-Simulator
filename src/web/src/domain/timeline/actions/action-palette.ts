import { isActionActivationUnlocked } from '@leyline/engine';
import type {
  ActionChannelDeclaration,
  ActionKind,
  ActionLayer,
  CharacterActionsDefinition,
  Project,
} from '@leyline/schema';
import type { QuickActionKind } from './timeline-actions';
import type { TimelineShortcutActionId } from './timeline-shortcuts';

export function countNormalComboSteps(actor: Project['candidate']['actors'][number] | undefined): number {
  const normal = actor?.build?.character.talents.find(talent => talent.category === 'normal');
  if (!normal) return 4;
  const count = normal.hits.filter(hit => hit.category === 'normal').length;
  return Math.max(1, Math.min(6, count || 4));
}

export type CharacterActionDef = CharacterActionsDefinition['actions'][number];

export type PaletteSlotId =
  | 'entry'
  | 'special-skill'
  | 'special-burst'
  | 'normal'
  | 'charged'
  | 'skill'
  | 'burst'
  | 'plunge'
  | 'switch'
  | 'dash'
  | 'jump';

export interface ActorStanceOption {
  id: string;
  label: string;
  role: 'base' | 'enhanced' | 'alt';
  entersOnActionIds: string[];
  exitsOnActionIds: string[];
}

export interface PaletteActionChoice {
  key: string;
  actionId?: string;
  variant?: string;
  kind: ActionKind;
  quickKind: QuickActionKind;
  label: string;
  shortLabel: string;
  subKey?: string;
  channel: ActionChannelDeclaration | null;
  isStanceModified: boolean;
}

export interface PaletteKeySlot {
  slotId: PaletteSlotId;
  layer: ActionLayer;
  shortcutId?: TimelineShortcutActionId;
  label: string;
  tip: string;
  prime?: boolean;
  isStanceModified: boolean;
  options: PaletteActionChoice[];
}

export interface SelectableActorActionVariant {
  key: string;
  label: string;
}

export interface SelectableActorAction {
  actionId: string;
  skillId: string | null;
  kind: ActionKind;
  layer: ActionLayer;
  label: string;
  shortLabel: string;
  stanceId: string | null;
  defaultVariant?: string;
  channel: ActionChannelDeclaration | null;
  variants: SelectableActorActionVariant[];
}

export interface ActorActionPalette {
  actorId: string;
  activeStanceId: string | null;
  stances: ActorStanceOption[];
  l4Entry: PaletteKeySlot | null;
  l3Specials: PaletteKeySlot[];
  l2Core: PaletteKeySlot[];
  l1Utility: PaletteKeySlot[];
  normalMaxSteps: number;
  selectableActions: SelectableActorAction[];
}

const CONSTELLATION_ONLY_VARIANT_RE = /^(?:c[1-6](?:[-_]|$)|(?:a|n)\d+-c[1-6]$|(?:burst|skill|charged|aim|hold-1)-c[1-6]$|windfavored-c[1-6]|shunsuiken-c[1-6]|multi-aim-\d+-c[1-6]|overcharged-c[1-6]|recast-c[1-6]|impale-c[1-6]|equitable-judgment-c[1-6]|tonic-shot-hold-c[1-6]|scalespiker-cannon-c[1-6]|rings-c[1-6]|phantasm-c[1-6]|c[1-6]-)/i;
const CONSTELLATION_ONLY_ID_RE = /[._-]c[1-6](?:[._-]|$)/i;
const ENTRY_ACTION_RE = /(?:^|[._-])(swap-wave|swap-in|entry|nightsoul-transmission)(?:[._-]|$)/i;
const SPECIAL_SKILL_VARIANT_RE = /^(?:special-skill|recast|overcharged|impale(?:-tier-\d+)?|e[2-9]|special-\d+)$/i;
const SPECIAL_BURST_VARIANT_RE = /^(?:special-burst|burst-kick)$/i;
const HOLD_SKILL_VARIANT_RE = /^(?:short-)?hold(?:-\d+)?$/i;
const BASE_NORMAL_VARIANT_RE = /^[an](\d+)$/i;
const STANCE_STEP_RE = /(\d+)$/;

function inferKindFromAction(entry: CharacterActionDef): ActionKind {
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

function isHiddenPassiveOrTriggerAction(entry: CharacterActionDef): boolean {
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

function inferActionLayer(entry: CharacterActionDef): ActionLayer {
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

export function buildActorActionPalette(
  project: Project,
  actorId: string,
  requestedStanceId: string | null = null,
  comboStep = 1,
): ActorActionPalette {
  const actor = project.candidate.actors.find(entry => entry.id === actorId);
  const build = actor?.build;
  const ascension = build?.ascension;
  const constellation = build?.constellation;
  const actionsDef = project.actionStates?.find(state => state.actorId === actorId)?.actions;
  const rawActions = actionsDef?.actions ?? [];
  const unlockedActions = rawActions.filter(entry =>
    isActionActivationUnlocked(entry.activation, { ascension, constellation })
    && !isHiddenPassiveOrTriggerAction(entry),
  );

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

  const pickForActiveStance = (filterFn: (entry: CharacterActionDef) => boolean): {
    entries: CharacterActionDef[];
    isStanceModified: boolean;
  } => {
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

  // L4: 出场
  const l4Entries = unlockedActions.filter(entry => inferActionLayer(entry) === 'L4');
  const l4Entry: PaletteKeySlot | null = l4Entries.length
    ? {
        slotId: 'entry',
        layer: 'L4',
        shortcutId: 'actionEntry',
        label: '出场',
        tip: '特殊出场动作',
        isStanceModified: false,
        options: sortBySlotOrder(l4Entries).map((entry, idx, arr) => ({
          key: entry.id,
          actionId: entry.id,
          variant: entry.variant,
          kind: inferKindFromAction(entry),
          quickKind: 'entry',
          label: arr.length > 1 ? `出场${idx + 1}` : '出场',
          shortLabel: arr.length > 1 ? `出场${idx + 1}` : '出场',
          subKey: arr.length > 1 ? subKeyForIndex('C', idx) : undefined,
          channel: entry.channel ?? null,
          isStanceModified: false,
        })),
      }
    : null;

  // L3: 特E / 特Q
  const l3Specials: PaletteKeySlot[] = [];
  const l3SkillRes = pickForActiveStance(entry => inferActionLayer(entry) === 'L3' && inferKindFromAction(entry) === 'skill');
  if (l3SkillRes.entries.length > 0) {
    const sorted = sortBySlotOrder(l3SkillRes.entries);
    l3Specials.push({
      slotId: 'special-skill',
      layer: 'L3',
      shortcutId: 'actionSpecialSkill',
      label: '特E',
      tip: '特殊战技',
      isStanceModified: l3SkillRes.isStanceModified,
      options: sorted.map((entry, idx, arr) => ({
        key: entry.id,
        actionId: entry.id,
        variant: entry.variant,
        kind: 'skill',
        quickKind: 'special-skill',
        label: arr.length > 1 ? `特E${idx + 1}` : '特E',
        shortLabel: arr.length > 1 ? `特E${idx + 1}` : '特E',
        subKey: arr.length > 1 ? subKeyForIndex('E', idx) : undefined,
        channel: entry.channel ?? null,
        isStanceModified: l3SkillRes.isStanceModified,
      })),
    });
  }
  const l3BurstRes = pickForActiveStance(entry => inferActionLayer(entry) === 'L3' && inferKindFromAction(entry) === 'burst');
  if (l3BurstRes.entries.length > 0) {
    const sorted = sortBySlotOrder(l3BurstRes.entries);
    l3Specials.push({
      slotId: 'special-burst',
      layer: 'L3',
      shortcutId: 'actionSpecialBurst',
      label: '特Q',
      tip: '特殊爆发',
      isStanceModified: l3BurstRes.isStanceModified,
      options: sorted.map((entry, idx, arr) => ({
        key: entry.id,
        actionId: entry.id,
        variant: entry.variant,
        kind: 'burst',
        quickKind: 'special-burst',
        label: arr.length > 1 ? `特Q${idx + 1}` : '特Q',
        shortLabel: arr.length > 1 ? `特Q${idx + 1}` : '特Q',
        subKey: arr.length > 1 ? subKeyForIndex('Q', idx) : undefined,
        channel: entry.channel ?? null,
        isStanceModified: l3BurstRes.isStanceModified,
      })),
    });
  }

  // L2: 普攻 / 重击 / 战技 / 爆发 / 下落 (exact user-specified order)
  const normalRes = pickForActiveStance(entry => inferActionLayer(entry) === 'L2' && inferKindFromAction(entry) === 'normal');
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

  const chargedRes = pickForActiveStance(entry => {
    if (inferActionLayer(entry) !== 'L2') return false;
    const k = inferKindFromAction(entry);
    return k === 'charged' || k === 'aim';
  });
  const sortedCharged = sortBySlotOrder(chargedRes.entries);
  const chargedOptions: PaletteActionChoice[] = sortedCharged.length > 0
    ? sortedCharged.map((entry, idx, arr) => {
        const k = inferKindFromAction(entry);
        const label = genericChargedOptionLabel(entry, idx, arr.length);
        return {
          key: entry.id,
          actionId: entry.id,
          variant: entry.variant,
          kind: k,
          quickKind: 'charged',
          label,
          shortLabel: label,
          subKey: arr.length > 1 ? subKeyForIndex('Z', idx) : undefined,
          channel: entry.channel ?? null,
          isStanceModified: chargedRes.isStanceModified,
        };
      })
    : [
        {
          key: 'charged-default',
          kind: 'charged',
          quickKind: 'charged',
          label: '重击',
          shortLabel: '重击',
          channel: null,
          isStanceModified: false,
        },
      ];

  const chargedSlot: PaletteKeySlot = {
    slotId: 'charged',
    layer: 'L2',
    shortcutId: 'actionCharged',
    label: '重击',
    tip: chargedOptions.length > 1 ? '重击（点击或按键展开子项）' : '重击（重置普攻连段）',
    isStanceModified: chargedRes.isStanceModified,
    options: chargedOptions,
  };

  const skillRes = pickForActiveStance(entry => inferActionLayer(entry) === 'L2' && inferKindFromAction(entry) === 'skill');
  const sortedSkills = sortBySlotOrder(skillRes.entries);
  const skillOptions: PaletteActionChoice[] = sortedSkills.length > 0
    ? sortedSkills.map((entry, idx, arr) => {
        const label = genericSkillOptionLabel(entry, idx, arr.length);
        const isHold = HOLD_SKILL_VARIANT_RE.test(entry.variant ?? '') || entry.id.includes('.hold');
        return {
          key: entry.id,
          actionId: entry.id,
          variant: entry.variant,
          kind: 'skill',
          quickKind: isHold ? 'skill-hold' : 'skill',
          label,
          shortLabel: label,
          subKey: arr.length > 1 ? subKeyForIndex('E', idx) : undefined,
          channel: entry.channel ?? null,
          isStanceModified: skillRes.isStanceModified,
        };
      })
    : [
        {
          key: 'skill-default',
          kind: 'skill',
          quickKind: 'skill',
          label: 'E',
          shortLabel: 'E',
          channel: null,
          isStanceModified: false,
        },
      ];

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

  const burstRes = pickForActiveStance(entry => inferActionLayer(entry) === 'L2' && inferKindFromAction(entry) === 'burst');
  const sortedBursts = sortBySlotOrder(burstRes.entries);
  const burstOptions: PaletteActionChoice[] = sortedBursts.length > 0
    ? sortedBursts.map((entry, idx, arr) => {
        const label = genericBurstOptionLabel(idx, arr.length);
        return {
          key: entry.id,
          actionId: entry.id,
          variant: entry.variant,
          kind: 'burst',
          quickKind: 'burst',
          label,
          shortLabel: label,
          subKey: arr.length > 1 ? subKeyForIndex('Q', idx) : undefined,
          channel: entry.channel ?? null,
          isStanceModified: burstRes.isStanceModified,
        };
      })
    : [
        {
          key: 'burst-default',
          kind: 'burst',
          quickKind: 'burst',
          label: 'Q',
          shortLabel: 'Q',
          channel: null,
          isStanceModified: false,
        },
      ];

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

  const plungeRes = pickForActiveStance(entry => inferActionLayer(entry) === 'L2' && inferKindFromAction(entry) === 'plunge');
  const sortedPlunges = sortBySlotOrder(plungeRes.entries);
  const plungeOptions: PaletteActionChoice[] = sortedPlunges.length > 0
    ? sortedPlunges.map((entry, idx, arr) => {
        const label = genericPlungeOptionLabel(idx, arr.length);
        return {
          key: entry.id,
          actionId: entry.id,
          variant: entry.variant,
          kind: 'plunge',
          quickKind: 'plunge',
          label,
          shortLabel: label,
          subKey: arr.length > 1 ? subKeyForIndex('P', idx) : undefined,
          channel: entry.channel ?? null,
          isStanceModified: plungeRes.isStanceModified,
        };
      })
    : [
        {
          key: 'plunge-default',
          kind: 'plunge',
          quickKind: 'plunge',
          label: '下落',
          shortLabel: '下落',
          channel: null,
          isStanceModified: false,
        },
      ];

  const plungeSlot: PaletteKeySlot = {
    slotId: 'plunge',
    layer: 'L2',
    shortcutId: 'actionPlunge',
    label: '下落',
    tip: '下落攻击',
    isStanceModified: plungeRes.isStanceModified,
    options: plungeOptions,
  };

  const l2Core: PaletteKeySlot[] = [normalSlot, chargedSlot, skillSlot, burstSlot, plungeSlot];

  // L1: 切人 / 闪避 / 跳跃
  const dashRes = pickForActiveStance(entry => inferKindFromAction(entry) === 'dash');
  const dashDef = dashRes.entries[0];
  const jumpRes = pickForActiveStance(entry => inferKindFromAction(entry) === 'jump');
  const jumpDef = jumpRes.entries[0];

  const l1Utility: PaletteKeySlot[] = [
    {
      slotId: 'switch',
      layer: 'L1',
      shortcutId: 'actionSwitch',
      label: '切人',
      tip: '显式插入切人',
      isStanceModified: false,
      options: [
        {
          key: 'switch-default',
          kind: 'swap',
          quickKind: 'switch',
          label: '切人',
          shortLabel: '切人',
          channel: null,
          isStanceModified: false,
        },
      ],
    },
    {
      slotId: 'dash',
      layer: 'L1',
      shortcutId: 'actionDash',
      label: '闪避',
      tip: '闪避取消',
      isStanceModified: dashRes.isStanceModified,
      options: [
        {
          key: dashDef?.id ?? 'dash-default',
          actionId: dashDef?.id,
          variant: dashDef?.variant ?? 'dash',
          kind: 'dash',
          quickKind: 'dash',
          label: '闪避',
          shortLabel: '闪避',
          channel: dashDef?.channel ?? null,
          isStanceModified: dashRes.isStanceModified,
        },
      ],
    },
    {
      slotId: 'jump',
      layer: 'L1',
      shortcutId: 'actionJump',
      label: '跳跃',
      tip: '跳跃取消',
      isStanceModified: jumpRes.isStanceModified,
      options: [
        {
          key: jumpDef?.id ?? 'jump-default',
          actionId: jumpDef?.id,
          variant: jumpDef?.variant ?? 'jump',
          kind: 'jump',
          quickKind: 'jump',
          label: '跳跃',
          shortLabel: '跳跃',
          channel: jumpDef?.channel ?? null,
          isStanceModified: jumpRes.isStanceModified,
        },
      ],
    },
  ];

  // Build selectable actions list for Inspector dropdown (all unlocked non-hidden actions)
  const stanceLabelById = new Map(stances.map(s => [s.id, s.id === '__base__' ? null : s.label]));
  const groupedForLabels = new Map<string, CharacterActionDef[]>();
  for (const entry of unlockedActions) {
    const key = `${stanceOf(entry) ?? ''}|${inferActionLayer(entry)}|${inferKindFromAction(entry)}`;
    const list = groupedForLabels.get(key) ?? [];
    list.push(entry);
    groupedForLabels.set(key, list);
  }
  const selectableActions: SelectableActorAction[] = [];
  for (const entry of unlockedActions) {
    const stId = stanceOf(entry);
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

  return {
    actorId,
    activeStanceId,
    stances,
    l4Entry,
    l3Specials,
    l2Core,
    l1Utility,
    normalMaxSteps,
    selectableActions,
  };
}
