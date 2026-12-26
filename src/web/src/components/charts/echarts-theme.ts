import { elementPalette, neutralPalette } from '../../styles/palette';

export type ChartTone = 'anemo' | 'geo' | 'electro' | 'dendro' | 'hydro' | 'pyro' | 'cryo' | 'neutral';

interface ToneSwatch {
  primary: string;
  light: string;
  deep: string;
}

const paletteMap = new Map<ChartTone, ToneSwatch>(
  elementPalette.map(item => [
    item.id as ChartTone,
    { primary: item.primary, light: item.light, deep: item.deep },
  ]),
);

paletteMap.set('neutral', {
  primary: neutralPalette.muted,
  light: neutralPalette.canvas,
  deep: neutralPalette.ink,
});

export const chartNeutral = neutralPalette;

function toneSwatch(tone: ChartTone): ToneSwatch {
  return paletteMap.get(tone) ?? paletteMap.get('anemo')!;
}

export function toneColor(tone: ChartTone): string {
  return toneSwatch(tone).primary;
}

export function toneLight(tone: ChartTone): string {
  return toneSwatch(tone).light;
}

export function toneDeep(tone: ChartTone): string {
  return toneSwatch(tone).deep;
}

/** Return the active UI font stack so Canvas text inherits system typography seamlessly. */
export function chartFontFamily(): string {
  if (typeof document !== 'undefined') {
    const bodyFont = getComputedStyle(document.body).fontFamily;
    if (bodyFont) return bodyFont;
  }
  return 'system-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif';
}

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Format large damage values concisely for chart axes and labels without middle dots. */
export function formatCompactDamage(value: number): string {
  if (!Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 10_000) return `${sign}${(abs / 10_000).toFixed(1)}万`;
  if (abs >= 1000) return `${sign}${Math.round(abs).toLocaleString('zh-CN', { useGrouping: false })}`;
  return `${sign}${Math.round(abs)}`;
}

export function formatExactInteger(value: number): string {
  if (!Number.isFinite(value)) return '—';
  return Math.round(value).toLocaleString('zh-CN', { useGrouping: false });
}

export function formatSharePct(ratio: number, digits = 1): string {
  if (!Number.isFinite(ratio)) return '—';
  return `${(ratio * 100).toFixed(digits)}%`;
}

/** Escape HTML entities when formatting rich ECharts tooltips safely. */
export function escapeTooltipHtml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll('\'', '&#39;')
    .replaceAll('·', ' ');
}

/** Shared high-contrast tooltip styling complying with >= 14px typography and workspace surface palette. */
export function baseTooltipStyle() {
  return {
    backgroundColor: 'rgba(255, 254, 248, 0.96)',
    borderColor: neutralPalette.line,
    borderWidth: 1,
    padding: [10, 12],
    textStyle: {
      color: neutralPalette.ink,
      fontSize: 14,
      fontFamily: chartFontFamily(),
      lineHeight: 20,
    },
    extraCssText: 'border-radius:8px;box-shadow:0 8px 22px rgba(40,58,54,0.12);backdrop-filter:blur(6px);',
    confine: true,
  };
}

/** Build a soft vertical linear gradient object compatible with ECharts areaStyle / itemStyle. */
export function verticalGradient(topHex: string, bottomHex: string, topAlpha = 0.42, bottomAlpha = 0.04) {
  return {
    type: 'linear' as const,
    x: 0,
    y: 0,
    x2: 0,
    y2: 1,
    colorStops: [
      { offset: 0, color: hexWithAlpha(topHex, topAlpha) },
      { offset: 1, color: hexWithAlpha(bottomHex, bottomAlpha) },
    ],
  };
}

export function hexWithAlpha(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return hex;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}
