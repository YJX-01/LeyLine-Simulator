import type { ActionKind, Project } from '@leyline/schema';

const CHINESE_STEP_NUMERALS = ['一', '二', '三', '四', '五', '六', '七', '八'] as const;
const SEQUENTIAL_SUBHIT_PATTERN = /第\s*\d+\s*击/;
const HOLD_NAME_PATTERN = /长按|蓄力/;
const TAP_NAME_PATTERN = /点按/;

export interface FallbackHitResolution {
  hitIds: string[];
  gapReason?: string;
}

/**
 * Variant-faithful fallback hit resolver when a character lacks measured `character-actions` definitions.
 * Never substitutes a mismatched variant multiplier (e.g., Bennett hold skill will never emit tap param1).
 */
export function resolveFallbackHits(
  actor: Project['candidate']['actors'][number] | undefined,
  skillId: string | undefined,
  kind: ActionKind,
  variant: string | undefined,
): FallbackHitResolution {
  const character = actor?.build?.character;
  if (!character) return { hitIds: [] };
  if (kind === 'swap' || kind === 'dash' || kind === 'jump' || kind === 'walk' || kind === 'other') {
    return { hitIds: [] };
  }

  const charName = actor?.name ?? character.identity.name;
  const talent = (skillId ? character.talents.find(t => t.id === skillId) : undefined)
    ?? character.talents.find(t =>
      (kind === 'skill' && t.category === 'skill')
      || (kind === 'burst' && t.category === 'burst')
      || ((kind === 'normal' || kind === 'charged' || kind === 'plunge' || kind === 'aim') && t.category === 'normal'),
    );
  if (!talent || talent.noIndependentDamage || !talent.hits.length) return { hitIds: [] };

  const directHits = talent.hits.filter(hit => !hit.coordinated);
  if (!directHits.length) return { hitIds: [] };

  if (kind === 'normal') {
    const normalHits = directHits.filter(hit => (hit.category ?? talent.category) === 'normal');
    if (!normalHits.length) return { hitIds: [] };
    const match = variant?.match(/^[an](\d+)$/i);
    const step = match ? Number(match[1]) : 1;
    const numeral = CHINESE_STEP_NUMERALS[step - 1];
    if (!numeral) {
      return { hitIds: [], gapReason: `${charName} 普攻第 ${step} 段超出常规连段定义且缺少动作声明，保留动作供手动补录` };
    }
    const stepHits = normalHits.filter(hit => hit.name.includes(`${numeral}段`));
    if (stepHits.length === 1) return { hitIds: [stepHits[0].id] };
    if (stepHits.length > 1) {
      if (stepHits.every(hit => SEQUENTIAL_SUBHIT_PATTERN.test(hit.name))) {
        return { hitIds: stepHits.map(hit => hit.id) };
      }
      return {
        hitIds: [],
        gapReason: `${charName} 普攻第 ${step} 段存在多个互斥命中形态且缺少动作定义，无法确定具体命中，保留动作供手动补录`,
      };
    }
    return {
      hitIds: [],
      gapReason: `${charName} 普攻第 ${step} 段在目录中无对应段落命中且缺少动作定义，保留动作供手动补录`,
    };
  }

  if (kind === 'charged' || kind === 'aim') {
    const chargedHits = directHits.filter(hit => hit.category === 'charged');
    if (!chargedHits.length) {
      return { hitIds: [], gapReason: `${charName} 缺少重击/瞄准命中定义，保留动作供手动补录` };
    }
    if (kind === 'aim') {
      const exactAim = chargedHits.filter(hit => hit.name.includes('瞄准') && !hit.name.includes('满蓄力'));
      if (exactAim.length === 1) return { hitIds: [exactAim[0].id] };
    }
    if (chargedHits.length === 1) return { hitIds: [chargedHits[0].id] };
    if (chargedHits.every(hit => SEQUENTIAL_SUBHIT_PATTERN.test(hit.name) && !hit.name.includes('瞄准') && !hit.name.includes('蓄力'))) {
      return { hitIds: chargedHits.map(hit => hit.id) };
    }
    return {
      hitIds: [],
      gapReason: `${charName} 重击/瞄准存在多种蓄力或形态命中且缺少动作定义，无法自动确定命中倍率，保留动作供手动补录`,
    };
  }

  if (kind === 'plunge') {
    const plungeHits = directHits.filter(hit => hit.category === 'plunge');
    if (!plungeHits.length) return { hitIds: [] };
    if (plungeHits.length === 1) return { hitIds: [plungeHits[0].id] };
    if (variant === 'high-plunge') {
      const high = plungeHits.filter(hit => hit.name.includes('高空'));
      if (high.length === 1) return { hitIds: [high[0].id] };
    }
    if (variant === 'low-plunge') {
      const low = plungeHits.filter(hit => hit.name.includes('低空'));
      if (low.length === 1) return { hitIds: [low[0].id] };
    }
    return {
      hitIds: [],
      gapReason: `${charName} 下落攻击包含下坠期间/低空/高空多档命中且缺少动作定义，无法确定具体档位，保留动作供手动补录`,
    };
  }

  if (kind === 'skill') {
    const lowerVariant = variant?.toLowerCase();
    const isHold = lowerVariant === 'hold' || lowerVariant === 'special-skill' || lowerVariant === 'hold-1' || lowerVariant === 'hold-2';
    if (isHold) {
      const holdHits = directHits.filter(hit => HOLD_NAME_PATTERN.test(hit.name));
      if (lowerVariant === 'hold-1') {
        const tier1 = directHits.filter(hit => hit.name.includes('一段蓄力'));
        if (tier1.length > 0 && (tier1.length === 1 || tier1.every(hit => SEQUENTIAL_SUBHIT_PATTERN.test(hit.name)))) {
          return { hitIds: tier1.map(hit => hit.id) };
        }
      }
      if (lowerVariant === 'hold-2') {
        const tier2 = directHits.filter(hit => hit.name.includes('二段蓄力'));
        if (tier2.length > 0 && (tier2.length === 1 || tier2.every(hit => SEQUENTIAL_SUBHIT_PATTERN.test(hit.name)))) {
          return { hitIds: tier2.map(hit => hit.id) };
        }
      }
      if (holdHits.length === 1 && !directHits.some(hit => hit.name.includes('一段蓄力') || hit.name.includes('二段蓄力') || hit.name.includes('爆炸'))) {
        return { hitIds: [holdHits[0].id] };
      }
      return {
        hitIds: [],
        gapReason: `${charName} 长按/特殊战技缺少动作定义，无法确定长按蓄力档位或命中段数，已保留动作供手动补录`,
      };
    }

    if (directHits.length === 1) return { hitIds: [directHits[0].id] };
    const tapHits = directHits.filter(hit => TAP_NAME_PATTERN.test(hit.name));
    if (tapHits.length === 1) return { hitIds: [tapHits[0].id] };
    if (tapHits.length > 1 && tapHits.every(hit => SEQUENTIAL_SUBHIT_PATTERN.test(hit.name))) {
      return { hitIds: tapHits.map(hit => hit.id) };
    }
    return {
      hitIds: [],
      gapReason: `${charName} 战技包含多个候选命中且缺少动作定义，无法自动确定点按命中段，已保留动作供手动补录`,
    };
  }

  if (variant?.toLowerCase() === 'special-burst') {
    return {
      hitIds: [],
      gapReason: `${charName} 特殊爆发缺少动作定义，无法自动确定命中倍率，已保留动作供手动补录`,
    };
  }
  if (directHits.length === 1) return { hitIds: [directHits[0].id] };
  const primaryBurst = directHits.filter(hit => hit.name === '技能伤害' || hit.name === '爆发伤害');
  if (primaryBurst.length === 1) return { hitIds: [primaryBurst[0].id] };
  return {
    hitIds: [],
    gapReason: `${charName} 元素爆发包含多段候选命中且缺少动作定义，无法自动确定具体命中段，已保留动作供手动补录`,
  };
}
