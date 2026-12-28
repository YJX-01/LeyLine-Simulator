/**
 * Canonical color palette and CSS custom property installer for the web workspace.
 * Generates element, neutral, rank, and rarity CSS variables at runtime so stylesheets
 * never hardcode hex colors.
 */

/** Elemental color tokens defining primary, light, and deep shades for each game element. */
export const elementPalette = [
  { id: 'anemo', name: '风', primary: '#4CA98B', light: '#E5F4ED', deep: '#246B58' },
  { id: 'geo', name: '岩', primary: '#C49A45', light: '#FAF0D8', deep: '#785818' },
  { id: 'electro', name: '雷', primary: '#9475C5', light: '#EFE8F8', deep: '#64458A' },
  { id: 'dendro', name: '草', primary: '#7A9E45', light: '#EEF4E1', deep: '#4C6824' },
  { id: 'hydro', name: '水', primary: '#4F91C5', light: '#E5F0FA', deep: '#2D608B' },
  { id: 'pyro', name: '火', primary: '#CB725B', light: '#FAE8E2', deep: '#974735' },
  { id: 'cryo', name: '冰', primary: '#73ADBC', light: '#E7F4F6', deep: '#3B6C79' },
] as const;

/** Neutral surface, ink, muted text, and border hex tokens backing semantic CSS roles. */
export const neutralPalette = {
  canvas: '#F5F7F2',
  surface: '#FFFEF8',
  raised: '#FFFFFF',
  ink: '#283A36',
  muted: '#62726C',
  line: '#DAE2D9',
};

const rankElements = [undefined, undefined, 'dendro', 'hydro', 'electro', 'geo', 'pyro'] as const;

const rankPalette = rankElements.map((element, rank) => {
  const tone = elementPalette.find(item => item.id === element);
  return {
    rank,
    background: tone?.light ?? (rank === 0 ? neutralPalette.line : neutralPalette.raised),
    ink: tone?.deep ?? neutralPalette.ink,
    border: tone?.primary ?? neutralPalette.line,
  };
});

const rarityPalette = [undefined, 'dendro', 'hydro', 'electro', 'geo'].map((element, index) => {
  const tone = elementPalette.find(item => item.id === element);
  return {
    rarity: index + 1,
    background: tone?.light ?? neutralPalette.line,
    ink: tone?.deep ?? neutralPalette.muted,
    border: tone?.primary ?? neutralPalette.muted,
  };
});

const luminance = (hex: string): number => {
  const parts = hex
    .replace('#', '')
    .match(/../g)!
    .map(part => parseInt(part, 16) / 255)
    .map(value => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
  return parts[0] * 0.2126 + parts[1] * 0.7152 + parts[2] * 0.0722;
};

/** Computes the WCAG relative luminance contrast ratio between two hex colors. */
export function contrastRatio(a: string, b: string): number {
  const values = [luminance(a), luminance(b)].sort((left, right) => right - left);
  return (values[0] + 0.05) / (values[1] + 0.05);
}

/** Installs element, rank, rarity, and neutral CSS custom properties onto the document root. */
export function installPalette(): void {
  const style = document.documentElement.style;
  for (const element of elementPalette) {
    for (const shade of ['primary', 'light', 'deep'] as const) {
      style.setProperty(`--element-${element.id}-${shade}`, element[shade]);
    }
  }
  for (const tone of rankPalette) {
    for (const property of ['background', 'ink', 'border'] as const) {
      style.setProperty(`--rank-${tone.rank}-${property}`, tone[property]);
    }
  }
  for (const tone of rarityPalette) {
    for (const property of ['background', 'ink', 'border'] as const) {
      style.setProperty(`--rarity-${tone.rarity}-${property}`, tone[property]);
    }
  }
  for (const [name, value] of Object.entries(neutralPalette)) {
    style.setProperty(`--neutral-${name}`, value);
  }
}
