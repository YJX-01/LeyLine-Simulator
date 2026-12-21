import { combatFactDeclaration } from '../../catalog/domain-modules.mjs';
import { elements } from './roster-audit-settings.mjs';
import { commonTemplates } from './roster-reference-damage.mjs';

export function gateCases(character, talent, declaration, owner, defaultParty) {
  const gates = [...declaration.when ?? [], ...declaration.coordinated ? [declaration.coordinated.readyFact] : []];
  if (!gates.length) return [];
  const facts = new Map(), states = new Map(), teams = [];
  const template = id => character.metadata.formulas?.find(f => f.id === id)?.template ?? commonTemplates.get(id);
  function collect(node, condition) {
    const key = typeof node === 'string' ? node : node.fact ?? node.state;
    if (key) {
      const fields = node.state ? states : facts;
      const thresholds = fields.get(key) ?? [];
      if (condition) thresholds.push(condition);
      fields.set(key, thresholds);
    } else if (node.teamCount) teams.push({ ...node.teamCount, threshold: condition?.threshold ?? 0 });
    else if (node.call) {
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
      const a = test(node.inputs[definition.input], testCase), b = definition.threshold;
      if (!Number.isFinite(a)) return undefined;
      return ({ gt: a > b, gte: a >= b, eq: a === b, lt: a < b, lte: a <= b })[definition.relation];
    }
    if (definition?.id === 'enum-condition') return test(node.inputs[definition.input], testCase) === definition.equals;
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
      if (matching.length) parties.push(Array.from({ length: count }, (_, index) => matching[index % matching.length]));
    }
  }
  let cases = Array.from(new Map(parties.map(party => [JSON.stringify(party), party])).values(), party => ({ values: {}, ranks: {}, party }));
  for (const [key, thresholds] of facts) {
    const field = combatFactDeclaration(character.metadata.facts, key);
    if (!field || field.type.kind === 'quantity' && !thresholds.length) return [];
    const input = talent.inputs?.find(input => input.id === key);
    const step = field.type.unit === 'scalar' ? .01 : 1;
    const options = field.type.kind === 'quantity' ? [...new Set(thresholds.flatMap(({ threshold, maxInput }) =>
      [threshold - step, threshold, threshold + step].filter(value => value >= (input?.min ?? 0) && value <= (input?.max ?? maxInput ?? Infinity))))]
      : field.type.kind === 'boolean' ? [false, true] : field.type.values;
    cases = cases.flatMap(testCase => options.map(value => ({ ...testCase, values: { ...testCase.values, [key]: value } })));
  }
  for (const [state, thresholds] of states) {
    const minimum = owner[state], maximum = state === 'refinement' ? 5 : 6;
    const options = [...new Set([minimum, ...thresholds.flatMap(({ threshold }) => [threshold - 1, threshold, threshold + 1])])]
      .filter(value => value >= minimum && value <= maximum).sort((a, b) => a - b);
    cases = cases.flatMap(testCase => options.map(value => ({ ...testCase, ranks: { ...testCase.ranks, [state]: value } })));
  }
  cases.sort((a, b) => (a.ranks.ascension ?? owner.ascension) - (b.ranks.ascension ?? owner.ascension)
    || (a.ranks.constellation ?? owner.constellation) - (b.ranks.constellation ?? owner.constellation)
    || (a.ranks.refinement ?? owner.refinement) - (b.ranks.refinement ?? owner.refinement));
  return cases.map(testCase => ({ ...testCase, active: gates.every(gate => test(gate, testCase) === true) }));
}
