import type { grantedBuildEffects } from '@leyline/engine';
import type { Build, createTalentRankReader } from '@leyline/schema';
import { resolveBuffRecipientScope } from './controls';
import { describeBuffEffectPart } from './describe';
import { describeBuffAutoNote } from './note';
import type { BuffEffectPart, BuffRecipientScope, CalculatorBuff } from './types';

export type GrantPresentationInput = ReturnType<typeof grantedBuildEffects>[number] & {
  build: Build;
};

export interface GrantPresentationOptions {
  matchedCastSkills?: readonly { name: string }[];
  castCategoryLabels?: readonly string[];
  hp?: CalculatorBuff['hp'];
  hasStacks?: boolean;
}

export interface GrantPresentation {
  source: string;
  name: string;
  category: NonNullable<CalculatorBuff['category']>;
  originTag: string | undefined;
  recipientScope: BuffRecipientScope;
  icon: CalculatorBuff['icon'];
  effectPart: BuffEffectPart;
  description: string;
  autoNote: string;
}

function resonanceElement(effectId: string): string | undefined {
  return /^resonance\.(pyro|hydro|cryo|dendro|geo|anemo|electro)\b/.exec(effectId)?.[1];
}

/** Build deterministic display metadata for a buff grant without depending on timeline instance state. */
export function buildGrantPresentation(
  grant: GrantPresentationInput,
  rank: ReturnType<typeof createTalentRankReader>,
  options: GrantPresentationOptions = {},
): GrantPresentation {
  const { build, entity, effect, passive, constellation, talent, set, resonance, gleam, field, scene } = grant;
  const { character } = build;
  const portrait = character.derivedFrom?.id ?? character.id;
  const isSuperconductField = field && effect.identity.id === 'reaction.superconduct.physical-resistance';
  const source = scene ? '场景效果' : field ? (isSuperconductField ? '超导' : '星超导') : resonance ? '元素共鸣' : character.identity.name;
  const name = scene?.name ?? field ?? resonance ?? gleam ?? passive?.name ?? constellation?.name ?? talent?.name
    ?? (entity.kind === 'character-definition' ? source : entity.name + (set ? ' ' + set.pieces + '件套' : ''));
  const category: NonNullable<CalculatorBuff['category']> = scene || field ? 'scene'
    : resonance ? 'resonance'
    : gleam ? 'gleam'
    : entity.kind === 'weapon-definition' ? 'weapon'
    : entity.kind === 'artifact-set-definition' ? 'artifact'
    : 'character';
  const originTag = scene ? '场景'
    : field ? (isSuperconductField ? '反应' : '领域')
    : resonance ? '共鸣'
    : gleam ? '满辉'
    : entity.kind === 'weapon-definition' ? '武器'
    : entity.kind === 'artifact-set-definition' || set ? '圣遗物'
    : constellation ? '命座'
    : passive ? '天赋'
    : talent ? ({ normal: '普攻', skill: '战技', burst: '爆发' }[talent.category])
    : undefined;
  const recipientScope = resolveBuffRecipientScope(effect, entity.calculation.bundle);

  const resElement = resonance ? resonanceElement(effect.buff?.id ?? effect.identity.id) : undefined;
  const icon: CalculatorBuff['icon'] = scene ? { kind: 'buffs', id: 'crystal-link-crashdamage' }
    : field ? { kind: 'elements', id: 'cryo' }
    : resonance ? (resElement ? { kind: 'elements', id: resElement } : { kind: 'buffs', id: 'crystal-link-all' })
    : gleam ? { kind: 'buffs', id: 'crystal-link-all' }
    : entity.kind === 'weapon-definition' ? { kind: 'weapons', id: entity.id }
    : entity.kind === 'artifact-set-definition' ? { kind: 'artifacts', id: entity.id }
    : constellation ? { kind: 'constellations', id: portrait + '-c' + constellation.rank }
    : passive ? { kind: 'skills', id: portrait + '-passive' + (character.passives.indexOf(passive) + 1) }
    : talent ? { kind: 'skills', id: portrait + '-combat' + ({ normal: 1, skill: 2, burst: 3 }[talent.category]) }
    : { kind: 'characters', id: portrait };
  const effectPart = describeBuffEffectPart(effect, build, entity, rank);
  const description = effectPart.text;

  const matchedCastSkills = options.matchedCastSkills ?? [];
  const castCategoryLabels = options.castCategoryLabels ?? [];
  const autoNoteBase = describeBuffAutoNote(effect, entity, {
    castSkillName: matchedCastSkills.length === 1 ? matchedCastSkills[0].name : undefined,
    castCategories: matchedCastSkills.length > 1 ? [...castCategoryLabels] : undefined,
    hp: options.hp,
    resonance,
    gleam,
    scene: scene?.name,
    hasStacks: Boolean(options.hasStacks),
  });
  const formulaHint = gleam ? undefined : effectPart.autoScale?.formulaHint;
  const autoNote = formulaHint && !autoNoteBase.includes(formulaHint)
    ? (autoNoteBase ? `${formulaHint}；${autoNoteBase}` : formulaHint)
    : autoNoteBase;

  return {
    source,
    name,
    category,
    originTag,
    recipientScope,
    icon,
    effectPart,
    description,
    autoNote,
  };
}
