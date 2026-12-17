import type {
  DamageRequest,
  DamageResult,
  Element,
  HitReactionType,
  ProjectReaction,
} from '@leyline/schema';

export type DamageGradientKind =
  | 'lunar-charged'
  | 'lunar-bloom'
  | 'lunar-crystallize'
  | 'stellar-swirl'
  | 'stellar-conduct';

export interface DamageNumberVisual {
  element: Element;
  gradient?: DamageGradientKind;
  reactionGlow?: Element;
}

export interface DamagePresentationInput {
  element?: Element | null;
  family?: string | null;
  reaction?: DamageRequest['reaction'] | HitReactionType | 'none' | null;
  real?: DamageResult | null;
  standalone?: ProjectReaction | null;
}

const VALID_ELEMENTS = new Set<Element>([
  'anemo',
  'geo',
  'electro',
  'dendro',
  'hydro',
  'pyro',
  'cryo',
  'physical',
]);

const GRADIENT_FAMILIES = new Set<DamageGradientKind>([
  'lunar-charged',
  'lunar-bloom',
  'lunar-crystallize',
  'stellar-swirl',
  'stellar-conduct',
]);

const GRADIENT_DEFAULT_ELEMENT: Record<DamageGradientKind, Element> = {
  'lunar-charged': 'electro',
  'lunar-bloom': 'dendro',
  'lunar-crystallize': 'geo',
  'stellar-swirl': 'anemo',
  'stellar-conduct': 'cryo',
};

const TRANSFORMATIVE_PRIMARY_ELEMENT: Record<string, Element> = {
  burning: 'pyro',
  overloaded: 'pyro',
  'electro-charged': 'electro',
  superconduct: 'cryo',
  bloom: 'dendro',
  hyperbloom: 'dendro',
  burgeon: 'dendro',
  shatter: 'physical',
};

const TRANSFORMATIVE_REACTION_GLOW: Record<string, Element> = {
  swirl: 'anemo',
  overloaded: 'electro',
  'electro-charged': 'hydro',
  superconduct: 'electro',
  burning: 'dendro',
  bloom: 'hydro',
  hyperbloom: 'electro',
  burgeon: 'pyro',
  shatter: 'cryo',
};

function asElement(value?: string | null): Element | undefined {
  return value && VALID_ELEMENTS.has(value as Element) ? (value as Element) : undefined;
}

function resolveReactionType(
  reaction?: DamagePresentationInput['reaction'],
  real?: DamageResult | null,
): HitReactionType | undefined {
  if (typeof reaction === 'string') {
    if (reaction === 'vaporize' || reaction === 'melt' || reaction === 'aggravate' || reaction === 'spread') {
      return reaction;
    }
  } else if (reaction && typeof reaction === 'object' && 'type' in reaction) {
    return reaction.type;
  }
  return real?.reaction?.type;
}

function glowForOrdinaryReaction(type: HitReactionType, element: Element): Element | undefined {
  switch (type) {
    case 'vaporize':
      return element === 'pyro' ? 'hydro' : 'pyro';
    case 'melt':
      return element === 'pyro' ? 'cryo' : 'pyro';
    case 'aggravate':
      return 'dendro';
    case 'spread':
      return 'electro';
  }
}

/** Resolve primary element color, lunar/stellar gradient preset, and reaction bottom glow for damage numbers. */
export function resolveDamagePresentation(input: DamagePresentationInput): DamageNumberVisual | undefined {
  const structuredFamily = input.real?.structured?.outputs[0]?.family;
  const family = input.standalone?.family ?? input.family ?? structuredFamily ?? undefined;

  if (family && GRADIENT_FAMILIES.has(family as DamageGradientKind)) {
    const gradient = family as DamageGradientKind;
    const element = asElement(input.standalone?.element)
      ?? asElement(input.element)
      ?? GRADIENT_DEFAULT_ELEMENT[gradient];
    return { element, gradient };
  }

  const element = asElement(input.standalone?.element)
    ?? asElement(input.element)
    ?? asElement(input.real?.reaction?.element)
    ?? (family ? TRANSFORMATIVE_PRIMARY_ELEMENT[family] : undefined);

  if (!element) return undefined;

  if (family && family in TRANSFORMATIVE_REACTION_GLOW) {
    return {
      element,
      reactionGlow: TRANSFORMATIVE_REACTION_GLOW[family],
    };
  }

  const reactionType = resolveReactionType(input.reaction, input.real);
  const reactionGlow = reactionType ? glowForOrdinaryReaction(reactionType, element) : undefined;
  return reactionGlow ? { element, reactionGlow } : { element };
}

/** Convert a DamageNumberVisual into HTML data-* attributes for `.damage-number-styled`. */
export function damageVisualAttrs(visual?: DamageNumberVisual | null): Record<string, string | undefined> {
  if (!visual) return {};
  return {
    'data-damage-element': visual.element,
    'data-damage-gradient': visual.gradient,
    'data-damage-reaction-glow': visual.reactionGlow,
  };
}
