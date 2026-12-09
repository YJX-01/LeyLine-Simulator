import type { Project } from '@leyline/schema';
import { actorLabel, definitionLabel, nodeLabel, unitLabel, inputLabel, capabilityLabel, recordLabel } from '../shared/workbench-labels';

export interface DamagePresentation {
  actorLabel: string;
  definitionLabel: string;
  rootLabel: string;
  expression: string;
}

/** Display the saved expression structure without evaluating combat rules. */
export function formatWorkbenchExpression(project: Project, definitionId: string, rootId?: string): string {
  const definition = project.definitions.find(entry => entry.id === definitionId);
  if (!definition) return '缺失定义';
  const root = rootId ?? definition.damage;
  if (!root) return '未指定公式';
  const nodes = new Map(definition.nodes.map(node => [node.id, node]));
  let visits = 0;
  let overBudget = false;
  const format = (id: string, path: ReadonlySet<string>, depth: number): string => {
    if (overBudget) return '';
    if (depth >= 32 || ++visits > 512) { overBudget = true; return ''; }
    if (path.has(id)) return '循环引用';
    const node = nodes.get(id);
    if (!node) return '缺失节点';
    const next = new Set(path).add(id);
    switch (node.op) {
      case 'attribute': return `${node.actor ? actorLabel(project, node.actor) : '当前角色'}的${inputLabel(node.key)}${node.at ? `（${recordLabel(project, node.at)}时刻${node.phase === 'after' ? '之后' : '之前'}）` : '（动态）'}`;
      case 'capture': return `捕获(${format(node.value, next, depth + 1)}，${recordLabel(project, node.at)}${node.phase === 'after' ? '之后' : '之前'})`;
      case 'history': return `${node.mode === 'count' ? '命中计数' : '伤害累计'}[${node.startMs}, ${node.endMs})毫秒${node.resetAt?.length ? '，有重置' : ''}`;
      case 'game-damage': return '真实攻击力 × 技能倍率 × 增伤 × 暴击 × 防御 × 抗性';
      case 'constant': return `${node.quantity.value} [${unitLabel(node.quantity.unit)}]`;
      case 'input': return `${inputLabel(node.key)} [${unitLabel(node.unit)}]`;
      case 'refinement': return `按武器精炼取值 [${unitLabel(node.unit)}]`;
      case 'talent-parameter': return `技能参数 ${node.skillId}/${node.parameter}`;
      case 'combat-state': return `战斗状态 ${node.field}`;
      case 'select': return `(${format(node.condition, next, depth + 1)} ? ${format(node.yes, next, depth + 1)} : ${format(node.no, next, depth + 1)})`;
      case 'min': case 'max': return `${node.op}(${format(node.left, next, depth + 1)}, ${format(node.right, next, depth + 1)})`;
      case 'compare': return `(${format(node.left, next, depth + 1)} ${node.comparison} ${format(node.right, next, depth + 1)})`;
      case 'add': case 'subtract': case 'multiply': case 'divide': {
        const symbol = node.op === 'add' ? '+' : node.op === 'subtract' ? '−' : node.op === 'multiply' ? '×' : '÷';
        return `(${format(node.left, next, depth + 1)} ${symbol} ${format(node.right, next, depth + 1)})`;
      }
      case 'condition': return `(条件 ${inputLabel(node.key)} ? ${format(node.yes, next, depth + 1)} : ${format(node.no, next, depth + 1)})`;
      case 'unsupported': return `尚未支持(${capabilityLabel(node.capability)})`;
    }
  };
  const expression = format(root, new Set(), 0);
  return overBudget ? '表达式过长' : expression;
}

/** Resolve display labels from the selected record's own definition snapshot. */
export function getDamagePresentation(project: Project, recordId: string): DamagePresentation {
  const record = project.timeline.find(entry => entry.id === recordId);
  if (!record) return { actorLabel: '未选择角色', definitionLabel: '未选择定义', rootLabel: '未指定公式', expression: '未选择记录' };
  const defId = record.definition;
  const definition = defId !== undefined ? project.definitions.find(entry => entry.id === defId) : undefined;
  return {
    actorLabel: actorLabel(project, record.actor),
    definitionLabel: definition ? `${definitionLabel(project, definition.id)} · 版本${definition.version}` : '缺失定义',
    rootLabel: defId !== undefined ? nodeLabel(project, defId, definition?.damage) : '未指定公式',
    expression: defId !== undefined ? formatWorkbenchExpression(project, defId) : '未指定公式',
  };
}
