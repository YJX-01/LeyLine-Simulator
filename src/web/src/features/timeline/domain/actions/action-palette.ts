import { isActionActivationUnlocked } from '@leyline/engine';
import type { ActionKind, CharacterActionsDefinition, Project } from '@leyline/schema';
import {
  BASE_NORMAL_VARIANT_RE,
  buildGenericInspectorLabel,
  countNormalComboSteps,
  extractComboStep,
  genericBurstOptionLabel,
  genericChargedOptionLabel,
  genericPlungeOptionLabel,
  genericSkillOptionLabel,
  HOLD_SKILL_VARIANT_RE,
  inferActionLayer,
  inferKindFromAction,
  isHiddenPassiveOrTriggerAction,
  isImplicitEnhancedNormal,
  sortBySlotOrder,
} from '../../../../entities/project/timeline/action-badge-format';
import type {
  ActorActionPalette,
  ActorStanceOption,
  CharacterActionDef,
  PaletteActionChoice,
  PaletteKeySlot,
  PaletteSlotId,
  QuickActionKind,
  SelectableActorAction,
} from '../../../../entities/project/timeline/timeline-action-types';
import type { TimelineShortcutActionId } from '../../../../entities/project/timeline/timeline-shortcuts';

export { countNormalComboSteps, formatActionDefinitionBadge } from '../../../../entities/project/timeline/action-badge-format';
export type {
  ActorActionPalette,
  ActorStanceOption,
  CharacterActionDef,
  PaletteActionChoice,
  PaletteKeySlot,
  PaletteSlotId,
  SelectableActorAction,
} from '../../../../entities/project/timeline/timeline-action-types';

interface StanceMatchResult {
  entries: CharacterActionDef[];
  isStanceModified: boolean;
}

interface ActorStanceContext {
  stances: ActorStanceOption[];
  activeStanceId: string | null;
  stanceOf(entry: CharacterActionDef): string | null;
  pickForActiveStance(filterFn: (entry: CharacterActionDef) => boolean): StanceMatchResult;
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

function resolveActorStances(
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
    return { entries: matching.filter(entry => stanceOf(entry) === null), isStanceModified: false };
  };

  return { stances, activeStanceId, stanceOf, pickForActiveStance };
}

function subKeyForIndex(primaryKey: string, index: number): string | undefined {
  return index === 0 ? primaryKey : index === 1 ? 'K' : index === 2 ? 'L' : String(index + 1);
}

function mapActionOptions(
  entries: CharacterActionDef[],
  primarySubKey: string,
  isStanceModified: boolean,
  buildMeta: (entry: CharacterActionDef, index: number, total: number) => { kind: ActionKind; quickKind: QuickActionKind; label: string },
): PaletteActionChoice[] {
  return sortBySlotOrder(entries).map((entry, idx, arr) => {
    const { kind, quickKind, label } = buildMeta(entry, idx, arr.length);
    return {
      key: entry.id, actionId: entry.id, variant: entry.variant, kind, quickKind, label, shortLabel: label,
      subKey: arr.length > 1 ? subKeyForIndex(primarySubKey, idx) : undefined, channel: entry.channel ?? null, isStanceModified,
    };
  });
}

function defaultChoice(key: string, kind: ActionKind, quickKind: QuickActionKind, label: string): PaletteActionChoice {
  return { key, kind, quickKind, label, shortLabel: label, channel: null, isStanceModified: false };
}

function makeL2Slot(
  slotId: PaletteSlotId, shortcutId: TimelineShortcutActionId, label: string, tip: string,
  match: StanceMatchResult, options: PaletteActionChoice[], prime?: boolean,
): PaletteKeySlot {
  return { slotId, layer: 'L2', shortcutId, label, tip, ...(prime ? { prime: true } : {}), isStanceModified: match.isStanceModified, options };
}

function buildL4EntrySlot(unlockedActions: readonly CharacterActionDef[]): PaletteKeySlot | null {
  const l4Entries = unlockedActions.filter(entry => inferActionLayer(entry) === 'L4');
  if (!l4Entries.length) return null;
  return {
    slotId: 'entry', layer: 'L4', shortcutId: 'actionEntry', label: '出场', tip: '特殊出场动作', isStanceModified: false,
    options: mapActionOptions(l4Entries, 'C', false, (entry, idx, total) => ({
      kind: inferKindFromAction(entry), quickKind: 'entry', label: total > 1 ? `出场${idx + 1}` : '出场',
    })),
  };
}

function buildL3SpecialSlots(stanceCtx: ActorStanceContext): PaletteKeySlot[] {
  const slots: PaletteKeySlot[] = [];
  const pushSpecial = (
    kind: 'skill' | 'burst', slotId: 'special-skill' | 'special-burst',
    shortcutId: 'actionSpecialSkill' | 'actionSpecialBurst', label: string, tip: string, subKey: string,
  ) => {
    const res = stanceCtx.pickForActiveStance(entry => inferActionLayer(entry) === 'L3' && inferKindFromAction(entry) === kind);
    if (!res.entries.length) return;
    slots.push({
      slotId, layer: 'L3', shortcutId, label, tip, isStanceModified: res.isStanceModified,
      options: mapActionOptions(res.entries, subKey, res.isStanceModified, (_e, idx, total) => ({
        kind, quickKind: slotId, label: total > 1 ? `${label}${idx + 1}` : label,
      })),
    });
  };
  pushSpecial('skill', 'special-skill', 'actionSpecialSkill', '特E', '特殊战技', 'E');
  pushSpecial('burst', 'special-burst', 'actionSpecialBurst', '特Q', '特殊爆发', 'Q');
  return slots;
}

function buildL2CoreSlots(
  actor: Project['candidate']['actors'][number] | undefined, stanceCtx: ActorStanceContext, comboStep: number,
): { l2Core: PaletteKeySlot[]; normalMaxSteps: number } {
  const pickL2 = (match: (entry: CharacterActionDef) => boolean) =>
    stanceCtx.pickForActiveStance(entry => inferActionLayer(entry) === 'L2' && match(entry));

  const normalRes = pickL2(e => inferKindFromAction(e) === 'normal');
  const sortedNormals = [...normalRes.entries].sort((a, b) => extractComboStep(a, 1) - extractComboStep(b, 1));
  const normalMaxSteps = sortedNormals.length > 0 ? sortedNormals.length : countNormalComboSteps(actor);
  const clampedStep = Math.max(1, Math.min(normalMaxSteps, Math.round(comboStep) || 1));
  const currentNormalDef = sortedNormals[clampedStep - 1];
  const normalChoice: PaletteActionChoice = {
    key: currentNormalDef?.id ?? `normal-${clampedStep}`, actionId: currentNormalDef?.id,
    variant: currentNormalDef?.variant ?? `a${clampedStep}`, kind: 'normal', quickKind: 'normal',
    label: `普攻 ${clampedStep} 段`, shortLabel: `${normalRes.isStanceModified ? '特A' : 'A'}${clampedStep}`,
    channel: currentNormalDef?.channel ?? null, isStanceModified: normalRes.isStanceModified,
  };

  const chargedRes = pickL2(e => {
    const k = inferKindFromAction(e);
    return k === 'charged' || k === 'aim';
  });
  const chargedOpts = chargedRes.entries.length > 0
    ? mapActionOptions(chargedRes.entries, 'Z', chargedRes.isStanceModified, (e, idx, total) => ({ kind: inferKindFromAction(e), quickKind: 'charged', label: genericChargedOptionLabel(e, idx, total) }))
    : [defaultChoice('charged-default', 'charged', 'charged', '重击')];

  const skillRes = pickL2(e => inferKindFromAction(e) === 'skill');
  const skillOpts = skillRes.entries.length > 0
    ? mapActionOptions(skillRes.entries, 'E', skillRes.isStanceModified, (e, idx, total) => ({
        kind: 'skill',
        quickKind: HOLD_SKILL_VARIANT_RE.test(e.variant ?? '') || e.id.includes('.hold') ? 'skill-hold' : 'skill',
        label: genericSkillOptionLabel(e, idx, total),
      }))
    : [defaultChoice('skill-default', 'skill', 'skill', 'E')];

  const burstRes = pickL2(e => inferKindFromAction(e) === 'burst');
  const burstOpts = burstRes.entries.length > 0
    ? mapActionOptions(burstRes.entries, 'Q', burstRes.isStanceModified, (_e, idx, total) => ({ kind: 'burst', quickKind: 'burst', label: genericBurstOptionLabel(idx, total) }))
    : [defaultChoice('burst-default', 'burst', 'burst', 'Q')];

  const plungeRes = pickL2(e => inferKindFromAction(e) === 'plunge');
  const plungeOpts = plungeRes.entries.length > 0
    ? mapActionOptions(plungeRes.entries, 'P', plungeRes.isStanceModified, (_e, idx, total) => ({ kind: 'plunge', quickKind: 'plunge', label: genericPlungeOptionLabel(idx, total) }))
    : [defaultChoice('plunge-default', 'plunge', 'plunge', '下落')];

  return {
    l2Core: [
      makeL2Slot('normal', 'actionNormal', '普攻', `普攻第 ${clampedStep} 段（共 ${normalMaxSteps} 段，连按自动递进）`, normalRes, [normalChoice]),
      makeL2Slot('charged', 'actionCharged', '重击', chargedOpts.length > 1 ? '重击（点击或按键展开子项）' : '重击（重置普攻连段）', chargedRes, chargedOpts),
      makeL2Slot('skill', 'actionSkill', '战技', skillOpts.length > 1 ? '元素战技（有长短按，点击或按 E 选择）' : '元素战技', skillRes, skillOpts, true),
      makeL2Slot('burst', 'actionBurst', '爆发', '元素爆发', burstRes, burstOpts, true),
      makeL2Slot('plunge', 'actionPlunge', '下落', '下落攻击', plungeRes, plungeOpts),
    ],
    normalMaxSteps,
  };
}

function buildL1UtilitySlots(stanceCtx: ActorStanceContext): PaletteKeySlot[] {
  const utilitySlot = (slotId: 'dash' | 'jump', shortcutId: 'actionDash' | 'actionJump', label: string, tip: string): PaletteKeySlot => {
    const res = stanceCtx.pickForActiveStance(entry => inferKindFromAction(entry) === slotId);
    const def = res.entries[0];
    return {
      slotId, layer: 'L1', shortcutId, label, tip, isStanceModified: res.isStanceModified,
      options: [{
        key: def?.id ?? `${slotId}-default`,
        actionId: def?.id,
        variant: def?.variant ?? slotId,
        kind: slotId,
        quickKind: slotId,
        label,
        shortLabel: label,
        channel: def?.channel ?? null,
        isStanceModified: res.isStanceModified,
      }],
    };
  };
  return [
    { slotId: 'switch', layer: 'L1', shortcutId: 'actionSwitch', label: '切人', tip: '显式插入切人', isStanceModified: false, options: [defaultChoice('switch-default', 'swap', 'switch', '切人')] },
    utilitySlot('dash', 'actionDash', '闪避', '闪避取消'),
    utilitySlot('jump', 'actionJump', '跳跃', '跳跃取消'),
  ];
}

function buildSelectableActions(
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
  return unlockedActions.map(entry => {
    const stId = stanceCtx.stanceOf(entry);
    const layer = inferActionLayer(entry);
    const kind = inferKindFromAction(entry);
    const group = sortBySlotOrder(groupedForLabels.get(`${stId ?? ''}|${layer}|${kind}`) ?? [entry]);
    const idx = Math.max(0, group.findIndex(item => item.id === entry.id));
    const stanceLabel = stId ? (stanceLabelById.get(stId) ?? '强化态') : null;
    const { label, shortLabel } = buildGenericInspectorLabel(entry, idx, group.length, stanceLabel);
    const variants: SelectableActorAction['variants'] = Object.keys(entry.variants ?? {}).map(vKey => ({ key: vKey, label: vKey }));
    return { actionId: entry.id, skillId: entry.skillId, kind, layer, label, shortLabel, stanceId: stId, defaultVariant: entry.variant, channel: entry.channel ?? null, variants };
  });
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
  const unlockedActions = (actionsDef?.actions ?? []).filter(entry =>
    isActionActivationUnlocked(entry.activation, { ascension, constellation })
    && !isHiddenPassiveOrTriggerAction(entry),
  );

  const stanceCtx = resolveActorStances(
    actionsDef,
    unlockedActions,
    ascension,
    constellation,
    requestedStanceId,
  );
  const l4Entry = buildL4EntrySlot(unlockedActions);
  const l3Specials = buildL3SpecialSlots(stanceCtx);
  const { l2Core, normalMaxSteps } = buildL2CoreSlots(actor, stanceCtx, comboStep);
  const l1Utility = buildL1UtilitySlots(stanceCtx);
  const selectableActions = buildSelectableActions(unlockedActions, stanceCtx);

  return {
    actorId,
    activeStanceId: stanceCtx.activeStanceId,
    stances: stanceCtx.stances,
    l4Entry,
    l3Specials,
    l2Core,
    l1Utility,
    normalMaxSteps,
    selectableActions,
  };
}
