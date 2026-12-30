import {
  classifyEffectRecipientScope,
  type BuffEntity,
  type BuffRecipientScope,
  type grantedBuildEffects,
} from '@leyline/engine';
import {
  buffEventSelectors,
  definitionKey,
  type Build,
  type CalculationBinding,
  type DamageResult,
  type EffectDefinition,
  type Element,
} from '@leyline/schema';
import { stripRichText } from '../../../shared/lib/rich-text';
import { damageFamilyLabel, realElementLabel } from '../../../shared/lib/workbench-labels';
import { buffDisplayName, buffFactNames, type CalculatorBuff } from './labels';
import { calculatorBuffReadouts } from './readouts';

export type CardTone = 'anemo' | 'geo' | 'electro' | 'dendro' | 'hydro' | 'pyro' | 'cryo' | 'neutral';

type BuiltinEffectMeta = {
  name: string;
  detailName?: string;
  source: string;
  category: CalculatorBuff['category'];
  tone: Exclude<Element, 'physical'> | 'neutral';
};

export interface BuffIconSummary {
  id: string;
  icon: CalculatorBuff['icon'];
  tone?: CardTone;
  label: string;
  rows: readonly (readonly [string, string])[];
}

export type GrantWithBuild = ReturnType<typeof grantedBuildEffects>[number] & { build: Build };

const BUILTIN_EFFECT_META: Readonly<Record<string, BuiltinEffectMeta>> = {
  'resonance.pyro': { name: '热诚之火', source: '元素共鸣', category: 'resonance', tone: 'pyro' },
  'resonance.hydro': { name: '愈疗之水', source: '元素共鸣', category: 'resonance', tone: 'hydro' },
  'resonance.cryo': { name: '粉碎之冰', source: '元素共鸣', category: 'resonance', tone: 'cryo' },
  'resonance.dendro': { name: '蔓生之草', source: '元素共鸣', category: 'resonance', tone: 'dendro' },
  'resonance.dendro.first': {
    name: '蔓生之草',
    detailName: '蔓生之草（激化/绽放）',
    source: '元素共鸣',
    category: 'resonance',
    tone: 'dendro',
  },
  'resonance.dendro.second': {
    name: '蔓生之草',
    detailName: '蔓生之草（超激/超绽）',
    source: '元素共鸣',
    category: 'resonance',
    tone: 'dendro',
  },
  'resonance.geo': { name: '坚定之岩', source: '元素共鸣', category: 'resonance', tone: 'geo' },
  'resonance.geo.shield': { name: '坚定之岩', source: '元素共鸣', category: 'resonance', tone: 'geo' },
  'resonance.geo.damage': {
    name: '坚定之岩',
    detailName: '坚定之岩（护盾增伤）',
    source: '元素共鸣',
    category: 'resonance',
    tone: 'geo',
  },
  'resonance.geo.resistance': {
    name: '坚定之岩',
    detailName: '坚定之岩（减岩抗）',
    source: '元素共鸣',
    category: 'resonance',
    tone: 'geo',
  },
  'resonance.anemo': { name: '迅捷之风', source: '元素共鸣', category: 'resonance', tone: 'anemo' },
  'resonance.electro': { name: '强能之雷', source: '元素共鸣', category: 'resonance', tone: 'electro' },
  'resonance.protectiveCanopy': { name: '交织之护', source: '元素共鸣', category: 'resonance', tone: 'neutral' },
  'reaction.superconduct.physical-resistance': { name: '超导减物抗', source: '超导', category: 'scene', tone: 'cryo' },
  'reaction.stellar-conduct.polar-field': { name: '极星辉域', source: '星超导', category: 'scene', tone: 'cryo' },
  'reaction.stellar-conduct.polar-field-bonus': { name: '极星辉域', source: '星超导', category: 'scene', tone: 'cryo' },
  'reaction.stellar-conduct.polar-field-coefficient': { name: '极星辉域', source: '星超导', category: 'scene', tone: 'cryo' },
  'reaction.stellar-conduct.physical-resistance': { name: '极星辉域', source: '星超导', category: 'scene', tone: 'cryo' },
};

const REAL_ELEMENT_TONES = new Set<CardTone>(['anemo', 'geo', 'electro', 'dendro', 'hydro', 'pyro', 'cryo']);
const HYDRO_DEFENSE_TARGETS = new Set(['target.defenseReduction', 'attribute.defenseIgnore']);
const GEO_CRIT_TARGETS = new Set([
  'attribute.critRate',
  'attribute.critDamage',
  'attribute.reaction.transformative.critRate',
  'attribute.reaction.transformative.critDamage',
]);
const ANEMO_BASE_TARGETS = new Set(['attribute.baseDamageBonus', 'base-flat', 'attribute.baseMultiplier']);
const REACTION_BASE_PATTERN = /^attribute\.reaction\.[^.]+\.(baseBonus|baseDamageBonus|baseMultiplier|coefficientBonus|flatBaseBonus)$/;
const ELECTRO_REACTION_TARGETS = new Set([
  'attribute.amplifyingReactionBonus',
  'attribute.additiveReactionBonus',
  'attribute.elementalMastery',
]);
const ELEMENT_BONUS_PATTERN = /^attribute\.(anemo|geo|electro|dendro|hydro|pyro|cryo|physical)Bonus$/;

const TALENT_ORIGIN_TAGS = { normal: '普攻', skill: '战技', burst: '爆发' } as const;
const TALENT_COMBAT_INDEX = { normal: 1, skill: 2, burst: 3 } as const;
const CAST_CATEGORY_LABELS = { normal: '普通攻击', skill: '元素战技', burst: '元素爆发' } as const;
const CATEGORY_LABELS: Record<string, string> = {
  normal: '普通攻击', charged: '重击', plunge: '下落攻击', skill: '元素战技', burst: '元素爆发', other: '追加伤害',
};
const RELATION_LABELS: Record<'gt' | 'gte' | 'lt' | 'lte' | 'eq', string> = {
  gt: '高于', gte: '不低于', lt: '低于', lte: '不高于', eq: '等于',
};
const AURA_SHORT_LABELS: Record<string, string> = {
  'aura.cryo': '冰附着', 'aura.frozen': '冻结', 'aura.hydro': '水附着', 'aura.pyro': '火附着', 'aura.electro': '雷附着',
};
const RADIANCE_SHORT_LABELS: Record<string, string> = { 'stellar-conduct': '星超导', 'stellar-swirl': '星扩散' };
const STATE_CHANGE_NOTES: Record<string, string> = {
  nightsoulBurst: '队伍触发夜魂迸发后生效',
  hpRatioChange: '生命值变动后生效',
  healingReceived: '触发治疗后生效',
  healingDone: '触发治疗后生效',
  shieldCreated: '获得护盾后生效',
};
const GLEAM_PREFIX_BY_ELEMENT: Record<string, string> = {
  pyro: '每<b>100点攻击力</b>使全队<b>月曜反应伤害</b>提升<b>0.9%</b>，上限<b>36%</b>',
  electro: '每<b>100点攻击力</b>使全队<b>月曜反应伤害</b>提升<b>0.9%</b>，上限<b>36%</b>',
  cryo: '每<b>100点攻击力</b>使全队<b>月曜反应伤害</b>提升<b>0.9%</b>，上限<b>36%</b>',
  hydro: '每<b>1000点生命值上限</b>使全队<b>月曜反应伤害</b>提升<b>0.6%</b>，上限<b>36%</b>',
  geo: '每<b>100点防御力</b>使全队<b>月曜反应伤害</b>提升<b>1%</b>，上限<b>36%</b>',
  anemo: '每<b>100点元素精通</b>使全队<b>月曜反应伤害</b>提升<b>2.25%</b>，上限<b>36%</b>',
  dendro: '每<b>100点元素精通</b>使全队<b>月曜反应伤害</b>提升<b>2.25%</b>，上限<b>36%</b>',
};

const stripBuffSeparatorDot = (raw: string) => raw.replace(/\s+·\s+/g, ' ');

export function resolveBuiltinEffectMeta(id: string): BuiltinEffectMeta | undefined {
  return Object.hasOwn(BUILTIN_EFFECT_META, id) ? BUILTIN_EFFECT_META[id] : undefined;
}

export function elementTone(element?: string): CardTone {
  return element && REAL_ELEMENT_TONES.has(element as CardTone) ? (element as CardTone) : 'neutral';
}

export function buffOriginTone(
  buff: {
    category?: CalculatorBuff['category'] | 'field';
    originTag?: string;
    icon?: CalculatorBuff['icon'];
  },
): CardTone {
  if (buff.category === 'resonance') {
    return buff.icon?.kind === 'elements' ? elementTone(buff.icon.id) : 'anemo';
  }
  if (buff.category === 'field' || (buff.category === 'scene' && (buff.originTag === '领域' || buff.originTag === '反应'))) {
    return 'cryo';
  }
  if (buff.category === 'gleam') return 'hydro';
  if (buff.category === 'scene') return 'electro';
  if (buff.category === 'weapon') return 'geo';
  if (buff.category === 'artifact') return 'dendro';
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
  if (HYDRO_DEFENSE_TARGETS.has(target)) return { tone: 'hydro', priority: 5 };
  if (GEO_CRIT_TARGETS.has(target)) return { tone: 'geo', priority: 4 };
  if (ANEMO_BASE_TARGETS.has(target) || REACTION_BASE_PATTERN.test(target)) {
    return { tone: 'anemo', priority: 1 };
  }
  if (target.startsWith('attribute.reaction.') || ELECTRO_REACTION_TARGETS.has(target)) {
    return { tone: 'electro', priority: 3 };
  }
  if (
    target === 'attribute.damageBonus'
    || target === 'target.ordinaryDamageReduction'
    || ELEMENT_BONUS_PATTERN.test(target)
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

/** Resolve canonical global buff display label while preserving official middle-dot proper nouns. */
export function resolveGlobalBuffLabel(
  refId: string,
  fallbackName: string,
  ownerName?: string,
  globalKind?: 'resonance' | 'gleam' | 'scene' | 'field',
): string {
  const builtin = resolveBuiltinEffectMeta(refId);
  if (builtin) return builtin.detailName ?? builtin.name;
  const clean = stripBuffSeparatorDot(fallbackName);
  if (globalKind === 'gleam' && ownerName) return `${clean}（${ownerName}）`;
  return clean;
}

function collectPredicateFacts(binding: CalculationBinding | undefined, entity: BuffEntity): { key: string; scope: string }[] {
  if (!binding) return [];
  if (binding.kind === 'fact') return [{ key: binding.key, scope: binding.scope }];
  if (binding.kind === 'formula') {
    const tpl = entity.calculation.bundle.formulas.find(entry => definitionKey(entry.identity) === definitionKey(binding.formula))?.template;
    if (tpl?.id === 'condition-group' && tpl.negate) return [];
    return Object.values(binding.inputs).flatMap(input => collectPredicateFacts(input, entity));
  }
  return [];
}

function collectRadianceMode(binding: CalculationBinding | undefined, entity: BuffEntity): string | undefined {
  if (!binding || binding.kind !== 'formula') return undefined;
  const tpl = entity.calculation.bundle.formulas.find(entry => definitionKey(entry.identity) === definitionKey(binding.formula))?.template;
  if (tpl?.id === 'enum-condition') {
    const input = binding.inputs[tpl.input];
    if (input?.kind === 'fact' && input.key === 'radiance') return RADIANCE_SHORT_LABELS[tpl.equals];
  }
  if (tpl?.id === 'condition-group' && !tpl.negate) {
    for (const input of Object.values(binding.inputs)) {
      const found = collectRadianceMode(input, entity);
      if (found) return found;
    }
  }
  return undefined;
}

function describeBuffAutoNote(
  effect: EffectDefinition,
  entity: BuffEntity,
  options: {
    castSkillName?: string;
    castCategories?: string[];
    hp?: { relation: 'gt' | 'gte' | 'lt' | 'lte' | 'eq'; threshold: number };
    resonance?: string;
    gleam?: string;
    scene?: string;
    hasStacks?: boolean;
  } = {},
): string {
  if (options.gleam) {
    const el = entity.kind === 'character-definition' ? entity.identity.element : effect.activation.elements?.[0];
    const prefix = el ? GLEAM_PREFIX_BY_ELEMENT[el] : '';
    const body = '非月兆队友施放<b>战技</b>或<b>元素爆发</b>后<b>20秒</b>内触发，按实时面板结算，不可叠加，后触发覆盖前者';
    return prefix ? `${prefix}；${body}` : body;
  }
  const clauses: string[] = [];
  if (effect.trigger.kind === 'event') {
    const primary = buffEventSelectors(effect.trigger.selector)[0];
    let triggerClause = '满足触发条件后生效';
    if (options.castSkillName) triggerClause = `施放<b>${options.castSkillName}</b>后触发`;
    else if (options.castCategories?.length) triggerClause = `施放<b>${options.castCategories.join('或')}</b>后触发`;
    else if (primary?.kinds.includes('reaction')) {
      triggerClause = primary.reactionIds?.length
        ? `触发${primary.reactionIds.slice(0, 3).map(damageFamilyLabel).join('、')}等反应后生效`
        : '触发元素反应后生效';
    } else if (primary?.kinds.includes('state-change')) {
      triggerClause = STATE_CHANGE_NOTES[primary.observation?.key ?? ''] ?? '触发特定战斗状态后生效';
    } else if (primary?.kinds.includes('hit')) {
      triggerClause = primary.categories?.length
        ? `${primary.categories.slice(0, 2).map(c => CATEGORY_LABELS[c] ?? c).join('或')}命中后生效`
        : '攻击命中敌人后生效';
    } else if (primary?.kinds.includes('action')) {
      triggerClause = primary.categories?.length
        ? `施放${primary.categories.map(c => CATEGORY_LABELS[c] ?? c).join('或')}后生效`
        : '施放技能后生效';
    }
    if (effect.lifetime.kind === 'interval') {
      const sec = effect.lifetime.durationMs / 1000;
      triggerClause += `，持续 ${Number.isInteger(sec) ? String(sec) : sec.toFixed(1).replace(/\.0$/, '')} 秒`;
    }
    clauses.push(triggerClause);
  }
  const { appliesTo: applies } = effect;
  const scopeParts = [
    applies.families?.length && applies.families.length <= 4 ? applies.families.map(damageFamilyLabel).join('、') : '',
    applies.elements?.length && applies.elements.length < 7 ? applies.elements.map(realElementLabel).join('、') + '元素' : '',
    applies.categories?.length && applies.categories.length < 5 ? applies.categories.map(c => CATEGORY_LABELS[c] ?? c).join('、') : '',
  ].filter(Boolean);
  if (scopeParts.length) clauses.push(`仅作用于<b>${scopeParts.join('')}</b>伤害`);
  if (options.hp) clauses.push(`生命值${RELATION_LABELS[options.hp.relation]} <b>${Number((options.hp.threshold * 100).toFixed(1).replace(/\.0$/, ''))}%</b> 时生效`);
  const radiance = collectRadianceMode(effect.predicate, entity);
  if (radiance) clauses.push(`处于<b>辉映${radiance}</b>状态时生效`);
  const facts = collectPredicateFacts(effect.predicate, entity);
  const auras = [...new Set(facts.map(f => AURA_SHORT_LABELS[f.key]).filter(Boolean))];
  if (auras.length) clauses.push(`目标处于<b>${auras.join('或')}</b>状态时生效`);
  if (facts.some(f => f.key === 'shielded')) clauses.push('处于<b>护盾庇护</b>下时生效');
  else if (facts.some(f => f.key === 'onField')) clauses.push('仅对<b>场上角色</b>生效');
  else if (effect.recipient.role === 'team') clauses.push(effect.recipient.excludeOwner ? '对<b>队友</b>生效' : '对<b>全队</b>生效');
  if (!clauses.length) {
    const condFact = facts.find(f => !['onField', 'hpRatio', 'shielded', 'radiance'].includes(f.key) && !f.key.startsWith('aura.'));
    const clean = (condFact ? entity.metadata.facts?.[condFact.key]?.label ?? buffFactNames[condFact.key] : undefined)?.replace(/（[^）]*）/g, '').trim();
    if (clean && clean.length <= 24) clauses.push(`${clean}时生效`);
  }
  if (!clauses.length) {
    clauses.push(
      options.scene ? '当前战斗场景生效效果'
        : options.resonance ? '元素共鸣常驻生效'
          : options.hasStacks ? '随当前层数提供增益'
            : entity.kind === 'weapon-definition' ? '装备武器常驻生效'
              : entity.kind === 'artifact-set-definition' ? '装备套装常驻生效' : '角色常驻生效',
    );
  }
  return clauses.slice(0, 2).join('，');
}

interface ResolvedGrantMeta {
  name: string;
  alias?: string;
  code?: string;
  source: string;
  originLabel: string;
  originTag: string;
  originKind: 'character' | 'weapon' | 'set' | 'public';
  category: NonNullable<CalculatorBuff['category']>;
  icon: CalculatorBuff['icon'];
  originTone: CardTone;
  scope: BuffRecipientScope;
}

/** Single source of truth for buff grant naming, origin metadata, icon, tone, and recipient scope. */
export function resolveGrantMeta(
  grant: ReturnType<typeof grantedBuildEffects>[number] & { build: Build },
  options: { ownerName?: string; includeGleamOwner?: boolean; globalKind?: 'resonance' | 'gleam' | 'scene' | 'field' } = {},
): ResolvedGrantMeta {
  const { build: { character }, entity, effect, passive, constellation, talent, set, resonance, gleam, field, scene } = grant;
  const actorName = options.ownerName ?? character.identity.name;
  const ref = effect.buff ?? effect.identity;
  const refId = ref.id;
  const scope = classifyEffectRecipientScope(effect, entity.calculation.bundle);
  const portrait = character.derivedFrom?.id ?? character.id;

  if (scene || options.globalKind === 'scene') {
    const name = resolveGlobalBuffLabel(refId, scene?.name ?? '场景效果', undefined, 'scene');
    const icon: CalculatorBuff['icon'] = { kind: 'buffs', id: 'crystal-link-crashdamage' };
    return {
      name,
      source: '场景效果',
      originLabel: '场景效果',
      originTag: '场景',
      originKind: 'public',
      category: 'scene',
      icon,
      originTone: buffOriginTone({ category: 'scene', originTag: '场景', icon }),
      scope,
    };
  }
  if (field || options.globalKind === 'field') {
    const isSuperconduct = effect.identity.id === 'reaction.superconduct.physical-resistance';
    const source = isSuperconduct ? '超导' : '星超导';
    const originTag = isSuperconduct ? '反应' : '领域';
    const name = resolveGlobalBuffLabel(refId, field ?? '极星辉域', undefined, 'field');
    const icon: CalculatorBuff['icon'] = { kind: 'elements', id: 'cryo' };
    return {
      name,
      source,
      originLabel: source,
      originTag,
      originKind: 'public',
      category: 'scene',
      icon,
      originTone: buffOriginTone({ category: 'field', originTag, icon }),
      scope,
    };
  }
  if (resonance || options.globalKind === 'resonance') {
    const resElement = /^resonance\.(pyro|hydro|cryo|dendro|geo|anemo|electro)\b/.exec(refId)?.[1];
    const name = resolveGlobalBuffLabel(refId, resonance ?? '元素共鸣', undefined, 'resonance');
    const icon: CalculatorBuff['icon'] = resElement
      ? { kind: 'elements', id: resElement }
      : { kind: 'buffs', id: 'crystal-link-all' };
    return {
      name,
      source: '元素共鸣',
      originLabel: '元素共鸣',
      originTag: '共鸣',
      originKind: 'public',
      category: 'resonance',
      icon,
      originTone: buffOriginTone({ category: 'resonance', originTag: '共鸣', icon }),
      scope,
    };
  }
  if (gleam || options.globalKind === 'gleam') {
    const name = resolveGlobalBuffLabel(
      refId,
      gleam ?? '月兆·满辉',
      options.includeGleamOwner ? actorName : undefined,
      'gleam',
    );
    const icon: CalculatorBuff['icon'] = { kind: 'buffs', id: 'crystal-link-all' };
    return {
      name,
      source: character.identity.name,
      originLabel: '月兆满辉',
      originTag: '满辉',
      originKind: 'public',
      category: 'gleam',
      icon,
      originTone: buffOriginTone({ category: 'gleam', originTag: '满辉', icon }),
      scope,
    };
  }

  const card = entity.metadata.calculator?.buffs?.[refId];
  if (entity.kind === 'weapon-definition') {
    const name = entity.name;
    const icon: CalculatorBuff['icon'] = { kind: 'weapons', id: entity.id };
    return {
      name,
      ...(card?.alias && card.alias !== name ? { alias: card.alias } : {}),
      ...(card?.code ? { code: card.code } : {}),
      source: actorName,
      originLabel: name,
      originTag: '武器',
      originKind: 'weapon',
      category: 'weapon',
      icon,
      originTone: buffOriginTone({ category: 'weapon', originTag: '武器', icon }),
      scope,
    };
  }
  if (entity.kind === 'artifact-set-definition') {
    const name = `${entity.name}${set ? ` ${set.pieces}件套` : ''}`;
    const icon: CalculatorBuff['icon'] = { kind: 'artifacts', id: entity.id };
    return {
      name,
      ...(card?.alias && card.alias !== name ? { alias: card.alias } : {}),
      ...(card?.code ? { code: card.code } : {}),
      source: actorName,
      originLabel: name,
      originTag: '圣遗物',
      originKind: 'set',
      category: 'artifact',
      icon,
      originTone: buffOriginTone({ category: 'artifact', originTag: '圣遗物', icon }),
      scope,
    };
  }
  const icon: CalculatorBuff['icon'] = constellation
    ? { kind: 'constellations', id: `${portrait}-c${constellation.rank}` }
    : passive
      ? { kind: 'skills', id: `${portrait}-passive${character.passives.indexOf(passive) + 1}` }
      : talent
        ? { kind: 'skills', id: `${portrait}-combat${TALENT_COMBAT_INDEX[talent.category]}` }
        : { kind: 'characters', id: portrait };
  const name = passive?.name ?? constellation?.name ?? talent?.name ?? actorName;
  const originTag = set ? '圣遗物' : constellation ? '命座' : passive ? '天赋' : talent ? TALENT_ORIGIN_TAGS[talent.category] : '角色';
  return {
    name,
    ...(card?.alias && card.alias !== name ? { alias: card.alias } : {}),
    ...(card?.code ? { code: card.code } : {}),
    source: actorName,
    originLabel: actorName,
    originTag,
    originKind: 'character',
    category: 'character',
    icon,
    originTone: buffOriginTone({ category: 'character', originTag, icon }),
    scope,
  };
}

/** Resolve unified buff card note text across calculator and timeline views without separator dots. */
export function resolveGrantDisplayNote(
  grant: ReturnType<typeof grantedBuildEffects>[number],
  character: Build['character'],
  controls: Pick<CalculatorBuff['controls'], 'hp' | 'stacks'>,
  options: {
    isGlobal?: boolean;
    formulaHint?: string;
    formulaHints?: readonly string[];
    resonance?: string;
    gleam?: string;
    scene?: string;
    cardNote?: string;
    castSkillName?: string;
    castCategories?: readonly string[];
    preferCardNote?: boolean;
  } = {},
): string | undefined {
  const { effect, entity } = grant;
  const resonance = options.resonance ?? grant.resonance;
  const gleam = options.gleam ?? grant.gleam;
  const scene = options.scene ?? grant.scene?.name;
  const isGlobal = options.isGlobal ?? Boolean(resonance || gleam || grant.field || scene);
  let castSkillName = options.castSkillName;
  let castCategories = options.castCategories ? [...options.castCategories] : undefined;
  if (!isGlobal && !castSkillName && !castCategories && effect.trigger.kind === 'event') {
    const castSelectors = buffEventSelectors(effect.trigger.selector).filter(
      branch => branch.kinds.includes('action') && !branch.observation,
    );
    const matched = castSelectors.length
      ? character.talents.filter(t =>
        castSelectors.some(branch =>
          (!branch.skillIds || branch.skillIds.includes(t.id))
          && (!branch.categories || branch.categories.includes(t.category)),
        ),
      )
      : [];
    if (matched.length === 1) castSkillName = matched[0].name;
    else if (matched.length > 1) castCategories = [...new Set(matched.map(t => CAST_CATEGORY_LABELS[t.category]))];
  }
  const autoNoteBase = describeBuffAutoNote(effect, entity, {
    castSkillName,
    castCategories,
    hp: controls.hp,
    resonance,
    gleam,
    scene,
    hasStacks: Boolean(controls.stacks),
  });
  const mergedHints: string[] = [];
  if (!gleam) {
    for (const hint of [options.formulaHint, ...(options.formulaHints ?? [])]) {
      if (hint && !autoNoteBase.includes(hint) && !mergedHints.includes(hint)) mergedHints.push(hint);
    }
  }
  const autoNote = mergedHints.length
    ? (autoNoteBase ? `${mergedHints.join('；')}；${autoNoteBase}` : mergedHints.join('；'))
    : autoNoteBase;
  const refId = (effect.buff ?? effect.identity).id;
  const preferCardNote = options.preferCardNote ?? true;
  const cardNote = preferCardNote
    ? (options.cardNote ?? (isGlobal ? undefined : entity.metadata.calculator?.buffs?.[refId]?.note))
    : undefined;
  const resolved = cardNote || autoNote;
  return resolved ? stripBuffSeparatorDot(resolved) : undefined;
}

/** Build icon summaries with live aggregated readouts for calculator and timeline damage cards. */
export function buildBuffIconSummaries(
  real: DamageResult | undefined,
  buffChoices: readonly CalculatorBuff[],
  options: { stripDot?: boolean; labelMode?: 'compact' | 'full' } = {},
): BuffIconSummary[] {
  const readouts = calculatorBuffReadouts(real, buffChoices, { labelMode: options.labelMode });
  return buffChoices
    .filter(buff => buff.checked)
    .map(buff => {
      const detailText = buff.intro || buff.autoNote || buff.description;
      const rawLabel = [buffDisplayName(buff), buff.source, detailText ? stripRichText(detailText) : '']
        .filter(Boolean)
        .join(' ');
      return {
        id: buff.id,
        icon: buff.icon,
        tone: buffOriginTone(buff),
        label: options.stripDot ? stripBuffSeparatorDot(rawLabel) : rawLabel,
        rows: readouts.get(buff.id) ?? [],
      };
    });
}
