import type { EffectAttributionResult, MarginalStatKey } from '@leyline/engine';
import type { Element } from '@leyline/schema';
import type { FormulaNode, FormulaTone } from '../shared/formula-tree';
import { realElementLabel } from '../shared/workbench-labels';
import type { TimelineDamageSelectionSummary } from '../timeline';

export type ChartTone = 'anemo' | 'geo' | 'electro' | 'dendro' | 'hydro' | 'pyro' | 'cryo' | 'neutral';

const TONE_CYCLE: readonly ChartTone[] = ['anemo', 'hydro', 'pyro', 'electro', 'geo', 'dendro', 'cryo'];

const ELEMENT_TONES = new Set<ChartTone>(['anemo', 'geo', 'electro', 'dendro', 'hydro', 'pyro', 'cryo']);

const FORMULA_TONE_MAP: Readonly<Record<string, ChartTone>> = {
  base: 'anemo',
  bonus: 'pyro',
  crit: 'geo',
  defense: 'hydro',
  resistance: 'cryo',
  reaction: 'electro',
  elevation: 'dendro',
  stat: 'hydro',
  white: 'neutral',
  percent: 'pyro',
  flat: 'geo',
  artifact: 'dendro',
  mastery: 'electro',
  authority: 'anemo',
  buff: 'hydro',
  neutral: 'neutral',
};

export const CATEGORY_META: Readonly<Record<string, { label: string; tone: ChartTone }>> = {
  character: { label: '角色', tone: 'hydro' },
  weapon: { label: '武器', tone: 'geo' },
  artifact: { label: '圣遗物', tone: 'dendro' },
  resonance: { label: '共鸣', tone: 'anemo' },
  gleam: { label: '满辉', tone: 'anemo' },
  scene: { label: '场景', tone: 'anemo' },
};

const REACTION_TONE_MAP: Readonly<Record<string, ChartTone>> = {
  direct: 'anemo',
  vaporize: 'hydro',
  melt: 'pyro',
  aggravate: 'electro',
  spread: 'dendro',
  swirl: 'anemo',
  overloaded: 'pyro',
  'electro-charged': 'electro',
  superconduct: 'cryo',
  shatter: 'geo',
  burning: 'pyro',
  bloom: 'dendro',
  burgeon: 'pyro',
  hyperbloom: 'dendro',
  'lunar-charged': 'electro',
  'lunar-bloom': 'dendro',
  'lunar-crystallize': 'geo',
  'stellar-swirl': 'cryo',
  'stellar-conduct': 'cryo',
};

export const STAT_LABELS: Readonly<Record<MarginalStatKey, string>> = {
  critRate: '暴击率',
  critDamage: '暴击伤害',
  attackPercent: '大攻击',
  attack: '小攻击',
  hpPercent: '大生命',
  hp: '小生命',
  defensePercent: '大防御',
  defense: '小防御',
  elementalMastery: '元素精通',
  energyRecharge: '元素充能',
};

export function elementToChartTone(element?: Element | string, fallbackIndex = 0): ChartTone {
  if (element && ELEMENT_TONES.has(element as ChartTone)) return element as ChartTone;
  return TONE_CYCLE[Math.abs(fallbackIndex) % TONE_CYCLE.length];
}

export function formulaToneToChartTone(tone?: FormulaTone | string, fallbackIndex = 0): ChartTone {
  if (tone && Object.hasOwn(FORMULA_TONE_MAP, tone)) return FORMULA_TONE_MAP[tone];
  if (tone && ELEMENT_TONES.has(tone as ChartTone)) return tone as ChartTone;
  return TONE_CYCLE[Math.abs(fallbackIndex) % TONE_CYCLE.length];
}

export function reactionToChartTone(reactionKey?: string, element?: Element, fallbackIndex = 0): ChartTone {
  if (reactionKey && Object.hasOwn(REACTION_TONE_MAP, reactionKey)) return REACTION_TONE_MAP[reactionKey];
  return elementToChartTone(element, fallbackIndex);
}

export function resolveDistinctActorTones(
  actors: readonly { actorId: string; element?: Element }[],
): Map<string, ChartTone> {
  const used = new Set<ChartTone>();
  const map = new Map<string, ChartTone>();
  actors.forEach((actor, index) => {
    const preferred = actor.element && ELEMENT_TONES.has(actor.element as ChartTone)
      ? (actor.element as ChartTone)
      : TONE_CYCLE[index % TONE_CYCLE.length];
    if (!used.has(preferred)) {
      used.add(preferred);
      map.set(actor.actorId, preferred);
      return;
    }
    const next = TONE_CYCLE.find(tone => !used.has(tone)) ?? preferred;
    used.add(next);
    map.set(actor.actorId, next);
  });
  return map;
}

export interface CompositionSlice {
  key: string;
  label: string;
  value: number;
  share: number;
  hitCount?: number;
  actorId?: string;
  tone: ChartTone;
}

export type TimelineCompositionDimension = 'actor' | 'element' | 'reaction';

export function buildTimelineCompositionSlices(
  summary: TimelineDamageSelectionSummary | null | undefined,
  dimension: TimelineCompositionDimension,
): CompositionSlice[] {
  if (!summary || summary.totalExpectedDamage <= 0) return [];
  if (dimension === 'actor') {
    const actorTones = resolveDistinctActorTones(summary.byActor);
    return summary.byActor
      .filter(row => row.knownCount > 0 && row.expectedDamage > 0)
      .map((row, idx) => ({
        key: row.actorId,
        label: row.actorName,
        value: row.expectedDamage,
        share: row.share,
        hitCount: row.hitCount,
        actorId: row.actorId,
        tone: actorTones.get(row.actorId) ?? elementToChartTone(row.element, idx),
      }));
  }
  if (dimension === 'element') {
    return summary.byElement
      .filter(row => row.knownCount > 0 && row.expectedDamage > 0)
      .map((row, idx) => ({
        key: row.key,
        label: row.label,
        value: row.expectedDamage,
        share: row.share,
        hitCount: row.hitCount,
        tone: row.key === 'physical' ? 'neutral' : elementToChartTone(row.element, idx),
      }));
  }
  return summary.byReaction
    .filter(row => row.knownCount > 0 && row.expectedDamage > 0)
    .map((row, idx) => ({
      key: row.key,
      label: row.label,
      value: row.expectedDamage,
      share: row.share,
      hitCount: row.hitCount,
      tone: reactionToChartTone(row.key, row.element, idx),
    }));
}

export interface HierarchySkillNode {
  key: string;
  name: string;
  actorId: string;
  actorName: string;
  value: number;
  share: number;
  actorShare: number;
  hitCount: number;
  tone: ChartTone;
}

export interface HierarchyActorNode {
  key: string;
  actorId: string;
  name: string;
  value: number;
  share: number;
  hitCount: number;
  tone: ChartTone;
  children: HierarchySkillNode[];
}

export function buildTimelineHierarchy(
  summary: TimelineDamageSelectionSummary | null | undefined,
): HierarchyActorNode[] {
  if (!summary || summary.totalExpectedDamage <= 0) return [];
  const actorTones = resolveDistinctActorTones(summary.byActor);
  const skillsByActor = new Map<string, HierarchySkillNode[]>();

  for (const skill of summary.bySkill) {
    if (skill.knownCount <= 0 || skill.expectedDamage <= 0) continue;
    const tone = actorTones.get(skill.actorId) ?? elementToChartTone(skill.element);
    const list = skillsByActor.get(skill.actorId) ?? [];
    list.push({
      key: skill.key,
      name: skill.label,
      actorId: skill.actorId,
      actorName: skill.actorName,
      value: skill.expectedDamage,
      share: skill.share,
      actorShare: 0,
      hitCount: skill.hitCount,
      tone,
    });
    skillsByActor.set(skill.actorId, list);
  }

  return summary.byActor
    .filter(actor => actor.knownCount > 0 && actor.expectedDamage > 0)
    .map((actor, idx) => {
      const tone = actorTones.get(actor.actorId) ?? elementToChartTone(actor.element, idx);
      const rawChildren = (skillsByActor.get(actor.actorId) ?? [])
        .sort((a, b) => b.value - a.value)
        .map(child => ({
          ...child,
          tone,
          actorShare: actor.expectedDamage > 0 ? child.value / actor.expectedDamage : 0,
        }));
      return {
        key: actor.actorId,
        actorId: actor.actorId,
        name: actor.actorName,
        value: actor.expectedDamage,
        share: actor.share,
        hitCount: actor.hitCount,
        tone,
        children: rawChildren,
      };
    });
}

export interface SankeyNodeDatum {
  name: string;
  displayName: string;
  depth: number;
  tone: ChartTone;
  actorId?: string;
}

export interface SankeyLinkDatum {
  source: string;
  target: string;
  value: number;
  sourceLabel: string;
  targetLabel: string;
}

export interface SankeyGraphData {
  nodes: SankeyNodeDatum[];
  links: SankeyLinkDatum[];
  totalValue: number;
}

export function buildTimelineSankey(
  summary: TimelineDamageSelectionSummary | null | undefined,
  maxSkills = 14,
): SankeyGraphData {
  if (!summary || summary.totalExpectedDamage <= 0) {
    return { nodes: [], links: [], totalValue: 0 };
  }

  const actorTones = resolveDistinctActorTones(summary.byActor);
  const topSkillKeys = new Set(
    summary.bySkill
      .filter(skill => skill.knownCount > 0 && skill.expectedDamage > 0)
      .slice(0, maxSkills)
      .map(skill => skill.key),
  );

  const nodeMap = new Map<string, SankeyNodeDatum>();
  const linkMap = new Map<string, SankeyLinkDatum>();

  const ensureNode = (node: SankeyNodeDatum) => {
    if (!nodeMap.has(node.name)) nodeMap.set(node.name, node);
  };

  const addLink = (source: string, target: string, value: number, sourceLabel: string, targetLabel: string) => {
    if (value <= 0) return;
    const key = `${source}=>${target}`;
    const prev = linkMap.get(key);
    if (prev) {
      prev.value += value;
    } else {
      linkMap.set(key, { source, target, value, sourceLabel, targetLabel });
    }
  };

  const totalNodeId = 'total:all';
  ensureNode({ name: totalNodeId, displayName: '期望总伤', depth: 3, tone: 'anemo' });

  for (const hit of summary.hits) {
    if (hit.expectedDamage == null || hit.expectedDamage <= 0) continue;
    const actorNodeId = `actor:${hit.actorId}`;
    const actorTone = actorTones.get(hit.actorId) ?? elementToChartTone(hit.element);
    ensureNode({
      name: actorNodeId,
      displayName: hit.actorName,
      depth: 0,
      tone: actorTone,
      actorId: hit.actorId,
    });

    const isTopSkill = hit.skillKey ? topSkillKeys.has(hit.skillKey) : false;
    const skillNodeId = isTopSkill ? `skill:${hit.skillKey}` : `skill-other:${hit.actorId}`;
    const skillDisplay = isTopSkill
      ? `${hit.actorName} ${hit.skillLabel || hit.label}`
      : `${hit.actorName} 其他技能`;
    ensureNode({
      name: skillNodeId,
      displayName: skillDisplay,
      depth: 1,
      tone: actorTone,
      actorId: hit.actorId,
    });

    const elKey = hit.element ?? 'physical';
    const reactionKey = hit.reactionKey ?? 'direct';
    const elLabel = realElementLabel(elKey);
    const reactionLabel = hit.reactionLabel ?? '直伤';
    const channelNodeId = `channel:${elKey}:${reactionKey}`;
    const channelDisplay = reactionKey === 'direct' ? `${elLabel}直伤` : `${elLabel} ${reactionLabel}`;
    const channelTone = reactionKey === 'direct'
      ? (elKey === 'physical' ? 'neutral' : elementToChartTone(elKey))
      : reactionToChartTone(reactionKey, hit.element);
    ensureNode({
      name: channelNodeId,
      displayName: channelDisplay,
      depth: 2,
      tone: channelTone,
    });

    addLink(actorNodeId, skillNodeId, hit.expectedDamage, hit.actorName, skillDisplay);
    addLink(skillNodeId, channelNodeId, hit.expectedDamage, skillDisplay, channelDisplay);
    addLink(channelNodeId, totalNodeId, hit.expectedDamage, channelDisplay, '期望总伤');
  }

  return {
    nodes: [...nodeMap.values()],
    links: [...linkMap.values()],
    totalValue: summary.totalExpectedDamage,
  };
}

export interface SingleHitZoneBreakdown {
  id: string;
  label: string;
  tone: ChartTone;
  total: number;
  format: FormulaNode['format'];
  slices: CompositionSlice[];
}

function collectPositiveTerms(node: FormulaNode): FormulaNode[] {
  if (!node.children?.length) return [];
  const out: FormulaNode[] = [];
  for (const child of node.children) {
    if (child.value == null || !Number.isFinite(child.value) || child.value <= 0) continue;
    out.push(child);
  }
  return out;
}

/** Extract additive formula zones (e.g., bonus damage, scaling stat sources, flat additions) from a single-hit formula tree. */
export function buildSingleHitZoneSlices(formulaTree: FormulaNode | null | undefined): SingleHitZoneBreakdown[] {
  if (!formulaTree) return [];
  const zones: SingleHitZoneBreakdown[] = [];
  const seen = new Set<string>();

  const walk = (node: FormulaNode, depth: number) => {
    if (depth > 3) return;
    if (node.kind === 'sum' && node.children && node.children.length >= 2) {
      const terms = collectPositiveTerms(node);
      const total = terms.reduce((sum, item) => sum + (item.value ?? 0), 0);
      if (terms.length >= 2 && total > 0 && !seen.has(node.id)) {
        seen.add(node.id);
        const slices: CompositionSlice[] = terms
          .map((term, idx) => ({
            key: `${node.id}:${term.id}:${idx}`,
            label: term.source ? `${term.label} (${term.source})` : term.label,
            value: term.value ?? 0,
            share: (term.value ?? 0) / total,
            tone: formulaToneToChartTone(term.tone ?? node.tone, idx),
          }))
          .sort((a, b) => b.value - a.value);
        zones.push({
          id: node.id,
          label: node.label,
          tone: formulaToneToChartTone(node.tone, zones.length),
          total,
          format: node.format,
          slices,
        });
      }
    }
    for (const child of node.children ?? []) walk(child, depth + 1);
  };

  walk(formulaTree, 0);
  return zones;
}

/** Build a 3-layer source -> zone -> final damage Sankey graph for a single-hit formula tree. */
export function buildSingleHitSankey(
  formulaTree: FormulaNode | null | undefined,
  attributions?: EffectAttributionResult | null,
): SankeyGraphData {
  if (!formulaTree || !formulaTree.children?.length) {
    return { nodes: [], links: [], totalValue: 0 };
  }

  const finalValue = formulaTree.value && Number.isFinite(formulaTree.value) && formulaTree.value > 0
    ? formulaTree.value
    : 1;

  const nodes = new Map<string, SankeyNodeDatum>();
  const links = new Map<string, SankeyLinkDatum>();

  const ensureNode = (node: SankeyNodeDatum) => {
    if (!nodes.has(node.name)) nodes.set(node.name, node);
  };
  const addLink = (source: string, target: string, value: number, sourceLabel: string, targetLabel: string) => {
    if (!Number.isFinite(value) || value <= 0) return;
    const key = `${source}=>${target}`;
    const prev = links.get(key);
    if (prev) prev.value += value;
    else links.set(key, { source, target, value, sourceLabel, targetLabel });
  };

  const targetId = 'final:damage';
  ensureNode({ name: targetId, displayName: formulaTree.label || '最终伤害', depth: 2, tone: 'anemo' });

  const factors = formulaTree.children.filter(child => child.value != null && Number.isFinite(child.value) && child.value > 0);
  if (!factors.length) return { nodes: [], links: [], totalValue: 0 };

  const factorShare = finalValue / factors.length;

  factors.forEach((factor, fIdx) => {
    const zoneId = `zone:${factor.id}`;
    const zoneTone = formulaToneToChartTone(factor.tone, fIdx);
    ensureNode({ name: zoneId, displayName: factor.label, depth: 1, tone: zoneTone });

    const additiveTerms = collectPositiveTerms(factor);
    const nestedTerms = additiveTerms.length > 0
      ? additiveTerms
      : (factor.children ?? []).flatMap(child => collectPositiveTerms(child));

    const termSum = nestedTerms.reduce((sum, item) => sum + (item.value ?? 0), 0);
    if (nestedTerms.length > 0 && termSum > 0) {
      nestedTerms.slice(0, 8).forEach((term, tIdx) => {
        const srcDisplay = term.source || term.label;
        const srcId = `src:${srcDisplay}`;
        const srcTone = formulaToneToChartTone(term.tone, tIdx);
        ensureNode({ name: srcId, displayName: srcDisplay, depth: 0, tone: srcTone });
        const weighted = factorShare * ((term.value ?? 0) / termSum);
        addLink(srcId, zoneId, weighted, srcDisplay, factor.label);
      });
    } else {
      const fallbackSrc = factor.source || `${factor.label}基值`;
      const srcId = `src:${fallbackSrc}`;
      ensureNode({ name: srcId, displayName: fallbackSrc, depth: 0, tone: zoneTone });
      addLink(srcId, zoneId, factorShare, fallbackSrc, factor.label);
    }

    addLink(zoneId, targetId, factorShare, factor.label, formulaTree.label || '最终伤害');
  });

  if (nodes.size <= 3 && attributions?.entries.length) {
    const positiveAttribs = attributions.entries.filter(entry => Number.isFinite(entry.damageDelta) && entry.damageDelta > 0).slice(0, 8);
    if (positiveAttribs.length) {
      nodes.clear();
      links.clear();
      ensureNode({ name: targetId, displayName: formulaTree.label || '最终伤害', depth: 2, tone: 'anemo' });
      const totalAttrDelta = positiveAttribs.reduce((sum, entry) => sum + entry.damageDelta, 0);
      for (const entry of positiveAttribs) {
        const srcId = `src:buff:${entry.id}`;
        const catMeta = CATEGORY_META[entry.category ?? 'character'] ?? { label: '增益', tone: 'hydro' as ChartTone };
        const zoneId = `zone:cat:${catMeta.label}`;
        ensureNode({ name: srcId, displayName: entry.label, depth: 0, tone: formulaToneToChartTone(entry.tone) });
        ensureNode({ name: zoneId, displayName: `${catMeta.label}增益`, depth: 1, tone: catMeta.tone });
        addLink(srcId, zoneId, entry.damageDelta, entry.label, `${catMeta.label}增益`);
        addLink(zoneId, targetId, entry.damageDelta, `${catMeta.label}增益`, formulaTree.label || '最终伤害');
      }
      return {
        nodes: [...nodes.values()],
        links: [...links.values()],
        totalValue: totalAttrDelta,
      };
    }
  }

  return {
    nodes: [...nodes.values()],
    links: [...links.values()],
    totalValue: finalValue,
  };
}
