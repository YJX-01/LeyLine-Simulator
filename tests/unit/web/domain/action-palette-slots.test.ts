import { describe, expect, it } from 'vitest';
import {
  buildGenericInspectorLabel,
  extractComboStep,
  formatActionDefinitionBadge,
  inferActionLayer,
  inferKindFromAction,
  isHiddenPassiveOrTriggerAction,
} from '../../../../src/web/src/domain/timeline/actions/action-badge-format';
import {
  buildL1UtilitySlots,
  buildL2CoreSlots,
  buildL3SpecialSlots,
  buildL4EntrySlot,
  buildSelectableActions,
} from '../../../../src/web/src/domain/timeline/actions/action-slot-builders';
import { resolveActorStances } from '../../../../src/web/src/domain/timeline/actions/action-stance-rules';
import type { CharacterActionDef } from '../../../../src/web/src/domain/timeline/actions/timeline-action-types';

function makeAction(overrides: Partial<CharacterActionDef> & { id: string }): CharacterActionDef {
  return {
    skillId: null,
    ...overrides,
  } as CharacterActionDef;
}

describe('action-badge-format, action-stance-rules & action-slot-builders', () => {
  it('infers action kinds, layers, combo steps, and formats concise badges', () => {
    const n2 = makeAction({ id: 'hero.normal.2', variant: 'a2' });
    const enhancedN1 = makeAction({ id: 'hero.normal.enhanced.1', kind: 'normal', variant: 'musou-1', stance: 'musou' });
    const specialSkill = makeAction({ id: 'hero.skill.special', kind: 'skill', variant: 'special-skill' });
    const entry = makeAction({ id: 'hero.entry', variant: 'swap-wave' });
    const hiddenConst = makeAction({ id: 'hero.normal.1.c6', kind: 'normal', variant: 'a1-c6', activation: { constellation: 6 } });

    expect(inferKindFromAction(n2)).toBe('normal');
    expect(inferActionLayer(n2)).toBe('L2');
    expect(extractComboStep(n2, 1)).toBe(2);
    expect(formatActionDefinitionBadge(n2)).toBe('A2');
    expect(formatActionDefinitionBadge(enhancedN1)).toBe('特A1');
    expect(inferActionLayer(specialSkill)).toBe('L3');
    expect(formatActionDefinitionBadge(specialSkill)).toBe('特E');
    expect(inferActionLayer(entry)).toBe('L4');
    expect(formatActionDefinitionBadge(entry)).toBe('出场');
    expect(isHiddenPassiveOrTriggerAction(hiddenConst)).toBe(true);
    expect(formatActionDefinitionBadge(undefined, 'charged', 1500)).toBe('重击 1.5s');

    expect(buildGenericInspectorLabel(enhancedN1, 0, 1, '强化态')).toEqual({
      label: '强化态 普攻 1 段',
      shortLabel: '特A1',
    });
  });

  it('derives implicit enhanced stances when explicit stances are absent', () => {
    const actions: CharacterActionDef[] = [
      makeAction({ id: 'hero.normal.1', kind: 'normal', variant: 'a1' }),
      makeAction({ id: 'hero.normal.enh.1', kind: 'normal', variant: 'blade-1' }),
      makeAction({ id: 'hero.charged.enh', kind: 'charged', variant: 'blade-charged' }),
      makeAction({ id: 'hero.skill.tap', kind: 'skill', variant: 'tap' }),
    ];

    const baseCtx = resolveActorStances(undefined, actions, 6, 0, null);
    expect(baseCtx.stances.map(s => s.id)).toEqual(['__base__', '__enhanced__']);
    expect(baseCtx.activeStanceId).toBeNull();
    expect(baseCtx.pickForActiveStance(a => a.kind === 'normal').isStanceModified).toBe(false);

    const enhancedCtx = resolveActorStances(undefined, actions, 6, 0, '__enhanced__');
    const enhancedNormals = enhancedCtx.pickForActiveStance(a => a.kind === 'normal');
    expect(enhancedNormals.isStanceModified).toBe(true);
    expect(enhancedNormals.entries.map(e => e.id)).toEqual(['hero.normal.enh.1']);
    const enhCharged = enhancedCtx.pickForActiveStance(a => a.kind === 'charged');
    expect(enhCharged.isStanceModified).toBe(true);
    expect(enhCharged.entries.map(e => e.id)).toEqual(['hero.charged.enh']);
  });

  it('assembles L4/L3/L2/L1 palette slots and inspector selectable actions deterministically', () => {
    const actions: CharacterActionDef[] = [
      makeAction({ id: 'hero.entry', variant: 'entry', layer: 'L4', kind: 'skill' }),
      makeAction({ id: 'hero.skill.special', kind: 'skill', variant: 'special-skill' }),
      makeAction({ id: 'hero.normal.1', kind: 'normal', variant: 'a1' }),
      makeAction({ id: 'hero.normal.2', kind: 'normal', variant: 'a2' }),
      makeAction({ id: 'hero.skill.tap', kind: 'skill', variant: 'tap', slotOrder: 1 }),
      makeAction({ id: 'hero.skill.hold', kind: 'skill', variant: 'hold', slotOrder: 2 }),
      makeAction({ id: 'hero.dash', kind: 'dash', variant: 'dash' }),
    ];

    const stanceCtx = resolveActorStances(undefined, actions, 6, 0, null);
    const l4 = buildL4EntrySlot(actions);
    const l3 = buildL3SpecialSlots(stanceCtx);
    const { l2Core, normalMaxSteps } = buildL2CoreSlots(undefined, stanceCtx, 2);
    const l1 = buildL1UtilitySlots(stanceCtx);
    const selectable = buildSelectableActions(actions, stanceCtx);

    expect(l4?.slotId).toBe('entry');
    expect(l3.map(slot => slot.slotId)).toEqual(['special-skill']);
    expect(normalMaxSteps).toBe(2);
    expect(l2Core.map(slot => slot.slotId)).toEqual(['normal', 'charged', 'skill', 'burst', 'plunge']);
    expect(l2Core[0].options[0].shortLabel).toBe('A2');
    expect(l2Core[2].options.map(o => o.shortLabel)).toEqual(['短E', '长E']);
    expect(l2Core[2].options.map(o => o.subKey)).toEqual(['E', 'K']);
    expect(l1.map(slot => slot.slotId)).toEqual(['switch', 'dash', 'jump']);
    expect(l1[1].options[0].actionId).toBe('hero.dash');
    expect(selectable).toHaveLength(actions.length);
  });
});
