import type { ActionKind, AttackType, Build, Project } from '@leyline/schema';
import { resolveGenericHitOffsetMs } from './generic-timing';

type CharacterDef = Build['character'];
type CharacterTalent = CharacterDef['talents'][number];
type TalentHit = CharacterTalent['hits'][number];

export interface FallbackHitResolution {
  hitIds: string[];
  gapReason?: string;
}

export interface ActionCandidateHit {
  skillId: string;
  hitId: string;
  name: string;
  category: AttackType;
  defaultOffsetMs: number;
  isDefaultPrimary: boolean;
  isPinned: boolean;
}

function isUtilityKind(kind: ActionKind): boolean {
  return kind === 'swap' || kind === 'dash' || kind === 'jump' || kind === 'walk' || kind === 'other';
}

function isCalculableHit(hit: TalentHit): boolean {
  return !hit.damage || Object.keys(hit.damage).length > 0;
}

function preferUnlockedHits(hits: readonly TalentHit[], constellation: number | undefined): TalentHit[] {
  if (constellation === undefined) return [...hits];
  const unlocked = hits.filter(hit => (hit.selection?.minConstellation ?? 0) <= constellation);
  return unlocked.length > 0 ? unlocked : [...hits];
}

function findTalentForAction(
  character: CharacterDef,
  skillId: string | undefined,
  kind: ActionKind,
): CharacterTalent | undefined {
  return (skillId ? character.talents.find(t => t.id === skillId) : undefined)
    ?? (kind === 'skill' ? character.talents.find(t => t.category === 'skill')
      : kind === 'burst' ? character.talents.find(t => t.category === 'burst')
        : (kind === 'normal' || kind === 'charged' || kind === 'plunge' || kind === 'aim')
          ? character.talents.find(t => t.category === 'normal')
          : undefined);
}

function parseStepFromVariant(variant: string | undefined): number | undefined {
  if (!variant) return undefined;
  const match = variant.match(/^[an](\d+)$/i);
  return match ? Number(match[1]) : undefined;
}

function resolveFallbackHitsForBuild(
  build: Build | undefined,
  actorName: string | undefined,
  skillId: string | undefined,
  kind: ActionKind,
  variant: string | undefined,
): FallbackHitResolution {
  if (isUtilityKind(kind) || !build) return { hitIds: [] };
  const character = build.character;
  const talent = findTalentForAction(character, skillId, kind);
  if (!talent || talent.noIndependentDamage || !talent.hits.length) {
    return { hitIds: [] };
  }

  const calculable = preferUnlockedHits(talent.hits.filter(isCalculableHit), build.constellation);
  if (!calculable.length) return { hitIds: [] };

  let pool = calculable;
  if (kind === 'normal' || kind === 'charged' || kind === 'plunge' || kind === 'aim') {
    const targetCategory: AttackType = kind === 'aim' ? 'charged' : kind;
    const byCategory = calculable.filter(hit => (hit.category ?? talent.category) === targetCategory);
    if (!byCategory.length) return { hitIds: [] };
    pool = byCategory;
  }

  const label = actorName ?? character.identity.name;
  const gapReason = `${label} 缺少该动作的帧表定义，已按确定性降级生成默认主命中`;

  if (kind === 'normal') {
    const step = parseStepFromVariant(variant);
    if (step !== undefined && step >= 1) {
      const chosen = pool[Math.min(step - 1, pool.length - 1)];
      return { hitIds: [chosen.id], gapReason };
    }
    return { hitIds: [pool[0].id], gapReason };
  }

  if (kind === 'aim' && character.identity.weaponType === 'bow') {
    const aimHit = pool.find(hit => hit.name.includes('瞄准射击') && !hit.name.includes('满蓄力'));
    if (aimHit) return { hitIds: [aimHit.id], gapReason };
  }

  const pinnedIds = character.metadata.calculator?.pinnedHits ?? [];
  for (const pinnedId of pinnedIds) {
    const hit = pool.find(candidate => candidate.id === pinnedId);
    if (hit) return { hitIds: [hit.id], gapReason };
  }

  return { hitIds: [pool[0].id], gapReason };
}

function candidateOffsetMs(
  weaponType: string | undefined,
  talent: CharacterTalent,
  hit: TalentHit,
  kind: ActionKind | undefined,
): number {
  const hitCategory = hit.category ?? talent.category;
  if (kind === 'aim') return resolveGenericHitOffsetMs({ weaponType, kind: 'aim' });
  if (kind === 'normal' || kind === 'charged' || kind === 'plunge' || kind === 'skill' || kind === 'burst') {
    return resolveGenericHitOffsetMs({ weaponType, kind });
  }
  return resolveGenericHitOffsetMs({ weaponType, kind: hitCategory });
}

/** List all legal calculable candidate hits and default offsets for an actor's action. */
export function listActionCandidateHits(
  build: Build,
  skillId?: string,
  kind?: ActionKind,
): ActionCandidateHit[] {
  const character = build?.character;
  if (!character) return [];
  if (kind && isUtilityKind(kind)) return [];

  let talents: CharacterTalent[];
  if (skillId) {
    const found = character.talents.find(t => t.id === skillId);
    talents = found ? [found] : [];
  } else if (kind) {
    const found = findTalentForAction(character, undefined, kind);
    talents = found ? [found] : [];
  } else {
    talents = character.talents.filter(t => !t.noIndependentDamage && t.hits.length > 0);
  }

  const pinnedSet = new Set(character.metadata.calculator?.pinnedHits ?? []);
  const weaponType = character.identity.weaponType;
  const results: ActionCandidateHit[] = [];

  for (const talent of talents) {
    if (talent.noIndependentDamage || !talent.hits.length) continue;

    const calculableHits = talent.hits.filter(isCalculableHit);
    let filteredHits: TalentHit[];
    if (kind === 'normal' || kind === 'charged' || kind === 'plunge' || kind === 'aim') {
      const targetCategory: AttackType = kind === 'aim' ? 'charged' : kind;
      filteredHits = calculableHits.filter(hit => (hit.category ?? talent.category) === targetCategory);
    } else {
      filteredHits = calculableHits;
    }

    const effectiveKind: ActionKind = kind ?? talent.category;
    const defaultPrimary = resolveFallbackHitsForBuild(
      build,
      character.identity.name,
      talent.id,
      effectiveKind,
      undefined,
    );
    const defaultPrimarySet = new Set(defaultPrimary.hitIds);

    for (const hit of filteredHits) {
      results.push({
        skillId: talent.id,
        hitId: hit.id,
        name: hit.name,
        category: hit.category ?? talent.category,
        defaultOffsetMs: candidateOffsetMs(weaponType, talent, hit, kind),
        isDefaultPrimary: defaultPrimarySet.has(hit.id),
        isPinned: pinnedSet.has(hit.id),
      });
    }
  }

  return results;
}

/**
 * Minimal deterministic fallback hit resolver when a character lacks measured `character-actions` definitions.
 * Priority: normal step index -> metadata.calculator.pinnedHits -> first calculable hit.
 */
export function resolveFallbackHits(
  actor: Project['candidate']['actors'][number] | undefined,
  skillId: string | undefined,
  kind: ActionKind,
  variant: string | undefined,
): FallbackHitResolution {
  return resolveFallbackHitsForBuild(actor?.build, actor?.name, skillId, kind, variant);
}
