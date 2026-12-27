import {
  enumerateCharacterHits,
  type HitLockReason,
  type TeamPremiseActor,
  type TeamPremiseRequirement,
} from '@leyline/engine';
import {
  createTalentRankReader,
  definitionKey,
  talentParameterAt,
  type Build,
  type CalculationBinding,
  type CalculatorDamageGroup,
  type CharacterDefinition,
  type CharacterMetadata,
  type HitRef,
} from '@leyline/schema';
import { stripRichText } from '../../../shared/lib/rich-text';
import { damageFamilyLabel, realElementLabel, realStatLabel } from '../../../shared/lib/workbench-labels';

const TEAM_ELEMENT_ORDER = ['pyro', 'hydro', 'electro', 'cryo', 'anemo', 'geo', 'dendro'] as const;

function formatTeamCountRequirement(
  requirement: Extract<TeamPremiseRequirement, { kind: 'team-count' }>,
  actors: readonly TeamPremiseActor[],
  ownerId?: string,
): string {
  const { binding, relation, threshold } = requirement;
  const needed = relation === 'gt'
    ? Math.floor(threshold) + 1
    : relation === 'gte'
      ? Math.ceil(threshold)
      : undefined;
  const owner = ownerId ? actors.find(actor => actor.id === ownerId) : undefined;
  const ownerElement = owner?.build?.character.identity.element ?? owner?.element;
  const elementOrderIndex = (el: string) =>
    TEAM_ELEMENT_ORDER.indexOf(el as typeof TEAM_ELEMENT_ORDER[number]);
  const targetElements = binding.elements === 'owner'
    ? (ownerElement && ownerElement !== 'physical' ? [ownerElement] : [])
    : [...binding.elements].sort((a, b) => elementOrderIndex(a) - elementOrderIndex(b));
  if (binding.match === 'include' && targetElements.length && (relation === 'gt' || relation === 'gte')) {
    const labels = targetElements.map(realElementLabel).join('/');
    const roleLabel = binding.excludeOwner ? '队友' : '角色';
    const countPrefix = needed && needed > 1 ? `${needed}名` : '';
    return `需要队内含${countPrefix}${labels}元素${roleLabel}`;
  }
  return '需要满足特定配队条件';
}

function formatTeamPremiseRequirement(
  requirement: TeamPremiseRequirement,
  actors: readonly TeamPremiseActor[],
  ownerId?: string,
): string {
  switch (requirement.kind) {
    case 'fullMoonsign':
      return '需要月兆·满辉（队内至少2名月兆角色）';
    case 'firstMoonsign':
      return '需要月兆·初辉（队内至少1名月兆角色）';
    case 'hexereiSecretRite':
      return '需要魔导·秘仪（队内至少2名魔导角色）';
    case 'team-count':
      return formatTeamCountRequirement(requirement, actors, ownerId);
  }
}

function formatTeamPremiseRequirements(
  requirements: readonly TeamPremiseRequirement[],
  actors: readonly TeamPremiseActor[],
  ownerId?: string,
): string | undefined {
  if (!requirements.length) return undefined;
  const formatted = requirements.map(requirement => formatTeamPremiseRequirement(requirement, actors, ownerId));
  return [...new Set(formatted)].join('；');
}

function formatLockReason(lockReason: HitLockReason | undefined): string | undefined {
  if (!lockReason) return undefined;
  if (lockReason.kind === 'constellation') return `需要命座 ${lockReason.rank}`;
  if (lockReason.kind === 'ascension') return `需要突破 ${lockReason.rank}`;
  return '已由高阶效果替代';
}

export interface CalculatorHitChoice {
  skillId: string;
  ref: HitRef;
  available: boolean;
  requirement?: string;
  teamRequirement?: string;
  group: CalculatorDamageGroup;
  source: string;
  code: string;
  alias?: string;
  note?: string;
  scaling?: string;
  common: boolean;
  name: string;
  element: string;
  icon: { kind: 'skills' | 'weapons' | 'artifacts'; id: string; title: string };
}

const choiceDefinitionOrder = new WeakMap<CalculatorHitChoice, number>();

export function hitChoiceOrder(choice: CalculatorHitChoice): number {
  return choiceDefinitionOrder.get(choice) ?? 0;
}

type Entity = CharacterDefinition | NonNullable<Build['weapon']> | Build['sets'][number];
type Base = CharacterDefinition['talents'][number]['hits'][number]['base'];

const percent = new Intl.NumberFormat('zh-CN', { useGrouping: false, style: 'percent', maximumFractionDigits: 4 });
const countNames: Record<string, string> = {
  resolve: '愿力', namisen: '浪闪层数', lightfallEnergy: '能量层数', counterCharge: '反击档位', frostglow: '寒辉层数',
};

/** Describe the base of one hit. Counts and conditional ratios stay visible as such. */
function hitScalingReader(
  entity: Entity, character: CharacterDefinition, build: Build | undefined, rank: ReturnType<typeof createTalentRankReader>,
) {
  const templates = new Map(entity.calculation.bundle.formulas.map(row => [definitionKey(row.identity), row.template]));
  const talents = new Map(character.talents.map(talent => [talent.id, talent]));
  function coefficient(binding?: CalculationBinding): number | undefined {
    if (binding?.kind === 'constant' && binding.value.kind === 'quantity') return binding.value.value;
    if (binding?.kind === 'refinement-parameter' && build) return binding.values[build.refinement - 1];
    if (binding?.kind === 'talent-parameter') {
      const talent = talents.get(binding.skillId);
      if (talent) return talentParameterAt(talent, binding.parameterId, build ? rank(build, talent.category) : { level: 1 });
    }
    if (binding?.kind === 'formula' && templates.get(definitionKey(binding.formula))?.id === 'stat-product') {
      const basis = coefficient(binding.inputs.basis), rate = coefficient(binding.inputs.rate);
      if (basis !== undefined && rate !== undefined) return basis * rate;
    }
  }
  const factLabel = (binding?: CalculationBinding) => binding?.kind === 'fact' ? entity.metadata.facts?.[binding.key]?.label ?? countNames[binding.key] ?? '本击计数' : undefined;
  const ratioText = (binding?: CalculationBinding) => {
    const value = coefficient(binding);
    return value !== undefined ? percent.format(value) : undefined;
  };
  function describe(base: Base): string | undefined {
    const template = templates.get(definitionKey(base.formula)), inputs = base.bindings;
    const nested = (b: CalculationBinding | undefined) => b?.kind === 'formula' ? describe({ ...base, formula: b.formula, bindings: b.inputs }) : undefined;
    if (template?.id === 'scaled-damage') {
      const terms = template.terms.map(term => {
        const ratio = ratioText(inputs[term.ratio]);
        if (!ratio) return undefined;
        const count = term.count && (factLabel(inputs[term.count]) ?? coefficient(inputs[term.count]));
        if (term.count && count === undefined) return undefined;
        return realStatLabel(term.stat) + ' × ' + ratio + (term.count ? ' × ' + count : '');
      });
      if (terms.every(Boolean)) return terms.join(' + ');
    }
    if (template?.id === 'damage-sum') {
      const terms = Array.from({ length: template.terms }, (_, i) => nested(inputs['term' + i]));
      if (terms.every(Boolean)) return terms.join(' + ');
    }
    if (template?.id === 'stat-product') {
      const basis = nested(inputs.basis);
      if (basis) return basis + ' × ' + (coefficient(inputs.rate) ?? '条件系数');
    }
    if (template?.id === 'linear-bonus' && template.outputUnit === 'damage' && template.offset === 0
      && template.threshold === 0 && !template.capInput && !template.capIncreases && !template.maxInput && !template.confirmedStep) {
      const basis = factLabel(inputs[template.input]);
      if (basis) return basis + ' × ' + percent.format(template.rate) + (template.cap !== undefined ? '（上限 ' + template.cap + '）' : '');
    }
  }
  return describe;
}

export const damageGroupNames = {
  normal: '普通攻击', charged: '重击', plunge: '下落攻击', skill: '元素战技', burst: '元素爆发',
  other: '独立伤害', weapon: '武器', set: '圣遗物', reaction: '剧变反应', scene: '场景冲击', common: '常用',
};
const codePrefix = { normal: 'a', charged: 'z', plunge: 'x', skill: 'e', burst: 'q', other: '追加' };
const ordinals = '一二三四五六七八九';

export function calculatorHitChoices(
  character: CharacterDefinition,
  build?: Build,
  rank = createTalentRankReader([{ build }]),
  display: CharacterMetadata['calculator'] = character.metadata.calculator,
  actors?: readonly TeamPremiseActor[],
  ownerId?: string,
): CalculatorHitChoice[] {
  const choices: CalculatorHitChoice[] = [];
  const pinned = display?.pinnedHits ?? [];
  const scaling = hitScalingReader(character, character, build, rank);
  const resolvedOwnerId = ownerId ?? 'owner';
  const teamActors = actors ?? (build ? [{ id: resolvedOwnerId, element: build.character.identity.element, build }] : undefined);
  const talentCounts = new Map<string, Map<string, number>>();
  const equipmentCounts = { weapon: 0, set: 0 };
  let plungeStage = 0;
  const nextPlungeCode = () => 'x' + (++plungeStage);

  for (const entry of enumerateCharacterHits(character, build, teamActors, resolvedOwnerId)) {
    if (entry.origin === 'talent' && entry.talent) {
      const talent = entry.talent;
      const hit = entry.hit as CharacterDefinition['talents'][number]['hits'][number];
      const iconId = (character.derivedFrom?.id ?? character.id) + '-combat' + ({ normal: 1, skill: 2, burst: 3 }[talent.category]);
      const source = damageGroupNames[talent.category];
      let counts = talentCounts.get(talent.id);
      if (!counts) {
        counts = new Map<string, number>();
        talentCounts.set(talent.id, counts);
      }
      const category = talent.category === 'normal' || hit.category === 'other' ? hit.category : talent.category;
      const stage = (counts.get(category) ?? 0) + 1;
      counts.set(category, stage);
      const ordinal = category === 'normal' && hit.name.match(/([一二三四五六七八九])段/)?.[1];
      const prefix = codePrefix[category];
      const family = entry.families.length === 1 ? entry.families[0] : undefined;
      const card = display?.hits?.[hit.id];
      const code = card?.code ?? (hit.category === 'plunge' ? nextPlungeCode()
        : hit.selection?.kind ? prefix : prefix + (ordinal ? ordinals.indexOf(ordinal) + 1 : stage));
      const alias = card?.alias ?? (hit.name === '技能伤害' ? talent.name : undefined);
      const requirement = formatLockReason(entry.lockReason);
      const count = hit.selection?.repetitions;
      const teamRequirement = teamActors?.length
        ? formatTeamPremiseRequirements(entry.unmetTeamPremises, teamActors, resolvedOwnerId)
        : undefined;
      const notes = [
        card?.note,
        talent.hits.some(other => other.name === hit.name && other.element !== hit.element) ? realElementLabel(hit.element) + '形态' : undefined,
        family && family !== 'ordinary' && !hit.name.includes(damageFamilyLabel(family)) ? damageFamilyLabel(family) : undefined,
        count ? '单击，共' + count + '击' : undefined,
        requirement ?? (!entry.families.length || !entry.independent ? '尚未支持' : teamRequirement),
      ];
      const choice: CalculatorHitChoice = {
        skillId: entry.skillId, group: entry.group, source, code, alias,
        element: entry.element, icon: { kind: 'skills', id: iconId, title: talent.name }, ref: entry.ref, available: entry.available,
        ...(requirement ? { requirement } : {}), ...(teamRequirement ? { teamRequirement } : {}), name: entry.name, note: notes.filter(Boolean).join('，'),
        scaling: scaling(hit.base), common: pinned.includes(hit.id) && !requirement,
      };
      choiceDefinitionOrder.set(choice, choices.length);
      choices.push(choice);
      continue;
    }

    if (entry.entity.kind === 'character-definition') continue;
    const weapon = entry.origin === 'weapon';
    const origin = weapon ? 'weapon' : 'set';
    const card = entry.entity.metadata.calculator?.hits?.[entry.hit.id];
    const stage = ++equipmentCounts[origin];
    const choice: CalculatorHitChoice = {
      ref: entry.ref, skillId: entry.skillId, code: card?.code ?? (entry.hit.category === 'plunge' ? nextPlungeCode() : damageGroupNames[origin] + stage),
      name: entry.name, alias: card?.alias, source: entry.entity.name, group: entry.group,
      note: card?.note, scaling: hitScalingReader(entry.entity, character, build, rank)(entry.hit.base), common: false,
      available: entry.available, element: entry.element, icon: { kind: weapon ? 'weapons' : 'artifacts', id: entry.entity.id, title: entry.entity.name },
    };
    choiceDefinitionOrder.set(choice, choices.length);
    choices.push(choice);
  }
  const byId = new Map(choices.filter(choice => choice.common).map(choice => [choice.ref.hitId, choice]));
  return [...pinned.flatMap(id => byId.get(id) ?? []), ...choices.filter(choice => !choice.common)];
}

export function hitSearchText(choice: CalculatorHitChoice) {
  const plainNote = choice.note ? stripRichText(choice.note) : '';
  return [choice.code, choice.alias, choice.name, choice.note, plainNote, damageGroupNames[choice.group], choice.source, choice.icon.title, realElementLabel(choice.element)].join(' ').toLowerCase();
}
