import { grantedBuildEffects } from '@leyline/engine';
import {
  createTalentRankReader,
  definitionKey,
  type Build,
  type CalculationBinding,
  type Element,
  type Project,
} from '@leyline/schema';
import {
  describeBuffEffectPart,
  formatMergedEffectParts,
  type CardTone,
} from '../../../../entities/combat';
import { actorLabel, realElementLabel } from '../../../../shared/lib/workbench-labels';
import { formatTimelineTime } from '../../../../entities/project/timeline/timeline-scale';
import { stripSeparatorDot } from '../../../../entities/project/timeline/layers';
import type { ActorStateVariableOption } from '../projection/states';

interface TimelineStateCardView {
  name: string;
  source: string;
  originTag: string;
  originTone: CardTone;
  portraitTone: CardTone;
  scopeTag?: string;
  scopeTone?: CardTone;
  metaTag?: string;
  valueText?: string;
  valueTone: CardTone;
  note?: string;
  effects: { kind: 'infusion' | 'scaling' | 'buff'; title: string; summary: string; lockedText?: string }[];
  characterId?: string;
}

const ELEMENT_CARD_TONE: Partial<Record<Element, CardTone>> = {
  anemo: 'anemo',
  geo: 'geo',
  electro: 'electro',
  dendro: 'dendro',
  hydro: 'hydro',
  pyro: 'pyro',
  cryo: 'cryo',
};

const CATEGORY_LABELS: Record<string, string> = {
  normal: '普攻',
  charged: '重击',
  plunge: '下落',
  skill: '战技',
  burst: '爆发',
};

function elementTone(element: Element | undefined): CardTone {
  return (element && ELEMENT_CARD_TONE[element]) || 'anemo';
}

function bindingReferencesFact(binding: CalculationBinding | undefined, key: string): boolean {
  if (!binding) return false;
  if (binding.kind === 'fact') return binding.key === key;
  if (binding.kind === 'formula') {
    return Object.values(binding.inputs).some(input => bindingReferencesFact(input, key));
  }
  return false;
}

function invocationReferencesFact(
  invocation: { bindings: Record<string, CalculationBinding>; predicate?: CalculationBinding } | undefined,
  key: string,
): boolean {
  if (!invocation) return false;
  if (invocation.predicate && bindingReferencesFact(invocation.predicate, key)) return true;
  return Object.values(invocation.bindings).some(binding => bindingReferencesFact(binding, key));
}

function effectReferencesFact(
  effect: ReturnType<typeof grantedBuildEffects>[number]['effect'],
  key: string,
): boolean {
  if (effect.predicate && bindingReferencesFact(effect.predicate, key)) return true;
  if (bindingReferencesFact(effect.value, key)) return true;
  return false;
}

function collectBoundEffects(
  project: Project,
  build: Build | undefined,
  stateKey: string,
): { effects: TimelineStateCardView['effects']; infusionElement?: Element } {
  if (!build) return { effects: [] };
  const effects: TimelineStateCardView['effects'] = [];
  const character = build.character;
  const metaTalents = character.metadata.talents ?? [];

  // 1. Element infusion bindings on hits
  const infusedElements = new Set<Element>();
  const infusedCategories = new Set<string>();
  for (const talent of metaTalents) {
    for (const hit of talent.hits ?? []) {
      if (hit.infusion?.fact === stateKey) {
        infusedElements.add(hit.infusion.element);
        const cat = hit.category ?? talent.category;
        infusedCategories.add(CATEGORY_LABELS[cat] ?? cat);
      }
    }
  }
  const primaryInfusionElement = [...infusedElements][0];
  if (primaryInfusionElement) {
    const elName = realElementLabel(primaryInfusionElement);
    const catText = infusedCategories.size ? [...infusedCategories].join('/') : '攻击';
    effects.push({
      kind: 'infusion',
      title: `${elName}元素附魔`,
      summary: `${catText}转为${elName}元素伤害`,
    });
  }

  // 2. Talent hit scaling / count / conditional damage bindings
  const scalingTalents = new Set<string>();
  const scalingByCount = new Set<string>();
  for (const talent of metaTalents) {
    for (const hit of talent.hits ?? []) {
      const hasCount = Array.isArray(hit.base)
        && hit.base.some(term => term.count === stateKey);
      if (hasCount) {
        scalingByCount.add(talent.name);
        continue;
      }
      const hasWhen = (hit.when ?? []).some(entry =>
        typeof entry === 'string' ? entry === stateKey : JSON.stringify(entry).includes(`"${stateKey}"`),
      );
      if (hasWhen) {
        scalingTalents.add(talent.name);
      }
    }
  }
  for (const talent of character.talents) {
    if (scalingByCount.has(talent.name) || scalingTalents.has(talent.name)) continue;
    const refsInHit = talent.hits.some(hit =>
      invocationReferencesFact(hit.base, stateKey)
      || Object.values(hit.damage).some(inv => invocationReferencesFact(inv, stateKey)),
    );
    if (refsInHit) scalingTalents.add(talent.name);
  }
  if (scalingByCount.size) {
    const names = [...scalingByCount].join('、');
    effects.push({
      kind: 'scaling',
      title: '倍率加成',
      summary: `按层数/数值提升「${names}」倍率`,
    });
  }
  if (scalingTalents.size) {
    const names = [...scalingTalents].join('、');
    effects.push({
      kind: 'scaling',
      title: '技能效果',
      summary: `影响「${names}」倍率或伤害判定`,
    });
  }

  // 3. Buff / passive / constellation effects referencing this stateKey
  const unlockedGrants = grantedBuildEffects(build);
  const unlockedIds = new Set(unlockedGrants.map(g => definitionKey(g.effect.identity)));
  const maxBuild: Build = { ...build, ascension: 6, constellation: 6 };
  const allGrants = grantedBuildEffects(maxBuild);
  const rank = createTalentRankReader(project.candidate.actors);

  // Group matched grants by buff ref (or effect id) so multi-modifier buffs merge cleanly
  const matchedByGroup = new Map<string, {
    grants: ReturnType<typeof grantedBuildEffects>;
    lockedText?: string;
    title: string;
  }>();
  for (const grant of allGrants) {
    if (!effectReferencesFact(grant.effect, stateKey)) continue;
    const effectKey = definitionKey(grant.effect.identity);
    const groupKey = grant.effect.buff ? definitionKey(grant.effect.buff) : effectKey;
    const isUnlocked = unlockedIds.has(effectKey);
    const lockedParts: string[] = [];
    if (!isUnlocked) {
      if (grant.effect.activation.constellation !== undefined && build.constellation < grant.effect.activation.constellation) {
        lockedParts.push(`${grant.effect.activation.constellation}命`);
      }
      if (grant.effect.activation.ascension !== undefined && build.ascension < grant.effect.activation.ascension) {
        lockedParts.push(`突破${grant.effect.activation.ascension}`);
      }
    }
    const lockedText = lockedParts.length ? `需${lockedParts.join('/')}解锁` : undefined;
    const title = grant.constellation?.name
      ?? grant.passive?.name
      ?? grant.talent?.name
      ?? character.identity.name;
    const existing = matchedByGroup.get(groupKey);
    if (existing) {
      existing.grants.push(grant);
      if (!lockedText) existing.lockedText = undefined;
    } else {
      matchedByGroup.set(groupKey, { grants: [grant], lockedText, title });
    }
  }

  for (const group of matchedByGroup.values()) {
    const parts = group.grants.map(g => describeBuffEffectPart(g.effect, maxBuild, g.entity, rank));
    const merged = stripSeparatorDot(formatMergedEffectParts(parts)).trim();
    if (!merged) continue;
    effects.push({
      kind: 'buff',
      title: group.title,
      summary: merged,
      ...(group.lockedText ? { lockedText: group.lockedText } : {}),
    });
  }

  return { effects, infusionElement: primaryInfusionElement };
}

/**
 * Build a unified choice-card view for a character mechanism state, shared between
 * the state picker dialog and the floating state inspector.
 */
export function buildTimelineStateCardView(
  project: Project,
  actorId: string,
  variable: Pick<ActorStateVariableOption, 'key' | 'label' | 'type' | 'capacity' | 'isRatio' | 'defaultDurationMs'>,
  options?: {
    currentValueText?: string;
    timeUnit?: 's' | 'ms' | 'frame';
    fps?: number;
  },
): TimelineStateCardView {
  const actor = project.candidate.actors.find(entry => entry.id === actorId);
  const actorName = actorLabel(project, actorId);
  const actorElement = actor?.build?.character.identity.element ?? actor?.element;
  const characterId = actor?.build?.character.derivedFrom?.id ?? actor?.build?.character.id;

  const { effects, infusionElement } = collectBoundEffects(project, actor?.build, variable.key);
  const unlockedEffects = effects.filter(entry => !entry.lockedText);
  const lockedEffects = effects.filter(entry => Boolean(entry.lockedText));

  // Origin tag & tone
  let originTag = '状态';
  let originTone: CardTone = elementTone(actorElement);
  if (infusionElement) {
    originTag = '附魔';
    originTone = elementTone(infusionElement);
  } else if (variable.isRatio) {
    originTag = '比例';
    originTone = 'pyro';
  } else if (variable.type.kind === 'quantity') {
    originTag = '层数';
    originTone = 'electro';
  } else if (variable.type.kind === 'enum') {
    originTag = '档位';
    originTone = 'geo';
  }

  // Scope tag (top-right badge): show current value in inspector, or capacity/range in picker
  let scopeTag: string | undefined;
  let scopeTone: CardTone | undefined;
  if (options?.currentValueText && variable.type.kind !== 'boolean') {
    scopeTag = options.currentValueText;
    scopeTone = 'hydro';
  } else if (variable.isRatio && variable.capacity !== null) {
    scopeTag = `上限 ${Math.round(variable.capacity * 100)}%`;
    scopeTone = 'hydro';
  } else if (variable.type.kind === 'quantity' && variable.capacity !== null) {
    scopeTag = `上限 ${variable.capacity}`;
    scopeTone = 'hydro';
  } else if (variable.type.kind === 'enum') {
    scopeTag = variable.type.values.join('/');
    scopeTone = 'geo';
  }

  // Meta tag: default duration from metadata
  const metaTag = variable.defaultDurationMs
    ? `默认 ${formatTimelineTime(variable.defaultDurationMs, options?.timeUnit ?? 's', options?.fps ?? 60)}`
    : undefined;

  // Value headline (prominent bottom line) & note (secondary description line)
  const factDesc = actor?.build?.character.metadata.facts?.[variable.key]?.label;
  let valueText: string | undefined;
  let valueTone: CardTone = unlockedEffects.length ? 'anemo' : 'neutral';
  const noteParts: string[] = [];

  if (unlockedEffects.length) {
    valueText = unlockedEffects.map(e => e.summary).join('；');
    if (lockedEffects.length) {
      noteParts.push(lockedEffects.map(e => `${e.lockedText}：${e.summary}`).join('；'));
    }
  } else if (lockedEffects.length) {
    valueText = lockedEffects.map(e => `${e.lockedText}：${e.summary}`).join('；');
    valueTone = 'geo';
  } else if (factDesc) {
    valueText = factDesc;
    valueTone = 'hydro';
  } else {
    valueText = variable.type.kind === 'boolean' ? '状态生效' : (scopeTag ?? '机制状态');
    valueTone = 'hydro';
  }

  if (!noteParts.length && factDesc && factDesc !== valueText && factDesc !== variable.label) {
    noteParts.push(factDesc);
  }

  return {
    name: variable.label,
    source: actorName,
    originTag,
    originTone,
    portraitTone: elementTone(actorElement),
    ...(scopeTag ? { scopeTag, scopeTone } : {}),
    ...(metaTag ? { metaTag } : {}),
    valueText,
    valueTone,
    ...(noteParts.length ? { note: noteParts.join(' · ') } : {}),
    effects,
    characterId,
  };
}
