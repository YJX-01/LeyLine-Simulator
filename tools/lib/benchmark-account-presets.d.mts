import type { CharacterDefinition, StatKey } from '@leyline/schema';

export interface BenchmarkArchetype {
  stats: StatKey[];
  rolls: Record<string, number>;
}

export interface BenchmarkPreset {
  weapon: string;
  set: string | [string, string];
  sands: StatKey;
  goblet: StatKey;
  circlet: StatKey | 'critAuto';
  archetype: string;
}

export interface BenchmarkTeamSpec {
  id: string;
  name: string;
  members: string[];
}

export const ARCHETYPES: Record<string, BenchmarkArchetype>;
export const SET_CR_BONUSES: Record<string, number>;
export const CHARACTER_BUILD_PRESETS: Record<string, BenchmarkPreset>;
export const BENCHMARK_TEAMS: BenchmarkTeamSpec[];
export function resolveCharacterPreset(character: Pick<CharacterDefinition, 'id' | 'identity'>): BenchmarkPreset;
