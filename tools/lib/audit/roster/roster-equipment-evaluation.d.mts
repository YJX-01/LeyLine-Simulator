import type { ArtifactSetDefinition, CharacterDefinition, WeaponDefinition } from '@leyline/schema';
import type { RosterReplayQuery } from './roster-evaluation.mjs';

type Entities = { characters: CharacterDefinition[]; weapons: WeaponDefinition[]; sets: ArtifactSetDefinition[] };

export function rosterEquipmentEvaluation(
  entities: Entities,
  engine: typeof import('@leyline/engine'),
  observationUnits: typeof import('@leyline/schema').combatObservationUnits,
  onQuery?: (query: RosterReplayQuery) => void,
  verified?: Set<string>,
): { summary: { weaponRefinementsEvaluated: number; setThresholdsEvaluated: number } };
