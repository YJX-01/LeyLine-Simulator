import { authoredHitEntries, combatFactDeclaration } from '../../catalog/domain-modules.mjs';
import {
  auditBuild,
  auditHit,
  bool,
  elements,
  fact,
  novice,
  number,
  projectFacts,
  projectQuery,
  setAuditDefaults,
  setGateFacts,
} from '../shared/audit-harness.mjs';
import {
  agrees,
  ascensionLevels,
  commonTemplates,
  convertedElements,
  elementRepresentatives,
  lifecycle,
  parameterRefs,
  referenceDamage,
  talentDetailKind,
  withRanks,
} from './roster-reference-damage.mjs';

function gateCases(character, talent, declaration, owner, defaultParty) {
  const gates = [...(declaration.when ?? []), ...(declaration.coordinated ? [declaration.coordinated.readyFact] : [])];
  if (!gates.length) return [];
  const facts = new Map();
  const states = new Map();
  const teams = [];
  const template = id => character.metadata.formulas?.find(f => f.id === id)?.template ?? commonTemplates.get(id);

  function collect(node, condition) {
    const key = typeof node === 'string' ? node : node.fact ?? node.state;
    if (key) {
      const fields = node.state ? states : facts;
      const thresholds = fields.get(key) ?? [];
      if (condition) thresholds.push(condition);
      fields.set(key, thresholds);
    } else if (node.teamCount) {
      teams.push({ ...node.teamCount, threshold: condition?.threshold ?? 0 });
    } else if (node.call) {
      const definition = template(node.call);
      for (const [input, child] of Object.entries(node.inputs)) {
        collect(child, definition?.id === 'quantity-condition' && definition.input === input ? definition : undefined);
      }
    }
  }

  for (const gate of gates) collect(gate);

  function test(node, testCase) {
    if (typeof node === 'number') return node;
    if (typeof node === 'string' || node.fact) return testCase.values[typeof node === 'string' ? node : node.fact];
    if (node.amount !== undefined) return node.amount;
    if (node.state) return testCase.ranks[node.state] ?? owner[node.state];
    if (node.teamCount) {
      const { elements: teamElements, match, excludeOwner, cap, distinctElements } = node.teamCount;
      const party = excludeOwner ? testCase.party : [character.identity.element, ...testCase.party];
      const eligible = teamElements === 'owner' ? [character.identity.element] : teamElements;
      const matches = party.filter(element => eligible.includes(element) === (match === 'include'));
      return Math.min(cap ?? Infinity, distinctElements ? new Set(matches).size : matches.length);
    }
    const definition = template(node.call);
    if (definition?.id === 'quantity-condition') {
      const a = test(node.inputs[definition.input], testCase);
      const b = definition.threshold;
      if (!Number.isFinite(a)) return undefined;
      return ({ gt: a > b, gte: a >= b, eq: a === b, lt: a < b, lte: a <= b })[definition.relation];
    }
    if (definition?.id === 'enum-condition') {
      return test(node.inputs[definition.input], testCase) === definition.equals;
    }
    const args = Object.values(node.inputs ?? {}).map(child => test(child, testCase));
    if (definition?.id !== 'condition-group' || args.some(arg => arg === undefined)) return undefined;
    const value = definition.operator === 'all' ? args.every(Boolean) : args.some(Boolean);
    return definition.negate ? !value : value;
  }

  const parties = [defaultParty];
  if (teams.length) parties.push([]);
  for (const team of teams) {
    const eligible = team.elements === 'owner' ? [character.identity.element] : team.elements;
    const matching = (team.match === 'include' ? eligible : elements.filter(element => !eligible.includes(element)))
      .filter(element => element !== 'physical');
    for (let count = 1; count <= Math.min(3, team.threshold + 1); count++) {
      if (team.distinctElements && matching.length < count) continue;
      if (matching.length) {
        parties.push(Array.from({ length: count }, (_, index) => matching[index % matching.length]));
      }
    }
  }
  let cases = Array.from(
    new Map(parties.map(party => [JSON.stringify(party), party])).values(),
    party => ({ values: {}, ranks: {}, party }),
  );
  for (const [key, thresholds] of facts) {
    const field = combatFactDeclaration(character.metadata.facts, key);
    if (!field || (field.type.kind === 'quantity' && !thresholds.length)) return [];
    const input = talent.inputs?.find(item => item.id === key);
    const step = field.type.unit === 'scalar' ? 0.01 : 1;
    const options = field.type.kind === 'quantity'
      ? [
        ...new Set(
          thresholds.flatMap(({ threshold, maxInput }) => [threshold - step, threshold, threshold + step]
            .filter(value => value >= (input?.min ?? 0) && value <= (input?.max ?? maxInput ?? Infinity))),
        ),
      ]
      : field.type.kind === 'boolean'
        ? [false, true]
        : field.type.values;
    cases = cases.flatMap(testCase => options.map(value => ({ ...testCase, values: { ...testCase.values, [key]: value } })));
  }
  for (const [state, thresholds] of states) {
    const minimum = owner[state];
    const maximum = state === 'refinement' ? 5 : 6;
    const options = [...new Set([minimum, ...thresholds.flatMap(({ threshold }) => [threshold - 1, threshold, threshold + 1])])]
      .filter(value => value >= minimum && value <= maximum)
      .sort((a, b) => a - b);
    cases = cases.flatMap(testCase => options.map(value => ({ ...testCase, ranks: { ...testCase.ranks, [state]: value } })));
  }
  cases.sort((a, b) => (a.ranks.ascension ?? owner.ascension) - (b.ranks.ascension ?? owner.ascension)
    || (a.ranks.constellation ?? owner.constellation) - (b.ranks.constellation ?? owner.constellation)
    || (a.ranks.refinement ?? owner.refinement) - (b.ranks.refinement ?? owner.refinement));
  return cases.map(testCase => ({ ...testCase, active: gates.every(gate => test(gate, testCase) === true) }));
}

function probeElementCases(context, row) {
  const { hit, declaration, talent, setup, request } = context.probe;
  const { gateBuild, party } = context.state;
  const { prepare, engine } = context.runtime;
  if (hit.elementBy === 'absorbedElement') {
    row.elementCases = ['none', ...convertedElements].map(element => {
      const probe = structuredClone(request);
      probe.frame.facts[hit.elementBy] = fact({ kind: 'enum', value: element });
      const input = structuredClone(setup);
      if (element !== 'none') input.targets[0].inputs['resistance.' + element] = number('scalar', 0.3);
      const variant = declaration.id === 'chasca.a1.covering-fire-converted' && element !== 'none' ? [element] : party;
      const output = engine.evaluateStructuredHit(prepare(gateBuild, variant), input, probe);
      const result = output.totals.all.value?.value ?? null;
      const expected = referenceDamage(gateBuild, talent, declaration, input, probe, variant);
      if (!agrees(result, expected) || output.outputs.length !== 1) row.issue = '元素转化分支不符';
      return { element, value: result, expected };
    });
  }
  if (hit.elementBy === 'partyPriorityElement') {
    const variants = [['anemo'], ['cryo'], ['cryo', 'electro'], ['cryo', 'hydro', 'electro'], ['hydro', 'pyro']];
    row.elementCases = variants.map(variantParty => {
      const input = structuredClone(setup);
      const converted = convertedElements.find(element => variantParty.includes(element));
      const chosen = converted ?? hit.element;
      input.targets[0].inputs['resistance.' + chosen] = number('scalar', 0.3);
      const output = engine.evaluateStructuredHit(prepare(gateBuild, variantParty), input, request);
      const result = output.totals.all.value?.value ?? null;
      const expected = !converted && declaration.when?.some(gate => gate.call === 'varka.has-element')
        ? 0
        : referenceDamage(gateBuild, talent, declaration, input, request, variantParty);
      if (!agrees(result, expected) || output.outputs.length !== 1) row.issue = '元素转化分支不符';
      return { elements: variantParty, chosen, value: result, expected };
    });
  }
  if (hit.elementBy === 'strikingHand') {
    row.elementCases = [];
    for (const variantParty of [[], ['electro', 'hydro'], ['pyro', 'cryo']]) {
      const input = structuredClone(setup);
      input.targets[0].inputs['resistance.anemo'] = number('scalar', 0.4);
      for (const hand of ['left', 'right', null]) {
        const probe = structuredClone(request);
        probe.frame.facts.strikingHand = fact(hand ? { kind: 'enum', value: hand } : null);
        const output = engine.evaluateStructuredHit(prepare(gateBuild, variantParty), input, probe);
        const actual = output.totals.all.value?.value ?? null;
        const unknown = hand === null && variantParty.length > 0;
        const expected = unknown ? null : referenceDamage(gateBuild, talent, declaration, input, probe, variantParty);
        const matches = unknown
          ? actual === null && output.requiredInputs.some(item => item.key === 'strikingHand' && item.scope === 'query')
          : agrees(actual, expected) && output.outputs.length === 1;
        if (!matches) row.issue = '重击的出手侧或缺项判定不符';
        row.elementCases.push({ elements: variantParty, hand, value: actual, expected });
      }
    }
  }
}

function probeCaptureComparison(context, row) {
  const { hit, declaration, talent, setup, request } = context.probe;
  if (hit.id !== 'wanderer.a1.descent-arrow') return;
  const { gateBuild, party, activeTeam } = context.state;
  const { engine } = context.runtime;
  const input = structuredClone(setup);
  const capture = input.events.find(event => event.kind === 'capture');
  capture.subjectFacts[0].values['wanderer.jadeClaimed-pyro'] = bool(true);
  const captured = engine.evaluateStructuredHit(activeTeam, input, request).totals.all.value?.value ?? null;
  const expected = referenceDamage(gateBuild, talent, declaration, input, request, party);
  const missing = engine.evaluateStructuredHit(activeTeam, setup, { ...request, frame: { ...request.frame, captures: {} } });
  const baseExpected = referenceDamage(gateBuild, talent, declaration, setup, request, party);
  const missingVal = missing.totals.all.value?.value ?? null;
  const virtualCaptureAssumed = (missing.assumptions ?? []).some(
    item => item.category === 'hit-premise' && item.subject === 'capture:' + capture.id && item.key === capture.id,
  );
  row.captureComparison = { captured, expected, missing: missingVal, baseExpected, virtualCaptureAssumed };
  // Unified L3 virtual capture (1a922c95 / 66f98ea3): missing capture falls back to non-captured current frame and records a capture assumption.
  if (!agrees(captured, expected) || !agrees(missingVal, baseExpected) || !(captured > missingVal) || !virtualCaptureAssumed) {
    row.issue = '捕获点属性或缺项判定不符';
  }
}

function probeCountCases(context, row) {
  const { character, declaration, talent, setup, request } = context.probe;
  if (!Array.isArray(declaration.base)) return;
  const counts = [...new Set(declaration.base.map(term => term.count).filter(Boolean))];
  const mastery = declaration.base.some(term => term.stat === 'elementalMastery');
  if (!counts.length && !mastery) return;
  const { gateBuild, party, enabled } = context.state;
  const { prepare, engine, weapons } = context.runtime;
  const counting = { request: structuredClone(request), setup: structuredClone(setup) };
  if (enabled) setGateFacts(character, counting.request.frame, enabled.values);
  if (declaration.family === 'stellar-conduct') {
    counting.request.frame.facts.stellarAttachments = number('count', 1);
  }
  const gear = mastery
    ? weapons.find(w => w.id === 'sacrificialfragments' && w.weaponType === character.identity.weaponType)
    : undefined;
  const countBuild = gear ? { ...gateBuild, weapon: gear } : gateBuild;
  const countTeam = prepare(countBuild, party);
  row.countCases = [];
  for (const key of counts.length ? counts : [null]) {
    const input = talent.inputs?.find(i => i.id === key);
    const values = input ? [...new Set([input.min, Math.min(input.min + 1, input.max), input.max])] : [null];
    for (const count of values) {
      if (input) counting.request.frame.facts[key] = number(input.type.unit, count);
      const calc = engine.evaluateStructuredHit(countTeam, counting.setup, counting.request);
      const test = { input: key, count, ...(gear ? { weapon: gear.id } : {}), value: calc.totals.all.value?.value ?? null };
      if (test.value === null) row.issue = '合法计数或精通配装缺少数值';
      test.expected = referenceDamage(countBuild, talent, declaration, counting.setup, counting.request, party);
      if (test.value !== null && !agrees(test.value, test.expected)) row.issue = '计数或精通缩放数值不符';
      row.countCases.push(test);
    }
  }
}

function probeExclusions(context, row) {
  const { character, setup, request } = context.probe;
  const { enabled, cases, owner, party } = context.state;
  const { prepare, engine } = context.runtime;
  if (!enabled) return;
  row.exclusions = cases.filter(test => !test.active).map(test => {
    const probe = structuredClone(request);
    setGateFacts(character, probe.frame, test.values);
    const variant = withRanks(owner, test.ranks);
    const result = engine.evaluateStructuredHit(prepare(variant, test.party), setup, probe);
    const value = result.totals.all.value?.value ?? null;
    if (value !== 0) row.issue = '不满足单项门槛仍有贡献或缺值';
    return {
      facts: test.values,
      ...(Object.keys(test.ranks).length ? { ranks: test.ranks } : {}),
      ...(test.party !== party ? { party: test.party } : {}),
      value,
    };
  });
}

function collectTalentDetails(character, talent, index, out) {
  const meta = character.metadata.talents[index];
  const entries = authoredHitEntries(character.metadata, talent.id);
  const parameters = parameterRefs(
    [
      entries.map(row => row.hit.base),
      ...character.metadata.talents.map(t => t.buffs),
      ...character.metadata.passives.map(p => p.buffs),
      ...character.metadata.constellations.map(c => c.buffs),
    ],
    talent.id,
  );
  for (const [j, detail] of meta.details.entries()) {
    const keys = [...new Set([...detail.template.matchAll(/\{(param\d+)(?:[:}])/g)].map(match => match[1]))];
    const kind = talentDetailKind(detail.label);
    const field = '/talents/' + index + '/details/' + j;
    const detailRow = {
      entity: character.id,
      skill: talent.id,
      field,
      name: detail.label,
      kind,
      template: detail.template,
      parameters: keys,
    };
    if (kind === '属性或机制') {
      detailRow.boundContributionParameters = keys.filter(key => parameters.has(key));
      detailRow.missingContributionParameters = keys.filter(key => !parameters.has(key));
      const source = 'src/game-data/data/characters/' + character.id + '.json#' + field;
      const interpretation = lifecycle.interpretations.find(row => row.entity === character.id && row.fields.includes(field));
      out.otherDetails.push({
        ...detailRow,
        kind: '属性或机制贡献',
        source,
        ...(interpretation ? { reason: interpretation.reason } : {}),
      });
    } else if (kind === '子段总计' || kind === '时间' || kind === '资源') {
      out.otherDetails.push({
        ...detailRow,
        kind: kind === '时间' ? '时间参数' : kind === '资源' ? '资源参数' : kind,
      });
    }
    out.talentDetails.push(detailRow);
    if (kind !== '伤害') continue;
    if (keys.some(key => !parameters.has(key))) {
      const remaining = lifecycle.pendingHits.find(row => row.entity === character.id && row.field === field);
      out.gaps.push({
        entity: character.id,
        field,
        name: detail.label,
        parameters: keys,
        issue: remaining?.reason ?? '详情倍率尚需判定独立命中或机制归属',
        ...(remaining ? { classification: remaining.classification, missingFields: remaining.missingFields } : {}),
      });
    }
  }
  return entries;
}

function summarizeRoster(entities, rows, gaps, otherDetails, talentDetails) {
  const conditionIssues = [
    '不满足单项门槛仍有贡献或缺值',
    '条件分支缺失或重复',
    '元素转化分支不符',
    '未解锁命中仍有贡献或缺值',
    '重击的出手侧或缺项判定不符',
    '捕获点属性或缺项判定不符',
  ];
  return {
    settings: '默认角色与对应一星武器均为一级零突破、零命、精一、天赋一级、无圣遗物。敌人与角色同级、各抗性10%，不暴击，不另加反应。默认计数取技能下界。受门槛约束的命中按授予条件设置突破、命座、队伍和明确事实。奈芙尔纯精通虚影段使用一级祭礼残章。保留增益生效时的独立数值对照，并逐项记录关闭实例后的基础值。',
    rows,
    gaps,
    otherDetails,
    talentDetails,
    summary: {
      talents: entities.characters.reduce((count, character) => count + character.talents.length, 0),
      talentDetails: talentDetails.length,
      healingDetails: talentDetails.filter(row => row.kind === '治疗量').length,
      shieldDetails: talentDetails.filter(row => row.kind === '护盾吸收量').length,
      evaluated: rows.length,
      numeric: rows.filter(row => row.value !== null).length,
      compared: rows.filter(row => row.expected !== undefined).length,
      neutralComparisons: rows.filter(row => row.baseComparison).length,
      mismatches: rows.filter(row => row.issue === '独立基础伤害不符').length,
      duplicate: rows.filter(row => row.issue === '同一命中重复结算').length,
      missingBindings: rows.filter(row => row.issue === '伤害族或求值公式未绑定').length,
      missingValues: rows.filter(row => row.issue === '缺少求值输入或公式').length,
      conditionFailures: rows.filter(row => conditionIssues.includes(row.issue)).length,
      elementCases: rows.reduce((sum, row) => sum + (row.elementCases?.length ?? 0), 0),
      countCases: rows.reduce((sum, row) => sum + (row.countCases?.length ?? 0), 0),
      countFailures: rows.filter(row => row.issue === '合法计数或精通配装缺少数值' || row.issue === '计数或精通缩放数值不符').length,
      positiveHits: rows.filter(row => row.value > 0 || [...(row.branches ?? []), ...(row.countCases ?? [])].some(test => test.value > 0)).length,
      familyCases: rows.reduce((sum, row) => sum + (row.branches?.length ?? 0), 0),
      conditionExclusions: rows.reduce((sum, row) => sum + (row.exclusions?.length ?? 0), 0),
      detailCandidates: gaps.filter(row => !row.hit).length,
      contextualDetails: otherDetails.length,
      contextualContributionsPending: otherDetails.filter(row => row.kind === '属性或机制贡献' && row.missingContributionParameters.length).length,
    },
  };
}

export function rosterEvaluation(entities, engine, onQuery) {
  const rows = [];
  const gaps = [];
  const otherDetails = [];
  const talentDetails = [];
  const weapons = new Map(entities.weapons.map(weapon => [weapon.id, weapon]));
  const characters = new Map(entities.characters.map(character => [character.id, character]));

  for (const character of entities.characters) {
    const build = auditBuild(character, weapons.get(novice[character.identity.weaponType]));
    const preparedTeams = new Map();
    function prepare(candidate, party) {
      const key = JSON.stringify([candidate.weapon.id, candidate.ascension, candidate.constellation, candidate.refinement, party]);
      if (!preparedTeams.has(key)) {
        const members = [{ id: 'actor', build: candidate }, ...party.map((element, i) => ({ id: 'party-element-' + i, element }))];
        const prepared = engine.prepareStructuredBuilds(members);
        if (!prepared.ok) throw new Error(character.id + ': ' + JSON.stringify(prepared.diagnostics));
        preparedTeams.set(key, prepared.team);
      }
      return preparedTeams.get(key);
    }

    for (const [i, talent] of character.talents.entries()) {
      const entries = collectTalentDetails(character, talent, i, { gaps, otherDetails, talentDetails });
      for (const [j, hit] of talent.hits.entries()) {
        const { hit: declaration, field, unlock } = entries[j];
        const masteryOnly = declaration.base?.inputs?.basis?.inputs?.attribute?.stat === 'elementalMastery'
          && character.id === 'nefer';
        const baseline = masteryOnly ? { ...build, weapon: weapons.get('sacrificialfragments') } : build;
        const owner = withRanks(baseline, unlock?.rank ? { [unlock.state]: unlock.rank } : {});
        const defaultParty = ['partyPriorityElement', 'strikingHand'].includes(hit.elementBy) ? ['pyro'] : [];
        const cases = gateCases(character, talent, declaration, owner, defaultParty);
        const enabled = cases.find(test => test.active);
        const party = enabled?.party ?? defaultParty;
        const gateBuild = withRanks(owner, enabled?.ranks ?? {});
        const activeTeam = prepare(gateBuild, party);
        const { setup, request } = auditHit(character, talent, hit);
        setAuditDefaults(character, request.frame);
        setup.targets[0].facts.targetHpRatio = number('scalar', 1);
        if (enabled) setGateFacts(character, request.frame, enabled.values);
        if (hit.elementBy === 'absorbedElement') {
          const absorbed = party.find(e => convertedElements.includes(e)) ?? 'pyro';
          request.frame.facts[hit.elementBy] = fact({ kind: 'enum', value: absorbed });
        }
        if (hit.elementBy === 'strikingHand') {
          request.frame.facts.strikingHand = fact({ kind: 'enum', value: 'right' });
        }
        if (declaration.family === 'stellar-conduct') {
          request.frame.facts.stellarAttachments = number('count', 1);
        }
        setup.targets[0].inputs.level = number('count', gateBuild.level);
        const evaluated = engine.evaluateStructuredHit(activeTeam, setup, request);
        const expected = referenceDamage(gateBuild, talent, declaration, setup, request, party);
        if (onQuery) {
          const anchor = setup.events.find(event => event.kind === 'capture');
          const teammates = party.map(element => {
            const member = characters.get(elementRepresentatives[element]);
            return auditBuild(member, weapons.get(novice[member.identity.weaponType]));
          });
          onQuery({
            label: character.id + '/' + hit.id,
            build: gateBuild,
            damage: projectQuery(request, setup.targets[0].facts),
            expected: Number.isFinite(expected) ? expected : null,
            ...(teammates.length ? { teammate: teammates[0] } : {}),
            ...(teammates.length > 1 ? { additionalMembers: teammates.slice(1) } : {}),
            ...(anchor
              ? {
                capture: {
                  skillId: anchor.skillId,
                  phase: request.frame.captures[anchor.id].phase,
                  ...(anchor.subjectFacts?.length ? { facts: projectFacts(anchor.subjectFacts, anchor.facts) } : {}),
                },
              }
              : {}),
          });
        }
        const applied = [
          ...new Set(
            evaluated.trace
              .filter(node => node.kind === 'effect' && node.value?.kind === 'quantity' && node.value.value !== 0)
              .map(node => node.context?.effectInstanceId)
              .filter(Boolean),
          ),
        ];
        const value = evaluated.totals.all.state === 'known' ? evaluated.totals.all.value.value : null;
        const row = { entity: character.id, field, ...(unlock ? { unlock } : {}), hit: hit.id, value, status: evaluated.execution };
        if (Number.isFinite(expected) && value !== null) {
          row.expected = expected;
          if (!agrees(value, expected)) row.issue = '独立基础伤害不符';
          if (applied.length) {
            const context = engine.createStructuredCombatContext(activeTeam, setup);
            context.effectRevisions = applied.map(instanceId => ({ instanceId, disabled: true }));
            const neutral = engine.evaluateStructuredHit(activeTeam, setup, request, { context }).totals.all.value?.value ?? null;
            const expectedBase = referenceDamage(gateBuild, talent, declaration, setup, request, party, false);
            row.baseComparison = { excludedInstances: applied, value: neutral, expected: expectedBase };
            if (!agrees(neutral, expectedBase)) row.issue = '独立基础伤害不符';
          }
        }
        if (unlock?.rank) {
          const locked = withRanks(gateBuild, { [unlock.state]: unlock.rank - 1 });
          locked.level = ascensionLevels[locked.ascension];
          row.lockedValue = engine.evaluateStructuredHit(prepare(locked, party), setup, request).totals.all.value?.value ?? null;
          if (row.lockedValue !== 0) row.issue = '未解锁命中仍有贡献或缺值';
        }
        if (enabled && Object.keys(enabled.values).length) row.activeFacts = enabled.values;
        if (gateBuild.ascension || gateBuild.constellation) {
          row.activeRanks = { ascension: gateBuild.ascension, constellation: gateBuild.constellation };
        }
        if (party.length) row.party = party;
        if (masteryOnly) row.weapon = gateBuild.weapon.id;
        const probeContext = {
          probe: { character, talent, hit, declaration, setup, request },
          state: { gateBuild, owner, party, activeTeam, enabled, cases },
          runtime: { prepare, engine, weapons: entities.weapons },
        };
        probeElementCases(probeContext, row);
        probeCaptureComparison(probeContext, row);
        probeCountCases(probeContext, row);
        probeExclusions(probeContext, row);
        if (evaluated.outputs.length > 1) {
          row.issue = '同一命中重复结算';
        } else if (!Object.keys(hit.damage).length) {
          row.issue = '伤害族或求值公式未绑定';
        } else if (value === null) {
          row.issue = '缺少求值输入或公式';
          row.inputs = evaluated.requiredInputs.map(input => ({ key: input.key, scope: input.scope }));
          row.diagnostics = [...new Set(evaluated.diagnostics.map(d => d.message))];
        }
        const positive = row.value > 0 || [...(row.branches ?? []), ...(row.countCases ?? [])].some(test => test.value > 0);
        if (!positive) row.issue ??= '有效设定下未得到正伤害';
        if (!Number.isFinite(expected)) row.issue ??= '缺少独立数值对照';
        rows.push(row);
        if (row.issue) gaps.push(row);
      }
    }
  }
  return summarizeRoster(entities, rows, gaps, otherDetails, talentDetails);
}
