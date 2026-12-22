import { eventCounts } from '../../../helpers/catalog-calculation';
import { packDocument } from '../../../../src/web/src/domain/shared/content-document';
import { selectCatalogHit } from '../../../helpers/catalog-calculation';
import { describe, expect, it } from 'vitest';
import { DATA_VERSION, getArtifactMain, getBuildSources, getCharacter, getWeapon } from '@leyline/game-data';
import type { Build, DamageRequest } from '@leyline/schema';
import { compareTimelineLoadouts, evaluateDamage, evaluateTimeline, resolveBuild } from '@leyline/engine';
import { calculatorRequest, createDamageCalculation, parseDamageCalculator } from '../../../../src/web/src/domain/calculator';
import { syncCalculatorDocumentBuiltins } from '../../../../src/web/src/domain/workbench/action-states-hydration';
import { evaluateLoadoutComparison } from '../../../../src/web/src/domain/account/loadout-comparison';
import { copyCharacterDefinition } from '../../../../src/web/src/domain/imports/character-definition';
import { addAttributeCapture, defaultEnemy } from '../../../../src/web/src/domain/workbench/project-mutations';

// Independent legal calculation settings from pinned genshin-db and KQM. No player build/observed axis.
async function buildFor(id: string, weapon: string, constellation = 0): Promise<Build> {
  return { kind: 'calculation-build', ...await getBuildSources(), dataVersion: DATA_VERSION, character: await getCharacter(id), weapon: await getWeapon(weapon), artifactMain: await getArtifactMain(),
    level: 90, ascension: 6, constellation, talents: { normal: 9, skill: 9, burst: 9 }, weaponLevel: 70, weaponAscension: 4, refinement: 1, artifacts: [], sets: [] };
}
const request = (build: Build): DamageRequest => ({ ...selectCatalogHit(build, `${build.character.id}.skill`, 0), crit: 'noncritical', reaction: 'none', ...(build.character.id === 'beidou' ? { facts: eventCounts({ counterCharge: 2 }) } : {}) });

describe('source-backed query coverage preserves all other guards', () => {
  it.each([0, 1])('calculates Kaeya C%i icicle from an independent anchor through file and candidate recomputation', async constellation => {
    const build = await buildFor('kaeya', 'dullblade', constellation);
    const document = createDamageCalculation(build, { hit: { definition: { group: 'characters' as const, namespace: 'builtin', id: 'kaeya' }, hitId: 'kaeya.burst.param1' }, crit: 'noncritical', reaction: 'none' }, defaultEnemy());
    const hit = document.project.timeline[0];
    hit.timeMs = 1000;
    const source = addAttributeCapture(document.project, document.actorId, 'kaeya.burst', 0);
    hit.damage!.capture = { recordId: source, phase: 'before' };
    // addAttributeCapture validates atomically and replaces project arrays, so edit the accepted record.
    document.project.timeline.find(record => record.id === hit.id)!.damage = hit.damage;
    const original = JSON.stringify(document);
    const attack = 18.6984 * 8.349 + 66.90411 + 23.245 * 5.968 + 46.7;
    const expected = attack * 1.3192 * 0.45;
    const reopened = parseDamageCalculator(JSON.stringify(packDocument('damage-calculator', document)));
    const output = evaluateTimeline(reopened.project);
    expect(output.status).toBe('complete');
    expect(output.totalValue).toBeCloseTo(expected, 8);
    expect(output.points).toHaveLength(1);
    expect(output.reads?.some(read => read.recordId === source && read.timeMs === 0 && read.key === 'attack')).toBe(true);
    expect(evaluateDamage(build, hit.damage, defaultEnemy()).value).toBeNull(); // No fallback reader.
    const candidate = { ...build, weapon: await getWeapon('silversword') };
    const comparison = compareTimelineLoadouts(reopened.project, [{ id: 'silversword', replacements: [{ actorId: document.actorId, build: candidate }] }]);
    const changed = (18.6984 * 8.349 + 66.90411 + 32.93 * 5.968 + 46.7) * 1.3192 * 0.45;
    expect(comparison.candidates[0].result.totalValue).toBeCloseTo(changed, 8);
    expect(comparison.candidates[0].delta).toBeCloseTo(changed - expected, 8);
    expect(JSON.stringify(document)).toBe(original);
    const record = reopened.project.timeline.find(record => record.id === hit.id)!;
    record.damage!.capture!.phase = null;
    const fallbackCapture = evaluateTimeline(reopened.project);
    expect(fallbackCapture.status).toBe('complete');
    expect(fallbackCapture.totalValue).toBeCloseTo(expected, 8);
    record.damage!.capture!.phase = 'before';
    reopened.project.candidate.actors[0].build!.constellation = 2;
    expect(evaluateTimeline(reopened.project).totalValue).toBeCloseTo(expected, 8);
    expect(evaluateTimeline(reopened.project).status).toBe('complete');
  });

  it('automatically aligns built-in definitions on main and baseline projects while preserving custom definitions', async () => {
    const build = structuredClone(await buildFor('kaeya', 'dullblade', 3));
    // An earlier current-format snapshot with older halved Kaeya skill multipliers.
    const halvedParams = new Set<object>();
    for (const group of [build.character.talents, build.character.metadata.talents]) {
      const param = group.find(talent => talent.id === 'kaeya.skill')?.parameters.find(item => item.id === 'param1');
      if (param && !halvedParams.has(param)) {
        halvedParams.add(param);
        param.values = param.values.map(value => value * 0.5);
      }
    }
    const document = createDamageCalculation(build, request(build), defaultEnemy());
    expect(document.project.combatBaseline).toBeDefined();
    const original = JSON.stringify(document);
    const fullDamage = (18.6984 * 8.349 + 66.90411 + 23.245 * 5.968 + 46.7) * 3.824 * 0.45;
    expect(evaluateTimeline(document.project).totalValue).toBeCloseTo(fullDamage * 0.5, 8);
    const synced = await syncCalculatorDocumentBuiltins(document);
    expect(synced.updated).toBe(true);
    const updated = evaluateTimeline(synced.document.project);
    expect(updated.status).toBe('complete');
    expect(updated.totalValue).toBeCloseTo(fullDamage, 8);
    expect(JSON.stringify(document)).toBe(original);

    // Baseline comparisons stay aligned on both baseline and candidate.
    document.baseline = structuredClone(document.project);
    const syncedComparison = await syncCalculatorDocumentBuiltins(document);
    expect(syncedComparison.updated).toBe(true);
    expect(evaluateTimeline(syncedComparison.document.baseline!).totalValue).toBeCloseTo(fullDamage, 8);
    delete document.baseline;

    // User-authored custom definitions are never overwritten by built-in catalog data.
    const custom = copyCharacterDefinition(build.character, build.dataVersion);
    document.project.candidate.actors[0].build!.character = custom;
    document.project.timeline[0].damage!.hit.definition = { group: 'characters', namespace: custom.namespace, id: custom.id };
    const syncedCustom = await syncCalculatorDocumentBuiltins(document);
    expect(syncedCustom.document.project.candidate.actors[0].build!.character.id).toBe(custom.id);
    expect(evaluateTimeline(syncedCustom.document.project).totalValue).toBeCloseTo(fullDamage * 0.5, 8);
  });
  it.each([0, 1, 2, 3])('calculates Kaeya C%i E including only unlocked talent bonuses', async constellation => {
    const build = await buildFor('kaeya', 'dullblade', constellation);
    const attack = 18.6984 * 8.349 + 66.90411 + 23.245 * 5.968 + 46.7;
    const expected = attack * (constellation === 3 ? 3.824 : 3.2504) * 0.5 * 0.9;
    const direct = evaluateDamage(build, request(build), defaultEnemy());
    expect(direct.status).toBe('complete');
    expect(direct.value).toBeCloseTo(expected, 8);
    const document = createDamageCalculation(build, request(build), defaultEnemy());
    const reopened = parseDamageCalculator(JSON.stringify(packDocument('damage-calculator', document)));
    expect(evaluateTimeline(reopened.project).totalValue).toBeCloseTo(expected, 8);
    expect(reopened.project.candidate.actors[0].build!.talents.skill).toBe(9);
  });

  it('isolates copied definitions and blocks stale hit references without mutating inputs', async () => {
    const build = await buildFor('beidou', 'wastergreatsword');
    const original = JSON.stringify(build);
    expect(evaluateDamage(build, request(build), defaultEnemy()).status).toBe('complete');
    const staleHit = request(build);
    staleHit.hit.definition.id = 'other';
    expect(evaluateDamage(build, staleHit, defaultEnemy()).value).toBeNull();
    const copied = copyCharacterDefinition(build.character, build.dataVersion);
    expect(evaluateDamage({ ...build, character: copied }, request(build), defaultEnemy()).value).toBeNull();
    expect(evaluateDamage({ ...build, character: copied }, { ...request(build), hit: { definition: { group: 'characters', id: copied.id, namespace: copied.namespace }, hitId: request(build).hit.hitId } }, defaultEnemy()).value).toBeGreaterThan(0);
    expect(JSON.stringify(build)).toBe(original);
  });

  it('applies unified safe fallbacks for missing counter/weapon/crit inputs while rejecting invalid structural derivatives', async () => {
    const build = await buildFor('beidou', 'wastergreatsword');
    const missing = evaluateDamage(build, { ...request(build), facts: undefined }, defaultEnemy());
    expect(missing.status).toBe('complete');
    expect(missing.value).toBeGreaterThan(0);
    expect(missing.value!).toBeLessThan(evaluateDamage(build, request(build), defaultEnemy()).value!);
    const weapon = await getWeapon('wolfsgravestone');
    const fallbackWeapon = evaluateDamage({ ...build, weapon }, request(build), defaultEnemy());
    expect(fallbackWeapon.status).toBe('complete');
    expect(fallbackWeapon.value).toBeGreaterThan(0);
    const configured = request(build);
    configured.facts!.push({ subject: { kind: 'actor', id: 'owner' }, values: { 'wolfsgravestone.low-target-hitActive': {
      value: { kind: 'boolean', value: false }, provenance: 'explicit', sourceRefs: [] } } });
    expect(evaluateDamage({ ...build, weapon }, configured, defaultEnemy()).value).toBeCloseTo(fallbackWeapon.value!, 8);
    const fallbackCrit = evaluateDamage(build, { ...request(build), crit: null }, defaultEnemy());
    expect(fallbackCrit.status).toBe('complete');
    expect(fallbackCrit.assumptions?.some(a => a.key === 'critMode')).toBe(true);
    expect(evaluateDamage({ ...build, weapon: await getWeapon('dullblade') }, request(build), defaultEnemy()).status).toBe('invalid');
    expect(evaluateDamage({ ...build, refinement: 2 }, request(build), defaultEnemy()).status).toBe('invalid');
  });

  it('safely skips Kaeya C1 Cryo/Frozen aura bonus when omitted while keeping C4 Skill damage complete', async () => {
    const build = await buildFor('kaeya', 'dullblade', 1);
    const normal = build.character.talents.find(talent => talent.category === 'normal')!;
    const output = evaluateDamage(build, { ...selectCatalogHit(build, normal.id, 0), crit: 'expected', reaction: 'none' }, defaultEnemy());
    expect(output.status).toBe('complete');
    expect(output.value).toBeGreaterThan(0);
    expect(evaluateDamage({ ...build, constellation: 4 }, request(build), defaultEnemy()).status).toBe('complete');
  });

  it('recomputes isolated candidates through the exported service, domain request and file reopening', async () => {
    const build = await buildFor('beidou', 'wastergreatsword');
    const document = createDamageCalculation(build, request(build), defaultEnemy());
    const original = JSON.stringify(document);
    const candidate = { ...build, weapon: await getWeapon('oldmercspal') };
    const candidates = [{ id: 'oldmercspal', replacements: [{ actorId: document.actorId, build: candidate }] }];
    const comparison = compareTimelineLoadouts(document.project, [...candidates,
      { id: 'unknown-wolfsgravestone-window', replacements: [{ actorId: document.actorId, build: { ...build, weapon: await getWeapon('wolfsgravestone') } }] },
      { id: 'unchanged-source', replacements: [{ actorId: document.actorId, build }] },
    ]);
    const attack = 18.87648 * 8.349 + 67.54129;
    const expectedBefore = (attack + 23.245 * 5.968 + 46.7) * 7.5072 * 1.24 * 0.45;
    const expectedAfter = (attack + 32.93 * 5.968 + 46.7) * 7.5072 * 1.24 * 0.45;
    expect(comparison.baseline.totalValue).toBeCloseTo(expectedBefore, 8);
    expect(comparison.candidates[0].result.totalValue).toBeCloseTo(expectedAfter, 8);
    expect(comparison.candidates[0].delta).toBeCloseTo(expectedAfter - expectedBefore, 8);
    expect(comparison.candidates[0].sources.builds).toEqual([{ actorId: document.actorId, fields: ['weapon'] }]);
    expect(comparison.candidates[1].result.status).toBe('complete');
    expect(comparison.candidates[1].result.totalValue).toBeGreaterThan(expectedBefore);
    expect(comparison.candidates[1].delta).toBeGreaterThan(0);
    expect(comparison.candidates[2].result.totalValue).toBeCloseTo(expectedBefore, 8);
    expect(comparison.candidates[2].delta).toBe(0);
    document.baseline = JSON.parse(JSON.stringify(document.project));
    document.project.candidate.actors[0].build = candidate;
    const reopened = parseDamageCalculator(JSON.stringify(packDocument('damage-calculator', document)));
    const response = evaluateLoadoutComparison(calculatorRequest(reopened, 7));
    expect(response.taskId).toBe(7);
    expect(response.comparison!.candidates[0].result.totalValue).toBeCloseTo(expectedAfter, 8);
    expect(JSON.stringify(document.baseline)).toBe(JSON.stringify(JSON.parse(original).project));
    expect(build.weapon?.id).toBe('wastergreatsword');
    const invalid = { ...candidates[0], replacements: [{ actorId: 'kaeya', build: candidate }] };
    expect(() => compareTimelineLoadouts(document.project, [invalid])).toThrow('同一角色');
    document.project.timeline[0].damage!.facts = eventCounts({ counterCharge: null });
    expect(() => calculatorRequest(document, 8)).toThrow('同轴比较');
    expect(() => parseDamageCalculator(JSON.stringify({ ...reopened, schemaVersion: 0 }))).toThrow();
  });

  it.each([
    ['apprenticesnotes', 23.245], ['beginnersprotector', 23.245], ['huntersbow', 23.245], ['wastergreatsword', 23.245],
    ['ironpoint', 32.93], ['oldmercspal', 32.93], ['pocketgrimoire', 32.93], ['seasonedhuntersbow', 32.93],
  ] as const)('carries reviewed no-passive semantics and unchanged growth for %s', async (id, base) => {
    const weapon = await getWeapon(id);
    expect(weapon.calculation.bundle.formulas).toEqual([]);
    expect(weapon.calculation.bundle.effects).toEqual([]);
    expect(weapon.baseAttack * weapon.attackCurve[70] + weapon.promotion[4]).toBeCloseTo(base * 5.968 + 46.7, 10);
    expect(weapon.promotion).toHaveLength(5);
    expect(weapon.calculation.ruleIds).toEqual([]);
  });
});
