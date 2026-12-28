/**
 * Safe rich-text tokenizer for game description markup (`<b>`, `<strong>`, `<i>`, `<em>`, `<color=...>`, `{LINK#...}`).
 *
 * Emits plain `RichTextToken[]` records for declarative Vue rendering instead of injecting raw HTML
 * via `v-html`, preventing XSS and keeping unrecognized markup literal. Known elemental/gold color
 * tags map to CSS theme tokens, and custom hex colors are darkened to maintain >= 4.5:1 contrast on white.
 */

/** Single contiguous text span with resolved inline formatting flags. */
export interface RichTextToken {
  text: string;
  bold?: boolean;
  italic?: boolean;
  color?: string;
}

interface RichFrame {
  kind: 'bold' | 'italic' | 'color';
  bold?: boolean;
  italic?: boolean;
  color?: string;
}

const presetColors: Record<string, { color: string; bold?: boolean }> = {
  '#80c0ffff': { color: 'var(--element-hydro-deep)' },
  hydro: { color: 'var(--element-hydro-deep)' },
  '#80ffd7ff': { color: 'var(--element-anemo-deep)' },
  anemo: { color: 'var(--element-anemo-deep)' },
  '#99ff88ff': { color: 'var(--element-dendro-deep)' },
  dendro: { color: 'var(--element-dendro-deep)' },
  '#99ffffff': { color: 'var(--element-cryo-deep)' },
  cryo: { color: 'var(--element-cryo-deep)' },
  '#ff9999ff': { color: 'var(--element-pyro-deep)' },
  pyro: { color: 'var(--element-pyro-deep)' },
  '#ffacffff': { color: 'var(--element-electro-deep)' },
  electro: { color: 'var(--element-electro-deep)' },
  '#ffe699ff': { color: 'var(--element-geo-deep)' },
  geo: { color: 'var(--element-geo-deep)' },
  '#ffd780ff': { color: 'var(--element-geo-deep)', bold: true },
  gold: { color: 'var(--element-geo-deep)', bold: true },
};

function channelLuminance(byte: number): number {
  const srgb = byte / 255;
  return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
}

function hexLuminance(r: number, g: number, b: number): number {
  return channelLuminance(r) * 0.2126 + channelLuminance(g) * 0.7152 + channelLuminance(b) * 0.0722;
}

function contrastOnWhite(r: number, g: number, b: number): number {
  return 1.05 / (hexLuminance(r, g, b) + 0.05);
}

function toHexByte(value: number): string {
  return Math.max(0, Math.min(255, value)).toString(16).padStart(2, '0').toUpperCase();
}

function resolveColorSpec(raw: string): { color?: string; bold?: boolean } {
  const cleaned = raw.trim().replace(/^['"]|['"]$/g, '');
  const preset = presetColors[cleaned.toLowerCase()];
  if (preset) return preset;
  const hexMatch = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(cleaned);
  if (!hexMatch) return {};
  const hex = hexMatch[1];
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  if (contrastOnWhite(r, g, b) >= 4.5) return { color: `#${hex.toUpperCase()}` };
  // Binary-search luminance scaling toward black until contrast on white reaches WCAG 4.5:1.
  let low = 0;
  let high = 1;
  for (let step = 0; step < 24; step++) {
    const mid = (low + high) / 2;
    if (contrastOnWhite(Math.floor(r * mid), Math.floor(g * mid), Math.floor(b * mid)) >= 4.5) low = mid;
    else high = mid;
  }
  return { color: `#${toHexByte(Math.floor(r * low))}${toHexByte(Math.floor(g * low))}${toHexByte(Math.floor(b * low))}` };
}

function pushToken(tokens: RichTextToken[], text: string, stack: RichFrame[]) {
  if (!text) return;
  let bold = false;
  let italic = false;
  let color: string | undefined;
  for (const frame of stack) {
    if (frame.bold) bold = true;
    if (frame.italic) italic = true;
    if (frame.color) color = frame.color;
  }
  const previous = tokens.at(-1);
  // Coalesce adjacent spans with identical formatting to keep rendered VNode count minimal.
  if (previous && !!previous.bold === bold && !!previous.italic === italic && previous.color === color) {
    previous.text += text;
    return;
  }
  const token: RichTextToken = { text };
  if (bold) token.bold = true;
  if (italic) token.italic = true;
  if (color) token.color = color;
  tokens.push(token);
}

function popKind(stack: RichFrame[], kind: RichFrame['kind']) {
  for (let i = stack.length - 1; i >= 0; i--) {
    if (stack[i].kind === kind) {
      stack.splice(i, 1);
      return true;
    }
  }
  return false;
}

/** Parse description markup (<b>, <strong>, <i>, <em>, <color=...>, {LINK#...}) into safe render tokens. */
export function parseRichText(input: string): RichTextToken[] {
  if (!input) return [];
  const tokens: RichTextToken[] = [];
  const stack: RichFrame[] = [];
  let buffer = '';
  let index = 0;
  const flush = () => {
    pushToken(tokens, buffer, stack);
    buffer = '';
  };

  while (index < input.length) {
    const ch = input[index];
    if (ch === '{') {
      const linkMatch = /^\{(?:LINK#[^}]*|\/LINK)\}/.exec(input.slice(index));
      if (linkMatch) {
        index += linkMatch[0].length;
        continue;
      }
    }
    if (ch === '<') {
      const rest = input.slice(index);
      const openTag = /^<(b|strong|i|em)\b[^>]*>/i.exec(rest);
      if (openTag) {
        flush();
        const name = openTag[1].toLowerCase();
        if (name === 'b' || name === 'strong') stack.push({ kind: 'bold', bold: true });
        else stack.push({ kind: 'italic', italic: true });
        index += openTag[0].length;
        continue;
      }
      const closeTag = /^<\/(b|strong|i|em|color)>/i.exec(rest);
      if (closeTag) {
        flush();
        const name = closeTag[1].toLowerCase();
        popKind(stack, name === 'color' ? 'color' : name === 'i' || name === 'em' ? 'italic' : 'bold');
        index += closeTag[0].length;
        continue;
      }
      const colorTag = /^<color=([^>]+)>/i.exec(rest);
      if (colorTag) {
        flush();
        const resolved = resolveColorSpec(colorTag[1]);
        stack.push({ kind: 'color', color: resolved.color, bold: resolved.bold });
        index += colorTag[0].length;
        continue;
      }
    }
    buffer += ch;
    index++;
  }
  flush();
  return tokens;
}

/** Remove supported rich-text tags for tooltips, accessible labels, and plain-text search. */
export function stripRichText(input: string): string {
  return parseRichText(input).map(token => token.text).join('');
}
