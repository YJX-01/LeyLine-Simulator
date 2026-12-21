import type { CalculationBinding } from './binding';

export type FactDeclaration = Omit<Extract<CalculationBinding, { kind: 'fact' }>, 'kind' | 'key'>;
export type FactDeclarations = Readonly<Record<string, FactDeclaration>>;

const actorFlag: FactDeclaration = { scope: 'owner', type: { kind: 'boolean' } };
const targetFlag: FactDeclaration = { scope: 'target', type: { kind: 'boolean' } };
// Kept local to avoid indirect type cycles through hit-bindings -> character-metadata.
const absorbedElements = ['pyro', 'hydro', 'electro', 'cryo'] as const;
export const partyInfusionFact = 'partyInfusion' as const;
export const partyInfusionElements = ['pyro', 'hydro', 'cryo'] as const;
export type PartyInfusionElement = typeof partyInfusionElements[number];

export const commonCombatFacts: Readonly<Record<string, FactDeclaration>> = Object.freeze({
  onField: actorFlag,
  shielded: actorFlag,
  incomingShieldElement: { scope: 'query', type: { kind: 'enum', values: ['physical', 'anemo', 'geo', 'electro', 'hydro', 'pyro', 'cryo', 'dendro'] } },
  autumnPlatform: { scope: 'owner', type: { kind: 'enum', values: ['none', 'pyro', 'cryo'] } },
  nearbyEnemies: { scope: 'owner', type: { kind: 'quantity', unit: 'count' } },
  'deathmatch.enemiesAtUpdate': { scope: 'owner', type: { kind: 'quantity', unit: 'count' } },
  enemyDefeated: { scope: 'query', type: { kind: 'boolean' } },
  weaponTriggeredOffField: { scope: 'source-event', type: { kind: 'boolean' } },
  targetsDamaged: { scope: 'query', type: { kind: 'quantity', unit: 'count' } },
  targetsHit: { scope: 'query', type: { kind: 'quantity', unit: 'count' } },
  criticalTargets: { scope: 'query', type: { kind: 'quantity', unit: 'count' } },
  triggerRoll: { scope: 'query', type: { kind: 'quantity', unit: 'scalar' } },
  currentEnergy: { scope: 'owner', type: { kind: 'quantity', unit: 'energy' } },
  skillCooldownRemaining: { scope: 'owner', type: { kind: 'quantity', unit: 'milliseconds' } },
  skillCooldownBeforeResetMs: { scope: 'query', type: { kind: 'quantity', unit: 'milliseconds' } },
  radiance: { scope: 'owner', type: { kind: 'enum', values: ['none', 'stellar-conduct', 'stellar-swirl'] } },
  fullMoonsign: { scope: 'team', type: { kind: 'boolean' } },
  firstMoonsign: { scope: 'team', type: { kind: 'boolean' } },
  hexereiSecretRite: { scope: 'team', type: { kind: 'boolean' } },
  threeTeamElements: { scope: 'team', type: { kind: 'boolean' } },
  frostglow: { scope: 'query', type: { kind: 'quantity', unit: 'count' } },
  absorbedElement: { scope: 'query', type: { kind: 'enum', values: ['none', ...absorbedElements] } },
  [partyInfusionFact]: { scope: 'query', type: { kind: 'enum', values: ['none', ...partyInfusionElements] } },
  strikingHand: { scope: 'query', type: { kind: 'enum', values: ['left', 'right'] } },
  stellarAttachments: { scope: 'query', type: { kind: 'quantity', unit: 'count' } },
  hpRatio: { scope: 'owner', type: { kind: 'quantity', unit: 'scalar' } },
  targetHpRatio: { scope: 'target', type: { kind: 'quantity', unit: 'scalar' } },
  'aura.frozen': targetFlag,
  'aura.hydro': targetFlag,
  'aura.pyro': targetFlag,
  'aura.electro': targetFlag,
  'aura.cryo': targetFlag,
});

export function combatFactDeclaration(facts: FactDeclarations | undefined, key: string): FactDeclaration | undefined {
  const field = Object.hasOwn(commonCombatFacts, key)
    ? commonCombatFacts[key]
    : facts && Object.hasOwn(facts, key)
      ? facts[key]
      : undefined;
  return field && { scope: field.scope, type: field.type };
}
