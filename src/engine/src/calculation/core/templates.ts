import {
  formulaDefinitionSchema,
  inspectCalculationStructure,
  type DefinitionRef,
  type Element,
  type FormulaDefinition,
  type FormulaInput,
  type Value,
  type ValueType,
} from '@leyline/schema';

/** Engine-owned execution representation. Never accepted as a document or exported in a bundle. */
export type FormulaNode =
  | { id: string; op: 'constant'; value: Value }
  | { id: string; op: 'input'; key: string }
  | { id: string; op: 'add' | 'subtract' | 'multiply' | 'divide' | 'min' | 'max'; left: string; right: string }
  | { id: string; op: 'compare'; relation: 'lt' | 'lte' | 'eq' | 'gte' | 'gt'; left: string; right: string }
  | { id: string; op: 'select'; condition: string; yes: string; no: string }
  | { id: string; op: 'condition-group'; operator: 'all' | 'any'; conditions: string[] }
  | { id: string; op: 'confirmed-multiple'; basis: string; step: number }
  | { id: string; op: 'scale-to-damage'; attribute: string; coefficient: string }
  | { id: string; op: 'lookup'; table: DefinitionRef; index: string }
  | { id: string; op: 'call'; formula: DefinitionRef; bindings: Record<string, string>; output: string };
export interface FormulaGraph {
  identity: DefinitionRef;
  inputs: Record<string, FormulaInput>;
  nodes: FormulaNode[];
  outputs: Record<string, { node: string; type: ValueType }>;
  stages: { id: string; node: string; labelKey: string }[];
  modifierPorts?: Record<string, { input: string; type: ValueType; combine: 'sum' | 'product' | 'max' | 'replace'; neutral: Value; scope: 'hit' | 'contributor' }>;
  sources: string[];
}
export function formulaNodeReferences(node: FormulaNode): string[] {
  if ('left' in node) return [node.left, node.right];
  if (node.op === 'select') return [node.condition, node.yes, node.no];
  if (node.op === 'condition-group') return node.conditions;
  if (node.op === 'confirmed-multiple') return [node.basis];
  if (node.op === 'scale-to-damage') return [node.attribute, node.coefficient];
  if (node.op === 'lookup') return [node.index];
  if (node.op === 'call') return Object.values(node.bindings);
  return [];
}

const q = (unit: Extract<ValueType, { kind: 'quantity' }>['unit']): ValueType => ({ kind: 'quantity', unit });

/** Fixed TS algorithms build this private representation to retain lazy reads, units and traces. */
class TemplateBuilder {
  readonly graph: FormulaGraph;
  private readonly ids = new Set<string>();
  constructor(recipe: FormulaDefinition) {
    this.graph = { identity: recipe.identity, sources: recipe.sources, inputs: Object.create(null) as Record<string, FormulaInput>,
      nodes: [], outputs: Object.create(null) as FormulaGraph['outputs'], stages: [] };
  }
  node(node: FormulaNode): string {
    if (this.ids.has(node.id)) throw new Error('模板输入与内部名称冲突：' + node.id);
    this.ids.add(node.id);
    this.graph.nodes.push(node);
    return node.id;
  }
  input(id: string, type: ValueType, options: Partial<Omit<FormulaInput, 'type'>> = {}): string {
    this.graph.inputs[id] = { type, required: true, ...options };
    return this.node({ id, op: 'input', key: id });
  }
  constant(id: string, value: Value): string { return this.node({ id, op: 'constant', value }); }
  quantity(id: string, unit: Extract<Value, { kind: 'quantity' }>['unit'], value: number): string { return this.constant(id, { kind: 'quantity', unit, value }); }
  add(id: string, left: string, right: string): string { return this.node({ id, op: 'add', left, right }); }
  subtract(id: string, left: string, right: string): string { return this.node({ id, op: 'subtract', left, right }); }
  multiply(id: string, left: string, right: string): string { return this.node({ id, op: 'multiply', left, right }); }
  divide(id: string, left: string, right: string): string { return this.node({ id, op: 'divide', left, right }); }
  min(id: string, left: string, right: string): string { return this.node({ id, op: 'min', left, right }); }
  max(id: string, left: string, right: string): string { return this.node({ id, op: 'max', left, right }); }
  compare(id: string, relation: 'lt' | 'lte' | 'eq' | 'gte' | 'gt', left: string, right: string): string { return this.node({ id, op: 'compare', relation, left, right }); }
  select(id: string, condition: string, yes: string, no: string): string { return this.node({ id, op: 'select', condition, yes, no }); }
  scale(id: string, attribute: string, coefficient: string): string { return this.node({ id, op: 'scale-to-damage', attribute, coefficient }); }
  call(id: string, formula: DefinitionRef, bindings: Record<string, string>, output: string): string { return this.node({ id, op: 'call', formula, bindings, output }); }
  lookup(id: string, table: DefinitionRef, index: string): string { return this.node({ id, op: 'lookup', table, index }); }
  output(id: string, node: string, type: ValueType): void { this.graph.outputs[id] = { node, type }; }
  stage(id: string, node: string, labelKey: string): void { this.graph.stages.push({ id, node, labelKey }); }
  finish(): FormulaGraph { return this.graph; }
}

function ordinaryHit(recipe: FormulaDefinition, baseFlat: 'attribute' | 'effect-port'): FormulaGraph {
  const b = new TemplateBuilder(recipe);
  b.input('skillBase', q('damage'), {'required':true});
  b.input('baseMultiplier', q('scalar'), {'required':false,'default':{'kind':'quantity','unit':'scalar','value':1}});
  b.input('preReactionFlat', q('damage'), {'required':false,'default':{'kind':'quantity','unit':'damage','value':0}});
  b.input('additiveReactionBase', q('damage'), {'required':false,'default':{'kind':'quantity','unit':'damage','value':0}});
  b.input('ordinaryBonusMinusReduction', q('scalar'), {'required':true,'min':-1});
  b.input('critFactor', q('scalar'), {'required':true,'min':0});
  b.input('defenseFactor', q('scalar'), {'required':true,'min':0});
  b.input('resistanceFactor', q('scalar'), {'required':true,'min':0});
  b.input('amplificationFactor', q('scalar'), {'required':false,'default':{'kind':'quantity','unit':'scalar','value':1}});
  b.input('elevationFactor', q('scalar'), {'required':false,'min':0,'default':{'kind':'quantity','unit':'scalar','value':1}});
  b.quantity('one', 'scalar', 1);
  b.multiply('scaledBase', 'skillBase', 'baseMultiplier');
  b.add('preReactionBase', 'scaledBase', 'preReactionFlat');
  b.add('base', 'preReactionBase', 'additiveReactionBase');
  b.add('bonus', 'one', 'ordinaryBonusMinusReduction');
  b.multiply('afterBonus', 'base', 'bonus');
  b.multiply('afterCrit', 'afterBonus', 'critFactor');
  b.multiply('afterDefense', 'afterCrit', 'defenseFactor');
  b.multiply('afterResistance', 'afterDefense', 'resistanceFactor');
  b.multiply('afterAmplification', 'afterResistance', 'amplificationFactor');
  b.multiply('value', 'afterAmplification', 'elevationFactor');
  if (baseFlat === 'effect-port') b.graph.modifierPorts = { 'base-flat': { input: 'preReactionFlat', type: q('damage'), combine: 'sum', neutral: { kind: 'quantity', unit: 'damage', value: 0 }, scope: 'hit' } };
  b.output('value', 'value', q('damage'));
  b.stage('skill-base', 'skillBase', 'damage.skill-base');
  b.stage('base-multiplier', 'baseMultiplier', 'damage.base-multiplier');
  b.stage('base-flat', 'preReactionFlat', 'damage.base-flat');
  b.stage('reaction-base', 'additiveReactionBase', 'damage.reaction-base');
  b.stage('bonus', 'bonus', 'damage.bonus');
  b.stage('crit', 'critFactor', 'damage.crit');
  b.stage('defense', 'defenseFactor', 'damage.defense');
  b.stage('resistance', 'resistanceFactor', 'damage.resistance');
  b.stage('amplification', 'amplificationFactor', 'damage.amplification');
  b.stage('ordinary-elevation', 'elevationFactor', 'damage.elevation');
  return b.finish();
}

function ordinaryBonus(recipe: FormulaDefinition): FormulaGraph {
  const b = new TemplateBuilder(recipe);
  b.input('elementBonus', q('scalar'), {'required':true});
  b.input('hitBonus', q('scalar'), {'required':true});
  b.input('targetReduction', q('scalar'), {'required':true});
  b.add('bonus', 'elementBonus', 'hitBonus');
  b.subtract('value', 'bonus', 'targetReduction');
  b.output('value', 'value', q('scalar'));
  return b.finish();
}

function defense(recipe: FormulaDefinition): FormulaGraph {
  const b = new TemplateBuilder(recipe);
  b.input('characterLevel', q('count'), {'required':true,'min':1,'max':100});
  b.input('enemyLevel', q('count'), {'required':true,'min':1,'max':200});
  b.input('reduction', q('scalar'), {'required':true,'min':0});
  b.input('ignore', q('scalar'), {'required':true,'min':0});
  b.quantity('hundred', 'count', 100);
  b.quantity('one', 'scalar', 1);
  b.quantity('maxDefenseReduction', 'scalar', 0.9);
  b.quantity('maxDefenseIgnore', 'scalar', 1);
  b.quantity('oneCount', 'count', 1);
  b.add('ownOffset', 'characterLevel', 'hundred');
  b.add('enemyOffset', 'enemyLevel', 'hundred');
  b.divide('own', 'ownOffset', 'oneCount');
  b.divide('enemy', 'enemyOffset', 'oneCount');
  b.min('cappedDefenseReduction', 'reduction', 'maxDefenseReduction');
  b.subtract('remainingDefense', 'one', 'cappedDefenseReduction');
  b.min('cappedDefenseIgnore', 'ignore', 'maxDefenseIgnore');
  b.subtract('remainingIgnore', 'one', 'cappedDefenseIgnore');
  b.multiply('reducedEnemy', 'enemy', 'remainingDefense');
  b.multiply('ignoredEnemy', 'reducedEnemy', 'remainingIgnore');
  b.add('denominator', 'own', 'ignoredEnemy');
  b.divide('value', 'own', 'denominator');
  b.output('value', 'value', q('scalar'));
  b.stage('defense', 'value', 'damage.defense');
  return b.finish();
}

function resistance(recipe: FormulaDefinition): FormulaGraph {
  const b = new TemplateBuilder(recipe);
  b.input('resistance', q('scalar'), {'required':true});
  b.quantity('zero', 'scalar', 0);
  b.quantity('one', 'scalar', 1);
  b.quantity('two', 'scalar', 2);
  b.quantity('four', 'scalar', 4);
  b.quantity('threshold', 'scalar', 0.75);
  b.compare('negative', 'lt', 'resistance', 'zero');
  b.compare('low', 'lt', 'resistance', 'threshold');
  b.divide('halfResistance', 'resistance', 'two');
  b.subtract('negativeFactor', 'one', 'halfResistance');
  b.subtract('lowFactor', 'one', 'resistance');
  b.multiply('fourResistance', 'four', 'resistance');
  b.add('highDenominator', 'fourResistance', 'one');
  b.divide('highFactor', 'one', 'highDenominator');
  b.select('nonnegativeFactor', 'low', 'lowFactor', 'highFactor');
  b.select('value', 'negative', 'negativeFactor', 'nonnegativeFactor');
  b.output('value', 'value', q('scalar'));
  b.stage('resistance', 'value', 'damage.resistance');
  return b.finish();
}

function crit(recipe: FormulaDefinition): FormulaGraph {
  const b = new TemplateBuilder(recipe);
  b.input('critRate', q('scalar'), {'required':true});
  b.input('critDamage', q('scalar'), {'required':true,'min':0});
  b.quantity('zero', 'scalar', 0);
  b.quantity('one', 'scalar', 1);
  b.max('nonnegativeRate', 'critRate', 'zero');
  b.min('clampedRate', 'nonnegativeRate', 'one');
  b.add('critical', 'one', 'critDamage');
  b.multiply('weightedDamage', 'clampedRate', 'critDamage');
  b.add('expected', 'one', 'weightedDamage');
  b.output('noncritical', 'one', q('scalar'));
  b.output('critical', 'critical', q('scalar'));
  b.output('expected', 'expected', q('scalar'));
  b.stage('crit-rate', 'clampedRate', 'damage.crit-rate');
  return b.finish();
}

function panelBase(recipe: FormulaDefinition, stat: 'hp' | 'attack' | 'defense'): FormulaGraph {
  const b = new TemplateBuilder(recipe);
  b.input('white', q(stat), {'required':true});
  b.input('percent', q('scalar'), {'required':true});
  b.input('flat', q(stat), {'required':true});
  b.quantity('one', 'scalar', 1);
  b.add('factor', 'one', 'percent');
  b.multiply('scaled', 'white', 'factor');
  b.add('value', 'scaled', 'flat');
  b.output('value', 'value', q(stat));
  return b.finish();
}

function selectedCrit(recipe: FormulaDefinition, calculation: DefinitionRef): FormulaGraph {
  const b = new TemplateBuilder(recipe);
  b.input('mode', {'kind':'enum','values':['noncritical','critical','expected']}, {'required':true});
  b.input('critRate', q('scalar'), {'required':true});
  b.input('critDamage', q('scalar'), {'required':true});
  b.quantity('one', 'scalar', 1);
  b.constant('noncritical', {'kind':'enum','value':'noncritical'});
  b.constant('critical', {'kind':'enum','value':'critical'});
  b.compare('isNoncritical', 'eq', 'mode', 'noncritical');
  b.compare('isCritical', 'eq', 'mode', 'critical');
  b.call('criticalValue', calculation, {'critRate':'critRate','critDamage':'critDamage'}, 'critical');
  b.call('expectedValue', calculation, {'critRate':'critRate','critDamage':'critDamage'}, 'expected');
  b.select('selectedCrit', 'isCritical', 'criticalValue', 'expectedValue');
  b.select('value', 'isNoncritical', 'one', 'selectedCrit');
  b.output('value', 'value', q('scalar'));
  return b.finish();
}

export const standardReactionParameters = Object.freeze({
  amplifying: Object.freeze({ emNumerator: 2.78, emDenominator: 1400,
    vaporize: Object.freeze({ hydro: 2, pyro: 1.5 }), melt: Object.freeze({ pyro: 2, cryo: 1.5 }) }),
  additive: Object.freeze({ emNumerator: 5, emDenominator: 1200, aggravate: 1.15, spread: 1.25 }),
});
const directCoefficients = { 'lunar-bloom': 1, 'lunar-charged': 3, 'lunar-crystallize': 1.6, 'stellar-swirl': 1 } as const;

function amplifying(recipe: FormulaDefinition): FormulaGraph {
  const b = new TemplateBuilder(recipe);
  b.input('em', q('elementalMastery'), {'required':true,'min':0});
  b.input('reactionBonus', q('scalar'), {'required':true});
  b.input('reactionCoefficient', q('scalar'), {'required':true,'min':0});
  b.quantity('one', 'scalar', 1);
  b.quantity('emNumerator', 'scalar', standardReactionParameters.amplifying.emNumerator);
  b.quantity('emDenominator', 'elementalMastery', standardReactionParameters.amplifying.emDenominator);
  b.multiply('scaledEm', 'em', 'emNumerator');
  b.add('emDenominatorTotal', 'emDenominator', 'em');
  b.divide('emBonus', 'scaledEm', 'emDenominatorTotal');
  b.add('bonus', 'emBonus', 'reactionBonus');
  b.add('factor', 'one', 'bonus');
  b.multiply('reactionFactor', 'factor', 'reactionCoefficient');
  b.output('value', 'reactionFactor', q('scalar'));
  b.stage('reaction-em', 'emBonus', 'damage.reaction-em');
  b.stage('reaction-factor', 'reactionFactor', 'damage.reaction-factor');
  return b.finish();
}

function additive(recipe: FormulaDefinition): FormulaGraph {
  const b = new TemplateBuilder(recipe);
  b.input('em', q('elementalMastery'), {'required':true,'min':0});
  b.input('reactionBonus', q('scalar'), {'required':true});
  b.input('reactionCoefficient', q('scalar'), {'required':true,'min':0});
  b.input('levelMultiplier', q('damage'), {'required':true,'min':0});
  b.quantity('one', 'scalar', 1);
  b.quantity('emNumerator', 'scalar', standardReactionParameters.additive.emNumerator);
  b.quantity('emDenominator', 'elementalMastery', standardReactionParameters.additive.emDenominator);
  b.multiply('scaledEm', 'em', 'emNumerator');
  b.add('emDenominatorTotal', 'emDenominator', 'em');
  b.divide('emBonus', 'scaledEm', 'emDenominatorTotal');
  b.add('bonus', 'emBonus', 'reactionBonus');
  b.add('factor', 'one', 'bonus');
  b.multiply('reactionFactor', 'factor', 'reactionCoefficient');
  b.multiply('value', 'levelMultiplier', 'reactionFactor');
  b.output('value', 'value', q('damage'));
  b.stage('reaction-em', 'emBonus', 'damage.reaction-em');
  b.stage('reaction-factor', 'reactionFactor', 'damage.reaction-factor');
  return b.finish();
}

function transformative(recipe: FormulaDefinition): FormulaGraph {
  const b = new TemplateBuilder(recipe);
  b.input('flatBaseBonus', q('damage'), { required: false, default: { kind: 'quantity', unit: 'damage', value: 0 } });
  b.input('critFactor', q('scalar'), { required: false, min: 0, default: { kind: 'quantity', unit: 'scalar', value: 1 } });
  b.input('resistanceFactor', q('scalar'), {'required':true,'min':0});
  b.input('em', q('elementalMastery'), {'required':true,'min':0});
  b.input('reactionBonus', q('scalar'), {'required':true});
  b.input('reactionCoefficient', q('scalar'), {'required':true,'min':0});
  b.input('levelMultiplier', q('damage'), {'required':true,'min':0});
  b.quantity('one', 'scalar', 1);
  b.quantity('emNumerator', 'scalar', 16);
  b.quantity('emDenominator', 'elementalMastery', 2000);
  b.multiply('scaledEm', 'em', 'emNumerator');
  b.add('emDenominatorTotal', 'emDenominator', 'em');
  b.divide('emBonus', 'scaledEm', 'emDenominatorTotal');
  b.add('bonus', 'emBonus', 'reactionBonus');
  b.add('factor', 'one', 'bonus');
  b.multiply('reactionFactor', 'factor', 'reactionCoefficient');
  b.multiply('reactionBase', 'levelMultiplier', 'reactionFactor');
  b.add('withFlat', 'reactionBase', 'flatBaseBonus');
  b.multiply('beforeResistance', 'withFlat', 'critFactor');
  b.multiply('value', 'beforeResistance', 'resistanceFactor');
  b.output('value', 'value', q('damage'));
  b.stage('reaction-em', 'emBonus', 'damage.reaction-em');
  b.stage('reaction-factor', 'reactionFactor', 'damage.reaction-factor');
  b.stage('reaction-flat', 'flatBaseBonus', 'damage.reaction-flat');
  b.stage('crit', 'critFactor', 'damage.crit');
  b.stage('resistance', 'resistanceFactor', 'damage.resistance');
  return b.finish();
}

function reactionMasteryBonus(recipe: FormulaDefinition): FormulaGraph {
  const b = new TemplateBuilder(recipe);
  b.input('em', q('elementalMastery'), {'required':true,'min':0});
  b.quantity('numerator', 'scalar', 6);
  b.quantity('denominator', 'elementalMastery', 2000);
  b.multiply('scaledEm', 'em', 'numerator');
  b.add('totalDenominator', 'em', 'denominator');
  b.divide('value', 'scaledEm', 'totalDenominator');
  b.output('value', 'value', q('scalar'));
  b.stage('reaction-em', 'value', 'damage.reaction-em');
  return b.finish();
}

function physicalReaction(recipe: FormulaDefinition, amplifying: DefinitionRef, additive: DefinitionRef): FormulaGraph {
  const b = new TemplateBuilder(recipe);
  b.input('mode', {'kind':'enum','values':['none']}, {'required':true});
  b.input('em', q('elementalMastery'), {'required':true});
  b.input('levelMultiplier', q('damage'), {'required':true});
  b.input('amplifyingBonus', q('scalar'), {'required':true});
  b.input('additiveBonus', q('scalar'), {'required':true});
  b.constant('none', {'kind':'enum','value':'none'});
  b.compare('isNone', 'eq', 'mode', 'none');
  b.quantity('one', 'scalar', 1);
  b.quantity('zero', 'damage', 0);
  b.select('selected', 'isNone', 'one', 'one');
  b.output('multiplier', 'selected', q('scalar'));
  b.output('added', 'zero', q('damage'));
  return b.finish();
}

function anemoReaction(recipe: FormulaDefinition, amplifying: DefinitionRef, additive: DefinitionRef): FormulaGraph {
  const b = new TemplateBuilder(recipe);
  b.input('mode', {'kind':'enum','values':['none']}, {'required':true});
  b.input('em', q('elementalMastery'), {'required':true});
  b.input('levelMultiplier', q('damage'), {'required':true});
  b.input('amplifyingBonus', q('scalar'), {'required':true});
  b.input('additiveBonus', q('scalar'), {'required':true});
  b.constant('none', {'kind':'enum','value':'none'});
  b.compare('isNone', 'eq', 'mode', 'none');
  b.quantity('one', 'scalar', 1);
  b.quantity('zero', 'damage', 0);
  b.select('selected', 'isNone', 'one', 'one');
  b.output('multiplier', 'selected', q('scalar'));
  b.output('added', 'zero', q('damage'));
  return b.finish();
}

function geoReaction(recipe: FormulaDefinition, amplifying: DefinitionRef, additive: DefinitionRef): FormulaGraph {
  const b = new TemplateBuilder(recipe);
  b.input('mode', {'kind':'enum','values':['none']}, {'required':true});
  b.input('em', q('elementalMastery'), {'required':true});
  b.input('levelMultiplier', q('damage'), {'required':true});
  b.input('amplifyingBonus', q('scalar'), {'required':true});
  b.input('additiveBonus', q('scalar'), {'required':true});
  b.constant('none', {'kind':'enum','value':'none'});
  b.compare('isNone', 'eq', 'mode', 'none');
  b.quantity('one', 'scalar', 1);
  b.quantity('zero', 'damage', 0);
  b.select('selected', 'isNone', 'one', 'one');
  b.output('multiplier', 'selected', q('scalar'));
  b.output('added', 'zero', q('damage'));
  return b.finish();
}

function hydroReaction(recipe: FormulaDefinition, amplifying: DefinitionRef, additive: DefinitionRef): FormulaGraph {
  const b = new TemplateBuilder(recipe);
  b.input('mode', {'kind':'enum','values':['none','vaporize']}, {'required':true});
  b.input('em', q('elementalMastery'), {'required':true});
  b.input('levelMultiplier', q('damage'), {'required':true});
  b.input('amplifyingBonus', q('scalar'), {'required':true});
  b.input('additiveBonus', q('scalar'), {'required':true});
  b.constant('none', {'kind':'enum','value':'none'});
  b.compare('isNone', 'eq', 'mode', 'none');
  b.quantity('one', 'scalar', 1);
  b.quantity('zero', 'damage', 0);
  b.quantity('coefficient0', 'scalar', standardReactionParameters.amplifying.vaporize.hydro);
  b.call('reacted', amplifying, {'em':'em','reactionBonus':'amplifyingBonus','reactionCoefficient':'coefficient0'}, 'value');
  b.select('selected', 'isNone', 'one', 'reacted');
  b.output('multiplier', 'selected', q('scalar'));
  b.output('added', 'zero', q('damage'));
  return b.finish();
}

function cryoReaction(recipe: FormulaDefinition, amplifying: DefinitionRef, additive: DefinitionRef): FormulaGraph {
  const b = new TemplateBuilder(recipe);
  b.input('mode', {'kind':'enum','values':['none','melt']}, {'required':true});
  b.input('em', q('elementalMastery'), {'required':true});
  b.input('levelMultiplier', q('damage'), {'required':true});
  b.input('amplifyingBonus', q('scalar'), {'required':true});
  b.input('additiveBonus', q('scalar'), {'required':true});
  b.constant('none', {'kind':'enum','value':'none'});
  b.compare('isNone', 'eq', 'mode', 'none');
  b.quantity('one', 'scalar', 1);
  b.quantity('zero', 'damage', 0);
  b.quantity('coefficient0', 'scalar', standardReactionParameters.amplifying.melt.cryo);
  b.call('reacted', amplifying, {'em':'em','reactionBonus':'amplifyingBonus','reactionCoefficient':'coefficient0'}, 'value');
  b.select('selected', 'isNone', 'one', 'reacted');
  b.output('multiplier', 'selected', q('scalar'));
  b.output('added', 'zero', q('damage'));
  return b.finish();
}

function electroReaction(recipe: FormulaDefinition, amplifying: DefinitionRef, additive: DefinitionRef): FormulaGraph {
  const b = new TemplateBuilder(recipe);
  b.input('mode', {'kind':'enum','values':['none','aggravate']}, {'required':true});
  b.input('em', q('elementalMastery'), {'required':true});
  b.input('levelMultiplier', q('damage'), {'required':true});
  b.input('amplifyingBonus', q('scalar'), {'required':true});
  b.input('additiveBonus', q('scalar'), {'required':true});
  b.constant('none', {'kind':'enum','value':'none'});
  b.compare('isNone', 'eq', 'mode', 'none');
  b.quantity('one', 'scalar', 1);
  b.quantity('zero', 'damage', 0);
  b.quantity('coefficient0', 'scalar', standardReactionParameters.additive.aggravate);
  b.call('reacted', additive, {'em':'em','reactionBonus':'additiveBonus','reactionCoefficient':'coefficient0','levelMultiplier':'levelMultiplier'}, 'value');
  b.select('selected', 'isNone', 'zero', 'reacted');
  b.output('multiplier', 'one', q('scalar'));
  b.output('added', 'selected', q('damage'));
  return b.finish();
}

function dendroReaction(recipe: FormulaDefinition, amplifying: DefinitionRef, additive: DefinitionRef): FormulaGraph {
  const b = new TemplateBuilder(recipe);
  b.input('mode', {'kind':'enum','values':['none','spread']}, {'required':true});
  b.input('em', q('elementalMastery'), {'required':true});
  b.input('levelMultiplier', q('damage'), {'required':true});
  b.input('amplifyingBonus', q('scalar'), {'required':true});
  b.input('additiveBonus', q('scalar'), {'required':true});
  b.constant('none', {'kind':'enum','value':'none'});
  b.compare('isNone', 'eq', 'mode', 'none');
  b.quantity('one', 'scalar', 1);
  b.quantity('zero', 'damage', 0);
  b.quantity('coefficient0', 'scalar', standardReactionParameters.additive.spread);
  b.call('reacted', additive, {'em':'em','reactionBonus':'additiveBonus','reactionCoefficient':'coefficient0','levelMultiplier':'levelMultiplier'}, 'value');
  b.select('selected', 'isNone', 'zero', 'reacted');
  b.output('multiplier', 'one', q('scalar'));
  b.output('added', 'selected', q('damage'));
  return b.finish();
}

function pyroReaction(recipe: FormulaDefinition, amplifying: DefinitionRef, additive: DefinitionRef): FormulaGraph {
  const b = new TemplateBuilder(recipe);
  b.input('mode', {'kind':'enum','values':['none','melt','vaporize']}, {'required':true});
  b.input('em', q('elementalMastery'), {'required':true});
  b.input('levelMultiplier', q('damage'), {'required':true});
  b.input('amplifyingBonus', q('scalar'), {'required':true});
  b.input('additiveBonus', q('scalar'), {'required':true});
  b.constant('none', {'kind':'enum','value':'none'});
  b.compare('isNone', 'eq', 'mode', 'none');
  b.quantity('one', 'scalar', 1);
  b.quantity('zero', 'damage', 0);
  b.quantity('coefficient0', 'scalar', standardReactionParameters.amplifying.melt.pyro);
  b.constant('firstMode', {'kind':'enum','value':'melt'});
  b.compare('isFirst', 'eq', 'mode', 'firstMode');
  b.quantity('coefficient1', 'scalar', standardReactionParameters.amplifying.vaporize.pyro);
  b.select('coefficient', 'isFirst', 'coefficient0', 'coefficient1');
  b.call('reacted', amplifying, {'em':'em','reactionBonus':'amplifyingBonus','reactionCoefficient':'coefficient'}, 'value');
  b.select('selected', 'isNone', 'one', 'reacted');
  b.output('multiplier', 'selected', q('scalar'));
  b.output('added', 'zero', q('damage'));
  return b.finish();
}

function ordinaryReaction(recipe: FormulaDefinition, element: Element, amplifying?: DefinitionRef, additive?: DefinitionRef): FormulaGraph {
  const factories = { physical: physicalReaction, anemo: anemoReaction, geo: geoReaction, pyro: pyroReaction, hydro: hydroReaction, cryo: cryoReaction, electro: electroReaction, dendro: dendroReaction };
  return factories[element](recipe, amplifying!, additive!);
}

function fixedReactionHit(recipe: FormulaDefinition, mastery: DefinitionRef, baseInput: string, coefficient: number, baseMultiplier = false): FormulaGraph {
  const b = new TemplateBuilder(recipe);
  b.input(baseInput, q('damage'), {'required':true,'min':0});
  b.input('baseDamageBonus', q('damage'), { required: false, default: { kind: 'quantity', unit: 'damage', value: 0 } });
  b.input('reactionBaseBonus', q('scalar'), {'required':true});
  b.input('em', q('elementalMastery'), {'required':true,'min':0});
  b.input('reactionBonus', q('scalar'), {'required':true});
  b.input('flatBaseBonus', q('damage'), {'required':true});
  b.input('critFactor', q('scalar'), {'required':true,'min':0});
  b.input('resistanceFactor', q('scalar'), {'required':true,'min':0});
  b.input('elevationFactor', q('scalar'), {'required':true,'min':0});
  const scaledBase = baseMultiplier ? b.multiply('scaledSkillBase', baseInput, b.input('baseMultiplier', q('scalar'), { min: 0 })) : baseInput;
  b.quantity('one', 'scalar', 1);
  b.quantity('reactionCoefficient', 'scalar', coefficient);
  b.call('emBonus', mastery, { em: 'em' }, 'value');
  b.add('baseFactor', 'one', 'reactionBaseBonus');
  b.add('combinedReactionBonus', 'emBonus', 'reactionBonus');
  b.add('reactionFactor', 'one', 'combinedReactionBonus');
  b.add('totalBase', scaledBase, 'baseDamageBonus');
  b.multiply('reactionBase', 'totalBase', 'reactionCoefficient');
  b.multiply('afterBaseBonus', 'reactionBase', 'baseFactor');
  b.multiply('afterReactionBonus', 'afterBaseBonus', 'reactionFactor');
  b.add('withFlat', 'afterReactionBonus', 'flatBaseBonus');
  b.multiply('afterCrit', 'withFlat', 'critFactor');
  b.multiply('afterResistance', 'afterCrit', 'resistanceFactor');
  b.multiply('value', 'afterResistance', 'elevationFactor');
  b.output('value', 'value', q('damage'));
  b.stage('reaction-base', 'reactionBase', 'damage.reaction-base');
  b.stage('reaction-base-factor', 'baseFactor', 'damage.reaction-base-factor');
  b.stage('reaction-em', 'emBonus', 'damage.reaction-em');
  b.stage('reaction-bonus', 'reactionFactor', 'damage.reaction-bonus');
  b.stage('reaction-flat', 'flatBaseBonus', 'damage.reaction-flat');
  b.stage('crit', 'critFactor', 'damage.crit');
  b.stage('resistance', 'resistanceFactor', 'damage.resistance');
  b.stage('elevation', 'elevationFactor', 'damage.elevation');
  return b.finish();
}

function coefficientReactionHit(recipe: FormulaDefinition, mastery: DefinitionRef, baseInput: string, baseMultiplier = false): FormulaGraph {
  const b = new TemplateBuilder(recipe);
  b.input(baseInput, q('damage'), {'required':true,'min':0});
  b.input('reactionCoefficient', q('scalar'), {'required':true,'min':0});
  b.input('reactionCoefficientBonus', q('scalar'), { required: false, default: { kind: 'quantity', unit: 'scalar', value: 0 } });
  b.input('reactionBaseBonus', q('scalar'), {'required':true});
  b.input('em', q('elementalMastery'), {'required':true,'min':0});
  b.input('reactionBonus', q('scalar'), {'required':true});
  b.input('flatBaseBonus', q('damage'), {'required':true});
  b.input('critFactor', q('scalar'), {'required':true,'min':0});
  b.input('resistanceFactor', q('scalar'), {'required':true,'min':0});
  b.input('elevationFactor', q('scalar'), {'required':true,'min':0});
  const scaledBase = baseMultiplier ? b.multiply('scaledSkillBase', baseInput, b.input('baseMultiplier', q('scalar'), {
    required: false, default: { kind: 'quantity', unit: 'scalar', value: 1 }, min: 0,
  })) : baseInput;
  b.quantity('one', 'scalar', 1);
  b.call('emBonus', mastery, { em: 'em' }, 'value');
  b.add('coefficientFactor', 'one', 'reactionCoefficientBonus');
  b.multiply('effectiveCoefficient', 'reactionCoefficient', 'coefficientFactor');
  b.add('baseFactor', 'one', 'reactionBaseBonus');
  b.add('combinedReactionBonus', 'emBonus', 'reactionBonus');
  b.add('reactionFactor', 'one', 'combinedReactionBonus');
  b.multiply('reactionBase', scaledBase, 'effectiveCoefficient');
  b.multiply('afterBaseBonus', 'reactionBase', 'baseFactor');
  b.multiply('afterReactionBonus', 'afterBaseBonus', 'reactionFactor');
  b.add('withFlat', 'afterReactionBonus', 'flatBaseBonus');
  b.multiply('afterCrit', 'withFlat', 'critFactor');
  b.multiply('afterResistance', 'afterCrit', 'resistanceFactor');
  b.multiply('value', 'afterResistance', 'elevationFactor');
  b.output('value', 'value', q('damage'));
  b.stage('reaction-base', 'reactionBase', 'damage.reaction-base');
  b.stage('reaction-base-factor', 'baseFactor', 'damage.reaction-base-factor');
  b.stage('reaction-em', 'emBonus', 'damage.reaction-em');
  b.stage('reaction-bonus', 'reactionFactor', 'damage.reaction-bonus');
  b.stage('reaction-flat', 'flatBaseBonus', 'damage.reaction-flat');
  b.stage('crit', 'critFactor', 'damage.crit');
  b.stage('resistance', 'resistanceFactor', 'damage.resistance');
  b.stage('elevation', 'elevationFactor', 'damage.elevation');
  return b.finish();
}

function reactionHit(recipe: FormulaDefinition, family: 'lunar-bloom' | 'lunar-charged' | 'lunar-crystallize' | 'stellar-conduct' | 'stellar-swirl', origin: 'direct' | 'individual', mastery: DefinitionRef, baseMultiplier = false): FormulaGraph {
  const base = origin === 'direct' ? 'scaledBase' : 'levelMultiplier';
  return family === 'stellar-conduct' || family === 'stellar-swirl' && origin === 'individual'
    ? coefficientReactionHit(recipe, mastery, base, baseMultiplier) : fixedReactionHit(recipe, mastery, base, directCoefficients[family], baseMultiplier);
}

function scaledDamage(recipe: FormulaDefinition, selected: Extract<FormulaDefinition['template'], { id: 'scaled-damage' }>): FormulaGraph {
  const b = new TemplateBuilder(recipe), parts: string[] = [];
  for (const [index, term] of selected.terms.entries()) {
    const prefix = '$term' + index;
    const attribute = b.input(term.attribute, q(term.stat), { min: 0 });
    const ratio = b.input(term.ratio, q('scalar'), { min: 0 });
    let value = b.scale(prefix + '.scaled', attribute, ratio);
    if (term.count) {
      const unit = term.countUnit ?? 'count';
      const count = b.input(term.count, q(unit), { min: 0 });
      const zero = b.quantity(prefix + '.zeroCount', unit, 0);
      const enabled = b.compare(prefix + '.enabled', 'gt', count, zero);
      const scalar = unit === 'scalar' ? count : b.divide(prefix + '.count', count, b.quantity(prefix + '.oneCount', 'count', 1));
      const counted = b.multiply(prefix + '.counted', value, scalar);
      const absent = b.quantity(prefix + '.zeroDamage', 'damage', 0);
      value = b.select(prefix + '.value', enabled, counted, absent);
    }
    parts.push(value);
    b.stage('scaling-' + index, value, 'damage.scaling.' + term.stat);
  }
  const total = parts.slice(1).reduce((sum, part, index) => b.add('$sum' + index, sum, part), parts[0]);
  b.output(selected.output, total, q('damage'));
  b.stage('skill-base', total, 'damage.base');
  return b.finish();
}

function damageSum(recipe: FormulaDefinition, terms: number): FormulaGraph {
  const b = new TemplateBuilder(recipe), values = Array.from({ length: terms }, (_, index) => b.input('term' + index, q('damage')));
  const value = values.slice(1).reduce((sum, part, index) => b.add('$sum' + index, sum, part), values[0]);
  b.output('base', value, q('damage'));
  return b.finish();
}

function conditionalBonus(recipe: FormulaDefinition, selected: Extract<FormulaDefinition['template'], { id: 'conditional-bonus' | 'threshold-condition' }>): FormulaGraph {
  const b = new TemplateBuilder(recipe), input = b.input(selected.input, q('scalar'), { min: 0, max: 1 });
  const threshold = b.quantity('$threshold', 'scalar', selected.threshold), active = b.compare('$active', selected.relation, input, threshold);
  if (selected.id === 'threshold-condition') b.output('active', active, { kind: 'boolean' });
  else {
    const yes = b.quantity('$yes', 'scalar', selected.value), no = b.quantity('$no', 'scalar', selected.otherwise);
    b.output(selected.output, b.select('$value', active, yes, no), q('scalar'));
  }
  return b.finish();
}

function boundedStatBonus(recipe: FormulaDefinition, selected: Extract<FormulaDefinition['template'], { id: 'bounded-stat-bonus' }>): FormulaGraph {
  const b = new TemplateBuilder(recipe), input = b.input(selected.input, q(selected.stat), { min: 0 });
  const threshold = b.quantity('$threshold', selected.stat, selected.threshold), zero = b.quantity('$zero', selected.stat, 0);
  const excess = b.max('$excess', b.subtract('$difference', input, threshold), zero);
  const scalar = selected.stat === 'scalar' ? excess : b.divide('$normalized', excess, b.quantity('$oneUnit', selected.stat, 1));
  for (const [index, channel] of selected.channels.entries()) {
    const rate = b.quantity('$rate' + index, 'scalar', channel.rate), cap = b.quantity('$cap' + index, 'scalar', channel.cap);
    b.output(channel.output, b.min('$value' + index, b.multiply('$uncapped' + index, scalar, rate), cap), q('scalar'));
  }
  return b.finish();
}

function attributeConversion(recipe: FormulaDefinition, selected: Extract<FormulaDefinition['template'], { id: 'attribute-conversion' }>): FormulaGraph {
  const b = new TemplateBuilder(recipe), input = b.input(selected.attribute, q(selected.stat), { min: 0 });
  const rateUnit = selected.target === 'attack' ? 'attack' : 'scalar';
  const rate = b.input(selected.rate, q(rateUnit), { min: 0 });
  const normalized = selected.target === 'damage' ? input : b.divide('$normalized', input, b.quantity('$oneUnit', selected.stat, 1));
  const convert = (id: string, coefficient: string) => selected.target === 'damage' ? b.scale(id, normalized, coefficient) : b.multiply(id, normalized, coefficient);
  let value = convert('$base', rate);
  if (selected.conditionalRate) {
    const extra = selected.conditionalRate;
    const ratio = b.input(extra.input, q('scalar'), { min: 0, max: 1 }), threshold = b.quantity('$threshold', 'scalar', extra.threshold);
    const active = b.compare('$active', extra.relation, ratio, threshold), lowRate = b.input(extra.rate, q(rateUnit), { min: 0 });
    const bonus = b.select('$bonus', active, convert('$conditional', lowRate), b.quantity('$zero', selected.target, 0));
    value = b.add('$value', value, bonus);
  }
  b.output(selected.output, value, q(selected.target));
  return b.finish();
}

function quantityCondition(recipe: FormulaDefinition, selected: Extract<FormulaDefinition['template'], { id: 'quantity-condition' }>): FormulaGraph {
  const b = new TemplateBuilder(recipe), input = b.input(selected.input, q(selected.unit), { min: 0, ...selected.maxInput === undefined ? {} : { max: selected.maxInput } });
  const threshold = selected.thresholdInput === undefined ? b.quantity('$threshold', selected.unit, selected.threshold!)
    : b.input(selected.thresholdInput, q(selected.unit), { min: 0 });
  b.output('active', b.compare('$active', selected.relation, input, threshold), { kind: 'boolean' });
  return b.finish();
}

function enumCondition(recipe: FormulaDefinition, selected: Extract<FormulaDefinition['template'], { id: 'enum-condition' }>): FormulaGraph {
  const b = new TemplateBuilder(recipe), input = b.input(selected.input, { kind: 'enum', values: selected.values });
  const expected = b.constant('$expected', { kind: 'enum', value: selected.equals });
  b.output('active', b.compare('$active', 'eq', input, expected), { kind: 'boolean' });
  return b.finish();
}

function conditionGroup(recipe: FormulaDefinition, selected: Extract<FormulaDefinition['template'], { id: 'condition-group' }>): FormulaGraph {
  const b = new TemplateBuilder(recipe), yes = b.constant('$true', { kind: 'boolean', value: true }), no = b.constant('$false', { kind: 'boolean', value: false });
  const terms = Array.from({ length: selected.terms }, (_, index) => b.input('term' + index, { kind: 'boolean' }));
  let value = b.node({ id: '$combined', op: 'condition-group', operator: selected.operator, conditions: terms });
  if (selected.negate) value = b.select('$negated', value, no, yes);
  b.output('active', value, { kind: 'boolean' });
  return b.finish();
}

function linearBonus(recipe: FormulaDefinition, selected: Extract<FormulaDefinition['template'], { id: 'linear-bonus' }>): FormulaGraph {
  const b = new TemplateBuilder(recipe), input = b.input(selected.input, q(selected.inputUnit), { min: 0, ...selected.maxInput === undefined ? {} : { max: selected.maxInput } });
  const threshold = b.quantity('$threshold', selected.inputUnit, selected.threshold), zero = b.quantity('$zero', selected.inputUnit, 0);
  const excess = b.max('$excess', b.subtract('$difference', input, threshold), zero);
  const scalar = selected.inputUnit === 'scalar' ? excess : b.divide('$normalized', excess, b.quantity('$unit', selected.inputUnit, 1));
  const step = selected.confirmedStep;
  const basis = step === undefined ? scalar : b.node({ id: '$confirmed', op: 'confirmed-multiple', basis: scalar, step });
  const rate = b.quantity('$rate', selected.outputUnit, selected.rate), offset = b.quantity('$offset', selected.outputUnit, selected.offset);
  let value = b.add('$value', b.multiply('$scaled', basis, rate), offset);
  if (selected.capInput !== undefined) value = b.min('$dynamicCap', value, b.input(selected.capInput, q(selected.outputUnit), { min: 0 }));
  if (selected.cap !== undefined) {
    let cap = b.quantity('$cap', selected.outputUnit, selected.cap);
    for (const [index, increase] of (selected.capIncreases ?? []).entries()) {
      const active = b.input(increase.input, { kind: 'boolean' });
      const increased = b.add('$increasedCap' + index, cap, b.quantity('$capIncrease' + index, selected.outputUnit, increase.amount));
      cap = b.select('$activeCap' + index, active, increased, cap);
    }
    value = b.min('$capped', value, cap);
    if (step !== undefined) {
      const capStep = Math.ceil(Math.max(0, selected.cap - selected.offset) / selected.rate / step);
      const capBasis = capStep * step;
      if (Number.isFinite(capBasis)) {
        const reached = b.compare('$reachedCap', 'gte', scalar, b.quantity('$capBasis', 'scalar', capBasis));
        value = b.select('$knownCap', reached, cap, value);
      }
    }
  }
  b.output(selected.output, value, q(selected.outputUnit));
  return b.finish();
}

/** Only known code templates can construct arithmetic. JSON supplies selectors and parameters. */
export function instantiateCalculationTemplate(recipe: FormulaDefinition): FormulaGraph {
  const selected = recipe.template;
  switch (selected.id) {
    case 'scaled-damage': return scaledDamage(recipe, selected);
    case 'damage-sum': return damageSum(recipe, selected.terms);
    case 'panel-base': return panelBase(recipe, selected.stat);
    case 'ordinary-hit': return ordinaryHit(recipe, selected.baseFlat);
    case 'ordinary-bonus': return ordinaryBonus(recipe);
    case 'defense': return defense(recipe);
    case 'resistance': return resistance(recipe);
    case 'crit': return crit(recipe);
    case 'discounted-stamina-cost': {
      const b = new TemplateBuilder(recipe);
      const base = b.input('base', q('stamina'), { min: 0 });
      const reduction = b.input('reduction', q('scalar'));
      const ratio = b.subtract('remaining', b.quantity('one', 'scalar', 1), reduction);
      const cost = b.multiply('cost', base, b.max('nonnegative', ratio, b.quantity('zero', 'scalar', 0)));
      b.output('cost', cost, q('stamina'));
      return b.finish();
    }
    case 'read-milliseconds': {
      const b = new TemplateBuilder(recipe), value = b.input('value', q('milliseconds'), { min: 1 });
      b.output('value', value, q('milliseconds'));
      return b.finish();
    }
    case 'restore-skill-charges': {
      const b = new TemplateBuilder(recipe), range = { min: 0, max: selected.capacity };
      const available = b.input('available', q('count'), range), resets = b.input('resets', q('count'), range);
      const capacity = b.quantity('$capacity', 'count', selected.capacity), zero = b.quantity('$zero', 'count', 0);
      const missing = b.subtract('$missing', capacity, available);
      const empty = b.node({ id: '$noRecovery', op: 'condition-group', operator: 'any', conditions: [
        b.compare('$full', 'eq', missing, zero), b.compare('$noResets', 'eq', resets, zero),
      ] });
      b.output('value', b.select('$restored', empty, zero, b.min('$limited', missing, resets)), q('count'));
      return b.finish();
    }
    case 'crit-selected': return selectedCrit(recipe, selected.calculation);
    case 'reaction-em-bonus': return reactionMasteryBonus(recipe);
    case 'standard-reaction': return { amplifying, additive, transformative }[selected.family](recipe);
    case 'ordinary-reaction': return ordinaryReaction(recipe, selected.element, selected.amplifying, selected.additive);
    case 'reaction-hit': return reactionHit(recipe, selected.family, selected.origin, selected.mastery, selected.baseMultiplier);
    case 'count-coefficient': {
      const b = new TemplateBuilder(recipe), count = b.input('count', q('count'), { min: 0, max: selected.max });
      b.output('value', b.lookup('$coefficient', selected.table, count), q('scalar'));
      return b.finish();
    }
    case 'level-multiplier': {
      const b = new TemplateBuilder(recipe), level = b.input('level', q('count'), { min: 1, max: 100 });
      b.output('value', b.lookup('$value', selected.table, level), q('damage'));
      return b.finish();
    }
    case 'conditional-bonus': case 'threshold-condition': return conditionalBonus(recipe, selected);
    case 'quantity-condition': return quantityCondition(recipe, selected);
    case 'enum-condition': return enumCondition(recipe, selected);
    case 'condition-group': return conditionGroup(recipe, selected);
    case 'linear-bonus': return linearBonus(recipe, selected);
    case 'bounded-stat-bonus': return boundedStatBonus(recipe, selected);
    case 'attribute-conversion': return attributeConversion(recipe, selected);
    case 'stat-product': {
      const b = new TemplateBuilder(recipe);
      b.output('value', b.multiply('$product', b.input('basis', q(selected.unit)), b.input('rate', q('scalar'))), q(selected.unit));
      return b.finish();
    }
    case 'healing-amount': {
      const b = new TemplateBuilder(recipe);
      const hp = selected.basis === 'attack'
        ? b.multiply('$hpBasis', b.divide('$attackBasis', b.input('attack', q('attack'), { min: 0 }), b.quantity('$attack', 'attack', 1)), b.quantity('$hp', 'hp', 1))
        : b.input('maxHp', q('hp'), { min: 0 });
      const rate = b.input('rate', q('scalar'), { min: 0 });
      const outgoing = b.input('outgoing', q('scalar')), incoming = b.input('incoming', q('scalar'));
      const multiplier = b.add('$multiplier', b.add('$outgoing', b.quantity('$one', 'scalar', 1), outgoing), incoming);
      b.output('value', b.multiply('$healing', b.multiply('$base', hp, rate), multiplier), q('hp'));
      return b.finish();
    }
    case 'shield-absorption': {
      const b = new TemplateBuilder(recipe);
      const basis = b.input('basis', q(selected.basis), { min: 0 });
      const normalized = b.divide('$basis', basis, b.quantity('$unit', selected.basis, 1));
      const scaled = b.multiply('$scaled', normalized, b.input('rate', q('scalar'), { min: 0 }));
      const absorption = b.multiply('$absorption', scaled, b.quantity('$hp', 'hp', 1));
      b.output('value', b.add('$total', absorption, b.input('flat', q('hp'), { min: 0 })), q('hp'));
      return b.finish();
    }
    case 'energy-full': {
      const b = new TemplateBuilder(recipe), capacity = b.input('capacity',q('energy'),{min:0});
      const positive = b.compare('$has-capacity','gt',capacity,b.quantity('$zero','energy',0));
      const equal = b.compare('$equal','eq',b.input('energy',q('energy'),{min:0}),capacity);
      b.output('active',b.select('$full',positive,equal,b.constant('$absent',{kind:'boolean',value:false})),{kind:'boolean'});
      return b.finish();
    }
    case 'capped-conversion': {
      const b = new TemplateBuilder(recipe), basis = b.input('basis', q(selected.from), { min: 0 });
      const excess = selected.threshold === undefined ? basis : b.max('$excess',
        b.subtract('$difference', basis, b.quantity('$threshold', selected.from, selected.threshold)), b.quantity('$zero', selected.from, 0));
      const units = b.divide('$units', excess, b.quantity('$divisor', selected.from, selected.per));
      const rate = b.input('rate', q('scalar'), { min: 0 }), cap = b.input('cap', q(selected.to), { min: 0 });
      const scaled = b.multiply('$scaled', units, rate);
      const value = selected.to === 'scalar' ? scaled : b.multiply('$amount', scaled, b.quantity('$one', selected.to, 1));
      b.output('value', b.min('$capped', value, cap), q(selected.to));
      return b.finish();
    }
    case 'constant-bonus': {
      const b = new TemplateBuilder(recipe), value = b.constant('$value', selected.value);
      const type: ValueType = selected.value.kind === 'quantity' ? q(selected.value.unit)
        : selected.value.kind === 'boolean' ? { kind: 'boolean' } : { kind: 'enum', values: [selected.value.value] };
      b.output(selected.output, value, type);
      return b.finish();
    }
  }
}

/** Tooling can inspect code-owned signatures/constants without serializing executable operations. */
export function describeCalculationTemplate(input: FormulaDefinition) {
  const diagnostics = inspectCalculationStructure(input);
  if (diagnostics.length) throw Object.assign(new Error('模板配置包含非法结构。'), { diagnostics });
  const recipe = formulaDefinitionSchema.parse(input), graph = instantiateCalculationTemplate(recipe);
  return structuredClone({ inputs: graph.inputs, outputs: Object.fromEntries(Object.entries(graph.outputs).map(([id, output]) => [id, output.type])),
    stages: graph.stages, modifierPorts: graph.modifierPorts ?? {},
    constants: Object.fromEntries(graph.nodes.filter(node => node.op === 'constant').map(node => [node.id, node.value])),
    formulas: graph.nodes.filter(node => node.op === 'call').map(node => node.formula), tables: graph.nodes.filter(node => node.op === 'lookup').map(node => node.table) });
}
