import { isActionActivationUnlocked } from '@leyline/engine';
import type { CharacterActionsDefinition } from '@leyline/schema';
import {
  BASE_NORMAL_VARIANT_RE,
  inferKindFromAction,
  isImplicitEnhancedNormal,
} from './action-badge-format';
import type { ActorStanceOption, CharacterActionDef } from './timeline-action-types';

export interface StanceMatchResult {
  entries: CharacterActionDef[];
  isStanceModified: boolean;
}

export interface ActorStanceContext {
  stances: ActorStanceOption[];
  activeStanceId: string | null;
  stanceOf(entry: CharacterActionDef): string | null;
  pickForActiveStance(filterFn: (entry: CharacterActionDef) => boolean): StanceMatchResult;
}

function extractImplicitStancePrefixes(entries: readonly CharacterActionDef[]): string[] {
  const prefixes = new Set<string>();
  for (const entry of entries) {
    if (!isImplicitEnhancedNormal(entry)) continue;
    const v = (entry.variant ?? '').toLowerCase();
    const match = v.match(/^([a-z]+(?:-[a-z]+)*?)-(?:[an]?\d+|tap|bite|punch)$/);
    if (match?.[1]) prefixes.add(`${match[1]}-`);
  }
  return [...prefixes];
}

export function inferImplicitStanceId(
  entry: CharacterActionDef,
  hasExplicitStances: boolean,
  hasImplicitEnhanced: boolean,
  implicitPrefixes: readonly string[],
): string | null {
  if (entry.stance) return entry.stance;
  if (hasExplicitStances || !hasImplicitEnhanced) return null;
  const kind = inferKindFromAction(entry);
  const v = (entry.variant ?? '').toLowerCase();
  if (kind === 'normal' && v && !BASE_NORMAL_VARIANT_RE.test(v)) return '__enhanced__';
  if ((kind === 'charged' || kind === 'plunge' || kind === 'dash' || kind === 'jump') && v) {
    if (implicitPrefixes.some(prefix => v.startsWith(prefix))) return '__enhanced__';
    if (v === 'nightsoul' || v.startsWith('surfing-')) return '__enhanced__';
  }
  return null;
}

export function resolveActorStances(
  actionsDef: CharacterActionsDefinition | undefined,
  unlockedActions: readonly CharacterActionDef[],
  ascension: number | undefined,
  constellation: number | undefined,
  requestedStanceId: string | null,
): ActorStanceContext {
  const explicitStances = (actionsDef?.stances ?? []).filter(stance =>
    isActionActivationUnlocked(stance.activation, { ascension, constellation }),
  );
  const hasExplicitStances = explicitStances.length > 0;
  const hasImplicitEnhanced = !hasExplicitStances && unlockedActions.some(isImplicitEnhancedNormal);
  const implicitPrefixes = hasImplicitEnhanced ? extractImplicitStancePrefixes(unlockedActions) : [];

  const stances: ActorStanceOption[] = [];
  if (hasExplicitStances) {
    const hasAlt = explicitStances.some(s => s.role === 'alt');
    stances.push({
      id: '__base__',
      label: hasAlt ? '态1' : '常态',
      role: 'base',
      entersOnActionIds: [],
      exitsOnActionIds: [],
    });
    explicitStances.forEach((stance, idx) => {
      const label = stance.role === 'alt'
        ? `态${idx + 2}`
        : explicitStances.length > 1
          ? `强化态${idx + 1}`
          : '强化态';
      stances.push({
        id: stance.id,
        label,
        role: stance.role,
        entersOnActionIds: [...(stance.entersOnActionIds ?? [])],
        exitsOnActionIds: [...(stance.exitsOnActionIds ?? [])],
      });
    });
  } else if (hasImplicitEnhanced) {
    stances.push(
      { id: '__base__', label: '常态', role: 'base', entersOnActionIds: [], exitsOnActionIds: [] },
      { id: '__enhanced__', label: '强化态', role: 'enhanced', entersOnActionIds: [], exitsOnActionIds: [] },
    );
  }

  const validStanceIds = new Set(stances.filter(s => s.id !== '__base__').map(s => s.id));
  const activeStanceId = requestedStanceId && validStanceIds.has(requestedStanceId) ? requestedStanceId : null;

  const stanceOf = (entry: CharacterActionDef): string | null =>
    inferImplicitStanceId(entry, hasExplicitStances, hasImplicitEnhanced, implicitPrefixes);

  const pickForActiveStance = (filterFn: (entry: CharacterActionDef) => boolean): StanceMatchResult => {
    const matching = unlockedActions.filter(filterFn);
    if (activeStanceId) {
      const stanceSpecific = matching.filter(entry => stanceOf(entry) === activeStanceId);
      if (stanceSpecific.length > 0) {
        return { entries: stanceSpecific, isStanceModified: true };
      }
    }
    return { entries: matching.filter(entry => stanceOf(entry) === null), isStanceModified: false };
  };

  return { stances, activeStanceId, stanceOf, pickForActiveStance };
}
