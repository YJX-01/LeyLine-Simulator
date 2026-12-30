type TimelineShortcutGroupId = 'layers' | 'transport' | 'squad' | 'actions' | 'editing';

export type TimelineShortcutActionId =
  | 'layerAction'
  | 'layerDamage'
  | 'layerBuffs'
  | 'layerEnergy'
  | 'layerAuras'
  | 'layerMonster'
  | 'layerState'
  | 'playPause'
  | 'cycleInputMode'
  | 'togglePermanentBuffs'
  | 'addMarker'
  | 'zoomIn'
  | 'zoomOut'
  | 'fitScale'
  | 'toggleInspectorCollapse'
  | 'openShortcuts'
  | 'actor1'
  | 'actor2'
  | 'actor3'
  | 'actor4'
  | 'quickSlot1'
  | 'quickSlot2'
  | 'quickSlot3'
  | 'quickSlot4'
  | 'quickSlot5'
  | 'quickSlot6'
  | 'actionEntry'
  | 'actionNormal'
  | 'actionCharged'
  | 'actionSkill'
  | 'actionBurst'
  | 'actionSwitch'
  | 'actionDash'
  | 'actionJump'
  | 'actionSpecialSkill'
  | 'actionSpecialBurst'
  | 'actionPlunge'
  | 'undo'
  | 'redo'
  | 'copy'
  | 'cut'
  | 'paste'
  | 'clone'
  | 'delete'
  | 'trimLeftAtCursor'
  | 'splitAtCursor'
  | 'trimRightAtCursor'
  | 'stepBack'
  | 'stepForward'
  | 'jumpStart'
  | 'jumpEnd';

export interface TimelineShortcutDef {
  id: TimelineShortcutActionId;
  group: TimelineShortcutGroupId;
  label: string;
  defaultKey: string;
  scope: 'global' | 'action' | 'quick-slot';
}

interface TimelineShortcutGroupMeta {
  id: TimelineShortcutGroupId;
  title: string;
}

export const TIMELINE_SHORTCUT_GROUPS: readonly TimelineShortcutGroupMeta[] = [
  { id: 'layers', title: '图层开关' },
  { id: 'transport', title: '播放与视图' },
  { id: 'squad', title: '队员与快捷槽' },
  { id: 'actions', title: '动作录入（动作层）' },
  { id: 'editing', title: '剪辑与导航' },
] as const;

export const TIMELINE_SHORTCUT_DEFS: readonly TimelineShortcutDef[] = [
  { id: 'layerAction', group: 'layers', label: '动作层显隐', defaultKey: 'F1', scope: 'global' },
  { id: 'layerDamage', group: 'layers', label: '伤害层显隐', defaultKey: 'F2', scope: 'global' },
  { id: 'layerBuffs', group: 'layers', label: '增益层显隐', defaultKey: 'F3', scope: 'global' },
  { id: 'layerEnergy', group: 'layers', label: '充能层显隐', defaultKey: 'F4', scope: 'global' },
  { id: 'layerAuras', group: 'layers', label: '附着层显隐', defaultKey: 'F5', scope: 'global' },
  { id: 'layerMonster', group: 'layers', label: '怪物层显隐', defaultKey: 'F6', scope: 'global' },
  { id: 'layerState', group: 'layers', label: '状态层显隐', defaultKey: 'F7', scope: 'global' },

  { id: 'playPause', group: 'transport', label: '播放 / 暂停', defaultKey: 'Space', scope: 'global' },
  { id: 'cycleInputMode', group: 'transport', label: '循环切换输入模式', defaultKey: '`', scope: 'global' },
  { id: 'togglePermanentBuffs', group: 'transport', label: '显示 / 隐藏常驻增益', defaultKey: 'B', scope: 'global' },
  { id: 'addMarker', group: 'transport', label: '添加 / 移除时间标记', defaultKey: 'M', scope: 'global' },
  { id: 'zoomOut', group: 'transport', label: '缩小时间轴', defaultKey: '-', scope: 'global' },
  { id: 'zoomIn', group: 'transport', label: '放大时间轴', defaultKey: '+', scope: 'global' },
  { id: 'fitScale', group: 'transport', label: '全览', defaultKey: 'L', scope: 'global' },
  { id: 'toggleInspectorCollapse', group: 'transport', label: '收起 / 展开详情面板', defaultKey: 'F', scope: 'global' },
  { id: 'openShortcuts', group: 'transport', label: '打开快捷键调试', defaultKey: '?', scope: 'global' },

  { id: 'actor1', group: 'squad', label: '切换 1 号位队员', defaultKey: '1', scope: 'global' },
  { id: 'actor2', group: 'squad', label: '切换 2 号位队员', defaultKey: '2', scope: 'global' },
  { id: 'actor3', group: 'squad', label: '切换 3 号位队员', defaultKey: '3', scope: 'global' },
  { id: 'actor4', group: 'squad', label: '切换 4 号位队员', defaultKey: '4', scope: 'global' },
  { id: 'quickSlot1', group: 'squad', label: '常用伤害 / 增益 1', defaultKey: '5', scope: 'quick-slot' },
  { id: 'quickSlot2', group: 'squad', label: '常用伤害 / 增益 2', defaultKey: '6', scope: 'quick-slot' },
  { id: 'quickSlot3', group: 'squad', label: '常用伤害 / 增益 3', defaultKey: '7', scope: 'quick-slot' },
  { id: 'quickSlot4', group: 'squad', label: '常用伤害 / 增益 4', defaultKey: '8', scope: 'quick-slot' },
  { id: 'quickSlot5', group: 'squad', label: '常用伤害 / 增益 5', defaultKey: '9', scope: 'quick-slot' },
  { id: 'quickSlot6', group: 'squad', label: '常用伤害 / 增益 6', defaultKey: '0', scope: 'quick-slot' },

  { id: 'actionEntry', group: 'actions', label: '特殊出场', defaultKey: 'Shift+C', scope: 'action' },
  { id: 'actionNormal', group: 'actions', label: '普攻（自动递进连段）', defaultKey: 'A', scope: 'action' },
  { id: 'actionCharged', group: 'actions', label: '重击', defaultKey: 'Z', scope: 'action' },
  { id: 'actionSkill', group: 'actions', label: '元素战技', defaultKey: 'E', scope: 'action' },
  { id: 'actionBurst', group: 'actions', label: '元素爆发', defaultKey: 'Q', scope: 'action' },
  { id: 'actionSwitch', group: 'actions', label: '显式切人', defaultKey: 'C', scope: 'action' },
  { id: 'actionDash', group: 'actions', label: '闪避取消', defaultKey: 'D', scope: 'action' },
  { id: 'actionJump', group: 'actions', label: '跳跃取消', defaultKey: 'J', scope: 'action' },
  { id: 'actionSpecialSkill', group: 'actions', label: '特E', defaultKey: 'Shift+E', scope: 'action' },
  { id: 'actionSpecialBurst', group: 'actions', label: '特Q', defaultKey: 'Shift+Q', scope: 'action' },
  { id: 'actionPlunge', group: 'actions', label: '下落攻击', defaultKey: 'P', scope: 'action' },

  { id: 'undo', group: 'editing', label: '撤销', defaultKey: 'Ctrl+Z', scope: 'global' },
  { id: 'redo', group: 'editing', label: '重做', defaultKey: 'Ctrl+Y', scope: 'global' },
  { id: 'copy', group: 'editing', label: '复制选区', defaultKey: 'Ctrl+C', scope: 'global' },
  { id: 'cut', group: 'editing', label: '剪切选区', defaultKey: 'Ctrl+X', scope: 'global' },
  { id: 'paste', group: 'editing', label: '粘贴至播放头', defaultKey: 'Ctrl+V', scope: 'global' },
  { id: 'clone', group: 'editing', label: '紧接末尾克隆', defaultKey: 'Ctrl+D', scope: 'global' },
  { id: 'delete', group: 'editing', label: '删除选中记录', defaultKey: 'Delete', scope: 'global' },
  { id: 'trimLeftAtCursor', group: 'editing', label: '向左剪裁至播放头', defaultKey: '[', scope: 'global' },
  { id: 'splitAtCursor', group: 'editing', label: '在播放头拆分', defaultKey: '\\', scope: 'global' },
  { id: 'trimRightAtCursor', group: 'editing', label: '向右剪裁至播放头', defaultKey: ']', scope: 'global' },
  { id: 'stepBack', group: 'editing', label: '光标后退一格', defaultKey: 'ArrowLeft', scope: 'global' },
  { id: 'stepForward', group: 'editing', label: '光标前进一格', defaultKey: 'ArrowRight', scope: 'global' },
  { id: 'jumpStart', group: 'editing', label: '跳至轴起点', defaultKey: 'Home', scope: 'global' },
  { id: 'jumpEnd', group: 'editing', label: '跳至轴尾', defaultKey: 'End', scope: 'global' },
] as const;

type TimelineShortcutBindings = Record<TimelineShortcutActionId, string>;

export interface TimelineShortcutSettings {
  enabled: boolean;
  showBadges: boolean;
  bindings: TimelineShortcutBindings;
}

export const TIMELINE_SHORTCUT_DEF_MAP: Readonly<Record<TimelineShortcutActionId, TimelineShortcutDef>> =
  Object.fromEntries(TIMELINE_SHORTCUT_DEFS.map(def => [def.id, def])) as Record<TimelineShortcutActionId, TimelineShortcutDef>;

export function defaultTimelineShortcutBindings(): TimelineShortcutBindings {
  const bindings = {} as TimelineShortcutBindings;
  for (const def of TIMELINE_SHORTCUT_DEFS) {
    bindings[def.id] = def.defaultKey;
  }
  return bindings;
}

export function defaultTimelineShortcutSettings(): TimelineShortcutSettings {
  return {
    enabled: true,
    showBadges: true,
    bindings: defaultTimelineShortcutBindings(),
  };
}

const MODIFIER_ONLY_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'OS', 'AltGraph']);

const SPECIAL_KEY_NAMES: Readonly<Record<string, string>> = {
  space: 'Space',
  spacebar: 'Space',
  arrowleft: 'ArrowLeft',
  arrowright: 'ArrowRight',
  arrowup: 'ArrowUp',
  arrowdown: 'ArrowDown',
  delete: 'Delete',
  backspace: 'Backspace',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pagedown: 'PageDown',
  enter: 'Enter',
  tab: 'Tab',
  insert: 'Insert',
};

function normalizeBaseKey(rawKey: string, code = ''): string | null {
  if (!rawKey || MODIFIER_ONLY_KEYS.has(rawKey)) return null;
  if (code === 'Space' || rawKey === ' ') return 'Space';
  const specialFromKey = SPECIAL_KEY_NAMES[rawKey.toLowerCase()];
  if (specialFromKey) return specialFromKey;
  if (code === 'Backquote' || rawKey === '`' || rawKey === '~') return '`';
  if (code === 'BracketLeft' || rawKey === '[' || rawKey === '【') return '[';
  if (code === 'BracketRight' || rawKey === ']' || rawKey === '】') return ']';
  if (code === 'Backslash' || rawKey === '\\' || rawKey === '、') return '\\';
  if (rawKey === '?' || rawKey === '？' || (code === 'Slash' && rawKey === '?')) return '?';
  if (rawKey === '+' || rawKey === '=' || code === 'Equal' || code === 'NumpadAdd') return '+';
  if (rawKey === '-' || rawKey === '_' || code === 'Minus' || code === 'NumpadSubtract') return '-';
  if (/^F([1-9]|1[0-2])$/i.test(rawKey)) return rawKey.toUpperCase();
  if (/^F([1-9]|1[0-2])$/i.test(code)) return code.toUpperCase();
  if (/^[a-z]$/i.test(rawKey)) return rawKey.toUpperCase();
  if (/^[0-9]$/.test(rawKey)) return rawKey;
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  const specialFromCode = SPECIAL_KEY_NAMES[code.toLowerCase()];
  if (specialFromCode) return specialFromCode;
  if (rawKey.length === 1) return rawKey.toUpperCase();
  return null;
}

export function normalizeShortcutCombo(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed === '+') return '+';
  const parts = trimmed.split('+').map(part => part.trim()).filter(Boolean);
  if (!parts.length) return '';
  let ctrl = false;
  let alt = false;
  let shift = false;
  let base = '';
  for (const part of parts) {
    const low = part.toLowerCase();
    if (low === 'ctrl' || low === 'control' || low === 'meta' || low === 'cmd') ctrl = true;
    else if (low === 'alt' || low === 'option') alt = true;
    else if (low === 'shift') shift = true;
    else base = part;
  }
  const normalizedBase = normalizeBaseKey(base);
  if (!normalizedBase) return '';
  const mods: string[] = [];
  if (ctrl) mods.push('Ctrl');
  if (alt) mods.push('Alt');
  if (shift && normalizedBase !== '?' && normalizedBase !== '+') mods.push('Shift');
  return [...mods, normalizedBase].join('+');
}

export function eventToShortcutCombo(event: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>): string | null {
  if (event.key === '?' || event.key === '？' || (event.shiftKey && (event.key === '/' || event.code === 'Slash'))) {
    const mods: string[] = [];
    if (event.ctrlKey || event.metaKey) mods.push('Ctrl');
    if (event.altKey) mods.push('Alt');
    return [...mods, '?'].join('+');
  }
  if (event.code === 'Backquote' && !event.shiftKey) {
    const mods: string[] = [];
    if (event.ctrlKey || event.metaKey) mods.push('Ctrl');
    if (event.altKey) mods.push('Alt');
    return [...mods, '`'].join('+');
  }
  const base = normalizeBaseKey(event.key, event.code);
  if (!base) return null;
  const mods: string[] = [];
  if (event.ctrlKey || event.metaKey) mods.push('Ctrl');
  if (event.altKey) mods.push('Alt');
  const implicitShift = (base === '+' && (event.key === '+' || event.code === 'Equal'))
    || (base === '-' && (event.key === '_' || event.code === 'Minus'))
    || base === '?';
  if (event.shiftKey && !implicitShift) mods.push('Shift');
  return [...mods, base].join('+');
}

export function matchesShortcutEvent(
  event: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>,
  binding: string,
  options?: { allowShiftModifier?: boolean },
): boolean {
  const target = normalizeShortcutCombo(binding);
  if (!target) return false;
  const actual = eventToShortcutCombo(event);
  if (!actual) return false;
  if (actual === target) return true;
  if (options?.allowShiftModifier && !target.includes('Shift+') && actual === `Shift+${target}`) {
    return true;
  }
  return false;
}

const KEYCAP_LABELS: Readonly<Record<string, string>> = {
  Space: 'Space',
  Delete: 'Del',
  Backspace: 'Bksp',
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  ArrowDown: '↓',
  Escape: 'Esc',
  Enter: '↵',
};

export function formatShortcutKeycap(combo: string): string {
  const normalized = normalizeShortcutCombo(combo);
  if (!normalized) return '';
  if (normalized === '+') return '+';
  return normalized
    .split('+')
    .map(part => KEYCAP_LABELS[part] ?? part)
    .join('+');
}

export function findShortcutConflicts(bindings: TimelineShortcutBindings): Map<string, TimelineShortcutActionId[]> {
  const byCombo = new Map<string, TimelineShortcutActionId[]>();
  for (const def of TIMELINE_SHORTCUT_DEFS) {
    const combo = normalizeShortcutCombo(bindings[def.id] ?? '');
    if (!combo) continue;
    const list = byCombo.get(combo) ?? [];
    list.push(def.id);
    byCombo.set(combo, list);
  }
  const conflicts = new Map<string, TimelineShortcutActionId[]>();
  for (const [combo, ids] of byCombo.entries()) {
    if (ids.length > 1) conflicts.set(combo, ids);
  }
  return conflicts;
}

export interface ShortcutDebugInspection {
  rawKey: string;
  code: string;
  modifiers: string[];
  combo: string;
  matches: TimelineShortcutDef[];
}

export function inspectShortcutEvent(
  event: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>,
  bindings: TimelineShortcutBindings,
): ShortcutDebugInspection {
  const modifiers: string[] = [];
  if (event.ctrlKey || event.metaKey) modifiers.push('Ctrl');
  if (event.altKey) modifiers.push('Alt');
  if (event.shiftKey) modifiers.push('Shift');
  const combo = eventToShortcutCombo(event) ?? '';
  const matches = combo
    ? TIMELINE_SHORTCUT_DEFS.filter(def => matchesShortcutEvent(event, bindings[def.id] ?? ''))
    : [];
  return {
    rawKey: event.key === ' ' ? 'Space' : event.key,
    code: event.code,
    modifiers,
    combo,
    matches,
  };
}
