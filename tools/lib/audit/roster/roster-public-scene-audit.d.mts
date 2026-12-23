import type { ArtifactSetDefinition, CalculationFact, CharacterDefinition, WeaponDefinition } from '@leyline/schema';

type Entities = { characters: CharacterDefinition[]; weapons: WeaponDefinition[]; sets: ArtifactSetDefinition[] };

export function auditPublicScenes(entities: Entities, engine: typeof import('@leyline/engine')): {
  rows: {
    entity: string;
    target: string;
    probe?: string;
    expectedDelta?: number;
    expected?: number | null;
    input?: Record<string, CalculationFact>;
    recipient?: string;
    category?: string;
    onField?: boolean;
    timeMs?: number;
  }[];
};
