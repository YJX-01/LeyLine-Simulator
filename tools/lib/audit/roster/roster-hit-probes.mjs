import { bool, fact, number, setGateFacts } from './roster-audit-settings.mjs';
import { agrees, convertedElements, referenceDamage, withRanks } from './roster-reference-damage.mjs';

export function probeElementCases(context, row) {
  const { hit, declaration, talent, setup, request } = context.probe;
  const { gateBuild, party } = context.state;
  const { prepare, engine } = context.runtime;
  if (hit.elementBy === 'absorbedElement') {
    row.elementCases = ['none', ...convertedElements].map(element => {
      const probe = structuredClone(request);
      probe.frame.facts[hit.elementBy] = fact({ kind: 'enum', value: element });
      const input = structuredClone(setup);
      if (element !== 'none') input.targets[0].inputs['resistance.' + element] = number('scalar', .3);
      const variant = declaration.id === 'chasca.a1.covering-fire-converted' && element !== 'none' ? [element] : party;
      const output = engine.evaluateStructuredHit(prepare(gateBuild, variant), input, probe);
      const result = output.totals.all.value?.value ?? null;
      const expected = referenceDamage(gateBuild, talent, declaration, input, probe, variant);
      if (!agrees(result, expected) || output.outputs.length !== 1) row.issue = '元素转化分支不符';
      return { element, value: result, expected };
    });
  }
  if (hit.elementBy === 'partyPriorityElement') {
    row.elementCases = [['anemo'], ['cryo'], ['cryo', 'electro'], ['cryo', 'hydro', 'electro'], ['hydro', 'pyro']].map(variantParty => {
      const input = structuredClone(setup);
      const converted = convertedElements.find(element => variantParty.includes(element));
      const chosen = converted ?? hit.element;
      input.targets[0].inputs['resistance.' + chosen] = number('scalar', .3);
      const output = engine.evaluateStructuredHit(prepare(gateBuild, variantParty), input, request);
      const result = output.totals.all.value?.value ?? null;
      const expected = !converted && declaration.when?.some(gate => gate.call === 'varka.has-element') ? 0
        : referenceDamage(gateBuild, talent, declaration, input, request, variantParty);
      if (!agrees(result, expected) || output.outputs.length !== 1) row.issue = '元素转化分支不符';
      return { elements: variantParty, chosen, value: result, expected };
    });
  }
  if (hit.elementBy === 'strikingHand') {
    row.elementCases = [];
    for (const variantParty of [[], ['electro', 'hydro'], ['pyro', 'cryo']]) {
      const input = structuredClone(setup);
      input.targets[0].inputs['resistance.anemo'] = number('scalar', .4);
      for (const hand of ['left', 'right', null]) {
        const probe = structuredClone(request);
        probe.frame.facts.strikingHand = fact(hand ? { kind: 'enum', value: hand } : null);
        const output = engine.evaluateStructuredHit(prepare(gateBuild, variantParty), input, probe);
        const actual = output.totals.all.value?.value ?? null;
        const unknown = hand === null && variantParty.length > 0;
        const expected = unknown ? null : referenceDamage(gateBuild, talent, declaration, input, probe, variantParty);
        const matches = unknown ? actual === null && output.requiredInputs.some(item => item.key === 'strikingHand' && item.scope === 'query')
          : agrees(actual, expected) && output.outputs.length === 1;
        if (!matches) row.issue = '重击的出手侧或缺项判定不符';
        row.elementCases.push({ elements: variantParty, hand, value: actual, expected });
      }
    }
  }
}

export function probeCaptureComparison(context, row) {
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

export function probeCountCases(context, row) {
  const { character, declaration, talent, setup, request } = context.probe;
  if (!Array.isArray(declaration.base)) return;
  const counts = [...new Set(declaration.base.map(term => term.count).filter(Boolean))];
  const mastery = declaration.base.some(term => term.stat === 'elementalMastery');
  if (!counts.length && !mastery) return;
  const { gateBuild, party, enabled } = context.state;
  const { prepare, engine, weapons } = context.runtime;
  const counting = { request: structuredClone(request), setup: structuredClone(setup) };
  if (enabled) setGateFacts(character, counting.request.frame, enabled.values);
  if (declaration.family === 'stellar-conduct') counting.request.frame.facts.stellarAttachments = number('count', 1);
  const gear = mastery ? weapons.find(w => w.id === 'sacrificialfragments' && w.weaponType === character.identity.weaponType) : undefined;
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

export function probeExclusions(context, row) {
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
    return { facts: test.values, ...(Object.keys(test.ranks).length ? { ranks: test.ranks } : {}), ...(test.party !== party ? { party: test.party } : {}), value };
  });
}
