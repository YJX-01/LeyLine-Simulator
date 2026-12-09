import type { BuffRecipientScope, CalculatorBuff } from '../buffs/types';
import type { CalculatorHitChoice } from '../hits';

export type CardTone = 'anemo' | 'geo' | 'electro' | 'dendro' | 'hydro' | 'pyro' | 'cryo' | 'neutral';

const realElementTones = new Set<CardTone>(['anemo', 'geo', 'electro', 'dendro', 'hydro', 'pyro', 'cryo']);

const hydroDefenseTargets = new Set(['target.defenseReduction', 'attribute.defenseIgnore']);
const geoCritTargets = new Set([
  'attribute.critRate',
  'attribute.critDamage',
  'attribute.reaction.transformative.critRate',
  'attribute.reaction.transformative.critDamage',
]);
const anemoBaseTargets = new Set(['attribute.baseDamageBonus', 'base-flat', 'attribute.baseMultiplier']);
const reactionBasePattern = /^attribute\.reaction\.[^.]+\.(baseBonus|baseDamageBonus|baseMultiplier|flatBaseBonus)$/;
const electroReactionTargets = new Set([
  'attribute.amplifyingReactionBonus',
  'attribute.additiveReactionBonus',
  'attribute.elementalMastery',
]);
const elementBonusPattern = /^attribute\.(anemo|geo|electro|dendro|hydro|pyro|cryo|physical)Bonus$/;

/** Map a combat element key to its visual palette tone (physical falls back to neutral). */
export function elementTone(element?: string): CardTone {
  return element && realElementTones.has(element as CardTone) ? (element as CardTone) : 'neutral';
}

/** Map a reaction family (and optional reaction element) to a visual palette tone. */
export function reactionTone(family?: string, element?: string): CardTone {
  switch (family) {
    case 'swirl': {
      const swirl = elementTone(element);
      return swirl !== 'neutral' ? swirl : 'anemo';
    }
    case 'stellar-swirl':
      return element === 'anemo' || element === 'cryo' ? element : 'neutral';
    case 'stellar-conduct':
      return element === 'cryo' || element === 'electro' ? element : 'neutral';
    case 'lunar-charged':
    case 'electro-charged':
      return 'electro';
    case 'lunar-bloom':
    case 'bloom':
    case 'hyperbloom':
      return 'dendro';
    case 'lunar-crystallize':
      return 'geo';
    case 'overloaded':
    case 'overload':
    case 'burning':
    case 'burgeon':
      return 'pyro';
    case 'superconduct':
    case 'shatter':
      return 'cryo';
    default:
      return 'neutral';
  }
}

/** Determine the visual palette tone for a hit damage card. */
export function hitChoiceTone(hit: Pick<CalculatorHitChoice, 'element' | 'group'>): CardTone {
  if (hit.group === 'scene') return 'geo';
  return elementTone(hit.element);
}

/** Map a buff's source category / origin tag to a header badge and portrait ring tone. */
export function buffOriginTone(buff: Pick<CalculatorBuff, 'category' | 'originTag'> & { icon?: CalculatorBuff['icon'] }): CardTone {
  if (buff.category === 'resonance' && buff.icon?.kind === 'elements') return elementTone(buff.icon.id);
  if (buff.category === 'weapon') return 'geo';
  if (buff.category === 'artifact') return 'dendro';
  if (buff.category === 'resonance' || buff.category === 'gleam' || buff.category === 'scene') return 'anemo';
  if (buff.originTag === '命座' || (buff.originTag && /\d+命$/.test(buff.originTag))) return 'electro';
  if (buff.category === 'character') return 'hydro';
  return 'neutral';
}

/** Return the pill label and semantic tone for a non-owner buff recipient scope. */
export function buffScopeInfo(scope?: BuffRecipientScope): { label: string; tone: CardTone } | undefined {
  if (scope === 'team') return { label: '全队', tone: 'anemo' };
  if (scope === 'on-field') return { label: '前台', tone: 'geo' };
  if (scope === 'target') return { label: '怪物', tone: 'pyro' };
  if (scope === 'specific') return { label: '特定', tone: 'hydro' };
  return undefined;
}

function classifyTargetTone(target: string): { tone: CardTone; priority: number } {
  if (target === 'attribute.elevationFactor' || target.endsWith('.elevation')) {
    return { tone: 'dendro', priority: 5 };
  }
  if (target.startsWith('target.resistance.')) {
    return { tone: 'cryo', priority: 5 };
  }
  if (hydroDefenseTargets.has(target)) {
    return { tone: 'hydro', priority: 5 };
  }
  if (geoCritTargets.has(target)) {
    return { tone: 'geo', priority: 4 };
  }
  if (
    anemoBaseTargets.has(target)
    || target.startsWith('attribute.attack')
    || target.startsWith('attribute.hp')
    || target.startsWith('attribute.defense')
    || reactionBasePattern.test(target)
  ) {
    return { tone: 'anemo', priority: 1 };
  }
  if (target.startsWith('attribute.reaction.') || electroReactionTargets.has(target)) {
    return { tone: 'electro', priority: 3 };
  }
  if (
    target === 'attribute.damageBonus'
    || target === 'target.ordinaryDamageReduction'
    || elementBonusPattern.test(target)
    || target.endsWith('DamageBonus')
  ) {
    return { tone: 'pyro', priority: 3 };
  }
  return { tone: 'neutral', priority: 0 };
}

/** Classify a buff's numeric effect strip tone based on its modifier targets and relevance. */
export function buffValueTone(buff: Pick<CalculatorBuff, 'target' | 'modifiers' | 'effectParts'>, relevant = true): CardTone {
  if (!relevant) return 'neutral';
  const targets = [
    ...buff.modifiers.map(modifier => modifier.target),
    ...(buff.effectParts ?? []).map(part => part.target),
    buff.target,
  ].filter(Boolean);

  let bestTone: CardTone = 'neutral';
  let bestPriority = 0;
  for (const target of targets) {
    const match = classifyTargetTone(target);
    if (match.priority > bestPriority) {
      bestTone = match.tone;
      bestPriority = match.priority;
    }
  }
  return bestTone;
}
