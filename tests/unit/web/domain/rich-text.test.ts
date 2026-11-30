import { describe, expect, it } from 'vitest';
import { contrastRatio } from '../../../../src/web/src/styles/palette';
import { parseRichText, stripRichText } from '../../../../src/web/src/domain/shared/rich-text';

describe('rich-text description parser', () => {
  it('parses <b> bold segments and strips tags from plain text', () => {
    const input = '刚施放<b>元素战技</b>时的<b>1段</b><b>冰直伤</b>';
    expect(parseRichText(input)).toEqual([
      { text: '刚施放' },
      { text: '元素战技', bold: true },
      { text: '时的' },
      { text: '1段冰直伤', bold: true },
    ]);
    expect(stripRichText(input)).toBe('刚施放元素战技时的1段冰直伤');
  });

  it('supports <b>, <strong>, <i>, <em>, {LINK#...}, and nesting', () => {
    const input = '触发{LINK#N11500001}<color=#FFD780FF>独舞倒影</color>{/LINK}并获得<b>额外<i>双层</i></b>加成';
    expect(parseRichText(input)).toEqual([
      { text: '触发' },
      { text: '独舞倒影', color: 'var(--element-geo-deep)', bold: true },
      { text: '并获得' },
      { text: '额外', bold: true },
      { text: '双层', bold: true, italic: true },
      { text: '加成' },
    ]);
    expect(stripRichText(input)).toBe('触发独舞倒影并获得额外双层加成');
  });

  it('maps official element colors and darkens custom pale hex colors to >= 4.5:1 on white', () => {
    expect(parseRichText('<color=#99FFFFFF>冰元素</color><color=#80FFD7FF>风</color>')).toEqual([
      { text: '冰元素', color: 'var(--element-cryo-deep)' },
      { text: '风', color: 'var(--element-anemo-deep)' },
    ]);
    const tokens = parseRichText('<color=#FFFFFF>白字</color><color=#112233>深字</color>');
    expect(tokens[1]).toEqual({ text: '深字', color: '#112233' });
    expect(tokens[0].color).toBeDefined();
    expect(contrastRatio(tokens[0].color!, '#FFFFFF')).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps square brackets and unmatched brackets as literal plain text', () => {
    const input = '普通[元素战技][1段]与未闭合[括号 [] 与 ] 原样';
    expect(parseRichText(input)).toEqual([
      { text: input },
    ]);
    expect(stripRichText(input)).toBe(input);
  });
});
