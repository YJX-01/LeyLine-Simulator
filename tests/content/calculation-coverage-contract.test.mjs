import assert from 'node:assert/strict';
import { test } from 'node:test';
import { calculationCoverage } from '../../tools/lib/audit/calculation/calculation-coverage.mjs';
import { auditCharacterClauses } from '../../tools/lib/audit/roster/roster-evaluation.mjs';
import { loadContentSchema } from '../../tools/lib/catalog/load-content-schema.mjs';
import { createRuntimeCatalog } from '../../tools/lib/catalog/runtime-catalog.mjs';

const mixedPassives = { kachina: 3, kinich: 3, lynette: 2, mualani: 3 };
const noncombatPassives = ['qiqi', 'yoimiya', 'thoma', 'yaoyao', 'wanderer', 'aratakiitto'];
const noviceWeapons = ['dullblade', 'wastergreatsword', 'apprenticesnotes', 'huntersbow', 'beginnersprotector'];
const catalog = await createRuntimeCatalog({
  characters: [...Object.keys(mixedPassives), ...noncombatPassives, 'yanfei', 'kaeya'],
  weapons: noviceWeapons, sets: ['noblesseoblige'], actions: [],
});
const engine = await loadContentSchema('/src/engine/src/index.ts');
const validate = (kind, entity) => (kind === 'character' ? engine.compileStructuredCharacter(entity) : engine.compileCalculation(entity.calculation.bundle));

test('map markers with combat contributions stay open while noncombat passives close', async () => {
  const characters = await Promise.all([...Object.keys(mixedPassives), ...noncombatPassives].map(id => catalog.get('characters', id)));
  const weapons = await Promise.all(noviceWeapons.map(id => catalog.get('weapons', id)));
  const rows = auditCharacterClauses({ characters, weapons, sets: [] }, engine).rows;
  for (const { id } of characters) {
    const row = rows.find(entry => entry.entity === id && entry.field === `/passives/${mixedPassives[id] ?? 2}`);
    assert.equal(row?.status, Object.hasOwn(mixedPassives, id) ? '战斗贡献待逐条件验收' : '生活用途', id);
  }
});

test('Yanfei C1 grant gate requires the C6 fourth seal and rejects premature C5 grant', async () => {
  const character = await catalog.get('characters', 'yanfei');
  const weapon = await catalog.get('weapons', 'apprenticesnotes');
  const granted = engine.grantedBuildEffects;
  const checkGrant = fn => auditCharacterClauses({ characters: [character], weapons: [weapon], sets: [] }, { ...engine, grantedBuildEffects: fn })
    .rows.find(row => row.field === '/constellations/0').grantGate;
  assert.equal(checkGrant(granted), true);
  const fourthSealId = character.metadata.constellations[0].buffs.find(buff => buff.activation?.constellation === 6).id;
  assert.equal(checkGrant(build => granted(build).filter(grant => grant.effect.identity.id !== fourthSealId)), false);
  assert.equal(checkGrant(build => (build.constellation === 5 ? granted({ ...build, constellation: 6 }) : granted(build))), false);
});

test('coverage audit fails on tampered formulas, missing validation and dropped entities', async () => {
  const [kaeya, dullblade, noblesse] = await Promise.all([
    catalog.get('characters', 'kaeya'), catalog.get('weapons', 'dullblade'), catalog.get('sets', 'noblesseoblige'),
  ]);
  const scope = { ...catalog.inventory, characters: [kaeya.id], weapons: [dullblade.id], sets: [noblesse.id] };
  const audit = (character, customValidate = validate) => calculationCoverage(scope, [character], [dullblade], [noblesse], { validate: customValidate });
  const baseline = audit(kaeya);
  const hitId = 'kaeya.skill.param1';
  const expectedOutputs = kaeya.talents.flatMap(talent => talent.hits).reduce((total, hit) => total + Object.keys(hit.damage).length, 0);
  assert.equal(baseline.summary.supportedOutputs, expectedOutputs);
  assert.equal(baseline.entries.find(entry => entry.kind === 'hit' && entry.selector.hitId === hitId).resolution, 'complete');
  const broken = structuredClone(kaeya);
  broken.calculation.bundle.formulas = broken.calculation.bundle.formulas.filter(f => f.identity.id !== 'ordinary-hit');
  const invalid = audit(broken);
  assert.ok(invalid.summary.invalidDefinitions > 0);
  assert.equal(invalid.entries.find(entry => entry.kind === 'hit' && entry.selector.hitId === hitId).scopes[0].resolution, 'unavailable');
  assert.ok(invalid.summary.supportedOutputs < baseline.summary.supportedOutputs);
  const unvalidated = calculationCoverage(scope, [kaeya], [dullblade], [noblesse]);
  assert.equal(unvalidated.summary.supportedOutputs, 0);
  assert.equal(unvalidated.summary.invalidDefinitions, 3);
  assert.throws(() => calculationCoverage({ ...scope, characters: [kaeya.id, 'jean'] }, [kaeya], [dullblade], [noblesse]), /complete ordered manifest/);
});
