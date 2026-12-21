import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  collectVisibleText,
  isElementTruncated,
  normalizeTooltipText,
  shouldShowTooltip,
} from '../../../../src/web/src/composables/ui/tooltip-eligibility';

afterEach(() => {
  vi.unstubAllGlobals();
});

interface FakeStyle {
  display?: string;
  visibility?: string;
  opacity?: string;
  overflowX?: string;
  overflowY?: string;
  textOverflow?: string;
  lineClamp?: string;
}

function makeFakeElement(options: {
  text?: string;
  classList?: string[];
  width?: number;
  height?: number;
  clientWidth?: number;
  scrollWidth?: number;
  clientHeight?: number;
  scrollHeight?: number;
  style?: FakeStyle;
  children?: unknown[];
  closestMap?: Record<string, unknown>;
  queryMap?: Record<string, unknown>;
}) {
  const classes = new Set(options.classList ?? []);
  const textContent = options.text ?? '';
  const el = {
    textContent,
    clientWidth: options.clientWidth ?? options.width ?? 100,
    scrollWidth: options.scrollWidth ?? options.width ?? 100,
    clientHeight: options.clientHeight ?? options.height ?? 24,
    scrollHeight: options.scrollHeight ?? options.height ?? 24,
    classList: { contains: (name: string) => classes.has(name) },
    getBoundingClientRect: () => ({
      width: options.width ?? 100,
      height: options.height ?? 24,
    }),
    querySelectorAll: () => options.children ?? [],
    querySelector: (selector: string) => options.queryMap?.[selector] ?? null,
    closest: (selector: string) => options.closestMap?.[selector] ?? null,
    ownerDocument: {
      createTreeWalker: () => {
        let yielded = false;
        return {
          nextNode: () => {
            if (yielded || !textContent) return null;
            yielded = true;
            return { textContent, parentElement: el };
          },
        };
      },
    },
    __style: options.style ?? {},
  };
  return el;
}

function installFakeStyles() {
  vi.stubGlobal('NodeFilter', { SHOW_TEXT: 4 });
  vi.stubGlobal('getComputedStyle', (el: { __style?: FakeStyle }) => {
    const s = el.__style ?? {};
    return {
      display: s.display ?? 'block',
      visibility: s.visibility ?? 'visible',
      opacity: s.opacity ?? '1',
      overflowX: s.overflowX ?? 'visible',
      overflowY: s.overflowY ?? 'visible',
      textOverflow: s.textOverflow ?? 'clip',
      getPropertyValue: (prop: string) => (prop === '-webkit-line-clamp' ? (s.lineClamp ?? 'none') : ''),
    };
  });
}

describe('normalizeTooltipText', () => {
  it('collapses repeated whitespace and trims ends', () => {
    expect(normalizeTooltipText('  圣遗物 \n  组合  ')).toBe('圣遗物 组合');
    expect(normalizeTooltipText('   ')).toBe('');
  });
});

describe('shouldShowTooltip', () => {
  it('suppresses tooltip when visible text matches title without truncation', () => {
    installFakeStyles();
    const el = makeFakeElement({
      text: '圣遗物',
      width: 150,
      clientWidth: 150,
      scrollWidth: 42,
      style: { overflowX: 'hidden' },
    }) as unknown as Element;

    expect(collectVisibleText(el)).toBe('圣遗物');
    expect(isElementTruncated(el)).toBe(false);
    expect(shouldShowTooltip(el, '圣遗物')).toBe(false);
  });

  it('shows tooltip when element is icon-only or visible label is hidden', () => {
    installFakeStyles();
    const iconOnly = makeFakeElement({ text: '', width: 32, height: 32 }) as unknown as Element;
    expect(shouldShowTooltip(iconOnly, '关闭手动添加角色')).toBe(true);

    const hiddenRoot = makeFakeElement({
      text: '圣遗物',
      width: 0,
      height: 0,
      style: { opacity: '0' },
    }) as unknown as Element;
    expect(shouldShowTooltip(hiddenRoot, '圣遗物')).toBe(true);
  });

  it('shows tooltip when visible text is truncated horizontally or via line-clamp', () => {
    installFakeStyles();
    const ellipsized = makeFakeElement({
      text: '这是一段很长的名称',
      width: 120,
      clientWidth: 120,
      scrollWidth: 210,
      style: { overflowX: 'hidden', textOverflow: 'ellipsis' },
    }) as unknown as Element;
    expect(shouldShowTooltip(ellipsized, '这是一段很长的名称')).toBe(true);

    const clamped = makeFakeElement({
      text: '两行说明文字超出限制',
      height: 40,
      clientHeight: 40,
      scrollHeight: 62,
      style: { overflowY: 'hidden', lineClamp: '2' },
    }) as unknown as Element;
    expect(shouldShowTooltip(clamped, '两行说明文字超出限制')).toBe(true);
  });

  it('shows tooltip when title carries extra information beyond visible text', () => {
    installFakeStyles();
    const readout = makeFakeElement({ text: '48921' }) as unknown as Element;
    expect(shouldShowTooltip(readout, '精确值：48921.43')).toBe(true);
    expect(shouldShowTooltip(readout, '   ')).toBe(false);
  });
});
