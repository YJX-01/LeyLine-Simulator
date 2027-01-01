import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readAssetCapture } from '../../tools/lib/assets/asset-capture.mjs';
import { createAssetIndex, missingCharacterIcons } from '../../tools/lib/assets/asset-index.mjs';
import { assertNumericAudit, numericAudit, readAuditJson } from '../../tools/lib/audit/calculation/numeric-audit.mjs';
import { assembleCalculationLibrary, readCalculationLibrary } from '../../tools/lib/catalog/calculation-library.mjs';
import { readCalculationData } from '../../tools/lib/catalog/catalog-data.mjs';
import { parseContentSource, readContentSource, writeContentSource } from '../../tools/lib/catalog/content-source.mjs';
import { loadWorkspaceModule, withModuleLoader } from '../../tools/lib/shared/module-loader.mjs';
import { catalogPlugin } from '../../tools/lib/build/catalog-plugin.mjs';

const root = new URL('../../', import.meta.url);
const shortNamesUrl = new URL('src/game-data/data/tables/artifact-set-short-names.json', root);
const shortNamesRaw = readFileSync(shortNamesUrl, 'utf8');
const engine = await loadWorkspaceModule('/src/engine/src/index.ts');
const { characterMetadataSchema } = await loadWorkspaceModule();
const sourceLibrary = readCalculationLibrary();
const closureFor = (library, roots) => {
  const result = engine.collectCalculationRoots(library, { roots, sourceIds: [], families: [] });
  assert.ok(result.ok, JSON.stringify(result.diagnostics));
  return result.bundle;
};

test('strict JSON sources preserve values and evidence dates while rejecting invalid syntax', () => {
  const value = readContentSource(fileURLToPath(shortNamesUrl));
  const origins = readContentSource(new URL('tools/data/sources/catalog/runtime-table-origins.json', root));
  assert.equal(value.source, undefined);
  assert.equal(origins['artifact-set-short-names'].source.accessedAt, '2026-11-08');
  assert.equal(value.sets.blizzardstrayer.shortName, '冰套');
  assert.deepEqual(parseContentSource(shortNamesRaw), value);
  for (const bad of [`${shortNamesRaw}\n// c`, shortNamesRaw.replace(/}\s*$/, ',}'), shortNamesRaw.replace('"冰套"', '1e400'), `\uFEFF${shortNamesRaw}`]) {
    assert.throws(() => parseContentSource(bad, 'artifact-set-short-names.json'));
  }
  const dir = mkdtempSync(join(tmpdir(), 'leyline-content-'));
  const outputPath = join(dir, 'artifact-set-short-names.json');
  try {
    writeContentSource(outputPath, value);
    assert.equal(readFileSync(outputPath, 'utf8'), `${JSON.stringify(value, null, 2)}\n`);
    assert.deepEqual(readContentSource(outputPath), value);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const supported = readContentSource(new URL('src/game-data/data/characters/xingqiu.json', root));
  const unsupported = readContentSource(new URL('src/game-data/data/characters/hutao.json', root));
  assert.deepEqual(characterMetadataSchema.parse(supported), { namespace: 'builtin', ...supported });
  assert.deepEqual(characterMetadataSchema.parse(unsupported), { namespace: 'builtin', ...unsupported });
  const duplicate = structuredClone(supported);
  duplicate.talents.push(duplicate.talents[0]);
  assert.throws(() => characterMetadataSchema.parse(duplicate), /重复/);
});

test('asset index resolves shared forms, reports missing dependencies and maps stat/buff icons', () => {
  const manifest = JSON.parse(readFileSync(new URL('assets/manifest.json', root), 'utf8'));
  const charDir = new URL('src/game-data/data/characters/', root);
  const characters = readdirSync(charDir).filter(file => file.endsWith('.json')).map(file => JSON.parse(readFileSync(new URL(file, charDir), 'utf8')));
  const index = createAssetIndex(manifest, characters, {});
  assert.deepEqual(missingCharacterIcons(index, characters), []);
  assert.equal(index.skills['aether-combat1'].file, index.skills['normal-skill_a_01'].file);
  assert.equal(index.skills['lumine-cryo-combat2'].file, index.skills['travelercryo-combat2'].file);
  assert.equal(index.constellations['aether-anemo-c6'].file, index.constellations['traveleranemo-c6'].file);
  assert.equal(index.skills['manekina-hydro-combat2'].file, index.skills['manekin-combat2'].file);
  assert.equal(index.characters['manekina-hydro'].file, index.characters.manekina.file);
  const withoutManekin = { ...manifest, assets: manifest.assets.filter(asset => asset.key !== 'manekin-combat2') };
  const missing = missingCharacterIcons(createAssetIndex(withoutManekin, characters, {}), characters);
  assert.equal(missing.length, 14);
  assert.ok(missing.some(item => item.key === 'manekina-hydro-combat2'));
  assert.ok(missing.some(item => item.key === 'manekin-pyro-combat2'));
  const { inputs } = readAssetCapture();
  const stats = Object.fromEntries(manifest.assets.filter(asset => asset.kind === 'stats').map(asset => [asset.key, inputs.get(asset.file)]));
  assert.equal(stats.critRate.sourceFilename, 'CritRateIcon');
  assert.equal(stats.critDamage.sourceFilename, 'CritDmgIcon');
  for (const stat of ['attack', 'hp', 'defense']) {
    const upper = stat === 'attack' ? 'ATTACK' : stat.toUpperCase();
    assert.notEqual(index.stats[stat].file, index.stats[`${stat}Percent`].file);
    assert.equal(stats[`${stat}Percent`].sourceFilename, `prop/FIGHT_PROP_${upper}_PERCENT.svg`);
    assert.equal(index.buffs[`flat-${stat}`].file, index.stats[stat].file);
    assert.equal(index.buffs[`${stat}-percent`].file, index.stats[`${stat}Percent`].file);
  }
});

test('catalog watcher invalidates virtual catalog modules only on canonical data changes', () => {
  const watcher = Object.assign(new EventEmitter(), { add() {} });
  const catalogId = '\0virtual:leyline-catalog/characters/dehya';
  const vueId = '/src/features/calculator/DamageCalculator.vue';
  const invalidated = [];
  const moduleGraph = {
    idToModuleMap: new Map([[catalogId, { id: catalogId }], [vueId, { id: vueId }]]),
    invalidateModule(mod) { invalidated.push(mod.id); },
  };
  catalogPlugin().configureServer({ watcher, moduleGraph, config: { server: { hmr: false } } });
  watcher.emit('change', resolve('src/web/src/features/calculator/DamageCalculator.vue'));
  assert.deepEqual(invalidated, []);
  for (const event of ['change', 'add', 'unlink']) {
    watcher.emit(event, resolve('src/game-data/data/calculation/common.json'));
    assert.deepEqual(invalidated.splice(0), [catalogId]);
  }
});

test('calculation library enforces unique ownership and exports isolated offline closures', () => {
  const library = readCalculationLibrary(readAuditJson);
  const nahida = readAuditJson('src/game-data/data/characters/nahida.json');
  const triKarmaRef = { namespace: 'builtin', id: 'nahida.skill.tri-karma.base' };
  const owned = nahida.calculation.bundle.formulas.find(formula => formula.identity.id === triKarmaRef.id);
  assert.deepEqual(library.formulas.find(formula => formula.identity.id === owned.identity.id), owned);
  assert.equal(new Set(library.effects.map(effect => JSON.stringify(effect.identity))).size, library.effects.length);
  assert.equal(library.aggregates.length, 3);
  const common = readAuditJson('src/game-data/data/calculation/common.json');
  const reactions = readAuditJson('src/game-data/data/calculation/reactions.json');
  assert.throws(() => assembleCalculationLibrary(common, reactions, [nahida, structuredClone(nahida)]), /Duplicate authored/);
  const dup = library.tables.find(table => table.identity.id === 'reaction-level');
  assert.throws(() => assembleCalculationLibrary({ ...common, tables: [...(common.tables ?? []), dup] }, reactions, [nahida]), /reaction-level must derive/);
  const mutable = structuredClone(sourceLibrary);
  const lunar = closureFor(mutable, [{ namespace: 'builtin', id: 'lunar-charged' }]);
  assert.deepEqual(lunar.formulas.map(f => f.identity.id).sort(), ['lunar-charged-individual', 'lunar-em-bonus']);
  const snapshot = JSON.stringify(lunar);
  mutable.formulas.find(f => f.identity.id === 'lunar-charged-individual').identity.id = 'unadopted';
  assert.equal(JSON.stringify(lunar), snapshot);
  const nahidaJson = JSON.stringify(closureFor(sourceLibrary, [triKarmaRef]));
  const compiled = engine.compileCalculation(JSON.parse(nahidaJson));
  const baseAtk = readCalculationData('src/game-data/data/characters/nahida.json').attributes.base.attack;
  const out = engine.evaluateFormula(compiled.program, triKarmaRef, {
    attack: { kind: 'quantity', unit: 'attack', value: baseAtk }, em: { kind: 'quantity', unit: 'elementalMastery', value: 0 },
    attackRate: { kind: 'quantity', unit: 'scalar', value: 1.032 }, emRate: { kind: 'quantity', unit: 'scalar', value: 2.064 },
  });
  assert.equal(out.execution, 'complete');
  assert.equal(out.outputs.base.value.value, baseAtk * 1.032);
  const jadeJson = JSON.stringify(closureFor(sourceLibrary, ['primordialjadecutter.static-hpPercent', 'primordialjadecutter.hp-to-attack.attack'].map(id => ({ namespace: 'builtin', id }))));
  const jade = JSON.parse(jadeJson);
  assert.ok(jade.attributes.some(attr => attr.identity.id === 'attribute.whiteHp'));
  assert.ok(jade.formulas.some(formula => formula.identity.id === 'hp-panel-base'));
  assert.equal(engine.compileCalculation(jade).ok, true);
});

test('numeric audit passes on maintained tables and flags tampered derivatives', async () => {
  const cache = new Map();
  const readCached = path => (cache.has(path) ? cache.get(path) : cache.set(path, readAuditJson(path)).get(path));
  const report = await numericAudit(readCached);
  assertNumericAudit(report);
  const minimum = {
    'character-base': 1, 'character-curves': 1, 'character-promotion': 1, 'talent-parameters': 1,
    'weapon-base': 1, 'weapon-curves': 1, 'weapon-promotion': 1, 'artifact-affixes': 1, 'artifact-main': 722,
    'reaction-levels': 100, 'reaction-formulas': 10, 'effect-refinements': 45, 'stellar-equipment': 12,
  };
  for (const [family, count] of Object.entries(minimum)) assert.ok(report.comparedValues[family] >= count, family);
  const tampered = await numericAudit(path => {
    const value = structuredClone(readCached(path));
    if (path === 'src/game-data/data/characters/jean.json') {
      value.attributes.base.attack += 1;
      value.progression.promotion[0].maxLevel += 1;
      value.talents[0].parameters[0].values[0] += 1;
    }
    if (path === 'src/game-data/data/weapons/dullblade.json') value.baseAttack += 1;
    if (path === 'src/game-data/data/tables/artifact-main.json') value[5].elementalMastery[20] = 187;
    if (path === 'src/game-data/data/calculation/reactions.json') value.rules.levelMultipliers[90] += 1;
    return value;
  });
  assert.ok(tampered.differences.some(row => row.field === 'jean/base/attack' && row.source === 18.62));
  assert.ok(tampered.differences.some(row => row.field === '5/elementalMastery/20' && row.source === 186.5));
  assert.ok(tampered.differences.some(row => row.field === 'reaction-level/90' && row.source === 1446.8535));
  assert.throws(() => assertNumericAudit(tampered), /require review/);
});

test('compendium model projects every character, action, weapon, and artifact set cleanly', async () => {
  const UNRESOLVED_PARAM_RE = /\{param\d+:[^}]+\}/;
  const LEAKED_ASCII_TOKEN_RE = /[a-z]{2,}/i;
  const RAW_ASCII_ACTION_RE = /^[a-z0-9._-]+$/i;
  const SHORT_ACTION_RE = /^[AEQZ]\d*$/;

  await withModuleLoader(async loader => {
    const [gd, cm] = await loader.loadMany([
      '/src/game-data/src/index.ts',
      '/src/web/src/features/compendium/compendium-model.ts',
    ]);
    const catalog = await gd.loadCatalog();

    const characters = await Promise.all(catalog.characters.map(async entry => {
      const character = await gd.getCharacter(entry.id);
      const actions = await gd.getCharacterActions(character);
      return { entry, character, actions };
    }));
    for (const { entry, character, actions } of characters) {
      const view = cm.buildCharacterCompendiumView(character, actions, 90, 6, { normal: 10, skill: 10, burst: 10 });
      assert.equal(view.header.id, entry.id);
      for (const talent of view.talents) {
        for (const detail of talent.details) {
          assert.doesNotMatch(detail.value, UNRESOLVED_PARAM_RE, `${entry.id}:${talent.id}:${detail.label}`);
        }
        for (const action of talent.actions) {
          assert.ok(!action.label.includes(' · '), `${entry.id}:${action.id}`);
          if (action.detail.hits.length) {
            assert.equal(
              RAW_ASCII_ACTION_RE.test(action.label) && !SHORT_ACTION_RE.test(action.label),
              false,
              `${entry.id}:${action.id} raw ascii label ${action.label}`,
            );
          }
          assert.equal(action.animMs === null, action.animFrames === null, `${entry.id}:${action.id} animMs`);
          if (action.detail.cancels.length) {
            const minCancel = action.detail.cancels.reduce((best, item) => (item.frames < best.frames ? item : best));
            assert.equal(action.earliestCancelFrames, minCancel.frames, `${entry.id}:${action.id} earliestCancelFrames`);
            assert.equal(action.earliestCancelMs, minCancel.ms, `${entry.id}:${action.id} earliestCancelMs`);
          } else {
            assert.equal(action.earliestCancelFrames, null, `${entry.id}:${action.id} earliestCancelFrames`);
            assert.equal(action.earliestCancelMs, null, `${entry.id}:${action.id} earliestCancelMs`);
          }
        }
      }
      for (const buff of [
        ...view.talents.flatMap(t => t.buffs),
        ...view.passives.flatMap(p => p.buffs),
        ...view.constellations.flatMap(c => c.buffs),
        ...view.otherDerivatives.buffs,
      ]) {
        assert.doesNotMatch(buff.value, LEAKED_ASCII_TOKEN_RE, `${entry.id}:${buff.id}`);
      }
    }

    const [weapons, sets] = await Promise.all([
      Promise.all(catalog.weapons.map(async entry => ({ entry, weapon: await gd.getWeapon(entry.id) }))),
      Promise.all(catalog.sets.map(async entry => ({ entry, set: await gd.getArtifactSet(entry.id) }))),
    ]);
    for (const { entry, weapon } of weapons) {
      const view = cm.buildWeaponCompendiumView(weapon, weapon.rarity < 3 ? 70 : 90, weapon.promotion.length - 1, 1);
      assert.ok(Number.isFinite(view.baseAttack), `${entry.id} baseAttack`);
      for (const buff of view.buffs) {
        assert.doesNotMatch(buff.value, LEAKED_ASCII_TOKEN_RE, `${entry.id}:${buff.id}`);
      }
    }
    for (const { entry, set } of sets) {
      const view = cm.buildArtifactSetCompendiumView(set);
      assert.equal(view.pieces.length, set.slots.length, `${entry.id} pieces`);
      for (const group of view.effectGroups) {
        for (const buff of group.buffs) {
          assert.doesNotMatch(buff.value, LEAKED_ASCII_TOKEN_RE, `${entry.id}:${buff.id}`);
        }
      }
    }
  }, { plugins: [catalogPlugin()] });
});
