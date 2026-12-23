import type { ArtifactSetDefinition, Build, CharacterDefinition, DamageRequest, WeaponDefinition } from '@leyline/schema';

export interface RosterReplayQuery {
  label: string;
  build: Build;
  damage: DamageRequest;
  expected: number | null;
  teammate?: Build;
  additionalMembers?: Build[];
  capture?: { skillId: string; phase: 'before' | 'after'; facts?: DamageRequest['facts'] };
  cast?: { skillId: string; delayMs: number };
}

type Entities = { characters: CharacterDefinition[]; weapons: WeaponDefinition[]; sets: ArtifactSetDefinition[] };

export function rosterEvaluation(
  entities: Entities,
  engine: typeof import('@leyline/engine'),
  onQuery?: (query: RosterReplayQuery) => void,
): { summary: { evaluated: number; compared: number } };
