import { beforeAll, describe, expect, it } from 'vitest';
import {
  characterHitRef,
  projectSchema,
  putHitFact,
  type Build,
  type DamageCalculatorDocument,
  type DamageRequest,
  type Project,
  type StatKey,
} from '@leyline/schema';
import { evaluateTimeline } from '@leyline/engine';
import {
  getArtifactMain,
  getArtifactSet,
  getBuildSources,
  getCharacter,
  getReactionCalculationBundle,
  getWeapon,
  stellarSwirlCoefficients,
} from '@leyline/game-data';
import {
  applyCalculatorBuffs,
  buildDamageFormulaTree,
  calculatorBuffChoices,
  calculatorBuffReadouts,
  calculatorCritProject,
  calculatorIntervals,
  createDamageCalculation,
  enableCalculatorBuff,
  prepareCalculatorEvaluationProject,
  resolveBuffSelection,
} from '../../../../src/web/src/domain/calculator';
import {
  damageNumber,
  formatCompactValue,
  formatExactValue,
  type FormulaNode,
} from '../../../../src/web/src/domain/shared/formula-tree';
import {
  addActorFromBuild,
  addSingleContributorReaction,
  defaultEnemy,
} from '../../../../src/web/src/domain/workbench/real-project';

function findNode(root: FormulaNode | null | undefined, id: string): FormulaNode | undefined {
  if (!root) return undefined;
  if (root.id === id) return root;
  for (const group of [root.children, root.numerator, root.denominator]) {
    if (!group) continue;
    for (const child of group) {
      const hit = findNode(child, id);
      if (hit) return hit;
    }
  }
  for (const state of root.states ?? []) {
    for (const entry of state.ranking) {
      const hit = findNode(entry, id);
      if (hit) return hit;
    }
  }
  return undefined;
}

describe('buildDamageFormulaTree hierarchical breakdown', () => {
  let artifactMain: Awaited<ReturnType<typeof getArtifactMain>>;
  let sources: Awaited<ReturnType<typeof getBuildSources>>;
  let reactionRules: Awaited<ReturnType<typeof getReactionCalculationBundle>>;

  beforeAll(async () => {
    [artifactMain, sources, reactionRules] = await Promise.all([
      getArtifactMain(),
      getBuildSources(),
      getReactionCalculationBundle(),
    ]);
  });

  async function makeBuild(
    characterId: string,
    weaponId: string,
    opts: { constellation?: number; refinement?: number; setId?: string; setPieces?: number; gobletStat?: StatKey } = {},
  ): Promise<Build> {
    const resolvedSetId = opts.setId ?? (opts.gobletStat ? 'gladiatorsfinale' : undefined);
    const [character, weapon, set] = await Promise.all([
      getCharacter(characterId),
      getWeapon(weaponId),
      resolvedSetId ? getArtifactSet(resolvedSetId) : Promise.resolve(undefined),
    ]);
    const sets = set ? [set] : [];
    const pieces = opts.setPieces ?? (set ? 4 : 0);
    const artifacts: Build['artifacts'] = [];
    if (opts.gobletStat) {
      artifacts.push({
        id: `${characterId}-goblet`,
        setId: set?.id ?? 'gladiatorsfinale',
        slot: 'goblet',
        rarity: 5,
        level: 20,
        mainStat: opts.gobletStat,
        substats: [{ stat: 'critDamage', value: 0.21 }],
        inventory: null,
        sourceRefs: [],
      });
    }
    return {
      ...sources,
      dataVersion: character.dataVersion,
      kind: 'calculation-build',
      character,
      weapon,
      artifactMain,
      level: 90,
      ascension: 6,
      weaponLevel: weapon.rarity >= 3 ? 90 : 70,
      weaponAscension: weapon.rarity >= 3 ? 6 : 4,
      constellation: opts.constellation ?? 0,
      refinement: opts.refinement ?? 1,
      talents: { normal: 10, skill: 10, burst: 10 },
      artifacts,
      sets,
      ...(set && pieces && !artifacts.length
        ? { theoreticalSetSlots: set.slots.slice(0, pieces).map(slot => ({ slot, setId: set.id })) }
        : {}),
    };
  }

  function recordDamageRequest(entry: Project['timeline'][number], ownerBuild: Build): DamageRequest {
    if (entry.damage) return entry.damage;
    return {
      hit: { definition: { group: 'characters', namespace: ownerBuild.character.namespace, id: ownerBuild.character.id }, hitId: '' },
      crit: null,
      reaction: null,
      facts: entry.reactionEvent?.facts,
      effectApplications: entry.reactionEvent?.effectApplications,
    };
  }

  function enableEffects(prepared: Project, actorId: string, recordId: string, predicate: (choice: ReturnType<typeof calculatorBuffChoices>[number]) => boolean): Project {
    const record = prepared.timeline.find(entry => entry.id === recordId)!;
    const damage = structuredClone(record.damage!);
    const intervals = calculatorIntervals(prepared, actorId, record.timeMs, recordId);
    const choices = calculatorBuffChoices(prepared, actorId, damage, record.timeMs, recordId, intervals);
    const changes = new Map<string, boolean>();
    for (const choice of choices) {
      if (!predicate(choice)) continue;
      enableCalculatorBuff(choice, damage, intervals, actorId);
      changes.set(choice.id, true);
    }
    const selected = resolveBuffSelection(choices, damage, intervals, actorId, changes);
    const applied = applyCalculatorBuffs(prepared, damage, choices, selected, record.timeMs, recordId);
    const nextRecord = applied.project.timeline.find(entry => entry.id === recordId)!;
    nextRecord.damage = { ...damage, effectApplications: applied.applications };
    return applied.project;
  }

  function evaluateDoc(doc: DamageCalculatorDocument, crit: 'expected' | 'critical' = 'expected') {
    const recordId = doc.recordId!;
    const prepared = prepareCalculatorEvaluationProject(doc.project, doc.actorId, recordId);
    const evalCrit = evaluateTimeline(calculatorCritProject(prepared, recordId, 'critical'));
    const evalExp = evaluateTimeline(calculatorCritProject(prepared, recordId, 'expected'));
    const critPoint = evalCrit.points.find(p => p.id === recordId)!;
    const expPoint = evalExp.points.find(p => p.id === recordId)!;
    const point = crit === 'expected' ? expPoint : critPoint;
    if (!point?.real) {
      throw new Error(`Expected point.real for ${recordId}, status=${evalExp.status}, diagnostics=${JSON.stringify(evalExp.diagnostics)}`);
    }
    const entry = prepared.timeline.find(item => item.id === recordId)!;
    const ownerActor = doc.project.candidate.actors.find(a => a.id === entry.actor)!;
    const damageReq = recordDamageRequest(entry, ownerActor.build!);
    const buffs = calculatorBuffChoices(prepared, entry.actor, damageReq, entry.timeMs, recordId);
    const tree = buildDamageFormulaTree({
      real: point.real!,
      expected: expPoint.real,
      damage: damageReq,
      buffs,
      build: ownerActor.build,
      actors: doc.project.candidate.actors,
    });
    return { tree, real: point.real!, expectedReal: expPoint.real!, critPoint, expPoint, prepared, buffs };
  }

  it('decomposes ordinary, amplifying, additive, Shenhe quill, defense cap, and resistance piecewise', async () => {
    const [diluc, kaeya, shenhe, fischl] = await Promise.all([
      makeBuild('diluc', 'wolfsgravestone', { gobletStat: 'pyroBonus' }),
      makeBuild('kaeya', 'favoniussword', { gobletStat: 'cryoBonus' }),
      makeBuild('shenhe', 'beginnersprotector', { constellation: 0 }),
      makeBuild('fischl', 'thestringless', { constellation: 0 }),
    ]);

    // 1. Ordinary hit + Vaporize amplifying reaction + crit dual display
    const vapDoc = createDamageCalculation(
      diluc,
      { hit: characterHitRef(diluc.character, 'diluc.skill.param1'), crit: 'expected', reaction: { type: 'vaporize', trigger: 'record-owner' } },
      defaultEnemy(),
    );
    vapDoc.project.reactionRules = reactionRules;
    const vapEval = evaluateDoc(vapDoc, 'expected');
    expect(vapEval.tree).not.toBeNull();
    const l1 = vapEval.tree!.children!;
    expect(l1.map(c => c.id)).toEqual(['base', 'bonus', 'crit', 'defense', 'resistance', 'amplification']);
    const l1Product = l1.reduce((acc, node) => acc * (node.value ?? 1), 1);
    expect(l1Product).toBeCloseTo(vapEval.real.value!, 5);

    const critNode = findNode(vapEval.tree, 'crit')!;
    expect(critNode.kind).toBe('sum');
    expect('secondaryValue' in critNode).toBe(false);
    expect(critNode.children!.map(c => c.id)).toEqual(['crit:one', 'crit:rate', 'crit:damage']);
    const critExpStageVal = vapEval.expPoint.real!.structured!.outputs[0].stages.find(s => s.id === 'crit')?.value;
    expect(critNode.value).toBeCloseTo(
      critExpStageVal?.state === 'known' && critExpStageVal.value?.kind === 'quantity' ? critExpStageVal.value.value : NaN,
      5,
    );
    const ampNode = findNode(vapEval.tree, 'amplification')!;
    const ampEm = findNode(ampNode, 'amp:em')!;
    expect(ampEm.kind).toBe('fraction');
    expect(ampEm.numerator?.some(c => c.statKey === 'elementalMastery')).toBe(true);
    expect(ampNode.children!.find(c => c.id === 'amp:coeff')?.value).toBeCloseTo(1.5, 6);

    // 2. Shenhe quill additive flat base damage on Kaeya cryo skill
    const quillDoc = createDamageCalculation(
      kaeya,
      { hit: characterHitRef(kaeya.character, 'kaeya.skill.param1'), crit: 'expected', reaction: 'none' },
      defaultEnemy(),
    );
    const shenheId = addActorFromBuild(quillDoc.project, shenhe);
    const quillRecord = quillDoc.project.timeline.find(entry => entry.id === quillDoc.recordId)!;
    putHitFact(
      quillRecord.damage!.facts ??= [],
      { kind: 'actor', id: shenheId },
      'shenhe.quillTap',
      { kind: 'boolean', value: true },
      'explicit',
    );
    const prepQuill = prepareCalculatorEvaluationProject(quillDoc.project, quillDoc.actorId, quillDoc.recordId!);
    quillDoc.project = enableEffects(
      prepQuill,
      quillDoc.actorId,
      quillDoc.recordId!,
      choice => choice.ownerId !== quillDoc.actorId && choice.effect.id.includes('shenhe'),
    );
    const quillEval = evaluateDoc(quillDoc, 'expected');
    expect(findNode(quillEval.tree, 'base-flat')?.value).toBeGreaterThan(0);
    expect(quillEval.tree!.children!.reduce((acc, n) => acc * (n.value ?? 1), 1)).toBeCloseTo(quillEval.real.value!, 5);

    // 3. Aggravate additive reaction inside base zone
    const aggDoc = createDamageCalculation(
      fischl,
      { hit: characterHitRef(fischl.character, 'fischl.skill.param1'), crit: 'expected', reaction: { type: 'aggravate', trigger: 'record-owner' } },
      defaultEnemy(),
    );
    aggDoc.project.reactionRules = reactionRules;
    const aggEval = evaluateDoc(aggDoc, 'expected');
    expect(findNode(aggEval.tree, 'reaction-base')).toBeDefined();
    expect(aggEval.tree!.children!.reduce((acc, n) => acc * (n.value ?? 1), 1)).toBeCloseTo(aggEval.real.value!, 5);

    // 4. Defense cap (> 90%) and all 3 resistance piecewise regimes
    for (const [resVal, expectedFactor] of [[-0.2, 1.1], [0.1, 0.9], [0.8, 1 / (1 + 4 * 0.8)]] as const) {
      const enemy = defaultEnemy();
      enemy.defenseReduction = 0.95;
      enemy.resistances.pyro = resVal;
      const edgeDoc = createDamageCalculation(
        diluc,
        { hit: characterHitRef(diluc.character, 'diluc.skill.param1'), crit: 'expected', reaction: 'none' },
        enemy,
      );
      const edgeEval = evaluateDoc(edgeDoc, 'expected');
      const defNode = findNode(edgeEval.tree, 'defense')!;
      expect(defNode.badge).toContain('90%');
      expect(defNode.numerator?.length).toBeGreaterThan(0);
      expect(defNode.denominator?.some(c => c.id === 'def:reduction')).toBe(true);
      expect(defNode.value).toBeCloseTo(1 / 1.1, 6);
      const resNode = findNode(edgeEval.tree, 'resistance')!;
      expect(resNode.kind).toBe('piecewise');
      if (resVal === 0.1) expect(resNode.badge).toBeUndefined();
      expect(resNode.value).toBeCloseTo(expectedFactor, 6);
    }
  });

  it('decomposes transformative reaction cleanly', async () => {
    const lisa = await makeBuild('lisa', 'thewidsith');
    const doc = createDamageCalculation(
      lisa,
      { hit: characterHitRef(lisa.character, 'lisa.skill.param1'), crit: 'expected', reaction: 'none' },
      defaultEnemy(),
    );
    doc.recordId = addSingleContributorReaction(doc.project, doc.actorId, 'overloaded', 'pyro', 0, reactionRules, doc.recordId);
    const { tree, real } = evaluateDoc(doc, 'expected');
    expect(tree).not.toBeNull();
    expect(tree!.children!.some(c => c.id === 'transformative-core' || c.id === 'base')).toBe(true);
    expect(findNode(tree, 'trans:factor')).toBeDefined();
    expect(findNode(tree, 'trans:em')?.numerator?.some(c => c.statKey === 'elementalMastery')).toBe(true);
    expect(findNode(tree, 'resistance')).toBeDefined();
    const prod = tree!.children!.reduce((acc, n) => acc * (n.value ?? 1), 1);
    expect(prod).toBeCloseTo(real.value!, 5);
  });

  it('decomposes direct stellar-conduct with polar-field piecewise layers (0, 6, 12) and direct lunar/stellar hits', async () => {
    const [odette, vesna, nefer] = await Promise.all([
      makeBuild('odette', 'favoniussword', { constellation: 0 }),
      makeBuild('vesna', 'favoniussword', { constellation: 6 }),
      makeBuild('nefer', 'magicguide', { constellation: 0 }),
    ]);

    const odetteHitId = 'odette.skill.param6';
    for (const layers of [0, 6, 12]) {
      const doc = createDamageCalculation(
        odette,
        { hit: characterHitRef(odette.character, odetteHitId), crit: 'expected', reaction: 'none' },
        defaultEnemy(),
      );
      const entry = doc.project.timeline[0];
      doc.project.buffs = [{
        id: 'polar-field-1',
        actorId: doc.actorId,
        buff: { namespace: 'builtin', id: 'reaction.stellar-conduct.polar-field' },
        startMs: 0,
        endMs: 7000,
        facts: {
          stellarAttachments: { kind: 'quantity', unit: 'count', value: layers },
        },
      }];
      const facts = [...(entry.damage!.facts ?? [])];
      putHitFact(facts, { kind: 'actor', id: doc.actorId }, 'radiance', { kind: 'enum', value: 'stellar-conduct' }, 'explicit');
      entry.damage!.facts = facts;
      const { tree, real } = evaluateDoc(doc, 'expected');
      expect(tree).not.toBeNull();
      const prod = tree!.children!.reduce((acc, n) => acc * (n.value ?? 1), 1);
      expect(prod).toBeCloseTo(real.value!, 4);
      const coeffNode = findNode(tree, 'direct:coeff');
      expect(coeffNode?.kind).toBe('piecewise');
      const expectedCoeff = layers === 0 ? 1 : Math.min(1.4 + 0.05 * layers, 2);
      expect(coeffNode?.value).toBeCloseTo(expectedCoeff, 6);
      expect(coeffNode?.badge).toBeUndefined();
      if (layers > 0) expect(coeffNode?.children?.some(c => c.id === 'direct:attach' && c.value === layers)).toBe(true);

      // Even at low ATK (<= 1000) where authority = 1, 星烁基础增伤 and 星烁大权区 are separate nodes
      const lowBaseFactor = findNode(tree, 'direct:base-factor')!;
      const lowAuthority = findNode(tree, 'direct:authority')!;
      const lowElevation = findNode(tree, 'direct:elevation')!;
      expect(lowBaseFactor.label).toBe('星烁基础增伤');
      expect(lowAuthority.label).toBe('星烁大权区');
      expect(lowAuthority.value).toBeCloseTo(1, 6);
      expect(lowAuthority.kind).toBe('leaf');
      expect(lowElevation.kind).toBe('leaf');
      expect(lowElevation.value).toBeCloseTo(1, 6);
    }

    // Odette A4 赤忱者的悲歌 applies under 星烁大权区 with parenthesized (攻击力 − 起算阈值) × 每点转化比例, separate from 星烁基础增伤
    {
      const highAtkOdette = await makeBuild('odette', 'summitshaper', { constellation: 0 });
      for (const [hitId, radiance] of [
        ['odette.skill.param6', 'stellar-conduct'],
        ['odette.skill.param7', 'stellar-swirl'],
      ] as const) {
        const oDoc = createDamageCalculation(
          highAtkOdette,
          { hit: characterHitRef(odette.character, hitId), crit: 'expected', reaction: 'none' },
          defaultEnemy(),
        );
        putHitFact(
          oDoc.project.timeline[0].damage!.facts ??= [],
          { kind: 'actor', id: oDoc.actorId },
          'radiance',
          { kind: 'enum', value: radiance },
          'explicit',
        );
        const oEval = evaluateDoc(oDoc, 'expected');
        const authorityNode = findNode(oEval.tree, 'direct:authority')!;
        const baseFactorNode = findNode(oEval.tree, 'direct:base-factor')!;
        expect(baseFactorNode.value).toBeGreaterThan(1);
        expect(baseFactorNode.children?.some(c => c.label.includes('奥黛塔星耀祝礼'))).toBe(true);
        expect(baseFactorNode.children?.some(c => c.label.includes('（星耀祝礼·银晓之舞）'))).toBe(false);
        expect(baseFactorNode.children?.some(c => c.label.includes('奥黛塔攻击转大权'))).toBe(false);
        expect(authorityNode.value).toBeGreaterThan(1);
        const lamentCard = authorityNode.children!.find(c => c.label.includes('奥黛塔攻击转大权'))!;
        expect(lamentCard).toBeDefined();
        expect(authorityNode.value).toBeCloseTo(lamentCard.value!, 6);
        const inputCard = lamentCard.children!.find(c => c.id.endsWith(':input'));
        const thresholdCard = lamentCard.children!.find(c => c.id.endsWith(':threshold'));
        const rateCard = lamentCard.children!.find(c => c.id.endsWith(':rate'));
        expect(inputCard?.openParen).toBe(true);
        expect(thresholdCard?.closeParen).toBe(true);
        expect(formatCompactValue(rateCard?.value, rateCard!.format)).toBe('0.015%');
        expect(oEval.tree!.children!.reduce((acc, n) => acc * (n.value ?? 1), 1)).toBeCloseTo(oEval.real.value!, 4);
      }

      // Standalone 反应星扩散 (origin === 'individual') includes 星耀祝礼·银晓之舞 under base-factor and has NO authority node
      const reactionDoc = createDamageCalculation(
        highAtkOdette,
        { hit: characterHitRef(highAtkOdette.character, 'odette.normal.param1'), crit: 'expected', reaction: 'none' },
        defaultEnemy(),
      );
      reactionDoc.recordId = addSingleContributorReaction(
        reactionDoc.project,
        reactionDoc.actorId,
        'stellar-swirl',
        'anemo',
        0,
        reactionRules,
        reactionDoc.recordId,
        stellarSwirlCoefficients.initialAnemo,
      );
      const reactionEval = evaluateDoc(reactionDoc, 'expected');
      const reactionPrefix = `agg:single:${reactionDoc.actorId}`;
      const reactionBaseFactor = findNode(reactionEval.tree, `${reactionPrefix}:base-factor`);
      expect(reactionBaseFactor?.children?.some(c => c.label.includes('奥黛塔星耀祝礼'))).toBe(true);
      expect(findNode(reactionEval.tree, `${reactionPrefix}:authority`)).toBeUndefined();
      expect(reactionEval.tree!.children!.reduce((acc, n) => acc * (n.value ?? 1), 1)).toBeCloseTo(reactionEval.real.value!, 4);
    }

    // Sandrone direct stellar-conduct separates 星烁基础增伤 and 星烁大权区 (×4), and buff labels clarify 大权区倍率
    {
      const sandrone = await makeBuild('sandrone', 'wolfsgravestone', { constellation: 0 });
      const sDoc = createDamageCalculation(
        sandrone,
        { hit: characterHitRef(sandrone.character, 'sandrone.skill.param2'), crit: 'expected', reaction: 'none' },
        defaultEnemy(),
      );
      const sFacts: NonNullable<DamageRequest['facts']> = [];
      putHitFact(sFacts, { kind: 'actor', id: sDoc.actorId }, 'radiance', { kind: 'enum', value: 'stellar-conduct' }, 'explicit');
      putHitFact(sFacts, { kind: 'actor', id: sDoc.actorId }, 'sandrone.powerAbove50', { kind: 'boolean', value: true }, 'explicit');
      sDoc.project.timeline[0].damage!.facts = sFacts;
      const sEval = evaluateDoc(sDoc, 'expected');
      const sBaseFactor = findNode(sEval.tree, 'direct:base-factor')!;
      const sAuth = findNode(sEval.tree, 'direct:authority')!;
      expect(sBaseFactor.value).toBeGreaterThan(1);
      expect(sBaseFactor.children?.some(c => c.label.includes('桑多涅星耀祝礼'))).toBe(true);
      expect(sAuth.value).toBeCloseTo(4, 6);
      expect(sAuth.children?.some(c => c.label.includes('高功率E四倍伤害'))).toBe(true);
      expect(sEval.tree!.children!.reduce((acc, n) => acc * (n.value ?? 1), 1)).toBeCloseTo(sEval.real.value!, 4);

      const secondRayBuff = sEval.buffs.find(b => b.effect.id === 'sandrone.second-ray')!;
      expect(secondRayBuff.description).toContain('大权区倍率');
      expect(secondRayBuff.description).toContain('×4');
      const readouts = calculatorBuffReadouts(sEval.real, sEval.buffs).get(secondRayBuff.id) ?? [];
      expect(readouts.some(([name, val]) => name.includes('大权区倍率') && val === '× 4')).toBe(true);
    }

    // Direct stellar-swirl (Vesna C6) & direct lunar-crystallize (Nefer)
    const vesnaHit = vesna.character.talents.flatMap(t => t.hits).find(h => Object.hasOwn(h.damage, 'stellar-swirl'))!;
    const vDoc = createDamageCalculation(
      vesna,
      { hit: characterHitRef(vesna.character, vesnaHit.id), crit: 'expected', reaction: 'none' },
      defaultEnemy(),
    );
    const vFacts: NonNullable<DamageRequest['facts']> = [];
    putHitFact(vFacts, { kind: 'actor', id: vDoc.actorId }, 'radiance', { kind: 'enum', value: 'stellar-swirl' }, 'explicit');
    putHitFact(vFacts, { kind: 'actor', id: vDoc.actorId }, 'vesna.stance', { kind: 'boolean', value: true }, 'explicit');
    putHitFact(vFacts, { kind: 'actor', id: vDoc.actorId }, 'vesna.c6Window', { kind: 'boolean', value: true }, 'explicit');
    vDoc.project.timeline[0].damage!.facts = vFacts;
    const vEval = evaluateDoc(vDoc, 'expected');
    expect(findNode(vEval.tree, 'defense')).toBeUndefined();
    expect(vEval.tree!.children!.reduce((acc, n) => acc * (n.value ?? 1), 1)).toBeCloseTo(vEval.real.value!, 5);

    const nDoc = createDamageCalculation(
      nefer,
      { hit: characterHitRef(nefer.character, 'nefer.skill.phantasm-shadow-1'), crit: 'expected', reaction: 'none' },
      defaultEnemy(),
    );
    const nFacts: NonNullable<DamageRequest['facts']> = [];
    putHitFact(nFacts, { kind: 'actor', id: nDoc.actorId }, 'nefer.phantasm', { kind: 'boolean', value: true }, 'explicit');
    putHitFact(nFacts, { kind: 'event' }, 'nefer.phantasmVeil', { kind: 'quantity', unit: 'count', value: 3 }, 'explicit');
    nDoc.project.timeline[0].damage!.facts = nFacts;
    const nEval = evaluateDoc(nDoc, 'expected');
    expect(nEval.tree).not.toBeNull();
    expect(findNode(nEval.tree, 'defense')).toBeUndefined();
    const neferAuth = findNode(nEval.tree, 'direct:authority');
    expect(neferAuth).toBeDefined();
    expect(neferAuth!.value).toBeCloseTo(1.24, 6);
    expect(neferAuth!.children?.length).toBeGreaterThan(0);
    expect(neferAuth!.children![0].label).toBe('伪秘之帷');
    expect(neferAuth!.children![0].children?.some(c => c.label === '本次幻戏的伪秘之帷层数' && c.value === 3)).toBe(true);
    expect(neferAuth!.children![0].children?.some(c => c.label === 'basis')).toBe(false);
    expect(nEval.tree!.children!.reduce((acc, n) => acc * (n.value ?? 1), 1)).toBeCloseTo(nEval.real.value!, 5);
  });

  it('builds single-contributor and multi-contributor bound-aggregate stellar-swirl trees accurately', async () => {
    const [vesna, kaeya] = await Promise.all([
      makeBuild('vesna', 'favoniussword', { constellation: 2 }),
      makeBuild('kaeya', 'ironsting', { constellation: 0 }),
    ]);

    // Single contributor standalone stellar-swirl
    const singleDoc = createDamageCalculation(
      vesna,
      { hit: characterHitRef(vesna.character, 'vesna.normal.param1'), crit: 'expected', reaction: 'none' },
      defaultEnemy(),
    );
    singleDoc.recordId = addSingleContributorReaction(
      singleDoc.project,
      singleDoc.actorId,
      'stellar-swirl',
      'anemo',
      0,
      reactionRules,
      singleDoc.recordId,
      stellarSwirlCoefficients.initialAnemo,
    );
    const singleEval = evaluateDoc(singleDoc, 'expected');
    expect(singleEval.tree).not.toBeNull();
    expect(singleEval.tree!.kind).toBe('product');
    expect(singleEval.tree!.children![0].id).toBe('agg:weight');
    expect(singleEval.tree!.children![0].value).toBeCloseTo(0.6, 6);
    expect(findNode(singleEval.tree, 'crit:rate')?.value).toBeGreaterThan(0);
    const singleProd = singleEval.tree!.children!.reduce((acc, n) => acc * (n.value ?? 1), 1);
    expect(singleProd).toBeCloseTo(singleEval.real.value!, 5);

    // Multi-contributor reaction (Vesna + Kaeya, both expected crit -> multiple joint states)
    const multiDoc = createDamageCalculation(
      vesna,
      { hit: characterHitRef(vesna.character, 'vesna.normal.param1'), crit: 'expected', reaction: 'none' },
      defaultEnemy(),
    );
    const kaeyaId = addActorFromBuild(multiDoc.project, kaeya);
    const parsedMulti: Project = projectSchema.parse({
      ...multiDoc.project,
      reactionRules,
      timeline: [
        {
          id: multiDoc.recordId!,
          actor: multiDoc.actorId,
          timeMs: 0,
          order: 0,
          kind: 'damage',
          reactionEvent: {
            family: 'stellar-swirl',
            element: 'anemo',
            triggerActorId: multiDoc.actorId,
            coefficient: stellarSwirlCoefficients.initialAnemo,
            contributors: [
              { actorId: multiDoc.actorId, qualified: true, crit: 'expected' },
              { actorId: kaeyaId, qualified: true, crit: 'expected' },
            ],
          },
        },
      ],
    });
    multiDoc.project = parsedMulti;
    const evaluatedMulti = evaluateTimeline(prepareCalculatorEvaluationProject(multiDoc.project, multiDoc.actorId, multiDoc.recordId!));
    const point = evaluatedMulti.points.find(p => p.id === multiDoc.recordId)!;
    const ownerBuild = vesna;
    const entry = multiDoc.project.timeline[0];
    const req = recordDamageRequest(entry, ownerBuild);
    const buffs = calculatorBuffChoices(multiDoc.project, multiDoc.actorId, req, 0, multiDoc.recordId!);
    const tree = buildDamageFormulaTree({
      real: point.real!,
      expected: point.real!,
      damage: req,
      buffs,
      build: vesna,
      actors: multiDoc.project.candidate.actors,
    });
    expect(tree).not.toBeNull();
    expect(tree!.kind).toBe('weighted-sum');
    expect(tree!.states?.length).toBeGreaterThan(1);
    for (const state of tree!.states!) {
      const stateSum = state.ranking.reduce((sum, entryNode) => sum + (entryNode.weight ?? 0) * (entryNode.value ?? 0), 0);
      expect(stateSum).toBeCloseTo(state.value!, 5);
      for (const entryNode of state.ranking) {
        const l1Prod = entryNode.children!.reduce((acc, node) => acc * (node.value ?? 1), 1);
        expect(l1Prod).toBeCloseTo(entryNode.value!, 5);
      }
    }
  });

  it('decomposes attribute-conversion effects like Primordial Jade Cutter into drillable stat trees', async () => {
    const kaeyaPjc = await makeBuild('kaeya', 'primordialjadecutter', { refinement: 1 });
    const doc = createDamageCalculation(
      kaeyaPjc,
      { hit: characterHitRef(kaeyaPjc.character, 'kaeya.normal.param1'), crit: 'expected', reaction: 'none' },
      defaultEnemy(),
    );
    const evaluated = evaluateDoc(doc, 'expected');
    const atkNode = findNode(evaluated.tree, 'scaling:attr:0')!;
    const flatNode = atkNode.children!.find(c => c.id === 'attack:flat')!;
    const pjcNode = flatNode.children!.find(c => c.source === '磐岩结绿' || c.label.includes('生命值转攻击力') || c.label.includes('绿剑生命转攻'))!;
    expect(pjcNode).toBeDefined();
    expect(pjcNode.children?.length).toBe(2);
    const hpBasis = pjcNode.children![0];
    const rateNode = pjcNode.children![1];
    expect(hpBasis.label).toBe('生命值');
    expect(hpBasis.statKey).toBe('hp');
    expect(hpBasis.children?.length).toBeGreaterThan(0);
    expect(rateNode.label).toBe('转化倍率');
    expect(rateNode.value).toBeCloseTo(0.012, 6);
    expect((hpBasis.value ?? 0) * (rateNode.value ?? 0)).toBeCloseTo(pjcNode.value ?? 0, 5);
  });

  it('resolves meaningful Chinese labels for effect formula inputs without leaking parameter names', async () => {
    const [odetteC2, charlotte, furina] = await Promise.all([
      makeBuild('odette', 'summitshaper', { constellation: 2 }),
      makeBuild('charlotte', 'favoniuscodex', { constellation: 0 }),
      makeBuild('furina', 'favoniussword', { constellation: 0 }),
    ]);

    const collectLabels = (node: FormulaNode | null | undefined, out: string[] = []): string[] => {
      if (!node) return out;
      out.push(node.label);
      for (const group of [node.children, node.numerator, node.denominator]) {
        for (const child of group ?? []) collectLabels(child, out);
      }
      for (const state of node.states ?? []) {
        for (const entry of state.ranking) collectLabels(entry, out);
      }
      return out;
    };

    // Odette C2: 华彩加攻 & 华彩星烁增伤 should show 当前持有的华彩层数 (= 6), never 'input'
    const oDoc = createDamageCalculation(
      odetteC2,
      { hit: characterHitRef(odetteC2.character, 'odette.skill.param6'), crit: 'expected', reaction: 'none' },
      defaultEnemy(),
    );
    const oFacts: NonNullable<DamageRequest['facts']> = [];
    putHitFact(oFacts, { kind: 'actor', id: oDoc.actorId }, 'radiance', { kind: 'enum', value: 'stellar-conduct' }, 'explicit');
    putHitFact(oFacts, { kind: 'actor', id: oDoc.actorId }, 'odette.splendorStacks', { kind: 'quantity', unit: 'count', value: 6 }, 'explicit');
    oDoc.project.timeline[0].damage!.facts = oFacts;
    const oEval = evaluateDoc(oDoc, 'expected');

    const atkPct = findNode(oEval.tree, 'attack:percent-factor')!;
    const splendorAtk = atkPct.children!.find(c => c.label === '二命华彩加攻')!;
    expect(splendorAtk).toBeDefined();
    expect(splendorAtk.children?.length).toBe(2);
    expect(splendorAtk.children![0].label).toBe('当前持有的华彩层数');
    expect(splendorAtk.children![0].value).toBe(6);
    expect(splendorAtk.children![1].label).toBe('系数');
    expect(splendorAtk.children![1].value).toBeCloseTo(0.07, 6);

    const rxBonus = findNode(oEval.tree, 'direct:reaction-bonus')!;
    const splendorDmg = rxBonus.children!.find(c => c.label === '华彩星烁增伤')!;
    expect(splendorDmg).toBeDefined();
    expect(splendorDmg.children![0].label).toBe('当前持有的华彩层数');
    expect(splendorDmg.children![0].value).toBe(6);

    const odetteLabels = collectLabels(oEval.tree);
    expect(odetteLabels.filter(label => /^[A-Za-z0-9_$.:-]+$/.test(label))).toEqual([]);

    // Charlotte team-region bonus should show 非枫丹队员人数 / 枫丹队员人数, never 'basis'
    const cDoc = createDamageCalculation(
      charlotte,
      { hit: characterHitRef(charlotte.character, 'charlotte.skill.param1'), crit: 'expected', reaction: 'none' },
      defaultEnemy(),
    );
    addActorFromBuild(cDoc.project, odetteC2);
    addActorFromBuild(cDoc.project, furina);
    const cEval = evaluateDoc(cDoc, 'expected');
    const cBonus = findNode(cEval.tree, 'bonus:element');
    const nonFontaine = cBonus?.children?.find(c => c.children?.some(child => child.label === '非枫丹队员人数'));
    expect(nonFontaine).toBeDefined();
    expect(collectLabels(cEval.tree).filter(label => /^[A-Za-z0-9_$.:-]+$/.test(label))).toEqual([]);
  });

  it('never inserts thousands separator commas in formatted values', () => {
    expect(damageNumber(12345.678)).toBe('12345.678');
    expect(formatCompactValue(12345.678, 'number')).toBe('12345.7');
    expect(formatCompactValue(2000, 'integer')).toBe('2000');
    expect(formatExactValue(987654.32, 'number')).toBe('987654.32');
    expect(formatCompactValue(1.5, 'percent')).toBe('150%');
    expect(formatCompactValue(0.00015, 'percent')).toBe('0.015%');
  });
});
