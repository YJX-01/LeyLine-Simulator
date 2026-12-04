import { buffEventSelectors, definitionKey, type CalculationBinding, type EffectDefinition } from '@leyline/schema';
import { damageFamilyLabel, realElementLabel } from '../../shared/workbench-labels';
import { buffFactNames } from './labels';
import type { BuffEntity } from './types';

const categoryLabels: Record<string, string> = {
  normal: '普通攻击',
  charged: '重击',
  plunge: '下落攻击',
  skill: '元素战技',
  burst: '元素爆发',
  other: '追加伤害',
};

const relationLabels: Record<'gt' | 'gte' | 'lt' | 'lte' | 'eq', string> = {
  gt: '高于',
  gte: '不低于',
  lt: '低于',
  lte: '不高于',
  eq: '等于',
};

const auraShortLabels: Record<string, string> = {
  'aura.cryo': '冰附着',
  'aura.frozen': '冻结',
  'aura.hydro': '水附着',
  'aura.pyro': '火附着',
  'aura.electro': '雷附着',
};

const radianceShortLabels: Record<string, string> = {
  'stellar-conduct': '星超导',
  'stellar-swirl': '星扩散',
};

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
    if (input?.kind === 'fact' && input.key === 'radiance') return radianceShortLabels[tpl.equals];
  }
  if (tpl?.id === 'condition-group' && !tpl.negate) {
    for (const input of Object.values(binding.inputs)) {
      const found = collectRadianceMode(input, entity);
      if (found) return found;
    }
  }
  return undefined;
}

function formatDuration(durationMs: number): string {
  const sec = durationMs / 1000;
  return Number.isInteger(sec) ? String(sec) : sec.toFixed(1).replace(/\.0$/, '');
}

/** Generate a concise, player-facing Chinese explanation for a buff card when metadata note is absent. */
export function describeBuffAutoNote(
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
    const gleamElement = entity.kind === 'character-definition' ? entity.identity.element : effect.activation.elements?.[0];
    let gleamPrefix = '';
    if (gleamElement === 'pyro' || gleamElement === 'electro' || gleamElement === 'cryo') {
      gleamPrefix = '每 100 点攻击力提升全队<b>0.9%月曜反应伤害</b>，上限36%';
    } else if (gleamElement === 'hydro') {
      gleamPrefix = '每 1000 点生命值上限提升全队<b>0.6%月曜反应伤害</b>，上限36%';
    } else if (gleamElement === 'geo') {
      gleamPrefix = '每 100 点防御力提升全队<b>1%月曜反应伤害</b>，上限36%';
    } else if (gleamElement === 'anemo' || gleamElement === 'dendro') {
      gleamPrefix = '每 100 点元素精通提升全队<b>2.25%月曜反应伤害</b>，上限36%';
    }
    const gleamBody = '非月兆队友施放<b>战技</b>或<b>元素爆发</b>后触发，按实时面板结算，持续20秒，不可叠加，后触发覆盖前者';
    return gleamPrefix ? `${gleamPrefix}；${gleamBody}` : gleamBody;
  }
  const clauses: string[] = [];

  if (effect.trigger.kind === 'event') {
    const selectors = buffEventSelectors(effect.trigger.selector);
    const primary = selectors[0];
    let triggerClause = '';
    if (options.castSkillName) {
      triggerClause = `施放<b>${options.castSkillName}</b>后触发`;
    } else if (options.castCategories?.length) {
      triggerClause = `施放<b>${options.castCategories.join('或')}</b>后触发`;
    } else if (primary?.kinds.includes('reaction')) {
      const families = primary.reactionIds?.slice(0, 3).map(damageFamilyLabel).join('、');
      triggerClause = families ? `触发${families}等反应后生效` : '触发元素反应后生效';
    } else if (primary?.kinds.includes('state-change')) {
      const obsKey = primary.observation?.key;
      triggerClause = obsKey === 'nightsoulBurst' ? '队伍触发夜魂迸发后生效'
        : obsKey === 'hpRatioChange' ? '生命值变动后生效'
        : obsKey === 'healingReceived' || obsKey === 'healingDone' ? '触发治疗后生效'
        : obsKey === 'shieldCreated' ? '获得护盾后生效'
        : '触发特定战斗状态后生效';
    } else if (primary?.kinds.includes('hit')) {
      const cats = primary.categories?.slice(0, 2).map(c => categoryLabels[c] ?? c).join('或');
      triggerClause = cats ? `${cats}命中后生效` : '攻击命中敌人后生效';
    } else if (primary?.kinds.includes('action')) {
      const cats = primary.categories?.map(c => categoryLabels[c] ?? c).join('或');
      triggerClause = cats ? `施放${cats}后生效` : '施放技能后生效';
    } else {
      triggerClause = '满足触发条件后生效';
    }
    if (effect.lifetime.kind === 'interval') {
      triggerClause += `，持续 ${formatDuration(effect.lifetime.durationMs)} 秒`;
    }
    clauses.push(triggerClause);
  }

  const applies = effect.appliesTo;
  const scopeParts: string[] = [];
  if (applies.families?.length && applies.families.length <= 4) {
    scopeParts.push(applies.families.map(damageFamilyLabel).join('、'));
  }
  if (applies.elements?.length && applies.elements.length < 7) {
    scopeParts.push(applies.elements.map(realElementLabel).join('、') + '元素');
  }
  if (applies.categories?.length && applies.categories.length < 5) {
    scopeParts.push(applies.categories.map(c => categoryLabels[c] ?? c).join('、'));
  }
  if (scopeParts.length) {
    clauses.push(`仅作用于<b>${scopeParts.join('')}</b>伤害`);
  }

  if (options.hp) {
    const pct = Number((options.hp.threshold * 100).toFixed(1).replace(/\.0$/, ''));
    clauses.push(`生命值${relationLabels[options.hp.relation]} <b>${pct}%</b> 时生效`);
  }

  const radiance = collectRadianceMode(effect.predicate, entity);
  if (radiance) {
    clauses.push(`处于<b>辉映${radiance}</b>状态时生效`);
  }

  const facts = collectPredicateFacts(effect.predicate, entity);
  const auras = [...new Set(facts.map(f => auraShortLabels[f.key]).filter(Boolean))];
  if (auras.length) {
    clauses.push(`目标处于<b>${auras.join('或')}</b>状态时生效`);
  }

  if (facts.some(f => f.key === 'shielded')) {
    clauses.push('处于<b>护盾庇护</b>下时生效');
  } else if (facts.some(f => f.key === 'onField')) {
    clauses.push('仅对<b>场上角色</b>生效');
  } else if (effect.recipient.role === 'team') {
    clauses.push(effect.recipient.excludeOwner ? '对<b>队友</b>生效' : '对<b>全队</b>生效');
  }

  if (!clauses.length) {
    const condFact = facts.find(f => !['onField', 'hpRatio', 'shielded', 'radiance'].includes(f.key) && !f.key.startsWith('aura.'));
    if (condFact) {
      const rawLabel = entity.metadata.facts?.[condFact.key]?.label ?? buffFactNames[condFact.key];
      if (rawLabel) {
        const clean = rawLabel.replace(/（[^）]*）/g, '').trim();
        if (clean.length <= 24) clauses.push(`${clean}时生效`);
      }
    }
  }

  if (!clauses.length) {
    if (options.scene) clauses.push('当前战斗场景生效效果');
    else if (options.resonance) clauses.push('元素共鸣常驻生效');
    else if (options.gleam) clauses.push('满辉队伍状态激活时生效');
    else if (options.hasStacks) clauses.push('随当前层数提供增益');
    else if (entity.kind === 'weapon-definition') clauses.push('装备武器常驻生效');
    else if (entity.kind === 'artifact-set-definition') clauses.push('装备套装常驻生效');
    else clauses.push('角色常驻生效');
  }

  return clauses.slice(0, 2).join('，');
}
