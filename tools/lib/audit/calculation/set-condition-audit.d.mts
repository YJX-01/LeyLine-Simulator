import type { ArtifactSetDefinition, CharacterDefinition, WeaponDefinition } from '@leyline/schema';

export function auditSetConditions(
  entities: { characters: CharacterDefinition[]; weapons: WeaponDefinition[]; sets: ArtifactSetDefinition[] },
  engine: typeof import('@leyline/engine'),
): {
  rows: { entity: string; actual: number | null; expected: number | null; issue?: string }[];
  summary: { setConditionScenarios: number; setConditionFailures: number };
};
