import {
  calculatorEffectControls,
  computeCharacterBaseStats,
  computeWeaponBaseStats,
  isActionVariantEffective,
  mergeActionVariantSpec,
} from '@leyline/engine';
import {
  createTalentRankReader,
  definitionKey,
  isBuffModifierVisibleInView,
  resolveAttributeDomain,
  talentParameterAt,
  weaponRefinementLimit,
  type ActionApplicationDeclaration,
  type ActionBuffSpawn,
  type ActionChannelDeclaration,
  type ActionHitDeclaration,
  type ActionParticleDeclaration,
  type ActionSummonCadence,
  type ArtifactSetDefinition,
  type Build,
  type CalculationBundle,
  type CharacterActionsDefinition,
  type CharacterDefinition,
  type EffectDefinition,
  type StatKey,
  type Talent,
  type WeaponDefinition,
} from '@leyline/schema';
import {
  buffOriginTone,
  buffScopeInfo,
  buffValueTone,
  calculatorHitChoices,
  resolveGrantDisplayNote,
  resolveGrantMeta,
  summarizeBuffGrantsForTimeline,
  type CalculatorHitChoice,
  type CardTone,
  type GrantWithBuild,
} from '../../entities/combat';
import {
  buildGenericInspectorLabel,
  inferActionLayer,
  inferKindFromAction,
  type CharacterActionDef,
} from '../../entities/project/timeline';
import { talentDisplayRows } from '../../shared/lib/character-info';
import {
  artifactSlotLabels,
  attackCategoryLabels,
  compactAttackCategoryLabels,
  ratioStat,
  realElementLabel,
  realStatLabel,
  stripSeparatorDot,
  weaponTypeLabel,
} from '../../shared/lib/workbench-labels';

type TalentCategory = 'normal' | 'skill' | 'burst';
type AuthoredBuff = NonNullable<CharacterDefinition['metadata']['buffs']>[number];
type BuffOwnerEntity = CharacterDefinition | WeaponDefinition | ArtifactSetDefinition;
type CancelKind = 'normal' | 'charged' | 'plunge' | 'skill' | 'burst' | 'dash' | 'jump' | 'walk' | 'swap' | 'aim';
type CompendiumElement = 'anemo' | 'geo' | 'electro' | 'dendro' | 'hydro' | 'pyro' | 'cryo' | 'physical';
type StateDef = CalculationBundle['stateMachines'][number]['states'][number];

export interface CompendiumBuffItem {
  id: string;
  name: string;
  alias?: string;
  code?: string;
  originTag: string;
  originTone: CardTone;
  source: string;
  scopeTag?: string;
  scopeTone?: CardTone;
  metaTag?: string;
  extraTags: string[];
  note?: string;
  value: string;
  valueTone: CardTone;
  icon: { kind: 'characters' | 'weapons' | 'artifacts' | 'skills' | 'constellations' | 'elements' | 'buffs'; id: string };
}

export interface CompendiumHitItem {
  hitId: string;
  label: string;
  alias?: string;
  code: string;
  element: string;
  elementLabel: string;
  scaling?: string;
  note?: string;
}

export type CompendiumActionRow = ReturnType<typeof buildActionRow>;

const DEFAULT_FPS = 60;
const CANCEL_ORDER: readonly { kind: CancelKind; label: string }[] = [
  { kind: 'normal', label: '普攻' },
  { kind: 'charged', label: '重击' },
  { kind: 'plunge', label: '下落' },
  { kind: 'skill', label: '战技' },
  { kind: 'burst', label: '爆发' },
  { kind: 'dash', label: '冲刺' },
  { kind: 'jump', label: '跳跃' },
  { kind: 'walk', label: '移动' },
  { kind: 'swap', label: '切人' },
  { kind: 'aim', label: '瞄准' },
];
const PARTICLE_SOURCE_LABELS: Readonly<Record<ActionParticleDeclaration['sourceKind'], string>> = {
  cast: '施放', hit: '命中', tick: '周期', reaction: '反应', passive: '被动',
};
const REPLAY_POLICY_LABELS: Readonly<Record<ActionSummonCadence['replayPolicy'], string>> = {
  replace: '替换', extend: '延长', 'evict-oldest': '淘汰最早', coexist: '共存',
};
const STATE_OPERATION_LABELS: Readonly<Record<string, string>> = {
  set: '设为', add: '叠加', clear: '清除', reset: '重置', toggle: '切换',
  increment: '增加', decrement: '减少', consume: '消耗', replace: '替换',
};
const TEMPLATE_TOKEN_RE = /\{param(\d+):(F1P|F2P|F1|F2|I|P)\}/g;
const RAW_ASCII_ACTION_LABEL_RE = /^[a-z0-9._-]+$/i;
const SHORT_ACTION_BUTTON_RE = /^[AEQZ]\d*$/;
const COMPENDIUM_ELEMENTS = new Set<string>(['anemo', 'geo', 'electro', 'dendro', 'hydro', 'pyro', 'cryo', 'physical']);

const ZERO_CURVE = Array<number>(91).fill(1);
const ZERO_PROMOTION = Array.from({ length: 7 }, () => ({ maxLevel: 90, hp: 0, attack: 0, defense: 0, specialized: 0 }));
const EMPTY_IDENTITY = { name: '', title: '', description: '', element: 'physical' as const, weaponType: 'WEAPON_SWORD_ONE_HAND' as const, rarity: 5 };
const EMPTY_ATTRIBUTES = { base: { hp: 1, attack: 0, defense: 0, critRate: 0.05, critDamage: 0.5 }, specialized: 'attackPercent' as const };
const EQUIPMENT_PLACEHOLDER: CharacterDefinition = {
  kind: 'character-definition',
  id: 'compendium-placeholder',
  namespace: 'builtin',
  dataVersion: 'compendium',
  origin: 'builtin',
  identity: EMPTY_IDENTITY,
  attributes: { ...EMPTY_ATTRIBUTES, outputs: {} as CharacterDefinition['attributes']['outputs'] },
  progression: { curves: { hp: ZERO_CURVE, attack: ZERO_CURVE, defense: ZERO_CURVE }, promotion: ZERO_PROMOTION },
  metadata: {
    kind: 'character-definition',
    id: 'compendium-placeholder',
    namespace: 'builtin',
    identity: EMPTY_IDENTITY,
    attributes: EMPTY_ATTRIBUTES,
    progression: { curveIds: { hp: 'zero', attack: 'zero', defense: 'zero' }, promotion: ZERO_PROMOTION },
    talents: [],
    passives: [],
    constellations: [],
  },
  talents: [],
  passives: [],
  constellations: [],
  sources: [],
  calculation: {
    bundle: { damageFamilies: [], sources: [], formulas: [], tables: [], attributes: [], effects: [], aggregates: [], stateMachines: [] },
    ruleIds: [],
  },
};

function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

function formatCompactNumber(value: number, maxDigits = 2): string {
  const fixed = normalizeZero(value).toFixed(maxDigits);
  return fixed.includes('.') ? fixed.replace(/\.?0+$/, '') : fixed;
}

/** Format milliseconds as compact Chinese seconds (up to 2 decimal places, normalizing `-0`). */
export function formatCompendiumSeconds(ms: number): string {
  return `${formatCompactNumber(ms / 1000)} 秒`;
}

/** Narrow an element string to the UI element token union, or `undefined` if unrecognized. */
export function asCompendiumElement(value: string): CompendiumElement | undefined {
  return COMPENDIUM_ELEMENTS.has(value) ? (value as CompendiumElement) : undefined;
}

function formatStatValue(stat: StatKey, value: number): string {
  if (!Number.isFinite(value)) return '—';
  if (ratioStat(stat)) return `${normalizeZero(value * 100).toFixed(1)}%`;
  return String(Math.round(normalizeZero(value)));
}

function effectTargetId(effect: EffectDefinition): string {
  return effect.target.kind === 'attribute' ? effect.target.attribute.id : effect.target.port;
}

function frameMs(frames: number, fps: number): number {
  return Math.round((frames * 1000) / fps);
}

function createStaticRankReader(talentLevels: Record<TalentCategory, number>) {
  return (
    _build: Parameters<ReturnType<typeof createTalentRankReader>>[0],
    category: TalentCategory,
  ) => ({
    level: talentLevels[category],
    sourceRefs: [] as string[],
  });
}

interface RefBuildOptions {
  character?: CharacterDefinition;
  level?: number;
  ascension?: number;
  constellation?: number;
  talents?: Record<TalentCategory, number>;
  weapon?: WeaponDefinition | null;
  weaponLevel?: number;
  weaponAscension?: number;
  refinement?: number;
  sets?: ArtifactSetDefinition[];
  theoreticalSetSlots?: Build['theoreticalSetSlots'];
}

function createRefBuild(options: RefBuildOptions): Build {
  const character = options.character ?? EQUIPMENT_PLACEHOLDER;
  return {
    kind: 'calculation-build',
    character,
    level: options.level ?? 1,
    ascension: options.ascension ?? 0,
    constellation: options.constellation ?? 0,
    talents: options.talents ? { ...options.talents } : { normal: 1, skill: 1, burst: 1 },
    weapon: options.weapon ?? null,
    weaponLevel: options.weaponLevel ?? 1,
    weaponAscension: options.weaponAscension ?? 0,
    refinement: options.refinement ?? 1,
    artifacts: [],
    sets: options.sets ?? [],
    ...(options.theoreticalSetSlots ? { theoreticalSetSlots: options.theoreticalSetSlots } : {}),
    dataVersion: character.dataVersion,
    artifactMain: {} as Build['artifactMain'],
    sources: [],
    artifactMainSourceRefs: [],
  };
}

/** Format a talent detail template by substituting `{paramN:SPEC}` tokens at the given skill level. */
export function formatTalentDetailTemplate(
  template: string,
  parameters: Talent['parameters'],
  level: number,
): string {
  return template.replace(TEMPLATE_TOKEN_RE, (match, indexText: string, spec: string) => {
    const param = parameters.find(item => item.id === `param${indexText}`);
    if (!param?.values.length) return match;
    const clampedIndex = Math.max(1, Math.min(Math.trunc(level), param.values.length)) - 1;
    const raw = param.values[clampedIndex];
    if (!Number.isFinite(raw)) return match;
    switch (spec) {
      case 'F1':
        return normalizeZero(raw).toFixed(1);
      case 'F2':
        return normalizeZero(raw).toFixed(2);
      case 'I':
        return String(Math.round(normalizeZero(raw)));
      case 'P':
        return `${Math.round(normalizeZero(raw * 100))}%`;
      case 'F1P':
        return `${normalizeZero(raw * 100).toFixed(1)}%`;
      case 'F2P':
        return `${normalizeZero(raw * 100).toFixed(2)}%`;
      default:
        return match;
    }
  });
}

function buildCharacterStats(character: CharacterDefinition, level: number, ascension: number) {
  const base = computeCharacterBaseStats(character, level, ascension);
  const rows = [
    { key: 'hp', label: '生命值', value: formatStatValue('hp', base.hp.total), isSpecialized: false },
    { key: 'attack', label: '攻击力', value: formatStatValue('attack', base.attack.total), isSpecialized: false },
    { key: 'defense', label: '防御力', value: formatStatValue('defense', base.defense.total), isSpecialized: false },
    { key: 'critRate', label: '暴击率', value: formatStatValue('critRate', base.critRate), isSpecialized: false },
    { key: 'critDamage', label: '暴击伤害', value: formatStatValue('critDamage', base.critDamage), isSpecialized: false },
  ];
  if (base.elementalMastery > 0) {
    rows.push({
      key: 'elementalMastery',
      label: '元素精通',
      value: formatStatValue('elementalMastery', base.elementalMastery),
      isSpecialized: false,
    });
  }
  if (base.specialized) {
    rows.push({
      key: `specialized:${base.specialized.stat}`,
      label: `突破 ${realStatLabel(base.specialized.stat)}`,
      value: formatStatValue(base.specialized.stat, base.specialized.value),
      isSpecialized: true,
    });
  }
  return rows;
}

interface BuffOwnerSpec {
  entity: BuffOwnerEntity;
  build: Build;
  ruleIds: readonly { namespace: string; id: string }[];
  metadataBuffs?: readonly AuthoredBuff[];
  ownerName?: string;
  talent?: CharacterDefinition['talents'][number];
  passive?: CharacterDefinition['passives'][number];
  constellation?: CharacterDefinition['constellations'][number];
  setEffect?: ArtifactSetDefinition['effects'][number];
  rankReader: ReturnType<typeof createTalentRankReader>;
}

function resolveBuffLifetimeTag(
  grants: readonly GrantWithBuild[],
  metadataBuff: AuthoredBuff | undefined,
  spec: BuffOwnerSpec,
): string {
  if (metadataBuff?.duration?.parameter && spec.talent) {
    const rank = spec.rankReader(spec.build, spec.talent.category);
    const paramSec = talentParameterAt(spec.talent, metadataBuff.duration.parameter, rank);
    if (paramSec !== undefined && Number.isFinite(paramSec) && paramSec > 0) {
      return `持续 ${formatCompactNumber(paramSec)} 秒`;
    }
  }
  const intervalGrant = grants.find(item => item.effect.lifetime.kind === 'interval');
  if (intervalGrant && intervalGrant.effect.lifetime.kind === 'interval') {
    return `持续 ${formatCompendiumSeconds(intervalGrant.effect.lifetime.durationMs)}`;
  }
  return '常驻';
}

function buildBuffExtraTags(
  grants: readonly GrantWithBuild[],
  metadataBuff: AuthoredBuff | undefined,
  card: { scope?: 'exploration' } | undefined,
  ownerConstellationRank: number,
  attributes: CalculationBundle['attributes'],
): string[] {
  const tags: string[] = [];
  if (
    card?.scope === 'exploration'
    || grants.every(item => resolveAttributeDomain(effectTargetId(item.effect), attributes) === 'exploration')
  ) {
    tags.push('探索');
  } else if (grants.every(item => !isBuffModifierVisibleInView(effectTargetId(item.effect), 'damage-hit', { card, attributes }))) {
    tags.push('非伤害');
  }
  const extraRanks = new Set<number>();
  for (const mod of metadataBuff?.modifiers ?? []) {
    if (mod.constellation !== undefined && mod.constellation > ownerConstellationRank) {
      extraRanks.add(mod.constellation);
    }
  }
  for (const grant of grants) {
    const rank = grant.effect.activation.constellation;
    if (rank !== undefined && rank > ownerConstellationRank) extraRanks.add(rank);
  }
  for (const rank of [...extraRanks].sort((a, b) => a - b)) {
    tags.push(`含 ${rank}命 效果`);
  }
  return tags;
}

function buildBuffItemsForOwner(spec: BuffOwnerSpec): CompendiumBuffItem[] {
  if (!spec.ruleIds.length) return [];
  const effectByKey = new Map(spec.entity.calculation.bundle.effects.map(effect => [definitionKey(effect.identity), effect]));
  const grouped = new Map<string, GrantWithBuild[]>();
  for (const ref of spec.ruleIds) {
    const effect = effectByKey.get(definitionKey(ref));
    if (!effect) continue;
    const buffRef = effect.buff ?? effect.identity;
    const groupKey = definitionKey(buffRef);
    const grant: GrantWithBuild = {
      entity: spec.entity,
      effect,
      build: spec.build,
      ...(spec.talent ? { talent: spec.talent } : {}),
      ...(spec.passive ? { passive: spec.passive } : {}),
      ...(spec.constellation ? { constellation: spec.constellation } : {}),
      ...(spec.setEffect ? { set: spec.setEffect } : {}),
    };
    const list = grouped.get(groupKey);
    if (list) list.push(grant);
    else grouped.set(groupKey, [grant]);
  }
  const items: CompendiumBuffItem[] = [];
  const isEquipment = spec.entity.kind !== 'character-definition';
  for (const grants of grouped.values()) {
    const primary = grants[0];
    const refId = (primary.effect.buff ?? primary.effect.identity).id;
    const metadataBuff = spec.metadataBuffs?.find(item => item.id === refId);
    const card = spec.entity.metadata.calculator?.buffs?.[refId];
    const summary = summarizeBuffGrantsForTimeline({ grants, rank: spec.rankReader });
    const meta = resolveGrantMeta(primary, { ownerName: spec.ownerName ?? (isEquipment ? '' : spec.build.character.identity.name) });
    const controls = calculatorEffectControls(
      primary.effect,
      spec.entity.calculation.bundle,
      'owner',
      'owner',
      'owner',
      spec.build.constellation,
    );
    const note = resolveGrantDisplayNote(primary, spec.build.character, controls, {
      formulaHints: summary.formulaHints,
    });
    const scope = buffScopeInfo(meta.scope);
    const valueTone = buffValueTone({
      target: effectTargetId(primary.effect),
      modifiers: grants.map(item => ({ id: item.effect.identity.id, target: effectTargetId(item.effect) })),
    }, true);
    const metaTag = resolveBuffLifetimeTag(grants, metadataBuff, spec);
    const extraTags = buildBuffExtraTags(
      grants,
      metadataBuff,
      card,
      spec.constellation?.rank ?? 0,
      spec.entity.calculation.bundle.attributes,
    );
    items.push({
      id: refId,
      name: meta.name,
      ...(meta.alias ? { alias: meta.alias } : {}),
      ...(meta.code ? { code: meta.code } : {}),
      originTag: meta.originTag,
      originTone: meta.originTone,
      source: meta.source,
      ...(scope ? { scopeTag: scope.label, scopeTone: scope.tone } : {}),
      metaTag,
      extraTags,
      ...(note ? { note } : {}),
      value: summary.ruleSummary || summary.valueText || '',
      valueTone,
      icon: meta.icon,
    });
  }
  return items;
}

function buildWeaponOnDamageBuffs(weapon: WeaponDefinition, refinement: number): CompendiumBuffItem[] {
  const index = Math.max(0, Math.min(4, Math.trunc(refinement) - 1));
  const items: CompendiumBuffItem[] = [];
  for (const buff of weapon.metadata.buffs ?? []) {
    const onDamage = buff.onDamage;
    if (!onDamage) continue;
    const chanceText = `${formatCompactNumber(onDamage.chance[index] * 100, 1)}%`;
    const cooldownText = `${formatCompactNumber(onDamage.cooldownMs[index] / 1000, 1)} 秒`;
    const categories = onDamage.categories?.length
      ? onDamage.categories.map(cat => compactAttackCategoryLabels[cat] ?? attackCategoryLabels[cat] ?? cat).join('/')
      : '攻击';
    const triggerText = `${categories}${onDamage.critical ? '暴击时' : '造成伤害时'}`;
    const effectText = onDamage.change.kind === 'clear-particles'
      ? `生成 ${onDamage.change.count} 个无元素微粒`
      : '重置元素战技冷却';
    items.push({
      id: buff.id,
      name: weapon.name,
      originTag: '武器',
      originTone: buffOriginTone({ category: 'weapon', originTag: '武器' }),
      source: '',
      metaTag: `冷却 ${cooldownText}`,
      extraTags: ['非伤害'],
      note: `${triggerText}，有 ${chanceText} 概率${effectText}，每 ${cooldownText} 至多触发一次`,
      value: effectText,
      valueTone: 'neutral',
      icon: { kind: 'weapons', id: weapon.id },
    });
  }
  return items;
}

function toCompendiumHitItem(choice: CalculatorHitChoice): CompendiumHitItem {
  return {
    hitId: choice.ref.hitId,
    label: choice.name,
    ...(choice.alias ? { alias: choice.alias } : {}),
    code: choice.code,
    element: choice.element,
    elementLabel: realElementLabel(choice.element),
    ...(choice.scaling ? { scaling: choice.scaling } : {}),
    ...(choice.note ? { note: choice.note } : {}),
  };
}

function buildActionCancels(
  cancels: NonNullable<CharacterActionDef['frames']>['cancels'],
  fps: number,
) {
  if (!cancels) return [];
  const rows: { kind: CancelKind; label: string; frames: number; ms: number }[] = [];
  for (const item of CANCEL_ORDER) {
    const frames = cancels[item.kind];
    if (typeof frames !== 'number') continue;
    rows.push({ kind: item.kind, label: item.label, frames, ms: frameMs(frames, fps) });
  }
  return rows;
}

function buildActionHits(
  hits: readonly ActionHitDeclaration[],
  hitChoiceMap: ReadonlyMap<string, CalculatorHitChoice>,
  rawHitNameMap: ReadonlyMap<string, string>,
) {
  return hits.map(hit => {
    const choice = hitChoiceMap.get(hit.hitId);
    return {
      hitId: hit.hitId,
      label: choice?.name ?? rawHitNameMap.get(hit.hitId) ?? hit.hitId,
      ...(choice?.alias ? { alias: choice.alias } : {}),
      code: choice?.code ?? '',
      ...(choice?.scaling ? { scaling: choice.scaling } : {}),
      offsetsMs: [...hit.offsetsMs],
    };
  });
}

function formatParticleCount(particle: ActionParticleDeclaration): string {
  if (particle.countMin === null && particle.countMax === null) {
    if (particle.distribution?.length) {
      const counts = particle.distribution.map(item => item.count);
      const min = Math.min(...counts);
      const max = Math.max(...counts);
      return min === max ? `${min} 球` : `${min}–${max} 球`;
    }
    return '待测';
  }
  const min = particle.countMin ?? particle.countMax ?? 0;
  const max = particle.countMax ?? particle.countMin ?? 0;
  return min === max ? `${formatCompactNumber(min)} 球` : `${formatCompactNumber(min)}–${formatCompactNumber(max)} 球`;
}

function buildActionParticles(particles: readonly ActionParticleDeclaration[]) {
  return particles.map(particle => {
    const distributionText = particle.distribution?.length
      ? particle.distribution.map(entry => `${entry.count}球(${formatCompactNumber(entry.probability * 100, 1)}%)`).join(' / ')
      : undefined;
    const probabilityText = particle.probability !== undefined && particle.probability !== null && particle.probability < 1
      ? `${formatCompactNumber(particle.probability * 100, 1)}%`
      : undefined;
    return {
      element: particle.element,
      elementLabel: particle.element === 'clear' ? '无元素' : realElementLabel(particle.element),
      countText: formatParticleCount(particle),
      spawnOffsetMs: particle.spawnOffsetMs,
      sourceLabel: PARTICLE_SOURCE_LABELS[particle.sourceKind],
      ...(probabilityText ? { probabilityText } : {}),
      ...(distributionText ? { distributionText } : {}),
    };
  });
}

function buildActionApplications(apps: readonly ActionApplicationDeclaration[]) {
  return apps.map(app => ({
    offsetMs: app.offsetMs,
    element: app.element,
    elementLabel: realElementLabel(app.element),
    units: app.units,
    icdText: app.noICD ? '独立附着' : app.icdGroup || app.icdTag || '共享默认',
  }));
}

function buildActionCadences(
  cadences: readonly ActionSummonCadence[],
  hitChoiceMap: ReadonlyMap<string, CalculatorHitChoice>,
  rawHitNameMap: ReadonlyMap<string, string>,
) {
  return cadences.map(cadence => {
    const choice = cadence.hitId ? hitChoiceMap.get(cadence.hitId) : undefined;
    const hitLabel = cadence.hitId ? (choice?.name ?? rawHitNameMap.get(cadence.hitId) ?? cadence.hitId) : cadence.id;
    let intervalText = '—';
    if (typeof cadence.intervalMs === 'number') {
      intervalText = formatCompendiumSeconds(cadence.intervalMs);
    } else if (cadence.intervalsMs?.length) {
      const vals = cadence.intervalsMs.filter((val): val is number => typeof val === 'number');
      intervalText = vals.length ? vals.map(val => `${formatCompactNumber(val / 1000)}s`).join(' / ') : '—';
    }
    return {
      id: cadence.id,
      hitLabel,
      ...(choice?.scaling ? { hitScaling: choice.scaling } : {}),
      spawnOffsetMs: cadence.spawnOffsetMs,
      firstTickOffsetMs: cadence.firstTickOffsetMs,
      intervalText,
      durationMs: cadence.durationMs,
      tickCap: cadence.tickCap ?? null,
      replayPolicyLabel: REPLAY_POLICY_LABELS[cadence.replayPolicy],
      ...(cadence.suspendInMode ? { suspendInMode: cadence.suspendInMode } : {}),
    };
  });
}

function buildActionChannel(
  channel: ActionChannelDeclaration | null,
  hitChoiceMap: ReadonlyMap<string, CalculatorHitChoice>,
  rawHitNameMap: ReadonlyMap<string, string>,
) {
  if (!channel) return null;
  const tickChoice = hitChoiceMap.get(channel.tickHitId);
  const finishChoice = channel.finishHitId ? hitChoiceMap.get(channel.finishHitId) : undefined;
  return {
    defaultDurationMs: channel.defaultDurationMs,
    ...(channel.minDurationMs !== undefined ? { minDurationMs: channel.minDurationMs } : {}),
    ...(channel.maxDurationMs !== undefined ? { maxDurationMs: channel.maxDurationMs } : {}),
    tickIntervalMs: channel.tickIntervalMs,
    tickHitLabel: tickChoice?.name ?? rawHitNameMap.get(channel.tickHitId) ?? channel.tickHitId,
    ...(tickChoice?.scaling ? { tickHitScaling: tickChoice.scaling } : {}),
    ...(channel.finishHitId
      ? {
          finishHitLabel: finishChoice?.name ?? rawHitNameMap.get(channel.finishHitId) ?? channel.finishHitId,
          ...(finishChoice?.scaling ? { finishHitScaling: finishChoice.scaling } : {}),
        }
      : {}),
  };
}

function buildActionBuffSpawns(
  spawns: readonly ActionBuffSpawn[],
  buffNameMap: ReadonlyMap<string, string>,
) {
  return spawns.map(spawn => {
    const parts: string[] = [];
    if (spawn.activation?.constellation !== undefined) parts.push(`${spawn.activation.constellation}命`);
    if (spawn.activation?.ascension !== undefined) parts.push(`突破${spawn.activation.ascension}`);
    const activationTag = parts.length ? parts.join(' ') : undefined;
    return {
      buffId: spawn.buff.id,
      label: buffNameMap.get(spawn.buff.id) ?? spawn.buff.id,
      offsetMs: spawn.offsetMs ?? 0,
      durationMs: spawn.durationMs,
      clearOnExitField: Boolean(spawn.clearOnExitField),
      ...(activationTag ? { activationTag } : {}),
    };
  });
}

function readStateDurationMs(state: StateDef | undefined): number | null {
  const duration = state?.duration;
  if (!duration || duration.kind !== 'literal') return null;
  return duration.value.kind === 'quantity' && duration.value.unit === 'milliseconds' ? duration.value.value : null;
}

function indexStateMachines(actions: CharacterActionsDefinition | null) {
  const stateDefs = new Map<string, StateDef>();
  const actionStateTags = new Map<string, { key: string; label: string; operationLabel: string; durationMs: number | null }[]>();
  const attachedKeys = new Set<string>();
  const machines = actions?.calculation?.bundle.stateMachines ?? [];
  for (const machine of machines) {
    for (const state of machine.states) stateDefs.set(state.key, state);
  }
  for (const machine of machines) {
    for (const transition of machine.transitions) {
      const actionIds = transition.selector.actionIds;
      if (!actionIds?.length) continue;
      for (const actionId of actionIds) {
        const list = actionStateTags.get(actionId) ?? [];
        for (const update of transition.updates) {
          const state = stateDefs.get(update.state);
          const operationLabel = STATE_OPERATION_LABELS[update.operation] ?? update.operation;
          if (!list.some(item => item.key === update.state && item.operationLabel === operationLabel)) {
            list.push({
              key: update.state,
              label: stripSeparatorDot(state?.label ?? update.state),
              operationLabel,
              durationMs: readStateDurationMs(state),
            });
          }
          attachedKeys.add(update.state);
        }
        actionStateTags.set(actionId, list);
      }
    }
  }
  const unattachedStates: { key: string; label: string; durationMs: number | null }[] = [];
  for (const [key, state] of stateDefs) {
    if (attachedKeys.has(key)) continue;
    unattachedStates.push({
      key,
      label: stripSeparatorDot(state.label ?? key),
      durationMs: readStateDurationMs(state),
    });
  }
  return { actionStateTags, unattachedStates };
}

function buildActionVariants(
  action: CharacterActionDef,
  hitChoiceMap: ReadonlyMap<string, CalculatorHitChoice>,
  rawHitNameMap: ReadonlyMap<string, string>,
  buffNameMap: ReadonlyMap<string, string>,
) {
  const variants = action.variants;
  if (!variants) return [];
  const items: {
    key: string;
    label: string;
    animFrames: number | null;
    durationMs: number | null;
    hitSummary: string;
    spawnsBuffLabels: string[];
  }[] = [];
  for (const [key, override] of Object.entries(variants)) {
    if (!isActionVariantEffective(override)) continue;
    const merged = mergeActionVariantSpec(action, key);
    const hitParts = merged.hits.map(hit => {
      const choice = hitChoiceMap.get(hit.hitId);
      const label = choice?.alias || choice?.name || rawHitNameMap.get(hit.hitId) || hit.hitId;
      return choice?.scaling ? `${label} ${choice.scaling}` : label;
    });
    const spawnsBuffLabels = merged.spawnsBuffs.map(spawn => buffNameMap.get(spawn.buff.id) ?? spawn.buff.id);
    items.push({
      key,
      label: stripSeparatorDot(override.label ?? key),
      animFrames: merged.frames?.anim ?? null,
      durationMs: merged.durationMs,
      hitSummary: hitParts.join(' / '),
      spawnsBuffLabels,
    });
  }
  return items;
}

function buildActionTags(action: CharacterActionDef, stanceRoleMap: ReadonlyMap<string, string>): string[] {
  const tags: string[] = [];
  if (action.activation?.constellation !== undefined) tags.push(`${action.activation.constellation}命`);
  if (action.activation?.ascension !== undefined) tags.push(`突破${action.activation.ascension}`);
  if (action.stance) {
    tags.push(stanceRoleMap.get(action.stance) === 'alt' ? '切换形态' : '强化形态');
  }
  if (action.hiddenFromActionBar && !action.activation?.constellation && !action.activation?.ascension && !action.stance) {
    tags.push('衍生动作');
  }
  return tags;
}

interface ActionBuildContext {
  hitChoiceMap: ReadonlyMap<string, CalculatorHitChoice>;
  rawHitNameMap: ReadonlyMap<string, string>;
  buffNameMap: ReadonlyMap<string, string>;
  stanceRoleMap: ReadonlyMap<string, string>;
  actionStateTags: ReturnType<typeof indexStateMachines>['actionStateTags'];
}

function buildActionRow(
  action: CharacterActionDef,
  indexInGroup: number,
  groupTotal: number,
  ctx: ActionBuildContext,
) {
  const merged = mergeActionVariantSpec(action);
  const fps = merged.frames?.fps ?? DEFAULT_FPS;
  const animFrames = merged.frames?.anim ?? null;
  const animMs = animFrames !== null ? frameMs(animFrames, fps) : null;
  const landFrames = (merged.frames?.lands ?? []).filter((val): val is number => typeof val === 'number');
  const hitFrames = landFrames.length
    ? landFrames
    : typeof merged.frames?.hit === 'number'
      ? [merged.frames.hit]
      : [];
  const cancels = buildActionCancels(merged.frames?.cancels, fps);
  const earliestCancelFrames = cancels.length ? Math.min(...cancels.map(item => item.frames)) : null;
  const earliestCancelMs = earliestCancelFrames !== null ? frameMs(earliestCancelFrames, fps) : null;
  const rawHitlag = merged.frames?.hitlag;
  const labels = buildGenericInspectorLabel(action, indexInGroup, groupTotal, null);
  const hits = buildActionHits(merged.hits, ctx.hitChoiceMap, ctx.rawHitNameMap);
  const spawnsBuffs = buildActionBuffSpawns(merged.spawnsBuffs, ctx.buffNameMap);
  let resolvedLabel = stripSeparatorDot(labels.label);
  let resolvedShortLabel = stripSeparatorDot(labels.shortLabel);
  if (!action.label && RAW_ASCII_ACTION_LABEL_RE.test(resolvedLabel) && !SHORT_ACTION_BUTTON_RE.test(resolvedLabel)) {
    const fallbackName = hits[0]?.alias || hits[0]?.label || spawnsBuffs[0]?.label;
    if (fallbackName) {
      resolvedLabel = stripSeparatorDot(fallbackName);
      resolvedShortLabel = resolvedLabel;
    }
  }
  return {
    id: action.id,
    label: resolvedLabel,
    shortLabel: resolvedShortLabel,
    tags: buildActionTags(action, ctx.stanceRoleMap),
    animFrames,
    animMs,
    durationMs: merged.durationMs,
    hitFrames,
    earliestCancelFrames,
    earliestCancelMs,
    cancelAfterMs: merged.cancelAfterMs,
    detail: {
      cancels,
      hitlag: rawHitlag
        ? {
            haltFrames: rawHitlag.haltFrames,
            factor: rawHitlag.factor,
            canBeDefenseHalted: rawHitlag.canBeDefenseHalted,
            deployable: Boolean(rawHitlag.deployable),
          }
        : null,
      hits,
      particles: buildActionParticles(merged.particles),
      applications: buildActionApplications(merged.applications),
      summonCadences: buildActionCadences(merged.summonCadences, ctx.hitChoiceMap, ctx.rawHitNameMap),
      channel: buildActionChannel(merged.channel, ctx.hitChoiceMap, ctx.rawHitNameMap),
      spawnsBuffs,
      states: ctx.actionStateTags.get(action.id) ?? [],
      variants: buildActionVariants(action, ctx.hitChoiceMap, ctx.rawHitNameMap, ctx.buffNameMap),
    },
  };
}

function buildActionRowsBySkill(
  character: CharacterDefinition,
  actions: CharacterActionsDefinition | null,
  ctx: ActionBuildContext,
) {
  const validSkillIds = new Set(character.talents.map(talent => talent.id));
  const bySkill = new Map<string, CompendiumActionRow[]>();
  const unattached: CompendiumActionRow[] = [];
  if (!actions?.actions.length) return { bySkill, unattached };

  const groups = new Map<string, CharacterActionDef[]>();
  for (const action of actions.actions) {
    const kind = inferKindFromAction(action);
    const layer = inferActionLayer(action);
    const hasActivation = action.activation?.constellation !== undefined || action.activation?.ascension !== undefined;
    const hiddenFlag = action.hiddenFromActionBar && !hasActivation ? 'hidden' : 'visible';
    const key = [
      action.skillId ?? 'none',
      kind,
      layer,
      action.stance ?? '',
      action.activation?.constellation ?? 0,
      action.activation?.ascension ?? 0,
      hiddenFlag,
    ].join('|');
    const list = groups.get(key);
    if (list) list.push(action);
    else groups.set(key, [action]);
  }
  const indexMap = new Map<string, { index: number; total: number }>();
  for (const list of groups.values()) {
    list.forEach((action, index) => indexMap.set(action.id, { index, total: list.length }));
  }

  for (const action of actions.actions) {
    const pos = indexMap.get(action.id) ?? { index: 0, total: 1 };
    const row = buildActionRow(action, pos.index, pos.total, ctx);
    if (action.skillId && validSkillIds.has(action.skillId)) {
      const list = bySkill.get(action.skillId);
      if (list) list.push(row);
      else bySkill.set(action.skillId, [row]);
    } else {
      unattached.push(row);
    }
  }
  return { bySkill, unattached };
}

function buildBuffNameMap(buffGroups: readonly (readonly CompendiumBuffItem[])[]): Map<string, string> {
  const names = new Map<string, string>();
  for (const group of buffGroups) {
    for (const buff of group) {
      names.set(buff.id, buff.alias || buff.name);
    }
  }
  return names;
}

function collectMetadataHitItems(
  hitIds: readonly { id: string }[] | undefined,
  hitChoiceMap: ReadonlyMap<string, CalculatorHitChoice>,
): CompendiumHitItem[] {
  if (!hitIds?.length) return [];
  const items: CompendiumHitItem[] = [];
  for (const hit of hitIds) {
    const choice = hitChoiceMap.get(hit.id);
    if (choice) items.push(toCompendiumHitItem(choice));
  }
  return items;
}

/** Build the complete read-only character compendium view with aligned A/E/Q skills, actions, buffs, passives, and constellations. */
export function buildCharacterCompendiumView(
  character: CharacterDefinition,
  actions: CharacterActionsDefinition | null,
  level: number,
  ascension: number,
  talentLevels: Record<TalentCategory, number>,
) {
  const portraitId = character.derivedFrom?.id ?? character.id;
  const hitRefBuild = createRefBuild({ character, level, ascension: 6, constellation: 6, talents: talentLevels });
  const baseRefBuild = createRefBuild({ character, level, ascension: 6, constellation: 0, talents: talentLevels });
  const rankReader = createStaticRankReader(talentLevels);
  const hitChoices = calculatorHitChoices(character, hitRefBuild, rankReader);
  const hitChoiceMap = new Map(hitChoices.map(choice => [choice.ref.hitId, choice]));
  const rawHitNameMap = new Map(
    character.talents.flatMap(talent => talent.hits.map(hit => [hit.id, hit.name] as const)),
  );
  const talentRowMap = new Map(talentDisplayRows(character).map(row => [row.key, row]));

  const talentEntries = character.talents.map(talent => ({
    talent,
    buffs: buildBuffItemsForOwner({
      entity: character,
      build: baseRefBuild,
      ruleIds: talent.ruleIds,
      metadataBuffs: character.metadata.talents.find(item => item.id === talent.id)?.buffs,
      talent,
      rankReader,
    }),
  }));
  const passiveEntries = character.passives.map(passive => {
    const meta = character.metadata.passives.find(item => item.id === passive.id);
    return {
      passive,
      meta,
      buffs: buildBuffItemsForOwner({
        entity: character,
        build: baseRefBuild,
        ruleIds: passive.ruleIds,
        metadataBuffs: meta?.buffs,
        passive,
        rankReader,
      }),
    };
  });
  const constellationEntries = character.constellations.map(constellation => {
    const meta = character.metadata.constellations.find(item => item.rank === constellation.rank);
    const rankBuild = createRefBuild({
      character,
      level,
      ascension: 6,
      constellation: constellation.rank,
      talents: talentLevels,
    });
    return {
      constellation,
      meta,
      buffs: buildBuffItemsForOwner({
        entity: character,
        build: rankBuild,
        ruleIds: constellation.ruleIds,
        metadataBuffs: meta?.buffs,
        constellation,
        rankReader,
      }),
    };
  });
  const rootBuffs = buildBuffItemsForOwner({
    entity: character,
    build: baseRefBuild,
    ruleIds: character.calculation.ruleIds,
    metadataBuffs: character.metadata.buffs,
    rankReader,
  });

  const buffNameMap = buildBuffNameMap([
    ...talentEntries.map(entry => entry.buffs),
    ...passiveEntries.map(entry => entry.buffs),
    ...constellationEntries.map(entry => entry.buffs),
    rootBuffs,
  ]);
  const stanceRoleMap = new Map((actions?.stances ?? []).map(stance => [stance.id, stance.role]));
  const { actionStateTags, unattachedStates } = indexStateMachines(actions);
  const actionMap = buildActionRowsBySkill(character, actions, {
    hitChoiceMap,
    rawHitNameMap,
    buffNameMap,
    stanceRoleMap,
    actionStateTags,
  });

  const talents = talentEntries.map(({ talent, buffs }, index) => {
    const skillLevel = talentLevels[talent.category];
    const rank = { level: skillLevel };
    const row = talentRowMap.get(talent.category);
    const cooldownVal = talent.cooldownParameter
      ? talentParameterAt(talent, talent.cooldownParameter, rank)
      : undefined;
    const energyVal = talent.energyCapacity === undefined
      ? undefined
      : talent.energyCapacity === 0
        ? 0
        : talentParameterAt(talent, talent.energyCapacity.parameter, rank);
    return {
      id: talent.id,
      category: talent.category,
      shortLabel: row?.label ?? ({ normal: 'A', skill: 'E', burst: 'Q' }[talent.category]),
      name: talent.name,
      iconId: row?.icon ?? `${portraitId}-combat${index + 1}`,
      element: talent.element,
      description: talent.description,
      ...(talent.flavorText ? { flavorText: talent.flavorText } : {}),
      level: skillLevel,
      ...(cooldownVal !== undefined ? { cooldownText: `${formatCompactNumber(cooldownVal, 1)} 秒` } : {}),
      ...(energyVal !== undefined ? { energyText: String(Math.round(energyVal)) } : {}),
      ...(talent.skillCharges && talent.skillCharges > 1 ? { charges: talent.skillCharges } : {}),
      details: talent.details.map(detail => ({
        label: detail.label,
        value: formatTalentDetailTemplate(detail.template, talent.parameters, skillLevel),
      })),
      actions: actionMap.bySkill.get(talent.id) ?? [],
      buffs,
    };
  });

  const passives = passiveEntries.map(({ passive, meta, buffs }, index) => ({
    id: passive.id,
    name: passive.name,
    iconId: `${portraitId}-passive${index + 1}`,
    unlockLabel: passive.unlockAscension ? `突破 ${passive.unlockAscension}` : '固有',
    description: passive.description,
    hits: collectMetadataHitItems(meta?.hits, hitChoiceMap),
    buffs,
  }));

  const constellations = constellationEntries.map(({ constellation, meta, buffs }) => {
    const bonusTags: string[] = [];
    for (const bonus of constellation.talentBonuses ?? []) {
      bonusTags.push(`${attackCategoryLabels[bonus.category] ?? bonus.category}等级 +${bonus.levels}`);
    }
    if (constellation.extraSkillCharge) {
      bonusTags.push(`战技可用次数 +${constellation.extraSkillCharge}`);
    }
    return {
      rank: constellation.rank,
      name: constellation.name,
      iconId: `${portraitId}-c${constellation.rank}`,
      description: constellation.description,
      bonusTags,
      hits: collectMetadataHitItems(meta?.hits, hitChoiceMap),
      buffs,
    };
  });

  const otherDerivatives = {
    actions: actionMap.unattached,
    buffs: rootBuffs,
    states: unattachedStates,
  };

  return {
    header: {
      id: character.id,
      portraitId,
      name: character.identity.name,
      title: character.identity.title,
      description: character.identity.description,
      element: character.identity.element,
      elementLabel: realElementLabel(character.identity.element),
      weaponType: character.identity.weaponType,
      weaponTypeLabel: weaponTypeLabel(character.identity.weaponType),
      rarity: character.identity.rarity,
      ...(character.identity.region ? { region: character.identity.region } : {}),
      hexerei: Boolean(character.identity.hexerei),
    },
    stats: buildCharacterStats(character, level, ascension),
    talents,
    passives,
    constellations,
    otherDerivatives,
    hasOtherDerivatives: Boolean(
      otherDerivatives.actions.length || otherDerivatives.buffs.length || otherDerivatives.states.length,
    ),
  };
}

/** Build the read-only weapon compendium view at the selected level, ascension, and refinement. */
export function buildWeaponCompendiumView(
  weapon: WeaponDefinition,
  level: number,
  ascension: number,
  refinement: number,
) {
  const maxRefinement = weaponRefinementLimit(weapon);
  const clampedRefinement = Math.max(1, Math.min(maxRefinement, Math.trunc(refinement)));
  const stats = computeWeaponBaseStats(weapon, level, ascension);
  const refBuild = createRefBuild({
    weapon,
    weaponLevel: level,
    weaponAscension: ascension,
    refinement: clampedRefinement,
  });
  const rankReader = createStaticRankReader({ normal: 1, skill: 1, burst: 1 });
  const structuredBuffs = buildBuffItemsForOwner({
    entity: weapon,
    build: refBuild,
    ruleIds: weapon.calculation.ruleIds,
    metadataBuffs: weapon.metadata.buffs,
    ownerName: '',
    rankReader,
  });
  const onDamageBuffs = buildWeaponOnDamageBuffs(weapon, clampedRefinement);
  const hits = weapon.hits?.length
    ? calculatorHitChoices(refBuild.character, refBuild, rankReader)
        .filter(choice => choice.group === 'weapon')
        .map(toCompendiumHitItem)
    : [];
  return {
    id: weapon.id,
    name: weapon.name,
    rarity: weapon.rarity,
    weaponTypeLabel: weaponTypeLabel(weapon.weaponType),
    maxLevel: weapon.rarity < 3 ? 70 : 90,
    maxAscension: weapon.promotion.length - 1,
    maxRefinement,
    baseAttack: Math.round(normalizeZero(stats.attack.total)),
    substat: stats.substat
      ? {
          label: realStatLabel(stats.substat.stat),
          valueText: formatStatValue(stats.substat.stat, stats.substat.value),
        }
      : null,
    buffs: [...structuredBuffs, ...onDamageBuffs],
    hits,
  };
}

/** Build the read-only artifact set compendium view with piece icons and grouped 1/2/4-piece effects. */
export function buildArtifactSetCompendiumView(set: ArtifactSetDefinition) {
  const maxPieces = Math.max(0, ...set.effects.map(effect => effect.pieces));
  const pieceCount = Math.min(set.slots.length, maxPieces || set.slots.length);
  const refBuild = createRefBuild({
    sets: [set],
    theoreticalSetSlots: set.slots.slice(0, pieceCount).map(slot => ({ slot, setId: set.id })),
  });
  const rankReader = createStaticRankReader({ normal: 1, skill: 1, burst: 1 });
  const allSetHits = calculatorHitChoices(refBuild.character, refBuild, rankReader)
    .filter(choice => choice.group === 'set');
  const hitChoiceMap = new Map(allSetHits.map(choice => [choice.ref.hitId, choice]));

  const effectGroups: { pieces: number; label: string; buffs: CompendiumBuffItem[]; hits: CompendiumHitItem[] }[] = [];
  if (set.calculation.ruleIds.length) {
    effectGroups.push({
      pieces: 0,
      label: '套装效果',
      buffs: buildBuffItemsForOwner({
        entity: set,
        build: refBuild,
        ruleIds: set.calculation.ruleIds,
        metadataBuffs: set.metadata.buffs,
        ownerName: '',
        rankReader,
      }),
      hits: [],
    });
  }
  const sortedEffects = [...set.effects].sort((a, b) => a.pieces - b.pieces);
  for (const effect of sortedEffects) {
    const metaEffect = set.metadata.effects.find(item => item.pieces === effect.pieces);
    effectGroups.push({
      pieces: effect.pieces,
      label: `${effect.pieces} 件套`,
      buffs: buildBuffItemsForOwner({
        entity: set,
        build: refBuild,
        ruleIds: effect.ruleIds,
        metadataBuffs: metaEffect?.buffs,
        ownerName: '',
        setEffect: effect,
        rankReader,
      }),
      hits: collectMetadataHitItems(effect.hits, hitChoiceMap),
    });
  }

  return {
    id: set.id,
    name: set.name,
    rarity: set.rarity,
    rarities: [...set.rarities].sort((a, b) => a - b),
    pieces: set.slots.map(slot => ({
      slot,
      label: artifactSlotLabels[slot],
      iconId: `${set.id}-${slot}`,
    })),
    effectGroups,
  };
}
