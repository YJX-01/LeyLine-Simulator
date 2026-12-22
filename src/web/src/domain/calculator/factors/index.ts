import { definitionKey, type Build, type CalculationTraceNode } from '@leyline/schema';
import type { FormulaNode } from '../../shared/formula-tree';
import { damageFamilyLabel } from '../../shared/workbench-labels';
import { traceNumeric } from '../panel';
import {
  buildResistanceNode,
  buildScalingChildren,
  numeric,
  traceReader,
  type TreeContext,
} from './common-nodes';
import { buildOrdinaryTree } from './ordinary-tree';
import { buildBoundAggregateTree, buildReactionHitL1Factors, buildTransformativeTree } from './reaction-tree';

export { damageNumber } from '../../shared/formula-tree';
export {
  calculatorBuffReadouts,
  calculatorBuffValues,
  calculatorSupportText,
  critNames,
  reactionNames,
  toneOrder,
} from './common-nodes';

export function buildDamageFormulaTree(options: {
  real: TreeContext['real'];
  expected?: TreeContext['expected'];
  damage: TreeContext['damage'];
  buffs: TreeContext['buffs'];
  guaranteedCrit?: boolean;
  build?: Build;
  actors?: TreeContext['actors'];
}): FormulaNode | null {
  const { real, expected, damage, buffs, guaranteedCrit = false, build, actors } = options;
  const result = real.structured;
  const output = (damage.hit.hitId
    ? result?.outputs.find(e => e.outputId === damage.hit.hitId)
    : result?.outputs[0])
    ?? (result?.outputs.length === 1 ? result.outputs[0] : undefined);
  if (!result || !output) return null;

  const buildsByActorId = new Map<string, Build>();
  for (const actor of actors ?? []) {
    if (actor.build) buildsByActorId.set(actor.id, actor.build);
  }
  if (build && output.actorId && !buildsByActorId.has(output.actorId)) {
    buildsByActorId.set(output.actorId, build);
  }
  const actorBuild = (output.actorId ? buildsByActorId.get(output.actorId) : undefined) ?? build;

  const ctx: TreeContext = {
    real,
    expected,
    damage,
    buffs,
    guaranteedCrit,
    buildsByActorId,
    defaultBuild: build,
    actors,
  };
  const trace = result.trace;
  const traceById = new Map(trace.map(node => [node.id, node]));
  const dependencies = traceReader(trace);
  const stages = new Map(output.stages.map(stage => [stage.id, stage.value]));
  const rootKey = definitionKey(output.computation.definition);
  const rootNodes = new Map<string, CalculationTraceNode>();
  for (const node of trace) {
    if (definitionKey(node.definition) === rootKey) rootNodes.set(node.nodeId, node);
  }

  const withExpectedRoot = (tree: FormulaNode | null): FormulaNode | null => {
    if (!tree || ctx.guaranteedCrit) return tree;
    const expectedOutput = (damage.hit.hitId
      ? expected?.structured?.outputs.find(e => e.outputId === damage.hit.hitId)
      : expected?.structured?.outputs[0])
      ?? (expected?.structured?.outputs.length === 1 ? expected.structured.outputs[0] : undefined);
    const expRootVal = numeric(expectedOutput?.value);
    if (expRootVal != null && (tree.value == null || Math.abs(expRootVal - tree.value) > 1e-6)) {
      return { ...tree, value: expRootVal };
    }
    return tree;
  };

  if (output.computation.kind === 'bound-aggregate') {
    return withExpectedRoot(buildBoundAggregateTree(output, trace, traceById, dependencies, ctx));
  }
  if (output.family === 'transformative') {
    return withExpectedRoot(
      buildTransformativeTree(output, stages, rootNodes, trace, traceById, dependencies, ctx, actorBuild),
    );
  }
  if (stages.has('skill-base')) {
    return withExpectedRoot(
      buildOrdinaryTree(output, stages, rootNodes, trace, traceById, dependencies, ctx, actorBuild),
    );
  }
  if (stages.has('reaction-base')) {
    return withExpectedRoot({
      id: `root:${output.family}`,
      label: damageFamilyLabel(output.family),
      kind: 'product',
      value: numeric(output.value),
      format: 'number',
      children: buildReactionHitL1Factors({
        family: output.family,
        origin: 'direct',
        prefixId: 'direct',
        rootNodes,
        stages,
        trace,
        traceById,
        dependencies,
        ctx,
        actorBuild,
        outputId: output.outputId,
      }),
    });
  }
  if (output.family === 'resistance-only') {
    const basisNode = rootNodes.get('basis');
    const rateNode = rootNodes.get('rate');
    const scaling = buildScalingChildren(basisNode?.id, real.scaling, trace, traceById, dependencies, ctx, actorBuild);
    const isMultiTerm = scaling.length > 0 && scaling.every(c => c.id.startsWith('scaling:term:'));
    return withExpectedRoot({
      id: 'root:resistance-only',
      label: '抗性伤害',
      kind: 'product',
      value: numeric(output.value),
      format: 'number',
      children: [
        {
          id: 'res-only:base',
          label: '基础伤害',
          kind: isMultiTerm ? 'sum' : 'product',
          tone: 'base',
          value: traceNumeric(basisNode),
          format: 'number',
          children: scaling,
        },
        buildResistanceNode(rateNode?.id, traceNumeric(rateNode), traceById, dependencies, ctx, actorBuild),
      ],
    });
  }
  return null;
}
