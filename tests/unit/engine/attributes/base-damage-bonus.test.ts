import { describe, expect, it } from 'vitest';
import { DATA_VERSION, getArtifactMain, getBuildSources, getCharacter, getWeapon } from '@leyline/game-data';
import { elements, projectSchema, putHitFact, type Build, type DamageRequest, type Enemy, type Project } from '@leyline/schema';
import { evaluateDamage, evaluateTimeline, resolveBuild, compileCalculation, evaluateFormula } from '@leyline/engine';
import { addActorFromBuild, addSkillHit, addAttributeCapture, setDamageEffectApplication } from '../../../../src/web/src/domain/workbench/real-project';
import { createEmptyProject } from '../../../../src/web/src/domain/workbench/workbench-project';

// Legal independent single-point settings from pinned growth/weapon/talent sources.
// No player equipment, recorded sequence or game-observed damage is claimed.
const enemy: Enemy = { level: 90, resistances: Object.fromEntries(elements.map(element => [element, 0.1])) as Enemy['resistances'], defenseReduction: 0, defenseIgnore: 0 };
async function setting(id = 'jean', weapon = 'cinnabarspindle'): Promise<Build> {
  return { schemaVersion: '0.5.0', kind: 'calculation-build', ...await getBuildSources(), dataVersion: DATA_VERSION, character: await getCharacter(id), weapon: await getWeapon(weapon),
    artifactMain: await getArtifactMain(), sets: [], artifacts: [], level: 90, ascension: 6, constellation: 0,
    talents: { normal: 9, skill: 9, burst: 9 }, weaponLevel: 90, weaponAscension: 6, refinement: 1 };
}
function query(build: Build, request: DamageRequest = { hit: { definition: { group: 'characters' as const, namespace: 'builtin', id: 'jean' }, hitId: 'jean.skill.param1' }, crit: 'noncritical', reaction: 'none' }, withCinnabarBuff = true) {
  const project = createEmptyProject();
  project.enemy = enemy;
  const actor = addActorFromBuild(project, build);
  const talent = build.character.talents.find(skill => skill.hits.some(hit => hit.id === request.hit.hitId))!;
  const hit = addSkillHit(project, actor, talent.id, talent.hits.findIndex(hit => hit.id === request.hit.hitId), 0, request);
  if (withCinnabarBuff && build.weapon?.id === 'cinnabarspindle') {
    project.buffs = [{
      id: 'buff-cinnabar',
      actorId: actor,
      buff: { namespace: 'builtin', id: 'cinnabarspindle.defense-skill-base.base' },
      startMs: 0,
      endMs: 100,
    }];
  }
  const result = evaluateTimeline(project);
  const instance = result.effectInstances!.find(instance => instance.content?.entity === 'cinnabarspindle');
  return { project, actor, hit, instance };
}
const jeanAttack = 18.62 * 8.739 + 76.4582 + 41.0671 * 7.275 + 155.6;
const jeanDefense = (59.83 * 8.739 + 245.7) * (1 + 0.150133 * 4.594);

describe('hit-local flat bonuses share source dependency evaluation and recipient damage multipliers', () => {
  it.each([1, 2, 3, 4, 5])('calculates Cinnabar R%i on the qualifying hit using its independent DEF contribution', async refinement => {
    const build = await setting();
    build.refinement = refinement;
    const { project, instance } = query(build);
    expect(instance?.requiresApplication).toBeUndefined();
    const before = JSON.stringify(project);
    const result = evaluateTimeline(projectSchema.parse(JSON.parse(before)));
    const added = jeanDefense * [0.4, 0.5, 0.6, 0.7, 0.8][refinement - 1];
    expect(result.status).toBe('complete');
    expect(result.points).toHaveLength(1);
    expect(result.points[0].real?.baseDamage).toBeCloseTo(jeanAttack * 4.964, 8);
    expect(result.points[0].real?.baseDamageBonus).toBeCloseTo(added, 8);
    expect(result.totalValue).toBeCloseTo((jeanAttack * 4.964 + added) * 0.5 * 0.9, 8);
    expect(result.reads?.some(read => read.key === 'baseDamageBonus' && read.unit === 'damage')).toBe(true);
    expect(result.reads?.some(read => read.key === 'defense' && Math.abs(read.value! - jeanDefense) < 1e-8)).toBe(true);
    expect(JSON.stringify(project)).toBe(before);
    const panel = resolveBuild(build);
    expect(Object.hasOwn(panel.stats, 'baseDamageBonus')).toBe(false);
  });

  it.each(['missing', 'unknown', 'inactive'] as const)('keeps %s Cinnabar application distinct', async mode => {
    const build = await setting();
    const { project, hit, instance } = query(build);
    if (mode !== 'missing') setDamageEffectApplication(project, hit, instance!.id, mode === 'inactive' ? false : null);
    const result = evaluateTimeline(project);
    expect(result.status).toBe('complete');
    const added = mode === 'missing' ? jeanDefense * 0.4 : 0;
    expect(result.points[0].real?.baseDamageBonus).toBeCloseTo(added, 8);
    expect(result.totalValue).toBeCloseTo((jeanAttack * 4.964 + added) * 0.45, 8);
    if (mode === 'inactive') expect(result.reads?.some(read => read.key === 'defense')).toBe(false);
    expect(evaluateDamage(build, project.timeline[0].damage, enemy).status).toBe(mode === 'missing' ? 'complete' : 'invalid');
  });

  it('applies recipient Hydro bonus, expected crit and vaporize after adding the Cinnabar base', async () => {
    const build = await setting('xingqiu');
    const { project, hit, instance } = query(build, { hit: { definition: { group: 'characters' as const, namespace: 'builtin', id: 'xingqiu' }, hitId: 'xingqiu.skill.param1' }, crit: 'expected', reaction: { type: 'vaporize', trigger: 'record-owner' } });
    setDamageEffectApplication(project, hit, instance!.id, true);
    const attack = (16.9176 * 8.349 + 60.53229 + 41.0671 * 7.275 + 155.6) * 1.24;
    const defense = (63.51975 * 8.349 + 227.2725) * (1 + 0.150133 * 4.594);
    const result = evaluateTimeline(project);
    expect(result.status).toBe('complete');
    expect(result.totalValue).toBeCloseTo((attack * 2.856 + defense * 0.4) * 1.2 * (1 + 0.05 * 0.5) * 0.5 * 0.9 * 2, 8);
    expect(result.points[0].real?.reaction?.multiplier).toBe(2);
  });

  it('ignores the skill-only source for normal attacks and rejects a mismatched application', async () => {
    const { project, actor, hit } = query(await setting(), { hit: { definition: { group: 'characters' as const, namespace: 'builtin', id: 'jean' }, hitId: 'jean.normal.param1' }, crit: 'noncritical', reaction: 'none' });
    expect(evaluateTimeline(project).status).toBe('complete');
    expect(evaluateTimeline(project).totalValue).toBeCloseTo(jeanAttack * 0.88796 * 0.5 * 0.9, 8);
    project.timeline[0].timeMs = 20;
    addSkillHit(project, actor, 'jean.skill', 0, 0, { crit: 'noncritical', reaction: 'none' });
    const instance = evaluateTimeline(project).effectInstances!.find(item => item.content?.entity === 'cinnabarspindle');
    const before = JSON.stringify(project);
    expect(() => setDamageEffectApplication(project, hit, instance!.id, true)).toThrow();
    expect(JSON.stringify(project)).toBe(before);
    project.timeline[0].damage!.effectApplications = [{ instanceId: instance!.id, active: true }];
    expect(evaluateTimeline(project).status).toBe('invalid');
  });

  it('recalculates refinement and level candidates, keeps originals independent, and flags removed source identities', async () => {
    const { project, hit, instance } = query(await setting());
    setDamageEffectApplication(project, hit, instance!.id, true);
    const before = JSON.stringify(project);
    const candidate = projectSchema.parse(JSON.parse(before));
    candidate.candidate.actors[0].build!.refinement = 5;
    expect(evaluateTimeline(candidate).totalValue).toBeCloseTo((jeanAttack * 4.964 + jeanDefense * 0.8) * 0.45, 8);
    candidate.candidate.actors[0].build!.weaponLevel = 1;
    candidate.candidate.actors[0].build!.weaponAscension = 0;
    const attack = 18.62 * 8.739 + 76.4582 + 41.0671;
    const defense = (59.83 * 8.739 + 245.7) * (1 + 0.150133);
    expect(evaluateTimeline(candidate).totalValue).toBeCloseTo((attack * 4.964 + defense * 0.8) * 0.45, 8);
    candidate.candidate.actors[0].build!.weapon = await getWeapon('favoniussword');
    const removed = evaluateTimeline(candidate);
    expect(removed.status).toBe('partial');
    expect(removed.diagnostics.some(diagnostic => diagnostic.code === 'stale-revision')).toBe(true);
    expect(JSON.stringify(project)).toBe(before);
  });

  it('rejects duplicate applications, wrong recipients and wrong contribution units', async () => {
    const { project, hit, instance } = query(await setting());
    setDamageEffectApplication(project, hit, instance!.id, true);
    const duplicate = structuredClone(project);
    duplicate.timeline[0].damage!.effectApplications!.push({ instanceId: instance!.id, active: false });
    expect(projectSchema.safeParse(duplicate).success).toBe(false);
    const recipient = structuredClone(project);
    addActorFromBuild(recipient, await setting('kaeya'));
    recipient.timeline[0].actor = recipient.candidate.actors[1].id;
    expect(evaluateTimeline(recipient).status).toBe('invalid');
    project.calculationProfile = 'dependency';
    project.effectRevisions = [{ instanceId: instance!.id, disabled: false, value: { value: jeanDefense * 0.4, unit: 'scalar' } }];
    expect(evaluateTimeline(project).diagnostics.some(diagnostic => diagnostic.code === 'unit')).toBe(true);
  });

  it('allows a recorded exception to a timed application independently of fixed-value revisions', async () => {
    const { project, hit, instance } = query(await setting());
    project.calculationProfile = 'dependency';
    project.effectRevisions = [{ instanceId: instance!.id, disabled: false, value: { value: jeanDefense * 0.4, unit: 'damage' } }];
    expect(evaluateTimeline(project).status).toBe('complete');
    setDamageEffectApplication(project, hit, instance!.id, false);
    expect(evaluateTimeline(project).totalValue).toBeCloseTo(jeanAttack * 4.964 * 0.45, 8);
    setDamageEffectApplication(project, hit, instance!.id, true);
    expect(evaluateTimeline(project).totalValue).toBeCloseTo((jeanAttack * 4.964 + jeanDefense * 0.4) * 0.45, 8);
    project.effectRevisions[0].disabled = true;
    expect(evaluateTimeline(project).totalValue).toBeCloseTo(jeanAttack * 4.964 * 0.45, 8);
  });

  it('reads a real Yun Jin buff dynamically on Kaeya normal attack', async () => {
    const build = await setting('kaeya', 'favoniussword');
    const yunjin = await setting('yunjin', 'beginnersprotector');
    yunjin.weaponLevel = 70; yunjin.weaponAscension = 4;
    const { project, hit } = query(build, { hit: { definition: { group: 'characters' as const, namespace: 'builtin', id: 'kaeya' }, hitId: 'kaeya.normal.param1' }, crit: 'noncritical', reaction: 'none' }, false);
    const yunjinId = addActorFromBuild(project, yunjin);
    const record = project.timeline.find(record => record.id === hit)!;
    record.timeMs = 1000;
    project.buffs = [{ id: 'buff-yunjin-q', actorId: yunjinId, buff: { namespace: 'builtin', id: 'yunjin.flying-cloud-base.base' }, startMs: 0, endMs: 12000 }];
    const result = evaluateTimeline(project);
    expect(result.status).toBe('complete');
    expect(result.points[0].real?.baseDamageBonus).toBeGreaterThan(0);
  });
});

describe('Yun Jin source component and canonical unknown boundaries', () => {
  it.each([[1, 61.5741, 0.3216], [9, 61.5741 * 8.349 + 220.311, 0.54672]])
    ('checks the actual T%i base component against an independent source DEF and recipient formula', async (level, defense, rate) => {
      // Isolated Q component. The T9 case excludes A4 by scope and is not a full character/team calculation.
      const yunjin = await getCharacter('yunjin');
      const formula = yunjin.calculation.bundle.formulas.find(formula => formula.identity.id === 'yunjin.flying-cloud-base')!;
      const parameter = yunjin.talents.find(skill => skill.id === 'yunjin.burst')!.parameters.find(parameter => parameter.id === 'param2')!;
      const compiled = compileCalculation(yunjin.calculation.bundle);
      expect(compiled.ok).toBe(true); if (!compiled.ok) return;
      const result = evaluateFormula(compiled.program, formula.identity, { def: { kind: 'quantity', unit: 'defense', value: defense }, rate: { kind: 'quantity', unit: 'scalar', value: parameter.values[level - 1] } });
      expect(result.outputs.bonus).toMatchObject({ state: 'known', value: { value: expect.closeTo(defense * rate, 8) } });
    });

  it.each([false, null, true])('respects explicit application %s on an explicit Yun Jin buff interval', async active => {
    const project = createEmptyProject();
    project.enemy = enemy;
    const source = await setting('yunjin', 'beginnersprotector');
    source.weaponLevel = 70; source.weaponAscension = 4;
    const owner = addActorFromBuild(project, source);
    const recipient = addActorFromBuild(project, await setting('kaeya', 'favoniussword'));
    project.timeline.push({ id: 'explicit-yunjin-burst', actor: owner, timeMs: 0, order: 0, kind: 'action', definition: owner + '-character', skillId: 'yunjin.burst' });
    project.buffs = [{ id: 'buff-yunjin-q', actorId: owner, buff: { namespace: 'builtin', id: 'yunjin.flying-cloud-base.base' }, startMs: 0, endMs: 12000, parentId: 'explicit-yunjin-burst' }];
    const hit = addSkillHit(project, recipient, 'kaeya.normal', 0, 1000, { crit: 'noncritical', reaction: 'none' });
    putHitFact(project.timeline.find(record => record.id === hit)!.damage!.facts ??= [], { kind: 'actor', id: recipient },
      'yunjin.flagFormation', { kind: 'boolean', value: false });
    const instance = evaluateTimeline(project).effectInstances!.find(instance => instance.modifiers?.some(modifier => modifier.definition === 'yunjin.flying-cloud-base.base'))!;
    setDamageEffectApplication(project, hit, instance.id, active);
    const result = evaluateTimeline(project);
    expect(result.status, result.diagnostics.map(row => row.message).join(' / ')).toBe('complete');
    if (active === true) {
      expect(result.points[0].real?.baseDamageBonus).toBeGreaterThan(0);
      expect(result.reads?.some(read => read.actor === owner && read.key === 'defense')).toBe(true);
    } else if (active === false) {
      expect(result.points[0].real?.baseDamageBonus).toBe(0);
      expect(result.reads?.some(read => read.actor === owner && read.key === 'defense')).toBe(false);
    }
    project.timeline[1].timeMs = 12000;
    expect(() => setDamageEffectApplication(project, hit, instance.id, true)).toThrow();
    project.timeline[1].damage!.effectApplications = [{ instanceId: instance.id, active: true }];
    expect(evaluateTimeline(project).status).toBe('invalid');
  });
});
