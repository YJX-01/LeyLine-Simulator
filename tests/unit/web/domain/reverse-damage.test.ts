import { beforeAll, describe, expect, it } from 'vitest';
import {
  DATA_VERSION,
  getArtifactMain,
  getArtifactSet,
  getBuildSources,
  getCharacter,
  getReactionCalculationBundle,
  getWeapon,
} from '@leyline/game-data';
import { evaluateTimeline } from '@leyline/engine';
import {
  DEFAULT_COMBAT_BASELINE,
  characterHitRef,
  putHitFact,
  type Build,
  type CalculationBundle,
  type StatKey,
} from '@leyline/schema';
import {
  collectTeamReverseBuffCards,
  estimateReverseSearchSpace,
  runReverseDamageSearch,
} from '../../../../src/web/src/domain/analysis/reverse-damage';
import {
  applyCalculatorBuffs,
  calculatorBuffChoices,
  calculatorCritProject,
  emptyDamageRequest,
  enableCalculatorBuff,
  prepareCalculatorEvaluationProject,
  reconcileCalculatorHitState,
  resolveBuffSelection,
} from '../../../../src/web/src/domain/calculator';
import { addActorFromBuild, defaultEnemy } from '../../../../src/web/src/domain/workbench/project-mutations';
import { createEmptyProject } from '../../../../src/web/src/domain/workbench/project-mutations';

let artifactMain: Awaited<ReturnType<typeof getArtifactMain>>;
let buildSources: Awaited<ReturnType<typeof getBuildSources>>;
let reactionRules: CalculationBundle;

beforeAll(async () => {
  [artifactMain, buildSources, reactionRules] = await Promise.all([
    getArtifactMain(),
    getBuildSources(),
    getReactionCalculationBundle(),
  ]);
});

async function makeBuild(
  characterId: string,
  weaponId: string,
  options: {
    setIds?: string[];
    artifacts?: Build['artifacts'];
    constellation?: number;
    refinement?: number;
  } = {},
): Promise<Build> {
  const [character, weapon, sets] = await Promise.all([
    getCharacter(characterId),
    getWeapon(weaponId),
    Promise.all((options.setIds ?? []).map(id => getArtifactSet(id))),
  ]);
  return {
    kind: 'calculation-build',
    ...buildSources,
    dataVersion: DATA_VERSION,
    character,
    weapon,
    sets,
    artifacts: options.artifacts ?? [],
    artifactMain,
    level: 90,
    ascension: 6,
    constellation: options.constellation ?? 0,
    talents: { normal: 9, skill: 9, burst: 9 },
    weaponLevel: weapon.rarity >= 3 ? 90 : 70,
    weaponAscension: weapon.rarity >= 3 ? 6 : 4,
    refinement: options.refinement ?? 1,
  };
}

function makeArtifact(
  id: string,
  slot: Build['artifacts'][number]['slot'],
  setId: string,
  mainStat: StatKey,
  substats: { stat: StatKey; value: number }[] = [],
): Build['artifacts'][number] {
  return {
    id,
    slot,
    setId,
    rarity: 5,
    level: 20,
    mainStat,
    substats,
    inventory: null,
    sourceRefs: [],
  };
}

describe('reverse damage solver', () => {
  it('infers hit type, reaction, crit state, and teammate buffs from an observed damage number', async () => {
    const xianglingArtifacts: Build['artifacts'] = [
      makeArtifact('xl-f', 'flower', 'emblemofseveredfate', 'hp', [
        { stat: 'critRate', value: 0.066 },
        { stat: 'critDamage', value: 0.194 },
        { stat: 'elementalMastery', value: 42 },
      ]),
      makeArtifact('xl-p', 'plume', 'emblemofseveredfate', 'attack', [
        { stat: 'critDamage', value: 0.14 },
        { stat: 'energyRecharge', value: 0.162 },
      ]),
      makeArtifact('xl-s', 'sands', 'emblemofseveredfate', 'energyRecharge', [
        { stat: 'critRate', value: 0.097 },
        { stat: 'critDamage', value: 0.132 },
      ]),
      makeArtifact('xl-g', 'goblet', 'emblemofseveredfate', 'pyroBonus', [
        { stat: 'critDamage', value: 0.21 },
        { stat: 'attackPercent', value: 0.099 },
      ]),
      makeArtifact('xl-c', 'circlet', 'emblemofseveredfate', 'critRate', [
        { stat: 'critDamage', value: 0.202 },
        { stat: 'elementalMastery', value: 37 },
      ]),
    ];

    const bennettArtifacts: Build['artifacts'] = [
      makeArtifact('bn-f', 'flower', 'noblesseoblige', 'hp'),
      makeArtifact('bn-p', 'plume', 'noblesseoblige', 'attack'),
      makeArtifact('bn-s', 'sands', 'noblesseoblige', 'energyRecharge'),
      makeArtifact('bn-g', 'goblet', 'noblesseoblige', 'hpPercent'),
      makeArtifact('bn-c', 'circlet', 'noblesseoblige', 'healingBonus'),
    ];

    const [xianglingBuild, bennettBuild] = await Promise.all([
      makeBuild('xiangling', 'thecatch', {
        setIds: ['emblemofseveredfate'],
        artifacts: xianglingArtifacts,
        constellation: 6,
        refinement: 5,
      }),
      makeBuild('bennett', 'aquilafavonia', {
        setIds: ['noblesseoblige'],
        artifacts: bennettArtifacts,
        constellation: 5,
        refinement: 1,
      }),
    ]);

    const project = createEmptyProject();
    project.combatBaseline = { ...DEFAULT_COMBAT_BASELINE };
    project.enemy = defaultEnemy(100);
    project.reactionRules = reactionRules;
    const xlId = addActorFromBuild(project, xianglingBuild);
    addActorFromBuild(project, bennettBuild);

    // Compute a real ground-truth observed damage: Pyronado hit + Vaporize + Critical + Bennett Q + Noblesse 4pc.
    const burstTalent = xianglingBuild.character.talents.find(t => t.category === 'burst')!;
    const pyronadoHit = burstTalent.hits.find(h => h.name.includes('旋火轮')) ?? burstTalent.hits.at(-1)!;
    const ref = characterHitRef(xianglingBuild.character, pyronadoHit.id);
    const groundProject = structuredClone(project);
    const groundDamage = emptyDamageRequest();
    groundDamage.hit = ref;
    groundDamage.crit = 'critical';
    groundDamage.reaction = { type: 'vaporize', trigger: 'record-owner' };
    groundProject.timeline.push({ id: 'gt', actor: xlId, kind: 'damage', timeMs: 0, order: 0, damage: groundDamage });

    const rec = reconcileCalculatorHitState(groundProject, xlId, groundDamage, 0, 'gt');
    const choices = calculatorBuffChoices(rec.project, xlId, rec.damage, 0, 'gt');
    const changes = new Map<string, boolean>();
    const bennettBuff = choices.find(c => c.effect.id.includes('bennett.inspiration'));
    const noblesseBuff = choices.find(c => c.effect.id.includes('noblesseoblige'));
    expect(bennettBuff, `available choices: ${choices.map(c => `${c.source}:${c.effect.id}:${c.category}:${c.relevant}`).join(', ')}`).toBeDefined();
    expect(noblesseBuff).toBeDefined();
    for (const targetBuff of [bennettBuff!, noblesseBuff!]) {
      enableCalculatorBuff(targetBuff, rec.damage, {}, xlId);
      changes.set(targetBuff.id, true);
    }
    const resolved = resolveBuffSelection(choices, rec.damage, {}, xlId, changes);
    const applied = applyCalculatorBuffs(rec.project, rec.damage, choices, resolved, 0, 'gt');
    rec.damage.effectApplications = applied.applications;
    applied.project.timeline[0].damage = rec.damage;
    const prepared = prepareCalculatorEvaluationProject(applied.project, xlId, 'gt');
    const critProj = calculatorCritProject(prepared, 'gt', 'critical');
    const gtValue = evaluateTimeline(critProj).points.find(p => p.id === 'gt')?.value;
    expect(gtValue).toBeTypeOf('number');

    const observedDamage = Math.round(gtValue!);

    // Run reverse damage search without tolerance or hit/reaction/crit/buff hints!
    const result = runReverseDamageSearch({
      project,
      actorId: xlId,
      maxResults: 6,
      options: {
        targetDamage: observedDamage,
        critFilter: 'any',
        includeStandaloneReactions: false,
        buffConstraints: {},
        enableBinarySearchStacks: true,
      },
    });

    expect(result.status).toBe('completed');
    expect(result.matches.length).toBeGreaterThan(0);
    expect(result.matches.length).toBeLessThanOrEqual(6);
    for (let i = 1; i < result.matches.length; i++) {
      expect(result.matches[i].absDelta).toBeGreaterThanOrEqual(result.matches[i - 1].absDelta - 1e-6);
    }

    const best = result.matches[0];
    expect(best.hitChoice?.ref.hitId).toBe(pyronadoHit.id);
    expect(best.reaction).toBe('vaporize');
    expect(best.crit).toBe('critical');
    expect(best.activeBuffs.some(b => b.source === '班尼特')).toBe(true);
    expect(best.activeBuffs.some(b => b.title.includes('宗室'))).toBe(true);
    expect(best.absDelta).toBeLessThanOrEqual(1);

    // Returned CalculatorDocument must re-evaluate cleanly to the exact same value.
    const reEval = evaluateTimeline(best.document.project).points.find(p => p.id === best.document.recordId)?.value;
    expect(reEval).toBeCloseTo(best.predictedDamage, 4);

    // Even when target damage is offset (no exact hit), Top-K still returns best + up to 5 alternatives ranked by distance.
    const approxResult = runReverseDamageSearch({
      project,
      actorId: xlId,
      maxResults: 6,
      options: {
        targetDamage: observedDamage + 350,
        critFilter: 'critical',
        includeStandaloneReactions: false,
        damageGroups: ['burst'],
        reactions: ['vaporize'],
        buffConstraints: {},
        enableBinarySearchStacks: true,
      },
    });
    expect(approxResult.matches.length).toBeGreaterThan(0);
    expect(approxResult.matches.length).toBeLessThanOrEqual(6);
    for (let i = 1; i < approxResult.matches.length; i++) {
      expect(approxResult.matches[i].absDelta).toBeGreaterThanOrEqual(approxResult.matches[i - 1].absDelta - 1e-6);
    }

    // Manually locking known conditions must strictly shrink the estimated search space.
    const unconstrained = estimateReverseSearchSpace({
      project,
      actorId: xlId,
      options: {
        targetDamage: observedDamage,
        critFilter: 'any',
        includeStandaloneReactions: false,
        buffConstraints: {},
        enableBinarySearchStacks: true,
      },
    });
    const { cards } = collectTeamReverseBuffCards(project, xlId);
    const bnCard = cards.find(c => c.primary.source === '班尼特' && c.primary.category === 'character');
    expect(bnCard).toBeDefined();
    const constrained = estimateReverseSearchSpace({
      project,
      actorId: xlId,
      options: {
        targetDamage: observedDamage,
        critFilter: 'critical',
        includeStandaloneReactions: false,
        damageGroups: ['burst'],
        reactions: ['vaporize'],
        buffConstraints: {
          [bnCard!.key]: { cardKey: bnCard!.key, state: 'on' },
        },
        enableBinarySearchStacks: true,
      },
    });
    expect(constrained.estimatedCombinations).toBeLessThan(unconstrained.estimatedCombinations);
    expect(constrained.scenarioCount).toBeLessThan(unconstrained.scenarioCount);
  }, 30000);

  it('binary-searches intermediate stack counts for large-range stackable buffs like Furina Fanfare', async () => {
    const [furinaBuild, bennettBuild] = await Promise.all([
      makeBuild('furina', 'splendoroftranquilwaters', {
        setIds: ['goldentroupe'],
        artifacts: [
          makeArtifact('fu-f', 'flower', 'goldentroupe', 'hp', [{ stat: 'critDamage', value: 0.2 }]),
          makeArtifact('fu-p', 'plume', 'goldentroupe', 'attack', [{ stat: 'hpPercent', value: 0.15 }]),
          makeArtifact('fu-s', 'sands', 'goldentroupe', 'hpPercent'),
          makeArtifact('fu-g', 'goblet', 'goldentroupe', 'hpPercent'),
          makeArtifact('fu-c', 'circlet', 'goldentroupe', 'critDamage'),
        ],
        constellation: 0,
      }),
      makeBuild('bennett', 'aquilafavonia', { constellation: 0 }),
    ]);

    const project = createEmptyProject();
    project.combatBaseline = { ...DEFAULT_COMBAT_BASELINE };
    project.enemy = defaultEnemy(100);
    const furinaId = addActorFromBuild(project, furinaBuild);
    addActorFromBuild(project, bennettBuild);

    const skillTalent = furinaBuild.character.talents.find(t => t.category === 'skill')!;
    const hit = skillTalent.hits[0];
    const ref = characterHitRef(furinaBuild.character, hit.id);

    // Find Furina's burst fanfare buff card (max 300 points).
    const { cards } = collectTeamReverseBuffCards(project, furinaId, { kind: 'hit', hitRef: ref, hitId: hit.id });
    const fanfareCard = cards.find(c => c.primary.controls.fields.some(f => f.key === 'furina.fanfarePoints'));
    expect(fanfareCard).toBeDefined();

    // Generate ground truth with exact Fanfare = 173 points and all other unknown buffs OFF.
    const gtProject = structuredClone(project);
    const gtDamage = emptyDamageRequest();
    gtDamage.hit = ref;
    gtDamage.crit = 'critical';
    gtDamage.reaction = 'none';
    gtProject.timeline.push({ id: 'gt-fu', actor: furinaId, kind: 'damage', timeMs: 0, order: 0, damage: gtDamage });
    const rec = reconcileCalculatorHitState(gtProject, furinaId, gtDamage, 0, 'gt-fu');
    const choices = calculatorBuffChoices(rec.project, furinaId, rec.damage, 0, 'gt-fu');
    const fanfareChoice = choices.find(c => c.id === fanfareCard!.primary.id)!;
    const changes = new Map<string, boolean>();
    enableCalculatorBuff(fanfareChoice, rec.damage, {}, furinaId);
    putHitFact(
      rec.damage.facts ??= [],
      { kind: 'actor', id: furinaId },
      'furina.fanfarePoints',
      { kind: 'quantity', unit: 'scalar', value: 173 },
      'explicit',
    );
    changes.set(fanfareChoice.id, true);
    const resolved = resolveBuffSelection(choices, rec.damage, {}, furinaId, changes);
    const applied = applyCalculatorBuffs(rec.project, rec.damage, choices, resolved, 0, 'gt-fu');
    rec.damage.effectApplications = applied.applications;
    applied.project.timeline[0].damage = rec.damage;
    const prepared = prepareCalculatorEvaluationProject(applied.project, furinaId, 'gt-fu');
    const critProj = calculatorCritProject(prepared, 'gt-fu', 'critical');
    const gtValue = evaluateTimeline(critProj).points.find(p => p.id === 'gt-fu')?.value!;
    expect(gtValue).toBeGreaterThan(0);

    // Lock all other non-inherent cards OFF so we specifically test binary search of Fanfare points!
    const constraints: Record<string, { cardKey: string; state: 'off' | 'on' | 'unknown' }> = {};
    for (const card of cards) {
      if (card.key !== fanfareCard!.key && !(card.inherent && card.checked)) {
        constraints[card.key] = { cardKey: card.key, state: 'off' };
      }
    }

    const reverseResult = runReverseDamageSearch({
      project,
      actorId: furinaId,
      lockedHit: { kind: 'hit', hitRef: ref, hitId: hit.id },
      options: {
        targetDamage: Math.round(gtValue),
        critFilter: 'critical',
        includeStandaloneReactions: false,
        reactions: ['none'],
        buffConstraints: constraints,
        enableBinarySearchStacks: true,
      },
    });

    expect(reverseResult.matches.length).toBeGreaterThan(0);
    const best = reverseResult.matches[0];
    expect(best.activeBuffs.some(b => b.cardKey === fanfareCard!.key && b.stackSummary === '173点')).toBe(true);
    expect(best.absDelta).toBeLessThanOrEqual(1.5);
  });

  it('progresses smoothly past 25% and finishes quickly on a full 4-character team', async () => {
    const [xianglingBuild, bennettBuild, kazuhaBuild, furinaBuild] = await Promise.all([
      makeBuild('xiangling', 'thecatch', {
        setIds: ['emblemofseveredfate'],
        artifacts: [
          makeArtifact('xl4-f', 'flower', 'emblemofseveredfate', 'hp', [{ stat: 'critDamage', value: 0.2 }]),
          makeArtifact('xl4-p', 'plume', 'emblemofseveredfate', 'attack', [{ stat: 'critRate', value: 0.1 }]),
          makeArtifact('xl4-s', 'sands', 'emblemofseveredfate', 'energyRecharge'),
          makeArtifact('xl4-g', 'goblet', 'emblemofseveredfate', 'pyroBonus'),
          makeArtifact('xl4-c', 'circlet', 'emblemofseveredfate', 'critRate'),
        ],
        constellation: 6,
        refinement: 5,
      }),
      makeBuild('bennett', 'aquilafavonia', {
        setIds: ['noblesseoblige'],
        artifacts: [
          makeArtifact('bn4-f', 'flower', 'noblesseoblige', 'hp'),
          makeArtifact('bn4-p', 'plume', 'noblesseoblige', 'attack'),
          makeArtifact('bn4-s', 'sands', 'noblesseoblige', 'energyRecharge'),
          makeArtifact('bn4-g', 'goblet', 'noblesseoblige', 'hpPercent'),
          makeArtifact('bn4-c', 'circlet', 'noblesseoblige', 'healingBonus'),
        ],
        constellation: 5,
      }),
      makeBuild('kaedeharakazuha', 'ironsting', {
        setIds: ['viridescentvenerer'],
        artifacts: [
          makeArtifact('kz4-f', 'flower', 'viridescentvenerer', 'hp'),
          makeArtifact('kz4-p', 'plume', 'viridescentvenerer', 'attack'),
          makeArtifact('kz4-s', 'sands', 'viridescentvenerer', 'elementalMastery'),
          makeArtifact('kz4-g', 'goblet', 'viridescentvenerer', 'elementalMastery'),
          makeArtifact('kz4-c', 'circlet', 'viridescentvenerer', 'elementalMastery'),
        ],
        constellation: 0,
      }),
      makeBuild('furina', 'splendoroftranquilwaters', {
        setIds: ['goldentroupe'],
        artifacts: [
          makeArtifact('fu4-f', 'flower', 'goldentroupe', 'hp'),
          makeArtifact('fu4-p', 'plume', 'goldentroupe', 'attack'),
          makeArtifact('fu4-s', 'sands', 'goldentroupe', 'hpPercent'),
          makeArtifact('fu4-g', 'goblet', 'goldentroupe', 'hpPercent'),
          makeArtifact('fu4-c', 'circlet', 'goldentroupe', 'critDamage'),
        ],
        constellation: 0,
      }),
    ]);

    const project = createEmptyProject();
    project.combatBaseline = { ...DEFAULT_COMBAT_BASELINE };
    project.enemy = defaultEnemy(100);
    project.reactionRules = reactionRules;
    const xlId = addActorFromBuild(project, xianglingBuild);
    addActorFromBuild(project, bennettBuild);
    addActorFromBuild(project, kazuhaBuild);
    addActorFromBuild(project, furinaBuild);

    const ratios: number[] = [];
    const res = runReverseDamageSearch(
      {
        project,
        actorId: xlId,
        maxResults: 6,
        options: {
          targetDamage: 48_000,
          critFilter: 'any',
          includeStandaloneReactions: true,
          buffConstraints: {},
          enableBinarySearchStacks: true,
        },
      },
      { onProgress: p => ratios.push(p.ratio) },
    );

    expect(res.matches.length).toBeGreaterThan(0);
    expect(res.matches.length).toBeLessThanOrEqual(6);
    expect(res.stats.elapsedMs).toBeLessThan(9_000);
    expect(ratios.some(r => r > 0.25 && r < 1)).toBe(true);
    expect(ratios.at(-1)).toBe(1);
  }, 20_000);

  it('infers Odette C1 E3 with 6 Huacai stacks without requiring manual stack lock', async () => {
    const [odetteBuild, vesnaBuild, fischlBuild, kazuhaBuild] = await Promise.all([
      makeBuild('odette', 'aquilafavonia', {
        setIds: ['gladiatorsfinale'],
        artifacts: [
          makeArtifact('od-f', 'flower', 'gladiatorsfinale', 'hp', [{ stat: 'critDamage', value: 0.21 }]),
          makeArtifact('od-p', 'plume', 'gladiatorsfinale', 'attack', [{ stat: 'critRate', value: 0.1 }]),
          makeArtifact('od-s', 'sands', 'gladiatorsfinale', 'attackPercent', [{ stat: 'critDamage', value: 0.14 }]),
          makeArtifact('od-g', 'goblet', 'gladiatorsfinale', 'attackPercent', [{ stat: 'critDamage', value: 0.2 }]),
          makeArtifact('od-c', 'circlet', 'gladiatorsfinale', 'critDamage', [{ stat: 'attackPercent', value: 0.15 }]),
        ],
        constellation: 1,
      }),
      makeBuild('vesna', 'aquilafavonia', {
        setIds: ['noblesseoblige'],
        artifacts: [
          makeArtifact('vs-f', 'flower', 'noblesseoblige', 'hp'),
          makeArtifact('vs-p', 'plume', 'noblesseoblige', 'attack'),
          makeArtifact('vs-s', 'sands', 'noblesseoblige', 'energyRecharge'),
          makeArtifact('vs-g', 'goblet', 'noblesseoblige', 'cryoBonus'),
          makeArtifact('vs-c', 'circlet', 'noblesseoblige', 'critRate'),
        ],
        constellation: 0,
      }),
      makeBuild('fischl', 'thestringless', { setIds: ['goldentroupe'], constellation: 6 }),
      makeBuild('kaedeharakazuha', 'ironsting', { setIds: ['viridescentvenerer'], constellation: 0 }),
    ]);

    const project = createEmptyProject();
    project.combatBaseline = { ...DEFAULT_COMBAT_BASELINE };
    project.enemy = defaultEnemy(100);
    project.reactionRules = reactionRules;
    const odetteId = addActorFromBuild(project, odetteBuild);
    addActorFromBuild(project, vesnaBuild);
    addActorFromBuild(project, fischlBuild);
    addActorFromBuild(project, kazuhaBuild);

    const skillTalent = odetteBuild.character.talents.find(t => t.category === 'skill')!;
    const e3Hit = skillTalent.hits.find(h => h.id === 'odette.skill.param3')!;
    const ref = characterHitRef(odetteBuild.character, e3Hit.id);

    const { cards } = collectTeamReverseBuffCards(project, odetteId, { kind: 'hit', hitRef: ref, hitId: e3Hit.id });
    const splendorCard = cards.find(c => c.primary.effect.id === 'odette.a1.splendor-reaction-damage');
    expect(splendorCard).toBeDefined();

    // Ground truth: Odette C1 1命e3 crit + 6 stacks of Huacai + Q swanDream + Noblesse 4pc + Polar Field (4 attachments)
    const c1Ref = characterHitRef(odetteBuild.character, 'odette.c1.finale-conduct');
    const gtProject = structuredClone(project);
    const gtDamage = emptyDamageRequest();
    gtDamage.hit = c1Ref;
    gtDamage.crit = 'critical';
    gtProject.timeline.push({ id: 'gt-od', actor: odetteId, kind: 'damage', timeMs: 0, order: 0, damage: gtDamage });
    const rec = reconcileCalculatorHitState(gtProject, odetteId, gtDamage, 0, 'gt-od');
    const choices = calculatorBuffChoices(rec.project, odetteId, rec.damage, 0, 'gt-od');
    const changes = new Map<string, boolean>();
    const splendorChoice = choices.find(c => c.effect.id === 'odette.a1.splendor-reaction-damage')!;
    const swanChoice = choices.find(c => c.effect.id === 'odette.swanDream')!;
    const noblesseChoice = choices.find(c => c.effect.id.includes('noblesseoblige'));
    const polarChoice = choices.find(c => c.effect.id === 'reaction.stellar-conduct.polar-field');
    for (const c of [splendorChoice, swanChoice, ...(noblesseChoice ? [noblesseChoice] : []), ...(polarChoice ? [polarChoice] : [])]) {
      enableCalculatorBuff(c, rec.damage, {}, odetteId);
      changes.set(c.id, true);
    }
    putHitFact(rec.damage.facts ??= [], { kind: 'actor', id: odetteId }, 'odette.splendorStacks', { kind: 'quantity', unit: 'count', value: 6 }, 'explicit');
    putHitFact(rec.damage.facts ??= [], { kind: 'event' }, 'stellarAttachments', { kind: 'quantity', unit: 'count', value: 4 }, 'explicit');
    const resolved = resolveBuffSelection(choices, rec.damage, {}, odetteId, changes);
    const applied = applyCalculatorBuffs(rec.project, rec.damage, choices, resolved, 0, 'gt-od');
    rec.damage.effectApplications = applied.applications;
    applied.project.timeline[0].damage = rec.damage;
    const prepared = prepareCalculatorEvaluationProject(applied.project, odetteId, 'gt-od');
    const critProj = calculatorCritProject(prepared, 'gt-od', 'critical');
    const gtVal = evaluateTimeline(critProj).points.find(p => p.id === 'gt-od')?.value!;

    const search = runReverseDamageSearch({
      project,
      actorId: odetteId,
      maxResults: 6,
      options: {
        targetDamage: Math.round(gtVal),
        critFilter: 'any',
        includeStandaloneReactions: true,
        buffConstraints: {},
        enableBinarySearchStacks: true,
      },
    });
    expect(search.matches.length).toBeGreaterThan(0);
    const best = search.matches[0];
    expect(best.code).toBe('1命e3');
    expect(best.crit).toBe('critical');
    expect(best.absDelta).toBeLessThanOrEqual(1);
    expect(best.activeBuffs.some(b => b.cardKey === splendorCard!.key && b.stackSummary === '6层')).toBe(true);
    expect(best.activeBuffs.some(b => b.title.includes('极星辉域') && b.stackSummary === '4层')).toBe(true);
  }, 20_000);

  it('links shared-fact buffs so Odette C2 Huacai cards and 4pc Furnace never show impossible conflicting stacks or half-on states', async () => {
    const [odetteBuild, vesnaBuild, fischlBuild] = await Promise.all([
      makeBuild('odette', 'aquilafavonia', {
        setIds: ['heartofthefurnace'],
        artifacts: [
          makeArtifact('od2-f', 'flower', 'heartofthefurnace', 'hp', [{ stat: 'critDamage', value: 0.21 }]),
          makeArtifact('od2-p', 'plume', 'heartofthefurnace', 'attack', [{ stat: 'critRate', value: 0.1 }]),
          makeArtifact('od2-s', 'sands', 'heartofthefurnace', 'attackPercent', [{ stat: 'critDamage', value: 0.14 }]),
          makeArtifact('od2-g', 'goblet', 'heartofthefurnace', 'attackPercent', [{ stat: 'critDamage', value: 0.2 }]),
          makeArtifact('od2-c', 'circlet', 'heartofthefurnace', 'critDamage', [{ stat: 'attackPercent', value: 0.15 }]),
        ],
        constellation: 2,
      }),
      makeBuild('vesna', 'aquilafavonia', { setIds: ['noblesseoblige'], constellation: 0 }),
      makeBuild('fischl', 'thestringless', { setIds: ['goldentroupe'], constellation: 6 }),
    ]);

    const project = createEmptyProject();
    project.combatBaseline = { ...DEFAULT_COMBAT_BASELINE };
    project.enemy = defaultEnemy(100);
    project.reactionRules = reactionRules;
    const odetteId = addActorFromBuild(project, odetteBuild);
    addActorFromBuild(project, vesnaBuild);
    addActorFromBuild(project, fischlBuild);

    const c1Ref = characterHitRef(odetteBuild.character, 'odette.c1.finale-conduct');
    const gtProject = structuredClone(project);
    const gtDamage = emptyDamageRequest();
    gtDamage.hit = c1Ref;
    gtDamage.crit = 'critical';
    gtProject.timeline.push({ id: 'gt-od2', actor: odetteId, kind: 'damage', timeMs: 0, order: 0, damage: gtDamage });
    const rec = reconcileCalculatorHitState(gtProject, odetteId, gtDamage, 0, 'gt-od2');
    const choices = calculatorBuffChoices(rec.project, odetteId, rec.damage, 0, 'gt-od2');
    const changes = new Map<string, boolean>();
    for (const id of ['odette.a1.splendor-reaction-damage', 'odette.c2.splendor-attack', 'heartofthefurnace.stellar-attack', 'heartofthefurnace.stellar-conduct']) {
      const ch = choices.find(c => c.effect.id === id);
      expect(ch).toBeDefined();
      enableCalculatorBuff(ch!, rec.damage, {}, odetteId);
      changes.set(ch!.id, true);
    }
    putHitFact(rec.damage.facts ??= [], { kind: 'actor', id: odetteId }, 'odette.splendorStacks', { kind: 'quantity', unit: 'count', value: 5 }, 'explicit');
    const resolved = resolveBuffSelection(choices, rec.damage, {}, odetteId, changes);
    const applied = applyCalculatorBuffs(rec.project, rec.damage, choices, resolved, 0, 'gt-od2');
    rec.damage.effectApplications = applied.applications;
    applied.project.timeline[0].damage = rec.damage;
    const prepared = prepareCalculatorEvaluationProject(applied.project, odetteId, 'gt-od2');
    const critProj = calculatorCritProject(prepared, 'gt-od2', 'critical');
    const gtVal = evaluateTimeline(critProj).points.find(p => p.id === 'gt-od2')?.value!;

    const search = runReverseDamageSearch({
      project,
      actorId: odetteId,
      maxResults: 6,
      lockedHit: { kind: 'hit', hitRef: c1Ref, hitId: 'odette.c1.finale-conduct' },
      options: {
        targetDamage: Math.round(gtVal),
        critFilter: 'critical',
        includeStandaloneReactions: false,
        buffConstraints: {},
        enableBinarySearchStacks: true,
      },
    });

    expect(search.matches.length).toBeGreaterThan(0);
    const best = search.matches[0];
    expect(best.absDelta).toBeLessThanOrEqual(1);

    // Every returned match must keep linked Huacai cards synchronized (both on at identical stack, or both off)
    // and linked 4pc Furnace cards synchronized (both on or both off), with distinct damages.
    const seenDamages = new Set<string>();
    for (const match of search.matches) {
      const a1 = match.activeBuffs.find(b => b.title.includes('华彩星烁增伤'));
      const c2 = match.activeBuffs.find(b => b.title.includes('二命华彩加攻'));
      expect(Boolean(a1)).toBe(Boolean(c2));
      if (a1 && c2) expect(a1.stackSummary).toBe(c2.stackSummary);

      const fAtk = match.activeBuffs.find(b => b.title.includes('4炉火触发加攻'));
      const fCond = match.activeBuffs.find(b => b.title.includes('4炉火星超导'));
      expect(Boolean(fAtk)).toBe(Boolean(fCond));

      const dmgKey = `${match.code}|${Math.round(match.predictedDamage * 10)}`;
      expect(seenDamages.has(dmgKey), JSON.stringify(search.matches.map(m => ({
        code: m.code, dmg: m.predictedDamage, buffs: m.activeBuffs.filter(b => !b.inherent).map(b => `${b.title}:${b.stackSummary ?? ''}`),
      })))).toBe(false);
      seenDamages.add(dmgKey);
    }
    expect(best.activeBuffs.find(b => b.title.includes('华彩星烁增伤'))?.stackSummary).toBe('5层');
    expect(best.activeBuffs.find(b => b.title.includes('二命华彩加攻'))?.stackSummary).toBe('5层');
  }, 20_000);
});
