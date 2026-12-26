import {
  calculatorHitFactFields,
  calculatorOnFieldActor,
  type BuffRecipientScope,
  type CalculatorFactField,
} from '@leyline/engine';
import {
  findBuildHit,
  transformativeElements,
  type AxisResponse,
  type DamageRequest,
  type DamageResult,
  type Element,
  type HitReactionType,
  type Project,
  type ProjectReaction,
  type RequiredInput,
  type TransformativeFamily,
} from '@leyline/schema';
import type { CalculatorHitChoice } from '../hits';
import { calculatorSupportText } from '../factors';
import { buffFactNames, inputNames, type CalculatorBuff } from '../buffs';

export { inputNames };

export type CardTone = 'anemo' | 'geo' | 'electro' | 'dendro' | 'hydro' | 'pyro' | 'cryo' | 'neutral';
type DamageGradientKind =
  | 'lunar-charged'
  | 'lunar-bloom'
  | 'lunar-crystallize'
  | 'stellar-swirl'
  | 'stellar-conduct';
export type DamageNumberVisual = {
  element: Element;
  gradient?: DamageGradientKind;
  reactionGlow?: Element;
};

type CandidateActor = Project['candidate']['actors'][number];

const criticalFormat = new Intl.NumberFormat('zh-CN', { useGrouping: false, maximumFractionDigits: 0 });
const expectedFormat = new Intl.NumberFormat('zh-CN', {
  useGrouping: false,
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});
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
const REAL_ELEMENT_TONES = new Set<CardTone>(['anemo', 'geo', 'electro', 'dendro', 'hydro', 'pyro', 'cryo']);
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

export const radianceLabels: Record<string, string> = {
  none: '无',
  'stellar-conduct': '星超导',
  'stellar-swirl': '星扩散',
};

export const stellarStages = [
  { id: 'initialAnemo', name: '反应星扩散（风）', element: 'anemo' },
  { id: 'cryoLevel1', name: '风旋爆炸（冰，1～2阶）', element: 'cryo' },
  { id: 'cryoLevel2', name: '风旋爆炸（冰，3～6阶）', element: 'cryo' },
] as const;

const factLabels: Record<string, string> = {
  ...buffFactNames,
  ...inputNames,
  critMode: '暴击',
  reactionMode: '反应',
};

export const formatCritical = (value?: number | null) =>
  value == null || !Number.isFinite(value) ? '—' : criticalFormat.format(value);

export const formatExpected = (value?: number | null) =>
  value == null || !Number.isFinite(value) ? '—' : expectedFormat.format(value);

export function elementTone(element?: string): CardTone {
  return element && REAL_ELEMENT_TONES.has(element as CardTone) ? (element as CardTone) : 'neutral';
}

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

export function hitChoiceTone(hit: Pick<CalculatorHitChoice, 'element' | 'group'>): CardTone {
  return hit.group === 'scene' ? 'geo' : elementTone(hit.element);
}

export function buffOriginTone(
  buff: Pick<CalculatorBuff, 'category' | 'originTag'> & { icon?: CalculatorBuff['icon'] },
): CardTone {
  if (buff.category === 'resonance' && buff.icon?.kind === 'elements') return elementTone(buff.icon.id);
  if (buff.category === 'weapon') return 'geo';
  if (buff.category === 'artifact') return 'dendro';
  if (buff.category === 'resonance' || buff.category === 'gleam' || buff.category === 'scene') return 'anemo';
  if (buff.originTag === '命座' || (buff.originTag && /\d+命$/.test(buff.originTag))) return 'electro';
  return buff.category === 'character' ? 'hydro' : 'neutral';
}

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
  if (target.startsWith('target.resistance.')) return { tone: 'cryo', priority: 5 };
  if (hydroDefenseTargets.has(target)) return { tone: 'hydro', priority: 5 };
  if (geoCritTargets.has(target)) return { tone: 'geo', priority: 4 };
  if (anemoBaseTargets.has(target) || reactionBasePattern.test(target)) {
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
  if (
    target.startsWith('attribute.attack')
    || target.startsWith('attribute.hp')
    || target.startsWith('attribute.defense')
  ) {
    return { tone: 'anemo', priority: 1 };
  }
  return { tone: 'neutral', priority: 0 };
}

export function buffValueTone(
  buff: Pick<CalculatorBuff, 'target' | 'modifiers' | 'effectParts'>,
  relevant = true,
): CardTone {
  if (!relevant) return 'neutral';
  let bestTone: CardTone = 'neutral';
  let bestPriority = 0;
  const allTargets = [
    ...buff.modifiers.map(m => m.target),
    ...(buff.effectParts ?? []).map(p => p.target),
    buff.target,
  ];
  for (const target of allTargets) {
    if (!target) continue;
    const match = classifyTargetTone(target);
    if (match.priority > bestPriority) {
      bestTone = match.tone;
      bestPriority = match.priority;
    }
  }
  return bestTone;
}

function asElement(value?: string | null): Element | undefined {
  return value && VALID_ELEMENTS.has(value as Element) ? (value as Element) : undefined;
}

export function resolveDamagePresentation(input: {
  element?: Element | null;
  family?: string | null;
  reaction?: DamageRequest['reaction'] | HitReactionType | 'none' | null;
  real?: DamageResult | null;
  standalone?: ProjectReaction | null;
}): DamageNumberVisual | undefined {
  const family = input.standalone?.family ?? input.family ?? input.real?.structured?.outputs[0]?.family ?? undefined;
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
    return { element, reactionGlow: TRANSFORMATIVE_REACTION_GLOW[family] };
  }
  let reactionType: HitReactionType | undefined;
  if (typeof input.reaction === 'string') {
    if (
      input.reaction === 'vaporize'
      || input.reaction === 'melt'
      || input.reaction === 'aggravate'
      || input.reaction === 'spread'
    ) {
      reactionType = input.reaction;
    }
  } else if (input.reaction && typeof input.reaction === 'object' && 'type' in input.reaction) {
    reactionType = input.reaction.type;
  } else {
    reactionType = input.real?.reaction?.type;
  }
  let reactionGlow: Element | undefined;
  if (reactionType === 'vaporize') {
    reactionGlow = element === 'pyro' ? 'hydro' : 'pyro';
  } else if (reactionType === 'melt') {
    reactionGlow = element === 'pyro' ? 'cryo' : 'pyro';
  } else if (reactionType === 'aggravate') {
    reactionGlow = 'dendro';
  } else if (reactionType === 'spread') {
    reactionGlow = 'electro';
  }
  return reactionGlow ? { element, reactionGlow } : { element };
}

export function damageVisualAttrs(visual?: DamageNumberVisual | null): Record<string, string | undefined> {
  if (!visual) return {};
  return {
    'data-damage-element': visual.element,
    'data-damage-gradient': visual.gradient,
    'data-damage-reaction-glow': visual.reactionGlow,
  };
}

export function entityFactLabel(
  actors: readonly CandidateActor[],
  key: string,
  preferredActor?: CandidateActor,
): string | undefined {
  const ordered = preferredActor ? [preferredActor, ...actors.filter(m => m.id !== preferredActor.id)] : actors;
  for (const member of ordered) {
    if (!member.build) continue;
    for (const entity of [member.build.character, member.build.weapon, ...member.build.sets]) {
      const label = entity?.metadata.facts?.[key]?.label;
      if (label) return label;
    }
  }
}

function formatCalculatorDiagnostic(
  message: string,
  options: {
    actors: readonly CandidateActor[];
    factFields: readonly (CalculatorFactField & { label?: string })[];
    requiredInputs?: RequiredInput[];
  },
): string {
  const prefix = '计算事实尚未明确：';
  if (!message.startsWith(prefix)) return calculatorSupportText(message);
  const key = message.slice(prefix.length);
  const { actors, factFields, requiredInputs } = options;
  const req = requiredInputs?.find(item => item.key === key && item.requiredBy.length)
    ?? requiredInputs?.find(item => item.key === key);
  const scope = req?.scope;
  if (scope) {
    const matchedActor = actors.find(m => m.id === scope) ?? actors.find(m => scope.endsWith(':' + m.id));
    if (matchedActor) {
      const matched = factFields.find(
        f => f.key === key && f.subject?.kind === 'actor' && f.subject.id === matchedActor.id,
      )?.label;
      if (matched) return '需填写' + matched;
      const actorName = matchedActor.build?.character.identity.name ?? matchedActor.name ?? matchedActor.id;
      const label = entityFactLabel(actors, key, matchedActor) ?? factLabels[key] ?? key;
      return '需填写' + (label.startsWith(actorName) ? label : [actorName, label].filter(Boolean).join(' '));
    }
    const subjectKind = (scope === 'target' || scope.endsWith(':target'))
      ? 'target'
      : (scope === 'team' || scope.endsWith(':team'))
        ? 'team'
        : (scope === 'query' || scope.endsWith(':query'))
          ? 'event'
          : undefined;
    if (subjectKind) {
      const matched = factFields.find(f => f.key === key && f.subject?.kind === subjectKind)?.label;
      if (matched) return '需填写' + matched;
      const label = entityFactLabel(actors, key) ?? factLabels[key] ?? key;
      if (subjectKind === 'event') return '需填写' + (factLabels[key] ?? label);
      const prefixLabel = subjectKind === 'target' ? '目标' : '队伍';
      return '需填写' + (label.startsWith(prefixLabel) ? label : [prefixLabel, label].join(' '));
    }
  }
  const fallbackLabel = factLabels[key]
    ?? factFields.find(f => f.key === key)?.label
    ?? entityFactLabel(actors, key)
    ?? key;
  return '需填写' + fallbackLabel;
}

export function formatCalculatorUnavailable(
  assessment: AxisResponse['result'] | undefined,
  record: AxisResponse['result']['points'][number] | undefined,
  options: {
    actors: readonly CandidateActor[];
    factFields: readonly (CalculatorFactField & { label?: string })[];
  },
): string {
  if (record?.real?.status === 'invalid' || assessment?.status === 'invalid') return '输入需修正';
  const missing = record?.real?.issues.find(issue => issue.code === 'unknown');
  if (missing) {
    return formatCalculatorDiagnostic(missing.message, {
      ...options,
      requiredInputs: record?.real?.structured?.requiredInputs,
    });
  }
  if (record?.real?.issues.some(issue => issue.code === 'unsupported')) return '机制尚未支持';
  return '未取得计算结果';
}

export function defaultTransformativeElement(actors: readonly CandidateActor[], family: TransformativeFamily) {
  const allowed = transformativeElements[family];
  const partyElements = new Set(actors.map(actor => actor.build?.character.identity.element ?? actor.element));
  const matching = allowed.filter(element => partyElements.has(element));
  return matching.length === 1 ? matching[0] : allowed[0];
}

export function buildCalculatorFactFields(options: {
  project?: Project;
  selectedBinding: ReturnType<typeof findBuildHit>;
  hitOwner?: CandidateActor;
  damage: DamageRequest;
  hitTimeMs: number;
  recordId?: string;
  buffs: readonly CalculatorBuff[];
  mainPageFactKeys: ReadonlySet<string>;
}): (CalculatorFactField & { label: string })[] {
  const { project, selectedBinding, hitOwner, damage, hitTimeMs, recordId, buffs, mainPageFactKeys } = options;
  const owner = hitOwner?.id;
  if (!project || !owner) return [];
  const hit = selectedBinding?.hit;
  const fields = new Map<string, CalculatorFactField & { label: string }>();
  const dealer = hit?.coordinated ? calculatorOnFieldActor(project, damage, hitTimeMs, recordId) : hitOwner;
  const ownerBuffFactKeys = new Set(
    buffs
      .flatMap(buff => buff.controls.fields)
      .filter(field => !field.fromTrigger && field.subject?.kind === 'actor' && field.subject.id === owner)
      .map(field => field.key),
  );
  const allFields = [
    ...calculatorHitFactFields(selectedBinding, owner, dealer?.id, hitOwner?.build?.constellation),
    ...buffs.flatMap(buff => buff.controls.fields),
  ];
  for (const field of allFields) {
    const subject = field.subject;
    if (!subject) continue;
    const isOwnerOrEvent = subject.kind === 'event' || (subject.kind === 'actor' && subject.id === owner);
    if (isOwnerOrEvent && mainPageFactKeys.has(field.key)) continue;
    const isProtectedOwnerCondition = subject.kind === 'actor'
      && subject.id === owner
      && ['hpRatio', 'onField', 'shielded'].includes(field.key)
      && !(hit?.coordinated && field.key === 'onField')
      && !ownerBuffFactKeys.has(field.key);
    if (isProtectedOwnerCondition) continue;
    const name = subject.kind === 'actor'
      ? project.candidate.actors.find(m => m.id === subject.id)?.build?.character.identity.name
      : subject.kind === 'team'
        ? '队伍'
        : subject.kind === 'target'
          ? '目标'
          : '本击';
    const label = field.label
      ?? selectedBinding?.entity.metadata.facts?.[field.key]?.label
      ?? buffFactNames[field.key]
      ?? field.key;
    const own = subject.kind === 'actor' && subject.id === owner;
    const caption = field.key === 'hpRatio' ? '生命比例（%）' : label;
    const prefix = name && !caption.startsWith(name) ? name : undefined;
    fields.set(JSON.stringify([subject, field.key]), {
      ...field,
      label: own && ['hpRatio', 'onField', 'shielded'].includes(field.key)
        ? caption
        : [prefix, caption].filter(Boolean).join(' '),
    });
  }
  return [...fields.values()];
}
