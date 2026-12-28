/**
 * Shared semantic design-token unions for `Ui*` primitives.
 * Color-bearing components follow a mutually exclusive 3-way protocol:
 * `element` takes precedence over `category`, which takes precedence over `tone`.
 */

/** Semantic status/intent color axis mapped to CSS `data-tone` tokens. */
export type UiTone = 'primary' | 'info' | 'danger' | 'special' | 'warning' | 'neutral';

/** Elemental damage/character color axis mapped to CSS `data-element` tokens. */
export type UiElement = 'anemo' | 'geo' | 'electro' | 'dendro' | 'hydro' | 'pyro' | 'cryo' | 'physical';

/** Timeline/domain classification color axis mapped to CSS `data-category` tokens. */
export type UiCategory = 'action' | 'damage' | 'buff' | 'energy' | 'aura' | 'monster' | 'state'
  | 'cat-1' | 'cat-2' | 'cat-3' | 'cat-4' | 'cat-5' | 'cat-6' | 'cat-7';

export type UiSize = 'lg' | 'md' | 'sm';

export type UiButtonVariant = 'solid' | 'soft' | 'outline' | 'ghost';

export type UiBadgeVariant = 'soft' | 'outline' | 'solid' | 'kbd';

export type UiBannerVariant = 'status' | 'empty' | 'preview';

export type UiSurface = 'base' | 'raised' | 'subtle';

export type UiPadding = 'none' | 'sm' | 'md' | 'lg';
