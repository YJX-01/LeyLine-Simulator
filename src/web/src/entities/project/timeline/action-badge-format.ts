import type { ActionKind, ActionLayer, Project } from '@leyline/schema';
import type { CharacterActionDef } from './timeline-action-types';

const CONSTELLATION_ONLY_VARIANT_RE = new RegExp(
  [
    '^c[1-6](?:[-_]|$)',
    '^(?:a|n)\\d+-c[1-6]$',
    '^(?:burst|skill|charged|aim|hold-1)-c[1-6]$',
    '^(?:windfavored|shunsuiken|multi-aim-\\d+|overcharged|recast|impale(?:-tier-\\d+)?)-c[1-6]$',
    '^(?:equitable-judgment|tonic-shot-hold|scalespiker-cannon|rings|phantasm)-c[1-6]$',
    '^c[1-6]-',
  ].join('|'),
  'i',
);
const CONSTELLATION_ONLY_ID_RE = /[._-]c[1-6](?:[._-]|$)/i;
const ENTRY_ACTION_RE = /(?:^|[._-])(swap-wave|swap-in|entry|nightsoul-transmission)(?:[._-]|$)/i;
const SPECIAL_SKILL_VARIANT_RE = /^(?:special-skill|recast|overcharged|impale(?:-tier-\d+)?|e[2-9]|special-\d+)$/i;
const SPECIAL_BURST_VARIANT_RE = /^(?:special-burst|burst-kick)$/i;
const STANCE_STEP_RE = /(\d+)$/;

export const HOLD_SKILL_VARIANT_RE = /^(?:short-)?hold(?:-\d+)?$/i;
export const BASE_NORMAL_VARIANT_RE = /^[an](\d+)$/i;

export function countNormalComboSteps(actor: Project['candidate']['actors'][number] | undefined): number {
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
  if ((entry.activation?.constellation ?? 0) <= 0) return false;
  const v = entry.variant ?? '';
  return CONSTELLATION_ONLY_VARIANT_RE.test(v) || CONSTELLATION_ONLY_ID_RE.test(entry.id);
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
  return isConstellationNonKeyAction(entry);
}

export function isImplicitEnhancedNormal(entry: CharacterActionDef): boolean {
  if (inferKindFromAction(entry) !== 'normal') return false;
  if (isConstellationNonKeyAction(entry)) return false;
  const v = entry.variant ?? '';
  return Boolean(v) && !BASE_NORMAL_VARIANT_RE.test(v);
}

export function extractComboStep(entry: CharacterActionDef, fallbackIndex: number): number {
  if (entry.comboStep !== undefined) return entry.comboStep;
  const v = entry.variant ?? '';
  const baseMatch = v.match(BASE_NORMAL_VARIANT_RE);
  if (baseMatch) return Number(baseMatch[1]);
  const tailMatch = v.match(STANCE_STEP_RE) ?? entry.id.match(/\.(\d+)$/);
  return tailMatch ? Number(tailMatch[1]) : fallbackIndex;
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

export function genericSkillOptionLabel(entry: CharacterActionDef, index: number, total: number): string {
  const v = (entry.variant ?? '').toLowerCase();
  if (total === 1) return 'E';
  if (total === 2) return HOLD_SKILL_VARIANT_RE.test(v) || index === 1 ? '长E' : '短E';
  return `E${index + 1}`;
}

export function genericChargedOptionLabel(_entry: CharacterActionDef, index: number, total: number): string {
  if (total === 1) return '重击';
  return `重击${index + 1}`;
}

export function genericPlungeOptionLabel(index: number, total: number): string {
  return total === 1 ? '下落' : `下落${index + 1}`;
}

export function genericBurstOptionLabel(index: number, total: number): string {
  return total === 1 ? 'Q' : `Q${index + 1}`;
}

export function sortBySlotOrder(entries: CharacterActionDef[]): CharacterActionDef[] {
  return [...entries].sort((a, b) => {
    const ao = a.slotOrder ?? (HOLD_SKILL_VARIANT_RE.test(a.variant ?? '') ? 2 : 1);
    const bo = b.slotOrder ?? (HOLD_SKILL_VARIANT_RE.test(b.variant ?? '') ? 2 : 1);
    return ao - bo;
  });
}

function formatHoldShort(holdDurationMs?: number): string {
  if (!holdDurationMs || holdDurationMs <= 0) return '';
  return ` ${Number((holdDurationMs / 1000).toFixed(2))}s`;
}

const VARIANT_BADGE_MAP: Record<string, string> = {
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
    if (layer === 'L3') return kind === 'burst' ? '特Q' : '特E';
    if (kind === 'normal') return `${isStance ? '特A' : 'A'}${extractComboStep(actionDef, 1)}`;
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
  if (variant === 'charged' || variant === 'aim') return `重击${holdSuffix}`;
  return VARIANT_BADGE_MAP[variant] ?? '';
}

export function buildGenericInspectorLabel(
  entry: CharacterActionDef,
  indexInGroup: number,
  groupTotal: number,
  stanceLabel: string | null,
): { label: string; shortLabel: string } {
  const prefix = stanceLabel ? `${stanceLabel} ` : '';
  if (entry.label) {
    return { label: `${prefix}${entry.label}`, shortLabel: entry.label };
  }
  const kind = inferKindFromAction(entry);
  const layer = inferActionLayer(entry);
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
