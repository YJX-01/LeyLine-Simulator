import { describe, expect, it } from 'vitest';
import { artifactItemSchema, type ArtifactItem, type StatKey } from '@leyline/schema';
import { hasRecordedReference, readRecordedReference } from '../../../helpers/recorded-reference';
import { createAccount } from '../../../../src/web/src/domain/account/account';
import { accountSubstats } from '../../../../src/web/src/domain/account/account-real';
import { formatArtifactStatValue, formatExactStatValue, formatGameStat } from '../../../../src/web/src/domain/account/account-presentation';
import { previewEnkaImport } from '../../../../src/web/src/domain/imports/enka-import';
import {
  cycleUpgradeHistory,
  exactRollValue,
  formatSubstatExactTooltip,
  legalSubstatDisplayValues,
  legalUpgradeHistories,
  maxSingleSubstatRolls,
  preferredUpgradeCounts,
  reconstructArtifactDistributions,
  reconstructSubstatDistribution,
  reconstructSubstatTierUnits,
  recordedRolls,
  snapSubstatValue,
  tierUnitDisplayValues,
  tierValues,
} from '../../../../src/web/src/domain/account/artifact-rolls';

function makePiece(overrides: Partial<ArtifactItem> = {}): ArtifactItem {
  return {
    id: 'test-piece',
    setId: 'gladiatorsfinale',
    slot: 'flower',
    rarity: 5,
    level: 20,
    mainStat: 'hp',
    substats: [
      { stat: 'critRate', value: 0.062 },
      { stat: 'critDamage', value: 0.187 },
      { stat: 'attackPercent', value: 0.058 },
      { stat: 'elementalMastery', value: 23 },
    ],
    ...overrides,
  };
}

describe('artifact schema 4-tier validation', () => {
  it('accepts valid tiers tuples and backward-compatible artifacts without tiers', () => {
    const legacy = makePiece();
    expect(artifactItemSchema.safeParse(legacy).success).toBe(true);

    const recorded = makePiece({
      substats: [
        { stat: 'critRate', value: 0.0622, rolls: 2, tiers: [1, 0, 1, 0] },
        { stat: 'critDamage', value: 0.1865, rolls: 3, tiers: [1, 1, 1, 0] },
        { stat: 'attackPercent', value: 0.0583, rolls: 1, tiers: [0, 0, 0, 1] },
        { stat: 'elementalMastery', value: 23.31, rolls: 1, tiers: [0, 0, 0, 1] },
      ],
    });
    expect(artifactItemSchema.safeParse(recorded).success).toBe(true);
  });

  it('rejects empty, mismatched-roll, and level-overflow tiers tuples', () => {
    const empty = makePiece({
      substats: [{ stat: 'critRate', value: 0.062, tiers: [0, 0, 0, 0] }],
    });
    expect(artifactItemSchema.safeParse(empty).success).toBe(false);

    const mismatch = makePiece({
      substats: [{ stat: 'critRate', value: 0.062, rolls: 2, tiers: [1, 1, 1, 0] }],
    });
    expect(artifactItemSchema.safeParse(mismatch).success).toBe(false);

    const fiveStarOverflow = makePiece({
      level: 0,
      substats: [{ stat: 'critRate', value: 0.062, tiers: [1, 0, 1, 0] }],
    });
    expect(artifactItemSchema.safeParse(fiveStarOverflow).success).toBe(false);

    const fourStarOverflow = makePiece({
      rarity: 4,
      level: 4,
      substats: [
        { stat: 'critRate', value: 0.05, tiers: [1, 1, 0, 0] },
        { stat: 'critDamage', value: 0.05, tiers: [1, 0, 0, 0] },
        { stat: 'attackPercent', value: 0.042, tiers: [1, 0, 0, 0] },
      ],
    });
    expect(artifactItemSchema.safeParse(fourStarOverflow).success).toBe(false);
  });
});

describe('recordedRolls exact 4-tier restoration', () => {
  it('restores exact tiers and unrounded sums atomically when all IDs verify', () => {
    const piece = makePiece({
      substats: [
        { stat: 'defense', value: 37 },
        { stat: 'attackPercent', value: 0.111 },
        { stat: 'critDamage', value: 0.187 },
        { stat: 'elementalMastery', value: 19 },
      ],
    });
    // Affix IDs from official Enka example: DEF(18.52*2), ATK%(5.25+5.83), CD(5.44+6.22+6.99), EM(18.65).
    recordedRolls(piece, [501082, 501063, 501221, 501242, 501222, 501082, 501223, 501064]);

    expect(piece.substats[0]).toEqual({ stat: 'defense', value: 37.04, rolls: 2, tiers: [0, 2, 0, 0] });
    expect(piece.substats[1]).toEqual({ stat: 'attackPercent', value: 0.1108, rolls: 2, tiers: [0, 0, 1, 1] });
    expect(piece.substats[2]).toEqual({ stat: 'critDamage', value: 0.1865, rolls: 3, tiers: [1, 1, 1, 0] });
    expect(piece.substats[3]).toEqual({ stat: 'elementalMastery', value: 18.65, rolls: 1, tiers: [0, 1, 0, 0] });
  });

  it('leaves all substats untouched if any affix ID fails verification', () => {
    const piece = makePiece();
    const before = JSON.stringify(piece);
    // Last ID mismatches EM 23 (16.32 displays 16, not 23).
    recordedRolls(piece, [501201, 501203, 501221, 501222, 501223, 501064, 501241]);
    expect(JSON.stringify(piece)).toBe(before);

    recordedRolls(piece, [999999]);
    expect(JSON.stringify(piece)).toBe(before);
  });

  it.skipIf(!hasRecordedReference('.references/enka/uid-107590923.json'))(
    'restores Flins showcase exact substat totals matching fightPropMap',
    async () => {
      const raw = JSON.parse(readRecordedReference('.references/enka/uid-107590923.json'));
      const preview = await previewEnkaImport(raw, '107590923', createAccount());
      const flins = preview.rows.find(row => row.character.showcase?.avatarId === 10000120)!.character;
      const observed = raw.avatarInfoList.find((avatar: { avatarId: number }) => avatar.avatarId === 10000120);
      const artifacts = flins.showcase!.build.artifacts;

      for (const piece of artifacts) {
        for (const sub of piece.substats) {
          expect(sub.tiers).toBeDefined();
          expect(sub.tiers!.reduce((sum, count) => sum + count, 0)).toBe(sub.rolls);
          expect(sub.value).toBeCloseTo(exactRollValue(sub.stat, piece.rarity, sub.tiers!)!, 12);
        }
      }

      const sumStat = (stat: string) => artifacts.reduce(
        (total, piece) => total + piece.substats.filter(sub => sub.stat === stat).reduce((s, sub) => s + sub.value, 0),
        0,
      );
      expect(sumStat('elementalMastery')).toBeCloseTo(67.6, 6);
      expect(sumStat('critRate')).toBeCloseTo(0.3344, 6);
      expect(sumStat('critDamage')).toBeCloseTo(0.7692, 6);
      expect(sumStat('energyRecharge')).toBeCloseTo(0.1619, 6);
      // Observed fightPropMap[23] is 1 base + ER substats (Flins has no ER weapon/ascension/set bonus).
      expect(1 + sumStat('energyRecharge')).toBeCloseTo(observed.fightPropMap['23'], 5);
    },
  );
});

describe('4-tier distribution reconstruction', () => {
  it('resolves a unique 1-roll tier with probability 1', () => {
    const dist = reconstructSubstatDistribution('critRate', 0.039, 5, [1]);
    expect(dist).toBeDefined();
    expect(dist!.source).toBe('reconstructed');
    expect(dist!.rolls).toEqual([1]);
    expect(dist!.candidates).toHaveLength(1);
    expect(dist!.candidates[0]).toMatchObject({
      rolls: 1,
      tiers: [0, 0, 0, 1],
      value: 0.0389,
      tierUnits: 10,
      quality: 1,
      multiplicity: 1,
      probability: 1,
    });
    expect(dist!.valueRange).toEqual({ min: 0.0389, max: 0.0389, expected: 0.0389 });
    expect(dist!.qualityRange).toEqual({ min: 1, max: 1, expected: 1 });
  });

  it('computes exact multinomial weights for equal-sum collisions (5★ critRate 6.2% in 2 rolls)', () => {
    const dist = reconstructSubstatDistribution('critRate', 0.062, 5, [2]);
    expect(dist).toBeDefined();
    expect(dist!.candidates).toHaveLength(2);
    const totalProb = dist!.candidates.reduce((sum, item) => sum + item.probability, 0);
    expect(totalProb).toBeCloseTo(1, 12);

    const mixed = dist!.candidates.find(item => item.tiers.join(',') === '1,0,1,0')!;
    const doubled = dist!.candidates.find(item => item.tiers.join(',') === '0,2,0,0')!;
    expect(mixed.multiplicity).toBe(2);
    expect(doubled.multiplicity).toBe(1);
    expect(mixed.probability).toBeCloseTo(2 / 3, 12);
    expect(doubled.probability).toBeCloseTo(1 / 3, 12);
    expect(dist!.qualityRange).toEqual({ min: 0.8, max: 0.8, expected: 0.8 });
    expect(dist!.valueRange).toEqual({ min: 0.0622, max: 0.0622, expected: 0.0622 });
  });

  it('captures small value spread within fixed roll count (5★ critDamage 18.7% in 3 rolls)', () => {
    const dist = reconstructSubstatDistribution('critDamage', 0.187, 5, [3]);
    expect(dist).toBeDefined();
    expect(dist!.candidates.reduce((sum, item) => sum + item.probability, 0)).toBeCloseTo(1, 12);
    expect(dist!.valueRange.min).toBeCloseTo(0.1865, 6);
    expect(dist!.valueRange.max).toBeCloseTo(0.1866, 6);
    expect(dist!.valueRange.expected).toBeGreaterThan(0.1865);
    expect(dist!.valueRange.expected).toBeLessThan(0.1866);
  });

  it('weights cross-roll ambiguities without inflating higher roll counts', () => {
    const dist = reconstructSubstatDistribution('critDamage', 0.342, 5);
    expect(dist).toBeDefined();
    expect(dist!.rolls).toEqual([5, 6]);
    expect(dist!.candidates.reduce((sum, item) => sum + item.probability, 0)).toBeCloseTo(1, 12);
    const p5 = dist!.candidates.filter(c => c.rolls === 5).reduce((s, c) => s + c.probability, 0);
    const p6 = dist!.candidates.filter(c => c.rolls === 6).reduce((s, c) => s + c.probability, 0);
    // 5 rolls has much higher prior density at 34.2% (6.84% avg/roll) than 6 rolls (5.70% avg/roll, near min).
    expect(p5).toBeGreaterThan(p6);
  });

  it('uses recorded tiers directly and constrains unrecorded pieces jointly by level & rarity', () => {
    const recordedPiece = makePiece({
      substats: [
        { stat: 'critRate', value: 0.0622, rolls: 2, tiers: [1, 0, 1, 0] },
        { stat: 'critDamage', value: 0.187 },
        { stat: 'attackPercent', value: 0.111 },
        { stat: 'elementalMastery', value: 23 },
      ],
    });
    const dists = reconstructArtifactDistributions(recordedPiece);
    expect(dists[0]?.source).toBe('recorded');
    expect(dists[0]?.candidates).toHaveLength(1);
    expect(dists[0]?.candidates[0].tiers).toEqual([1, 0, 1, 0]);
    expect(dists[1]?.source).toBe('reconstructed');
    expect(dists[1]?.rolls).toEqual([3]);
    expect(dists[2]?.rolls).toEqual([2]);
    expect(dists[3]?.rolls).toEqual([1]);

    // 4★ +16 piece: 4 total upgrades, initial 2 or 3 substats => total rolls 6 or 7; max single substat 4.
    const fourStar = makePiece({
      rarity: 4,
      level: 16,
      substats: [
        { stat: 'critRate', value: 0.05 }, // 2 rolls in 4★: 2.18+2.80=4.98 or 2.49*2=4.98
        { stat: 'critDamage', value: 0.112 }, // 2 rolls: 5.60*2=11.2 or 4.97+6.22=11.19
        { stat: 'attackPercent', value: 0.047 }, // 1 roll: 4.66
        { stat: 'elementalMastery', value: 19 }, // 1 roll: 18.65
      ],
    });
    const fourStarDists = reconstructArtifactDistributions(fourStar);
    expect(fourStarDists.map(d => d?.rolls)).toEqual([[2], [2], [1], [1]]);
    expect(fourStarDists[0]?.candidates.every(c => c.rolls === 2)).toBe(true);
  });

  it('returns undefined for impossible substat values', () => {
    expect(reconstructSubstatDistribution('critRate', 0.08, 5, [1])).toBeUndefined();
    expect(reconstructSubstatDistribution('critRate', -0.03, 5)).toBeUndefined();
    expect(reconstructSubstatDistribution('critRate', NaN, 5)).toBeUndefined();
    const invalid = makePiece({ substats: [{ stat: 'critRate', value: 0.01 }] });
    expect(reconstructArtifactDistributions(invalid)).toEqual([undefined]);
  });
});

describe('legal display values and nearest-value snapping', () => {
  it('enumerates sorted legal display values bounded by roll count', () => {
    const oneRoll = legalSubstatDisplayValues('critRate', 5, 1);
    expect(oneRoll).toEqual([0.027, 0.031, 0.035, 0.039]);
    expect(tierValues('critRate', 5)).toEqual([0.0272, 0.0311, 0.035, 0.0389]);

    const sixRolls = legalSubstatDisplayValues('critRate', 5, 6);
    expect(sixRolls[0]).toBe(0.027);
    expect(sixRolls.at(-1)).toBe(0.233);
    expect(sixRolls.length).toBeGreaterThan(40);
  });

  it('preserves exact 4-tier sums and legal display values without snapping', () => {
    expect(snapSubstatValue('critDamage', 0.1865, 5, 6)).toEqual({ value: 0.1865, snapped: false });
    expect(snapSubstatValue('critDamage', 0.187, 5, 6)).toEqual({ value: 0.187, snapped: false });
    expect(snapSubstatValue('critDamage', 0.054000000000000006, 5, 6)).toEqual({ value: 0.054, snapped: false });
  });

  it('snaps invalid values to the nearest legal display value bounded by level and breaks ties smaller', () => {
    // 5★ critDamage 8.0% is illegal (gap between 1-roll max 7.8% and 2-roll min 10.9%) -> snaps to 7.8%.
    expect(snapSubstatValue('critDamage', 0.08, 5, maxSingleSubstatRolls(5, 20))).toEqual({ value: 0.078, snapped: true });
    // 5★ critDamage 18.6% is illegal (nearest is 18.7%) -> snaps to 18.7%.
    expect(snapSubstatValue('critDamage', 0.186, 5, maxSingleSubstatRolls(5, 20))).toEqual({ value: 0.187, snapped: true });
    // At +0, max single substat roll is 1 -> 5.0% critRate snaps to 1-roll cap 3.9%.
    expect(snapSubstatValue('critRate', 0.05, 5, maxSingleSubstatRolls(5, 0))).toEqual({ value: 0.039, snapped: true });
    // 4★ at +16 has max 4 rolls.
    expect(maxSingleSubstatRolls(4, 16)).toBe(4);
    expect(snapSubstatValue('critRate', 0.2, 4, maxSingleSubstatRolls(4, 16))).toEqual({ value: 0.124, snapped: true });
    // Tie-break to smaller value: 5★ EM at +0 has [16, 19, 21, 23]; 20 is equidistant from 19 and 21 -> 19.
    expect(snapSubstatValue('elementalMastery', 20, 5, 1)).toEqual({ value: 19, snapped: true });
  });

  it('returns undefined for non-positive or non-finite inputs', () => {
    expect(snapSubstatValue('critRate', 0, 5)).toBeUndefined();
    expect(snapSubstatValue('critRate', -0.05, 5)).toBeUndefined();
    expect(snapSubstatValue('critRate', NaN, 5)).toBeUndefined();
  });
});

describe('half-value rounding, tierUnits corner cases, and exact tooltips', () => {
  it('accepts exact half-way sums (62.5) against both banker-rounded Enka (62) and UI half-up (63)', () => {
    const enkaHalf = makePiece({ substats: [{ stat: 'defense', value: 62 }] });
    recordedRolls(enkaHalf, [501082, 501083, 501084]);
    expect(enkaHalf.substats[0]).toEqual({ stat: 'defense', value: 62.5, rolls: 3, tiers: [0, 1, 1, 1] });

    const uiHalf = makePiece({ substats: [{ stat: 'defense', value: 63 }] });
    recordedRolls(uiHalf, [501082, 501083, 501084]);
    expect(uiHalf.substats[0]).toEqual({ stat: 'defense', value: 62.5, rolls: 3, tiers: [0, 1, 1, 1] });

    // Non-half 62.49 (0+0+3+0) must NOT match UI 63, and 63.5 (not a 63 half) must NOT match 63.
    const nearMiss = makePiece({ substats: [{ stat: 'defense', value: 63 }] });
    recordedRolls(nearMiss, [501083, 501083, 501083]);
    expect(nearMiss.substats[0].tiers).toBeUndefined();
    expect(nearMiss.substats[0].value).toBe(63);

    const wrongHalf = makePiece({ substats: [{ stat: 'hp', value: 239 }] });
    recordedRolls(wrongHalf, [501021]); // 209.13 !== 239
    expect(wrongHalf.substats[0].tiers).toBeUndefined();
  });

  it.skipIf(!hasRecordedReference('.references/enka/uid-107590923.json'))(
    'restores all 60/60 showcase pieces including avatar 10000116 half-value 62.5 DEF sands',
    async () => {
      const raw = JSON.parse(readRecordedReference('.references/enka/uid-107590923.json'));
      const preview = await previewEnkaImport(raw, '107590923', createAccount());
      expect(preview.rows).toHaveLength(12);

      let pieceCount = 0;
      for (const row of preview.rows) {
        for (const piece of row.character.showcase!.build.artifacts) {
          pieceCount++;
          for (const sub of piece.substats) {
            expect(sub.tiers).toBeDefined();
            expect(sub.rolls).toBe(sub.tiers!.reduce((sum, count) => sum + count, 0));
          }
        }
      }
      expect(pieceCount).toBe(60);

      const ineffa = preview.rows.find(row => row.character.showcase?.avatarId === 10000116)!.character;
      const observed = raw.avatarInfoList.find((avatar: { avatarId: number }) => avatar.avatarId === 10000116);
      const sands = ineffa.showcase!.build.artifacts.find(piece => piece.slot === 'sands')!;
      expect(sands.substats[0]).toEqual({ stat: 'defense', value: 62.5, rolls: 3, tiers: [0, 1, 1, 1] });
      expect(sands.substats[0].value).toBeCloseTo(observed.fightPropMap['8'], 5);
    },
  );

  it('establishes an exhaustive displayValue -> tierUnits bijection and bounds cross-roll overlaps', () => {
    for (const rarity of [4, 5] as const) {
      for (const stat of accountSubstats as readonly StatKey[]) {
        const values = legalSubstatDisplayValues(stat, rarity);
        expect(values.length).toBeGreaterThan(20);
        for (const val of values) {
          const dist = reconstructSubstatDistribution(stat, val, rarity);
          expect(dist).toBeDefined();
          const unit = reconstructSubstatTierUnits(stat, val, rarity);
          expect(unit).toBeDefined();
          expect(dist!.tierUnits).toBe(unit);
          expect(dist!.candidates.every(c => c.tierUnits === unit)).toBe(true);
          expect(dist!.rolls.length).toBeLessThanOrEqual(2);
          if (dist!.rolls.length === 2) {
            expect(dist!.rolls[1] - dist!.rolls[0]).toBe(1);
            expect(dist!.rolls[0]).toBeGreaterThanOrEqual(3);
          }
        }
      }
    }
  });

  it('handles tierUnits splitting into two display values that disambiguate roll counts', () => {
    // 5★ critRate u = 50: 0.194 (6 rolls, 8 multisets) vs 0.195 (5 rolls max [0,0,0,5]).
    expect(tierUnitDisplayValues('critRate', 5, 50)).toEqual([0.194, 0.195]);
    const crHigh = reconstructSubstatDistribution('critRate', 0.195, 5)!;
    expect(crHigh.tierUnits).toBe(50);
    expect(crHigh.rolls).toEqual([5]);
    expect(crHigh.candidates).toHaveLength(1);
    expect(crHigh.candidates[0].tiers).toEqual([0, 0, 0, 5]);
    const crLow = reconstructSubstatDistribution('critRate', 0.194, 5)!;
    expect(crLow.tierUnits).toBe(50);
    expect(crLow.rolls).toEqual([6]);
    expect(crLow.candidates).toHaveLength(8);

    // 5★ critDamage u = 37: 0.287 (unique 4 rolls [0,0,3,1]) vs 0.288 (4 or 5 rolls).
    expect(tierUnitDisplayValues('critDamage', 5, 37)).toEqual([0.287, 0.288]);
    const cdLow = reconstructSubstatDistribution('critDamage', 0.287, 5)!;
    expect(cdLow.rolls).toEqual([4]);
    expect(cdLow.candidates).toHaveLength(1);
    expect(cdLow.candidates[0].tiers).toEqual([0, 0, 3, 1]);
    expect(reconstructSubstatDistribution('critDamage', 0.288, 5)!.rolls).toEqual([4, 5]);

    // 5★ defense u = 27: 62 ([0,0,3,0] = 62.49) vs 63 (62.5 across 2 combinations).
    expect(tierUnitDisplayValues('defense', 5, 27)).toEqual([62, 63]);
    expect(reconstructSubstatDistribution('defense', 62, 5)!.candidates.map(c => c.tiers)).toEqual([[0, 0, 3, 0]]);
    expect(reconstructSubstatDistribution('defense', 63, 5)!.candidates.map(c => c.tiers)).toEqual([
      [0, 1, 1, 1],
      [1, 0, 0, 2],
    ]);
  });

  it('captures 3-vs-4 boundaries and 9-sequence 5-vs-6 peaks (u = 48)', () => {
    // 3 vs 4 overlap on 5★ critRate 10.9% (u = 28) and 4★ critRate 9.3% (u = 30).
    expect(reconstructSubstatDistribution('critRate', 0.109, 5)!.rolls).toEqual([3, 4]);
    expect(reconstructSubstatDistribution('critRate', 0.1089, 5)!.rolls).toEqual([3]);
    expect(reconstructSubstatDistribution('critRate', 0.1088, 5)!.rolls).toEqual([4]);
    expect(reconstructSubstatDistribution('critRate', 0.093, 4)!.rolls).toEqual([3, 4]);

    // 9-sequence peak at u = 48: 5★ critDamage 37.3% shares exact 0.373 across 5 and 6 rolls,
    // whereas 5★ critRate 18.7% separates 5 rolls (0.1867) from 6 rolls (0.1866).
    const cdPeak = reconstructSubstatDistribution('critDamage', 0.373, 5)!;
    expect(cdPeak.tierUnits).toBe(48);
    expect(cdPeak.rolls).toEqual([5, 6]);
    expect(cdPeak.candidates).toHaveLength(9);
    expect(cdPeak.candidates.filter(c => c.rolls === 5)).toHaveLength(2);
    expect(cdPeak.candidates.filter(c => c.rolls === 6)).toHaveLength(7);
    expect(reconstructSubstatDistribution('critDamage', 0.373, 5)!.rolls).toEqual([5, 6]);

    const crPeak = reconstructSubstatDistribution('critRate', 0.187, 5)!;
    expect(crPeak.tierUnits).toBe(48);
    expect(crPeak.candidates).toHaveLength(9);
    expect(reconstructSubstatDistribution('critRate', 0.1867, 5)!.rolls).toEqual([5]);
    expect(reconstructSubstatDistribution('critRate', 0.1866, 5)!.rolls).toEqual([6]);
  });

  it('resolves whole-artifact swapped-roll branches and tie-breaks toward smaller counts', () => {
    const piece = makePiece({
      substats: [
        { stat: 'critRate', value: 0.109 }, // 3 or 4 rolls (2 or 3 upgrades)
        { stat: 'critDamage', value: 0.218 }, // 3 or 4 rolls (2 or 3 upgrades)
        { stat: 'energyRecharge', value: 0.058 }, // 1 roll (0 upgrades)
        { stat: 'elementalMastery', value: 19 }, // 1 roll (0 upgrades)
      ],
    });
    expect(legalUpgradeHistories(piece)).toEqual([
      [2, 2, 0, 0],
      [2, 3, 0, 0],
      [3, 2, 0, 0],
    ]);
    expect(preferredUpgradeCounts(piece).map(c => c?.min)).toEqual([2, 2, 0, 0]);
    expect(cycleUpgradeHistory(piece, 0)).toBe(true);
    expect(piece.substats.map(sub => sub.rolls)).toEqual([4, 3, 1, 1]);
  });

  it('formats exact stat values, full-digit artifact values, and hover tooltips for recorded, reconstructed, and fallback states', () => {
    expect(formatArtifactStatValue('attackPercent', 0.11)).toBe('11.0%');
    expect(formatArtifactStatValue('defense', 37)).toBe('37');
    expect(formatArtifactStatValue('critDamage', 0.1865)).toBe('18.65%');
    expect(formatArtifactStatValue('defense', 37.04)).toBe('37.04');
    expect(formatArtifactStatValue('defense', 62.5)).toBe('62.5');
    expect(formatArtifactStatValue('elementalMastery', 186.5)).toBe('186.5');

    expect(formatExactStatValue('critDamage', 0.1865)).toBe('18.65%');
    expect(formatExactStatValue('defense', 62.5)).toBe('62.5');
    expect(formatExactStatValue('critRate', 0.054000000000000006)).toBe('5.4%');

    expect(formatGameStat('critDamage', 0.1865)).toBe('18.7%');
    expect(formatGameStat('defense', 37.04)).toBe('37');
    expect(formatGameStat('defense', 62.5)).toBe('63');
    expect(formatGameStat('elementalMastery', 186.5)).toBe('187');
    expect(formatGameStat('critRate', 0.1405)).toBe('14.1%');

    const recorded = makePiece({
      substats: [
        { stat: 'critDamage', value: 0.1865, rolls: 3, tiers: [1, 1, 1, 0] },
        { stat: 'critRate', value: 0.062 },
        { stat: 'attackPercent', value: 0.111 },
        { stat: 'elementalMastery', value: 23 },
      ],
    });
    const recordedDist = reconstructArtifactDistributions(recorded)[0]!;
    expect(formatSubstatExactTooltip('critDamage', 0.1865, 5, recordedDist)).toBe(
      '精确值 18.65%，满档2.4倍（1档×1+2档×1+3档×1）',
    );

    const uniqueVal = reconstructSubstatDistribution('critRate', 0.062, 5, [2])!;
    expect(formatSubstatExactTooltip('critRate', 0.062, 5, uniqueVal)).toBe(
      '保存值 6.2%，满档1.6倍',
    );

    const spreadVal = reconstructSubstatDistribution('critDamage', 0.187, 5, [3])!;
    expect(formatSubstatExactTooltip('critDamage', 0.187, 5, spreadVal)).toBe(
      '保存值 18.7%，满档2.4倍',
    );

    const manualExact = reconstructSubstatDistribution('critDamage', 0.1865, 5, [3])!;
    expect(formatSubstatExactTooltip('critDamage', 0.1865, 5, manualExact)).toBe(
      '保存值 18.65%，满档2.4倍',
    );

    expect(formatSubstatExactTooltip('critDamage', 0.187, 5)).toBe('保存值 18.7%');
  });
});
