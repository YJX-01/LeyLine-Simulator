export type MarginalStatKey =
  | 'critRate'
  | 'critDamage'
  | 'attackPercent'
  | 'hpPercent'
  | 'defensePercent'
  | 'elementalMastery'
  | 'energyRecharge'
  | 'attack'
  | 'hp'
  | 'defense';

export type RollTierMode = 'average' | 'max';

/** Standard 5-star artifact substat roll step sizes (average and max roll). */
export const STANDARD_FIVE_STAR_ROLL_STEPS: Readonly<Record<RollTierMode, Readonly<Record<MarginalStatKey, number>>>> = Object.freeze({
  average: Object.freeze({
    critRate: 0.03305,
    critDamage: 0.06605,
    attackPercent: 0.04955,
    hpPercent: 0.04955,
    defensePercent: 0.06195,
    elementalMastery: 19.815,
    energyRecharge: 0.05505,
    attack: 16.535,
    hp: 253.94,
    defense: 19.675,
  }),
  max: Object.freeze({
    critRate: 0.0389,
    critDamage: 0.0777,
    attackPercent: 0.0583,
    hpPercent: 0.0583,
    defensePercent: 0.0729,
    elementalMastery: 23.31,
    energyRecharge: 0.0648,
    attack: 19.45,
    hp: 298.75,
    defense: 23.15,
  }),
});
