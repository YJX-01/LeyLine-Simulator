import { describe, expect, it } from 'vitest';
import { evaluateTimeline } from '@leyline/engine';
import { DATA_VERSION, getArtifactMain, getBuildSources, getCharacter, getWeapon } from '@leyline/game-data';
import { APP_VERSION, characterHitRef, findBuildHit, type Build, type CalculationBinding, type CalculationBundle, type DamageRequest, type Project, type Value } from '@leyline/schema';
import { hitOrdinaryReactions } from '@leyline/schema/hit-bindings';
import {
  applyCalculatorBuffs,
  calculatorAbsorbedElementSpec,
  calculatorApplicableHitInputs,
  calculatorBuffChoices,
  calculatorFactPreset,
  calculatorMainPageEventFields,
  calculatorSelectableRadiance,
  createDamageCalculation,
  prepareCalculatorEvaluationProject,
  presetCalculatorHitInputs,
  reconcileCalculatorHitState,
  selectionEnumFallback,
  type CalculatorFactField,
} from '../../../../src/web/src/domain/calculator';
import {
  addTimelineBuff,
  buildTimelineBuffChoices,
  buildTimelineBuffInspection,
  editProjectBuff,
  projectTimelineView,
} from '../../../../src/web/src/domain/timeline';
import { addActorFromBuild, addSelectedHit, defaultEnemy } from '../../../../src/web/src/domain/workbench/project-mutations';
import { createEmptyProject } from '../../../../src/web/src/domain/workbench/project-mutations';

it('presets Mavuika C4 to the minimum cast cost while allowing her pre-C4 buff to decay to zero', () => {
  const type = { kind: 'quantity', unit: 'scalar' } as const;
  expect(calculatorFactPreset({ key: 'mavuika.initialKiongoziSpirit', type }, 'owner').value).toBe(100);
  expect(calculatorFactPreset({ key: 'mavuika.remainingSpiritBonus', type }, 'owner').value).toBe(0);
});

it.each([
  { actor: 'mavuika', hit: 'burst.param1', key: 'fightingSpirit', unit: 'scalar', min: 100, max: 200, old: 50 },
  { actor: 'mualani', hit: 'skill.param1', key: 'biteTargets', unit: 'count', min: 1, max: 3, old: 0 },
] as const)('raises a stale $key preset to its minimum and preserves explicit values', ({ actor, hit, key, unit, min, max, old }) => {
  const input = { id: actor + '.' + key, type: { kind: 'quantity' as const, unit }, min, max, integer: unit === 'count' };
  for (const provenance of ['preset', 'explicit'] as const) {
    const prior = { value: { ...input.type, value: old }, provenance, sourceRefs: [] };
    const damage: DamageRequest = {
      hit: { definition: { group: 'characters', namespace: 'builtin', id: actor }, hitId: actor + '.' + hit },
      facts: [{ subject: { kind: 'event' }, values: { [input.id]: prior } }], crit: 'critical', reaction: 'none',
    };
    presetCalculatorHitInputs(damage, [input]);
    expect(damage.facts![0].values[input.id]).toMatchObject({ value: { value: provenance === 'preset' ? min : old }, provenance });
  }
});

const ref = (id: string) => ({ namespace: 'test', id });
const values = ['none', 'stellar-conduct', 'stellar-swirl'];
const type = { kind: 'enum', values } as const;
const subject = { kind: 'actor', id: 'actor' } as const;
const fact: CalculationBinding = { kind: 'fact', key: 'radiance', scope: 'owner', type };
const equality: CalculationBinding = { kind: 'formula', formula: ref('equals'), output: 'value', inputs: { mode: fact } };
const predicate: CalculationBinding = { kind: 'formula', formula: ref('not'), output: 'value', inputs: { term: equality } };
const bundle = { formulas: [
  { identity: ref('equals'), template: { id: 'enum-condition', input: 'mode', values, equals: 'none' } },
  { identity: ref('not'), template: { id: 'condition-group', operator: 'all', terms: 1, negate: true } },
  { identity: ref('both'), template: { id: 'condition-group', operator: 'all', terms: 2, negate: false } },
] } as CalculationBundle;
const enumValue = (value: string): Value => ({ kind: 'enum', value });
const field = (inherited?: Value): CalculatorFactField => ({ key: 'radiance', type, subject, inherited });
const facts = (value: string): DamageRequest['facts'] => [{ subject, values: {
  radiance: { value: enumValue(value), provenance: 'explicit', sourceRefs: [] },
} }];
const select = (binding: CalculationBinding, inherited?: Value, current?: string) =>
  selectionEnumFallback(binding, bundle, [field(inherited)], current ? facts(current) : undefined, 'actor');

describe('selectionEnumFallback', () => {
  it('uses an applicable inherited stellar swirl', () => {
    expect(select(predicate, enumValue('stellar-swirl'))).toEqual([{ key: 'radiance', subject, value: enumValue('stellar-swirl') }]);
  });

  it('replaces an excluded old none when selecting a new hit', () => {
    expect(select(predicate, undefined, 'none')).toEqual([{ key: 'radiance', subject, value: enumValue('stellar-conduct') }]);
  });

  it('does not treat a partial result from a compound predicate as a single exclusion', () => {
    const compound: CalculationBinding = { kind: 'formula', formula: ref('both'), output: 'value', inputs: {
      first: predicate, second: { kind: 'constant', value: { kind: 'boolean', value: true } },
    } };
    expect(select(compound)).toEqual([]);
  });
});

async function makeBuild(characterId: string, weaponId: string, constellation = 0, ascension = 6): Promise<Build> {
  const [character, weapon, artifactMain, buildSources] = await Promise.all([
    getCharacter(characterId),
    getWeapon(weaponId),
    getArtifactMain(),
    getBuildSources(),
  ]);
  return {
    kind: 'calculation-build',
    dataVersion: DATA_VERSION,
    character,
    level: 90,
    ascension,
    constellation,
    weapon,
    weaponLevel: 70,
    weaponAscension: 4,
    refinement: 1,
    talents: { normal: 9, skill: 9, burst: 9 },
    artifacts: [],
    sets: [],
    artifactMain,
    ...buildSources,
  };
}

describe('calculatorApplicableHitInputs', () => {
  it('hides talent inputs unused by the selected hit or locked behind higher constellations', async () => {
    const eula = await makeBuild('eula', 'wastergreatsword', 0);
    expect(calculatorApplicableHitInputs(findBuildHit(eula, characterHitRef(eula.character, 'eula.burst.param1')), eula)).toEqual([]);
    expect(calculatorApplicableHitInputs(findBuildHit(eula, characterHitRef(eula.character, 'eula.burst.param2')), eula).map(i => i.id)).toEqual(['lightfallEnergy']);

    const monaC0 = await makeBuild('mona', 'apprenticesnotes', 0);
    const monaC6 = await makeBuild('mona', 'apprenticesnotes', 6);
    expect(calculatorApplicableHitInputs(findBuildHit(monaC0, characterHitRef(monaC0.character, 'mona.normal.param5')), monaC0)).toEqual([]);
    expect(calculatorApplicableHitInputs(findBuildHit(monaC6, characterHitRef(monaC6.character, 'mona.normal.param1')), monaC6)).toEqual([]);
    expect(calculatorApplicableHitInputs(findBuildHit(monaC6, characterHitRef(monaC6.character, 'mona.normal.param5')), monaC6).map(i => i.id)).toEqual(['mona.c6SlideSeconds']);

    const shenheC0 = await makeBuild('shenhe', 'beginnersprotector', 0);
    const shenheC4 = await makeBuild('shenhe', 'beginnersprotector', 4);
    expect(calculatorApplicableHitInputs(findBuildHit(shenheC0, characterHitRef(shenheC0.character, 'shenhe.skill.param1')), shenheC0)).toEqual([]);
    expect(calculatorApplicableHitInputs(findBuildHit(shenheC4, characterHitRef(shenheC4.character, 'shenhe.skill.param1')), shenheC4).map(i => i.id)).toEqual(['shenhe.frostStacks']);

    const skirkC0 = await makeBuild('skirk', 'dullblade', 0);
    const skirkC6 = await makeBuild('skirk', 'dullblade', 6);
    expect(calculatorApplicableHitInputs(findBuildHit(skirkC0, characterHitRef(skirkC0.character, 'skirk.burst.param1')), skirkC0).map(i => i.id)).toEqual(['skirk.serpentGuile']);
    expect(calculatorApplicableHitInputs(findBuildHit(skirkC6, characterHitRef(skirkC6.character, 'skirk.burst.c6-slash')), skirkC6).map(i => i.id)).toEqual(['skirk.c6SlashStacks']);

    const furina = await makeBuild('furina', 'dullblade', 0);
    expect(calculatorApplicableHitInputs(findBuildHit(furina, characterHitRef(furina.character, 'furina.skill.param1')), furina)).toEqual([]);
    expect(calculatorApplicableHitInputs(findBuildHit(furina, characterHitRef(furina.character, 'furina.skill.param3')), furina).map(i => i.id)).toEqual(['furina.salonAllies']);
  });
});

describe('calculatorSelectableRadiance', () => {
  it('hides radiance on fixed stellar hits (including Odette C2+ e3) while C2 shred buff card still activates cleanly', async () => {
    const odetteC0 = await makeBuild('odette', 'dullblade', 0);
    const odetteC2 = await makeBuild('odette', 'dullblade', 2);
    const odetteC6 = await makeBuild('odette', 'dullblade', 6);
    expect(calculatorSelectableRadiance(findBuildHit(odetteC0, characterHitRef(odetteC0.character, 'odette.skill.param6')), odetteC0)).toBeUndefined();
    expect(calculatorSelectableRadiance(findBuildHit(odetteC0, characterHitRef(odetteC0.character, 'odette.skill.param3')), odetteC0)).toBeUndefined();
    expect(calculatorSelectableRadiance(findBuildHit(odetteC2, characterHitRef(odetteC2.character, 'odette.skill.param3')), odetteC2)).toBeUndefined();
    expect(calculatorSelectableRadiance(findBuildHit(odetteC6, characterHitRef(odetteC6.character, 'odette.c1.finale-conduct')), odetteC6)).toBeUndefined();
    expect(calculatorSelectableRadiance(findBuildHit(odetteC6, characterHitRef(odetteC6.character, 'odette.c4.coordinated-conduct')), odetteC6)).toBeUndefined();

    // Toggling Odette C2 mirror shred buff card on e3 activates radiance = stellar-conduct and increases damage.
    const e3Ref = characterHitRef(odetteC2.character, 'odette.skill.param3');
    const doc = createDamageCalculation(odetteC2, { hit: e3Ref, crit: 'expected', reaction: 'none' }, defaultEnemy());
    const record = doc.project.timeline[0];
    const choices = calculatorBuffChoices(doc.project, doc.actorId, record.damage!, 0, record.id);
    const c2Shred = choices.find(choice => choice.effect.id === 'odette.c2.mirror-shred-electro');
    expect(c2Shred).toBeDefined();
    const offDamage = evaluateTimeline(prepareCalculatorEvaluationProject(doc.project, doc.actorId, record.id)).points.find(p => p.id === record.id)!.value!;
    const draft: DamageRequest = JSON.parse(JSON.stringify(record.damage!));
    const { enableCalculatorBuff } = await import('../../../../src/web/src/domain/calculator');
    enableCalculatorBuff(c2Shred!, draft, {}, doc.actorId);
    const applied = applyCalculatorBuffs(doc.project, draft, choices, new Map([[c2Shred!.id, true]]), 0, record.id);
    const enabledProject: Project = {
      ...applied.project,
      timeline: applied.project.timeline.map(r => r.id === record.id ? { ...r, damage: { ...draft, effectApplications: applied.applications } } : r),
    };
    const onDamage = evaluateTimeline(prepareCalculatorEvaluationProject(enabledProject, doc.actorId, record.id)).points.find(p => p.id === record.id)!.value!;
    expect(onDamage).toBeGreaterThan(offDamage);

    const vesna = await makeBuild('vesna', 'dullblade', 6);
    expect(calculatorSelectableRadiance(findBuildHit(vesna, characterHitRef(vesna.character, 'vesna.skill.param4')), vesna)).toBeUndefined();
    expect(calculatorSelectableRadiance(findBuildHit(vesna, characterHitRef(vesna.character, 'vesna.skill.param5')), vesna)).toBeUndefined();
  });
});

describe('calculatorAbsorbedElementSpec', () => {
  it('omits absorbedElement picker for Chasca when 0 or 1 convertible teammate element exists', async () => {
    const chasca = await makeBuild('chasca', 'huntersbow', 0);
    const selected = findBuildHit(chasca, characterHitRef(chasca.character, 'chasca.skill.param4'));
    const oneAlly: Project['candidate']['actors'] = [
      { id: 'chasca', element: 'anemo', build: chasca, inputs: {} },
      { id: 'pyro-ally', element: 'pyro', inputs: {} },
    ];
    expect(calculatorAbsorbedElementSpec(selected, oneAlly, 'chasca')).toBeUndefined();

    const twoAllies: Project['candidate']['actors'] = [
      ...oneAlly,
      { id: 'electro-ally', element: 'electro', inputs: {} },
    ];
    expect(calculatorAbsorbedElementSpec(selected, twoAllies, 'chasca')).toEqual({
      options: ['pyro', 'electro'],
      allowNone: false,
    });
  });

  it('keeps standard 4 elements with fallback for Anemo absorption hits', async () => {
    const venti = await makeBuild('venti', 'huntersbow', 0);
    const selected = findBuildHit(venti, characterHitRef(venti.character, 'venti.burst.param2'));
    expect(calculatorAbsorbedElementSpec(selected, [{ id: 'venti', element: 'anemo', build: venti, inputs: {} }], 'venti')).toEqual({
      options: ['pyro', 'hydro', 'electro', 'cryo'],
      allowNone: true,
    });
  });
});

describe('polar field global buff and timeline global buff editing', () => {
  it('exposes 极星辉域 as an editable buff with 0..12 stacks in calculator and removes stellarAttachments from hit fields', async () => {
    const odette = await makeBuild('odette', 'dullblade', 0);
    const hitRef = characterHitRef(odette.character, 'odette.skill.param6');
    const selected = findBuildHit(odette, hitRef);
    expect(calculatorMainPageEventFields(selected, 'odette', 0).map(f => f.key)).not.toContain('stellarAttachments');

    const doc = createDamageCalculation(odette, { hit: hitRef, crit: 'expected', reaction: 'none' }, defaultEnemy());
    const record = doc.project.timeline[0];
    const choices = calculatorBuffChoices(doc.project, doc.actorId, record.damage!, 0, record.id);
    const polar = choices.find(choice => choice.effect.id === 'reaction.stellar-conduct.polar-field');
    expect(polar).toBeDefined();
    expect(polar?.name).toBe('极星辉域');
    expect(polar?.originTag).toBe('领域');
    expect(polar?.controls.stacks).toMatchObject({ key: 'stellarAttachments', max: 12 });

    // Without polar field enabled, direct stellar-conduct coefficient is 1.0
    const offRes = evaluateTimeline(prepareCalculatorEvaluationProject(doc.project, doc.actorId, record.id));
    const offDamage = offRes.points.find(p => p.id === record.id)!.value!;

    // Enable polar field with 12 layers -> coefficient becomes 2.0 (2x damage)
    const draft: DamageRequest = JSON.parse(JSON.stringify(record.damage!));
    draft.facts = [
      ...(draft.facts ?? []),
      { subject: { kind: 'event' }, values: { stellarAttachments: { value: { kind: 'quantity', unit: 'count', value: 12 }, provenance: 'explicit', sourceRefs: [] } } },
    ];
    const applied = applyCalculatorBuffs(doc.project, draft, choices, new Map([[polar!.id, true]]), 0, record.id);
    const enabledProject: Project = {
      ...applied.project,
      timeline: applied.project.timeline.map(r => r.id === record.id ? { ...r, damage: { ...draft, effectApplications: applied.applications } } : r),
    };
    const onRes = evaluateTimeline(prepareCalculatorEvaluationProject(enabledProject, doc.actorId, record.id));
    const onDamage = onRes.points.find(p => p.id === record.id)!.value!;
    expect(onDamage / offDamage).toBeCloseTo(2, 4);

    // Non-stellar-conduct teams do not receive 极星辉域
    const bennett = await makeBuild('bennett', 'dullblade', 0);
    const bennettDoc = createDamageCalculation(bennett, { hit: characterHitRef(bennett.character, 'bennett.skill.param1'), crit: 'expected', reaction: 'none' }, defaultEnemy());
    const bennettChoices = calculatorBuffChoices(bennettDoc.project, bennettDoc.actorId, bennettDoc.project.timeline[0].damage!, 0, bennettDoc.project.timeline[0].id);
    expect(bennettChoices.some(choice => choice.effect.id === 'reaction.stellar-conduct.polar-field')).toBe(false);
  });

  it('allows manually adding and editing 双冰共鸣 and 极星辉域 on the timeline global buff track', async () => {
    const [odette, kaeya, fischl, kazuha] = await Promise.all([
      makeBuild('odette', 'dullblade', 0),
      makeBuild('kaeya', 'dullblade', 0),
      makeBuild('fischl', 'huntersbow', 0),
      makeBuild('kaedeharakazuha', 'dullblade', 0),
    ]);
    const project = createEmptyProject();
    project.enemy = defaultEnemy(100);
    const odetteId = addActorFromBuild(project, odette);
    addActorFromBuild(project, kaeya);
    addActorFromBuild(project, fischl);
    addActorFromBuild(project, kazuha);

    const actorBundle = buildTimelineBuffChoices(project, odetteId);
    const globalBundle = buildTimelineBuffChoices(project, odetteId, { preferGlobal: true });
    // On a character track, non-global buffs come before global buffs; on the global track, global buffs come first.
    const firstGlobalIdxActor = actorBundle.all.findIndex(o => Boolean(o.globalKind));
    const lastNonGlobalIdxActor = actorBundle.all.reduce((idx, o, i) => (o.globalKind ? idx : i), -1);
    expect(firstGlobalIdxActor).toBeGreaterThan(lastNonGlobalIdxActor);
    expect(globalBundle.all[0]?.globalKind).toBeTruthy();
    expect(globalBundle.quick.length).toBeGreaterThan(0);
    expect(globalBundle.quick.every(o => Boolean(o.globalKind))).toBe(true);
    expect(globalBundle.quick.some(o => o.ref.id === 'reaction.stellar-conduct.polar-field')).toBe(true);
    expect(globalBundle.quick.some(o => o.ref.id === 'resonance.cryo')).toBe(true);

    const choices = actorBundle.all;
    const cryoRes = choices.find(option => option.ref.id === 'resonance.cryo');
    const polarField = choices.find(option => option.ref.id === 'reaction.stellar-conduct.polar-field');
    expect(cryoRes).toBeDefined();
    expect(cryoRes?.globalKind).toBe('resonance');
    expect(polarField).toBeDefined();
    expect(polarField?.globalKind).toBe('field');
    expect(polarField?.stacks?.max).toBe(12);

    // Adding Polar Field without explicit stacks defaults to 0 layers (not 12).
    const defaultPolarId = addTimelineBuff(project, { actorId: polarField!.actorId, ref: polarField!.ref, startMs: 0, durationMs: 7000 });
    const defaultPolarEntry = project.buffs!.find(b => b.id === defaultPolarId)!;
    expect(defaultPolarEntry.facts?.stellarAttachments).toEqual({ kind: 'quantity', unit: 'count', value: 0 });
    project.buffs = project.buffs!.filter(b => b.id !== defaultPolarId);

    // Place a Cryo resonance bar [0, 5000) and a Polar Field bar [2000, 9000) with 6 layers
    const cryoBuffId = addTimelineBuff(project, { actorId: cryoRes!.actorId, ref: cryoRes!.ref, startMs: 0, durationMs: 5000 });
    const polarBuffId = addTimelineBuff(project, { actorId: polarField!.actorId, ref: polarField!.ref, startMs: 2000, durationMs: 7000, stacks: 6 });

    // Place two identical ordinary Cryo hits of Odette: t=1000 (inside cryoRes only) and t=3000 (inside cryoRes + polarField) and t=10000 (outside both)
    const cryoHit = characterHitRef(odette.character, 'odette.skill.param2');
    const hitCryoOnly = addSelectedHit(project, odetteId, cryoHit, 1000, { crit: 'expected', reaction: 'none' });
    const hitBoth = addSelectedHit(project, odetteId, cryoHit, 3000, { crit: 'expected', reaction: 'none' });
    const hitOutside = addSelectedHit(project, odetteId, cryoHit, 10000, { crit: 'expected', reaction: 'none' });

    const result = evaluateTimeline(project);
    const view = projectTimelineView(project, result);

    // Both confirmed global buffs appear on globalBuffs (editable) and NOT duplicated on actor lanes
    const globalCryoBar = view.globalBuffs.find(bar => bar.recordId === cryoBuffId);
    const globalPolarBar = view.globalBuffs.find(bar => bar.recordId === polarBuffId);
    expect(globalCryoBar?.meta.isConfirmedRecord).toBe(true);
    expect(globalCryoBar?.globalKind).toBe('resonance');
    expect(globalPolarBar?.meta.isConfirmedRecord).toBe(true);
    expect(globalPolarBar?.globalKind).toBe('field');
    expect(globalPolarBar?.meta.stacks).toBe(6);
    expect(globalPolarBar?.meta.maxStacks).toBe(12);
    for (const lane of view.byActor.values()) {
      expect(lane.buffs.some(bar => bar.recordId === cryoBuffId || bar.recordId === polarBuffId)).toBe(false);
    }

    // Inspector resolves full card and 0..12 stack editor for 极星辉域
    const polarInspection = buildTimelineBuffInspection(project, result, globalPolarBar!);
    expect(polarInspection.card.name).toBe('极星辉域');
    expect(polarInspection.stackSpec).toMatchObject({ key: 'stellarAttachments', max: 12, value: 6 });

    // Verify numerical effects: Cryo resonance adds +15% CRIT Rate at t=1000 vs t=10000; Polar Field adds +34% Cryo DMG (6 layers) at t=3000 vs t=1000
    const dmgOutside = result.points.find(p => p.id === hitOutside)!.value!;
    const dmgCryoOnly = result.points.find(p => p.id === hitCryoOnly)!.value!;
    const dmgBoth = result.points.find(p => p.id === hitBoth)!.value!;
    expect(dmgCryoOnly).toBeGreaterThan(dmgOutside);
    expect(dmgBoth).toBeGreaterThan(dmgCryoOnly);

    // Edit Polar Field stacks from 6 -> 12 via editProjectBuff and verify damage increases further
    editProjectBuff(project, { kind: 'set-fact', id: polarBuffId, key: 'stellarAttachments', value: { kind: 'quantity', unit: 'count', value: 12 } });
    const afterResult = evaluateTimeline(project);
    expect(afterResult.points.find(p => p.id === hitBoth)!.value!).toBeGreaterThan(dmgBoth);
  });

  it('exposes 双岩, 双草, 月兆满辉, and 普通超导 as editable timeline global buffs with distinct labels', async () => {
    // 1. Geo + Dendro team: 2 Geo + 2 Dendro
    const [zhongli, navia, nahida, collei] = await Promise.all([
      makeBuild('zhongli', 'beginnersprotector', 0),
      makeBuild('navia', 'wastergreatsword', 0),
      makeBuild('nahida', 'apprenticesnotes', 0),
      makeBuild('collei', 'huntersbow', 0),
    ]);
    const geoDendroProject = createEmptyProject();
    geoDendroProject.enemy = defaultEnemy(100);
    const naviaId = addActorFromBuild(geoDendroProject, navia);
    addActorFromBuild(geoDendroProject, zhongli);
    addActorFromBuild(geoDendroProject, nahida);
    addActorFromBuild(geoDendroProject, collei);

    const geoDendroChoices = buildTimelineBuffChoices(geoDendroProject, naviaId).all;
    expect(geoDendroChoices.find(o => o.ref.id === 'resonance.geo.damage')?.label).toBe('坚定之岩（护盾增伤）');
    expect(geoDendroChoices.find(o => o.ref.id === 'resonance.geo.resistance')).toMatchObject({
      label: '坚定之岩（减岩抗）',
      durationMs: 15000,
      globalKind: 'resonance',
    });
    expect(geoDendroChoices.find(o => o.ref.id === 'resonance.dendro.first')).toMatchObject({
      label: '蔓生之草（激化/绽放）',
      durationMs: 6000,
      globalKind: 'resonance',
    });
    expect(geoDendroChoices.find(o => o.ref.id === 'resonance.dendro.second')).toMatchObject({
      label: '蔓生之草（超激/超绽）',
      durationMs: 6000,
      globalKind: 'resonance',
    });

    // Place Geo resistance shred [0, 15000) and verify Geo damage increases inside the interval
    const geoResOpt = geoDendroChoices.find(o => o.ref.id === 'resonance.geo.resistance')!;
    const geoResBuffId = addTimelineBuff(geoDendroProject, { actorId: geoResOpt.actorId, ref: geoResOpt.ref, startMs: 0 });
    const naviaHit = characterHitRef(navia.character, 'navia.skill.param1');
    const geoIn = addSelectedHit(geoDendroProject, naviaId, naviaHit, 1000, { crit: 'expected', reaction: 'none' });
    const geoOut = addSelectedHit(geoDendroProject, naviaId, naviaHit, 16000, { crit: 'expected', reaction: 'none' });
    const geoResult = evaluateTimeline(geoDendroProject);
    expect(geoResult.points.find(p => p.id === geoIn)!.value!).toBeGreaterThan(geoResult.points.find(p => p.id === geoOut)!.value!);
    const geoView = projectTimelineView(geoDendroProject, geoResult);
    expect(geoView.globalBuffs.find(bar => bar.recordId === geoResBuffId)?.meta.isConfirmedRecord).toBe(true);

    // 2. Full Moonsign + Superconduct team: 2 Moonsign (Flins + Columbina) + Cryo (Kaeya) + Electro (Fischl)
    const [flins, columbina, kaeya, fischl] = await Promise.all([
      makeBuild('flins', 'beginnersprotector', 0),
      makeBuild('columbina', 'apprenticesnotes', 0),
      makeBuild('kaeya', 'dullblade', 0),
      makeBuild('fischl', 'huntersbow', 0),
    ]);
    const moonProject = createEmptyProject();
    moonProject.enemy = defaultEnemy(100);
    const flinsId = addActorFromBuild(moonProject, flins);
    addActorFromBuild(moonProject, columbina);
    addActorFromBuild(moonProject, kaeya);
    addActorFromBuild(moonProject, fischl);

    const moonChoices = buildTimelineBuffChoices(moonProject, flinsId).all;
    const gleamChoices = moonChoices.filter(o => o.globalKind === 'gleam');
    expect(gleamChoices.map(o => o.label).sort()).toEqual(['月兆满辉（凯亚）', '月兆满辉（菲谢尔）']);
    expect(gleamChoices.every(o => o.durationMs === 20000)).toBe(true);
    expect(moonChoices.find(o => o.ref.id === 'reaction.superconduct.physical-resistance')).toMatchObject({
      label: '超导减物抗',
      durationMs: 12000,
      globalKind: 'field',
    });
  });

  it('hides ordinary reaction choices on direct stellar/lunar hits like Mitya E4 while keeping them on ordinary hits', async () => {
    const [mitya, flins] = await Promise.all([
      makeBuild('mitya', 'apprenticesnotes', 6),
      makeBuild('flins', 'beginnersprotector', 0),
    ]);
    const e3 = findBuildHit(mitya, characterHitRef(mitya.character, 'mitya.skill.param3'))!;
    const e4 = findBuildHit(mitya, characterHitRef(mitya.character, 'mitya.skill.param4'))!;
    expect(hitOrdinaryReactions(e3.hit, e3.hit.element)).toEqual(['aggravate']);
    expect(hitOrdinaryReactions(e4.hit, e4.hit.element)).toEqual([]);

    // Reconciling a direct stellar-conduct hit clears any stale ordinary reaction.
    const doc = createDamageCalculation(
      mitya,
      { hit: characterHitRef(mitya.character, 'mitya.skill.param4'), crit: 'critical', reaction: { type: 'aggravate', trigger: 'record-owner' } },
      defaultEnemy(),
    );
    const hitRecord = doc.project.timeline.find(entry => entry.id === doc.recordId)!;
    const reconciled = reconcileCalculatorHitState(doc.project, doc.actorId, hitRecord.damage!, 0, doc.recordId);
    expect(reconciled.damage.reaction).toBe('none');

    // Direct lunar-charged hits also do not offer ordinary Aggravate.
    const lunarHit = flins.character.talents.flatMap(t => t.hits).find(h => Object.hasOwn(h.damage, 'lunar-charged'))!;
    expect(hitOrdinaryReactions(lunarHit, lunarHit.element)).toEqual([]);
  });
});
