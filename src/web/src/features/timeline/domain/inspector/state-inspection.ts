import { grantedBuildEffects } from '@leyline/engine';
import {
  definitionKey,
  type Build,
  type CalculationBinding,
  type Element,
  type FormulaDefinition,
  type Project,
} from '@leyline/schema';
import type { CardTone } from '../../../../entities/combat';
import { actorLabel, realElementLabel } from '../../../../shared/lib/workbench-labels';
import { formatTimelineTime } from '../../../../entities/project/timeline';
import type { ActorStateVariableOption } from '../projection/states';

type HitWhenEntry = NonNullable<NonNullable<Build['character']['metadata']['talents'][number]['hits']>[number]['when']>[number];
type FormulaTemplate = FormulaDefinition['template'];
type EffectGrant = ReturnType<typeof grantedBuildEffects>[number];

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

function isNegatedFormula(call: string, template: FormulaTemplate | undefined): boolean {
  return call === 'condition.not' || (template?.id === 'condition-group' && template.negate);
}

function bindingReferencesFact(
  binding: CalculationBinding | undefined,
  key: string,
  templates: ReadonlyMap<string, FormulaTemplate>,
  ignoreNegated = false,
): boolean {
  if (!binding) return false;
  if (binding.kind === 'fact') return binding.key === key;
  if (binding.kind === 'formula') {
    if (ignoreNegated && isNegatedFormula(binding.formula.id, templates.get(definitionKey(binding.formula)))) {
      return false;
    }
    return Object.values(binding.inputs).some(input => bindingReferencesFact(input, key, templates, ignoreNegated));
  }
  return false;
}

function whenEntryReferencesFact(
  entry: HitWhenEntry,
  key: string,
  templatesById: ReadonlyMap<string, FormulaTemplate>,
): boolean {
  if (typeof entry === 'string') return entry === key;
  if (!entry || typeof entry !== 'object') return false;
  if ('fact' in entry && entry.fact !== undefined) return entry.fact === key;
  if ('call' in entry && entry.call) {
    if (isNegatedFormula(entry.call, templatesById.get(entry.call))) return false;
    return Object.values(entry.inputs).some(input => whenEntryReferencesFact(input, key, templatesById));
  }
  return false;
}

function invocationReferencesFact(
  invocation: { bindings: Record<string, CalculationBinding>; predicate?: CalculationBinding } | undefined,
  key: string,
  templates: ReadonlyMap<string, FormulaTemplate>,
): boolean {
  if (!invocation) return false;
  if (invocation.predicate && bindingReferencesFact(invocation.predicate, key, templates, true)) return true;
  return Object.values(invocation.bindings).some(binding => bindingReferencesFact(binding, key, templates, false));
}

function effectReferencesFact(
  effect: EffectGrant['effect'],
  key: string,
  templates: ReadonlyMap<string, FormulaTemplate>,
): boolean {
  if (effect.predicate && bindingReferencesFact(effect.predicate, key, templates, true)) return true;
  if (bindingReferencesFact(effect.value, key, templates, false)) return true;
  return false;
}

function collectBoundEffects(
  build: Build | undefined,
  stateKey: string,
): { directSummaries: string[]; linkedBuffNames: string[]; infusionElement?: Element } {
  if (!build) return { directSummaries: [], linkedBuffNames: [] };
  const directSummaries: string[] = [];
  const character = build.character;
  const metaTalents = character.metadata.talents ?? [];

  const formulaTemplates = new Map<string, FormulaTemplate>();
  const formulaTemplatesById = new Map<string, FormulaTemplate>();
  for (const formula of character.calculation.bundle.formulas) {
    formulaTemplates.set(definitionKey(formula.identity), formula.template);
    if (!formulaTemplatesById.has(formula.identity.id)) {
      formulaTemplatesById.set(formula.identity.id, formula.template);
    }
  }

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
    directSummaries.push(`${catText}转为${elName}元素伤害`);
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
      const hasWhen = (hit.when ?? []).some(entry => whenEntryReferencesFact(entry, stateKey, formulaTemplatesById));
      if (hasWhen) {
        scalingTalents.add(talent.name);
      }
    }
  }
  for (const talent of character.talents) {
    if (scalingByCount.has(talent.name) || scalingTalents.has(talent.name)) continue;
    const refsInHit = talent.hits.some(hit =>
      invocationReferencesFact(hit.base, stateKey, formulaTemplates)
      || Object.values(hit.damage).some(inv => invocationReferencesFact(inv, stateKey, formulaTemplates)),
    );
    if (refsInHit) scalingTalents.add(talent.name);
  }
  if (scalingByCount.size) {
    const names = [...scalingByCount].join('、');
    directSummaries.push(`按层数/数值提升「${names}」倍率`);
  }
  if (scalingTalents.size) {
    const names = [...scalingTalents].join('、');
    directSummaries.push(`影响「${names}」倍率或伤害判定`);
  }

  // 3. Unlocked buff / passive / constellation effects referencing this stateKey (names only, no numbers)
  const unlockedGrants = grantedBuildEffects(build);
  const exclusiveGroupKey = (stacking: EffectGrant['effect']['stacking']) => `${stacking.group}|${stacking.scope}`;
  const maxPriorityByGroup = new Map<string, number>();
  for (const grant of unlockedGrants) {
    const { stacking, priority } = grant.effect;
    if (stacking.retain !== 'highest-priority' || stacking.maxStacks !== 1) continue;
    const key = exclusiveGroupKey(stacking);
    const prev = maxPriorityByGroup.get(key);
    if (prev === undefined || priority > prev) {
      maxPriorityByGroup.set(key, priority);
    }
  }

  const templatesByEntity = new Map<EffectGrant['entity'], Map<string, FormulaTemplate>>();
  templatesByEntity.set(character, formulaTemplates);
  const getEntityTemplates = (entity: EffectGrant['entity']): Map<string, FormulaTemplate> => {
    let cached = templatesByEntity.get(entity);
    if (!cached) {
      cached = new Map(entity.calculation.bundle.formulas.map(f => [definitionKey(f.identity), f.template]));
      templatesByEntity.set(entity, cached);
    }
    return cached;
  };

  const seenBuffKeys = new Set<string>();
  const seenBuffNames = new Set<string>();
  const linkedBuffNames: string[] = [];
  for (const grant of unlockedGrants) {
    const { stacking, priority } = grant.effect;
    if (stacking.retain === 'highest-priority' && stacking.maxStacks === 1) {
      const maxPriority = maxPriorityByGroup.get(exclusiveGroupKey(stacking));
      if (maxPriority !== undefined && priority < maxPriority) continue;
    }
    if (!effectReferencesFact(grant.effect, stateKey, getEntityTemplates(grant.entity))) continue;
    const buffRef = grant.effect.buff ?? grant.effect.identity;
    const buffKey = definitionKey(buffRef);
    if (seenBuffKeys.has(buffKey)) continue;
    seenBuffKeys.add(buffKey);
    const name = grant.entity.metadata.calculator?.buffs?.[buffRef.id]?.alias
      ?? grant.passive?.name
      ?? grant.constellation?.name
      ?? grant.talent?.name
      ?? (grant.entity.kind === 'character-definition' ? grant.entity.identity.name : grant.entity.name);
    if (!name || seenBuffNames.has(name)) continue;
    seenBuffNames.add(name);
    linkedBuffNames.push(name);
  }

  return { directSummaries, linkedBuffNames, infusionElement: primaryInfusionElement };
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

  const { directSummaries, linkedBuffNames, infusionElement } = collectBoundEffects(actor?.build, variable.key);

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

  // Value headline (direct mechanics or fact description) & note (linked buff names only, or fallback fact description)
  const factDesc = actor?.build?.character.metadata.facts?.[variable.key]?.label;
  let valueText: string;
  let valueTone: CardTone;

  if (directSummaries.length) {
    valueText = directSummaries.join('；');
    valueTone = 'anemo';
  } else if (factDesc) {
    valueText = factDesc;
    valueTone = 'hydro';
  } else {
    valueText = variable.type.kind === 'boolean' ? '状态生效' : (scopeTag ?? '机制状态');
    valueTone = 'hydro';
  }

  let note: string | undefined;
  if (linkedBuffNames.length) {
    note = `关联增益：${linkedBuffNames.join('、')}`;
  } else if (factDesc && factDesc !== valueText && factDesc !== variable.label) {
    note = factDesc;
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
    ...(note ? { note } : {}),
    characterId,
  };
}
