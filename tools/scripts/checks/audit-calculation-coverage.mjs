import { readContentSource } from '../../lib/catalog/content-source.mjs';
import { createRuntimeCatalog } from '../../lib/catalog/runtime-catalog.mjs';
import { parseCliArgs } from '../../lib/shared/cli.mjs';
import { withModuleLoader } from '../../lib/shared/module-loader.mjs';
import { writeJsonAtomic } from '../../lib/shared/repo.mjs';
import { calculationCoverage } from '../../lib/audit/calculation/calculation-coverage.mjs';
import { auditSingleHitModifiers } from '../../lib/audit/calculation/single-hit-modifier-matrix.mjs';
import { auditSetConditions } from '../../lib/audit/calculation/set-condition-audit.mjs';
import { auditCalculatorEntries } from '../../lib/audit/calculation/calculator-entry-audit.mjs';
import { rosterEvaluation } from '../../lib/audit/roster/roster-evaluation.mjs';
import { rosterEquipmentEvaluation } from '../../lib/audit/roster/roster-equipment-evaluation.mjs';
import { auditPublicScenes } from '../../lib/audit/roster/roster-public-scene-audit.mjs';
import {
  auditCharacterClauses,
  auditReactionBlessings,
  auditResonances,
} from '../../lib/audit/roster/roster-rules-audit.mjs';

const USAGE = 'node tools/scripts/checks/audit-calculation-coverage.mjs [--report <file>] [--json] [--require-complete] [--require-current] [--check]';

function missingFields(entry, characters) {
  const character = characters.get(entry.entityId);
  if (!character) return {};
  if (entry.kind === 'character') return { name: character.identity.name };
  const [group, index] = entry.pointer.split('/').slice(1);
  const owner = character[group]?.[Number(index)];
  if (!owner) return {};
  if (entry.kind === 'hit') {
    const hit = owner.hits.find(item => item.id === entry.selector.hitId);
    return { name: hit?.name, terms: hit?.base, condition: hit?.when, family: hit?.family ?? 'ordinary' };
  }
  return {
    name: owner.name,
    clause: owner.description,
    registeredBuffs: owner.buffs?.map(buff => buff.id) ?? [],
    ...(owner.talentBonuses?.length ? { talentBonuses: owner.talentBonuses } : {}),
  };
}

function collectPendingMap(auditFailures, equipment, interpretations, actual) {
  const pending = new Map();
  function mark(entity, field, reason, pieces) {
    const list = pending.get(entity) ?? [];
    if (!list.some(item => item.field === field && item.reason === reason && item.pieces === pieces)) {
      list.push({ field, reason, pieces });
    }
    pending.set(entity, list);
  }
  for (const row of auditFailures) mark(row.entity, row.field ?? '/buffs', row.issue, row.pieces);
  for (const row of equipment.gaps) mark(row.entity, row.field, row.reason, row.pieces);
  for (const row of interpretations) {
    for (const field of row.fields) mark(row.entity, field, row.reason);
  }
  const pendingDetails = actual.otherDetails.filter(
    item => item.kind === '属性或机制贡献' && item.missingContributionParameters.length,
  );
  for (const row of pendingDetails) {
    mark(row.entity, row.field, '本地已有数值，仍有贡献参数待绑定');
  }
  return { pending, mark };
}

function buildAuditReport(catalog, entities, engine, combatObservationUnits) {
  const report = calculationCoverage(catalog.inventory, entities.characters, entities.weapons, entities.sets, {
    validate: (kind, entity) => (
      kind === 'character'
        ? engine.compileStructuredCharacter(entity)
        : engine.compileCalculation(entity.calculation.bundle)
    ),
  });

  const actual = rosterEvaluation(entities, engine);
  const singleHitModifiers = auditSingleHitModifiers(entities, engine);
  const equipment = rosterEquipmentEvaluation(entities, engine, combatObservationUnits);
  const setConditions = auditSetConditions(entities, engine);
  const scenes = auditPublicScenes(entities, engine);
  const resonances = auditResonances(entities, engine);
  const reactionBlessings = auditReactionBlessings(entities, engine);
  const characterClauses = auditCharacterClauses(entities, engine);
  const { publicGaps, publicChecks, interpretations } = readContentSource(
    new URL('../../data/sources/catalog/combat-lifecycle.json', import.meta.url),
  );

  const auditFailures = [
    ...singleHitModifiers.failures.map(row => ({
      entity: row.recipient,
      field: row.hit ?? row.category,
      issue: row.reason ?? row.status,
      rule: row.rule,
    })),
    ...actual.gaps,
    ...equipment.rows.filter(row => row.issue),
    ...equipment.rows.flatMap(row => (row.modifiers ?? [])
      .filter(modifier => modifier.issue)
      .map(modifier => ({ entity: row.entity, field: row.field, pieces: row.pieces, issue: modifier.issue }))),
    ...setConditions.rows.filter(row => row.issue),
    ...characterClauses.rows
      .filter(row => row.grantGate === false)
      .map(row => ({ ...row, issue: '授予门槛与条款不符' })),
    ...reactionBlessings.rows.filter(row => row.issue),
    ...reactionBlessings.caps.filter(row => row.issue),
    ...resonances.rows.filter(row => row.issue),
    ...scenes.gaps.filter(row => !row.text && row.issue),
  ];

  const { pending, mark } = collectPendingMap(auditFailures, equipment, interpretations, actual);
  const recoveryGaps = [];
  for (const row of characterClauses.rows.filter(item => item.status === '战斗贡献待逐条件验收')) {
    mark(row.entity, row.field, row.status);
  }

  for (const entry of report.entries.filter(item => item.resolution === 'complete')) {
    const failures = (pending.get(entry.entityId) ?? []).filter(failure => (
      ['weapon', 'character', 'set'].includes(entry.kind)
      || (entry.kind === 'set-effect' && (failure.pieces === undefined || failure.pieces === entry.selector.pieces))
      || failure.field === entry.pointer
    ));
    if (failures.length) {
      entry.resolution = 'unavailable';
      entry.reason = failures.map(failure => failure.field + ' ' + failure.reason).join('；');
    }
  }

  report.summary.complete = report.entries.filter(row => row.resolution === 'complete').length;
  report.summary.unavailable = report.entries.length - report.summary.complete;

  const characters = new Map(entities.characters.map(entry => [entry.id, entry.metadata]));
  const uncovered = report.entries
    .filter(entry => entry.resolution !== 'complete')
    .map(entry => ({
      kind: entry.kind,
      entity: entry.entityId,
      ...missingFields(entry, characters),
      field: entry.pointer || '/',
      selector: entry.selector,
      reasons: [...new Set([entry.reason, ...entry.scopes.flatMap(scope => scope.gaps)])],
      evidence: '独立核验尚未闭合',
    }));

  const summary = {
    unresolvedHitInterpretations: interpretations.length,
    publicCombatClauseGaps: publicGaps.length,
    ...characterClauses.summary,
    ...report.summary,
    ...actual.summary,
    ...equipment.summary,
    ...setConditions.summary,
    ...scenes.summary,
    ...resonances.summary,
    ...reactionBlessings.summary,
    completeCharacters: report.entries.filter(row => row.kind === 'character' && row.resolution === 'complete').length,
    completeWeapons: report.entries.filter(row => row.kind === 'weapon' && row.resolution === 'complete').length,
    completeSets: report.entries.filter(row => row.kind === 'set' && row.resolution === 'complete').length,
    completeSetThresholds: report.entries.filter(row => row.kind === 'set-effect' && row.resolution === 'complete').length,
    recoveryDetailsPending: recoveryGaps.length,
    singleHitModifierCases: singleHitModifiers.rows.length,
    singleHitModifierFailures: singleHitModifiers.failures.length,
  };

  const results = {
    summary,
    settings: actual.settings,
    evaluatedHits: actual.rows,
    talentDetails: actual.talentDetails,
    recoveryGaps,
    contextualDetails: actual.otherDetails,
    gaps: actual.gaps,
    auditFailures,
    equipment,
    setConditions,
    scenes,
    resonances,
    reactionBlessings,
    characterClauses,
    publicGaps,
    publicChecks,
    interpretations,
    lifecycleGaps: report.lifecycleGaps,
    uncovered,
    singleHitModifiers,
  };

  return { report, results, summary, actual, auditFailures };
}

function hasFailures(flags, report, results, summary, actual) {
  const hasRegressionFailures = Boolean(
    summary.invalidDefinitions
    || summary.mismatches
    || summary.duplicate
    || summary.missingBindings
    || summary.missingValues
    || summary.conditionFailures
    || summary.countFailures
    || summary.positiveHits !== summary.evaluated
    || summary.singleHitModifierFailures
    || summary.equipmentMissingValues
    || summary.equipmentMismatches
    || summary.modifierMismatches
    || summary.setConditionFailures
    || summary.blessingMismatches
    || summary.publicResonanceMismatches
    || summary.publicSceneChecksFailed
    || summary.clauseGateFailures
    || summary.calculatorEntryFailures,
  );
  const failsCurrent = flags['require-current'] && !summary.currentCalculationComplete;
  const failsComplete = flags['require-complete'] && Boolean(
    summary.unavailable
    || summary.compared !== summary.evaluated
    || actual.gaps.length
    || report.lifecycleGaps.some(gap => gap.area !== 'observation')
    || summary.detailCandidates
    || summary.unresolvedHitInterpretations
    || summary.contextualContributionsPending
    || summary.numericModifierContributions !== summary.modifierScenarios
    || summary.publicCombatClauseGaps
    || summary.publicSceneSourceGaps
    || summary.characterCombatClausesPending
    || summary.weaponClausesPending
    || summary.setClausesPending
    || summary.recoveryDetailsPending,
  );
  return hasRegressionFailures || failsCurrent || failsComplete;
}

const { flags, options } = parseCliArgs(process.argv.slice(2), {
  flags: ['json', 'require-complete', 'require-current', 'check'],
  options: ['report'],
  usage: USAGE,
});

const { report, results, summary, actual } = await withModuleLoader(async loader => {
  const catalog = await createRuntimeCatalog(undefined, { loader });
  const [engine, { combatObservationUnits }] = await loader.loadMany([
    '/src/engine/src/index.ts',
    '/src/schema/src/calculation/event.ts',
  ]);
  const entities = { characters: [], weapons: [], sets: [] };
  for (const [group, entries] of Object.entries(entities)) {
    for (const id of catalog.inventory[group]) {
      entries.push(await catalog.get(group, id));
    }
  }
  const built = buildAuditReport(catalog, entities, engine, combatObservationUnits);
  const calculator = await auditCalculatorEntries(entities, built.results, { loader });
  built.results.calculator = calculator;
  Object.assign(built.summary, calculator.summary, {
    calculatorHitComparisons: calculator.hits.filter(
      row => row.selected && Number.isFinite(row.comparison?.expected) && !row.comparison.issue,
    ).length,
  });
  built.auditFailures.push(...calculator.failures);
  built.summary.currentCalculationComplete = !calculator.failures.length
    && !built.auditFailures.filter(row => row.classification !== '缺少本地依据').length
    && !built.summary.unresolvedHitInterpretations;
  return built;
});

if (options.report) {
  writeJsonAtomic(options.report, results);
}
console.log(JSON.stringify(flags.json ? { ...report, ...results } : { material: report.material, ...summary }));

if (hasFailures(flags, report, results, summary, actual)) {
  console.error('目录验收仍有缺口。');
  process.exitCode = 1;
}
