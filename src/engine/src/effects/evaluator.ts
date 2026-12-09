import {
  createTalentRankReader,
  reactionBonusKeys,
  statKeys,
  subjectFacts,
  talentParameterAt,
  type AttributeRead,
  type DamagePoint,
  type EffectInstance,
  type HitDamageKey,
  type QuantityUnit,
  type ReactionBonusKey,
  type StatKey,
} from '@leyline/schema';
import { percentStat, relevantPanelIssues, statUnit } from '../attributes/stat-dependencies';
import { evaluateRuntimeHit, readBuildPanel as resolveStaticBuild, readRuntimePanel } from '../calculation/project/project';
import { createCombatStateReader } from '../timeline/combat-state';
import { matchesEffectHit } from './instances';
import type { Context, Definition, GraphState, Instance, Quantity, RecordEntry } from './types';

const projectAttributeKeys = new Set<string>([
  ...statKeys,
  ...reactionBonusKeys,
  'damageBonus',
  'baseDamageBonus',
  'defenseIgnore',
]);

export interface GraphEvaluatorContext {
  instances: Instance[];
  contentViews: EffectInstance[];
  applications: Map<string, Map<string, boolean | null>>;
  staleApplications: Set<string>;
}

/** Build the demand-driven attribute, node, and damage evaluator bound to a prepared graph state. */
export function createGraphEvaluator(state: GraphState, context: GraphEvaluatorContext) {
  const { project, options, preparedRuntime, runtime, talentRank, definitions, actors, timeline, records, positions, revisions, report, missing, touch, withCycleGuard } = state;
  const { instances, contentViews, applications, staleApplications } = context;

  const contentViewsById = new Map<string, EffectInstance>();
  for (const view of contentViews) if (!contentViewsById.has(view.id)) contentViewsById.set(view.id, view);

  const reads: AttributeRead[] = [];
  const points = new Map<string, DamagePoint>();
  const completed = new Set<string>();
  const gameDamagePoints = new Set<string>();
  const panels = new Map<string, ReturnType<typeof resolveStaticBuild>>();
  const readState = createCombatStateReader(project);
  const stateReads = new Map<string, ReturnType<typeof readState>['reads'][number]>();

  const ctxKey = (ctx: Context) => JSON.stringify([ctx.actor, ctx.record.id, ctx.phase, ctx.hitRecord?.id]);
  const isBeforeContext = (a: RecordEntry, ctx: Context) =>
    (positions.get(a.id) ?? -1) < (positions.get(ctx.record.id) ?? -1) || (a.id === ctx.record.id && ctx.phase === 'after');

  function combatConditions(actor: string, record: RecordEntry) {
    const read = readState(actor, record);
    for (const entry of read.reads) stateReads.set(JSON.stringify([actor, record.id, entry.field]), entry);
    return read.conditions;
  }

  function actorPanel(actorId: string, ctx: Context) {
    const conditions = combatConditions(actorId, ctx.record);
    const hitRecord = ctx.hitRecord ?? ctx.record;
    const query = actorId === hitRecord.actor ? hitRecord.damage : undefined;
    const key = JSON.stringify([actorId, ctx.record.id, ctx.phase, conditions, query]);
    let panel = panels.get(key);
    if (!panel) {
      panel = runtime
        ? readRuntimePanel(runtime, actorId, ctx.record, {}, query, ctx.phase)
        : resolveStaticBuild(actors.get(actorId)?.build, conditions, query);
      panels.set(key, panel);
    }
    return panel;
  }

  function recordSource(ctx: Context, d: Definition, path: string) {
    if (!ctx.point.sources.some(s => s.path === path)) {
      ctx.point.sources.push({ path, definition: d.id, version: d.version, source: d.source });
    }
  }

  function readCondition(key: string, path: string) {
    const value = Object.hasOwn(project.conditions, key) ? project.conditions[key] : undefined;
    if (value === undefined || value === null) {
      report('unknown', path, `条件尚未确认：${key}`);
      return null;
    }
    return value;
  }

  function jumpToRecord(ctx: Context, id: string, phase: Context['phase']): Context | null {
    const record = records.get(id);
    if (!record) { missing(id, `timeline.${ctx.record.id}.capture`); return null; }
    return { ...ctx, record, phase, hitRecord: undefined };
  }

  function baseAttribute(actorId: string, key: string, unit: QuantityUnit, ctx: Context): Quantity | null {
    const actor = actors.get(actorId);
    if (!actor) { missing(actorId, `timeline.${ctx.record.id}.attribute`); return null; }
    if (actor.build) {
      const panel = actorPanel(actorId, ctx);
      const issues = relevantPanelIssues(panel, statKeys.includes(key as StatKey) ? [key as StatKey] : []);
      for (const issue of issues) report(issue.code, `candidate.actors.${actorId}.build`, issue.message);
      const value = panel.attributes?.[key] ?? panel.stats[key as StatKey];
      if (value === null || value === undefined) {
        report('unknown', `candidate.actors.${actorId}.${key}`, '属性所需条件尚未明确：' + key);
        return null;
      }
      return issues.length ? null : { value, unit };
    }
    if (key === 'damageBonus' || (reactionBonusKeys as readonly string[]).includes(key)) return { value: 0, unit: 'scalar' };
    if (key === 'baseDamageBonus') return { value: 0, unit: 'damage' };
    const value = Object.hasOwn(actor.inputs, key) ? actor.inputs[key] : undefined;
    if (!value) { report('unknown', `candidate.actors.${actorId}.inputs.${key}`, '属性输入尚未填写。'); return null; }
    if (value.unit !== unit) { report('unit', `candidate.actors.${actorId}.inputs.${key}`, '属性读取单位不匹配。'); return null; }
    return value;
  }

  function effectValue(instance: Instance, ctx: Context): Quantity | null {
    const v = instance.view;
    const path = `timeline.${ctx.record.id}.effects.${v.id}`;
    return withCycleGuard(`effect:${v.id}:${ctxKey(ctx)}`, path, () => {
      recordSource(ctx, instance.definition, path);
      const revision = revisions.get(v.id);
      if (revision?.value) return revision.value;
      let effectContext: Context = { ...ctx, actor: v.owner, excluded: v.id };
      if (instance.effect.captureAt === 'source') {
        if (!instance.trigger) { report('missing-reference', path, '捕获效果必须关联来源动作。'); return null; }
        effectContext = { ...effectContext, record: instance.trigger, phase: 'before', hitRecord: undefined };
      }
      return nodeValue(instance.definition, instance.effect.value, effectContext);
    });
  }

  function evaluateAttribute(actorId: string, key: string, unit: QuantityUnit, ctx: Context): Quantity | null {
    const path = `timeline.${ctx.record.id}.attribute.${actorId}.${key}`;
    return withCycleGuard(`attribute:${actorId}:${key}:${ctxKey(ctx)}:${ctx.excluded ?? ''}`, path, () => {
      const trace: AttributeRead = {
        id: `read-${reads.length + 1}`,
        actor: actorId,
        key,
        unit,
        timeMs: ctx.record.timeMs,
        phase: ctx.phase,
        recordId: ctx.record.id,
        instanceId: ctx.excluded,
        value: null,
        dependencies: [],
      };
      reads.push(trace);
      ctx.trace?.dependencies.push(trace.id);
      const base = baseAttribute(actorId, key, unit, ctx);
      let value = base?.value ?? 0;
      let valid = base !== null;
      const percent = percentStat(key as StatKey);
      if (percent && actors.get(actorId)?.build) {
        const panel = actorPanel(actorId, ctx);
        const adjusted = evaluateAttribute(actorId, percent, 'scalar', { ...ctx, trace });
        const white = panel.baseStats?.[key as keyof NonNullable<typeof panel.baseStats>];
        const originalPercent = panel.stats[percent];
        if (!adjusted || white === undefined || originalPercent === null) valid = false;
        else value += white * (adjusted.value - originalPercent);
      }
      if (base && base.unit !== unit) { report('unit', path, '属性单位不匹配。'); valid = false; }
      const eligible: Instance[] = [];
      for (const instance of instances) {
        if (!touch(path)) { valid = false; break; }
        const v = instance.view;
        if (v.disabled || v.attribute !== key || (v.recipient === 'self' ? v.owner !== actorId : v.recipient !== 'team' && v.recipient !== actorId)) continue;
        if (!matchesEffectHit(instance, ctx.hitRecord ?? ctx.record, actors)) continue;
        if (!v.permanent && (ctx.record.timeMs < v.startMs || (instance.trigger && !isBeforeContext(instance.trigger, ctx)))) continue;
        if (!v.permanent && (instance.effect.policy ?? 'add') === 'add' && ctx.record.timeMs >= v.endMs) continue;
        if (v.unconfirmed) {
          if (ctx.record.timeMs < v.endMs) { report('unknown', path, '动作缺少明确技能归属，无法确认内容规则触发。'); valid = false; }
          continue;
        }
        const enabled = instance.effect.condition ? readCondition(instance.effect.condition, path) : true;
        if (enabled === null) { valid = false; continue; }
        if (enabled) eligible.push(instance);
      }
      const groups = new Map<string, Instance[]>();
      for (const instance of eligible) {
        const group = instance.effect.group ?? instance.view.id;
        const list = groups.get(group) ?? [];
        list.push(instance);
        groups.set(group, list);
      }
      for (const entries of groups.values()) {
        entries.sort((a, b) => a.view.startMs - b.view.startMs
          || (positions.get(a.trigger?.id ?? '') ?? -1) - (positions.get(b.trigger?.id ?? '') ?? -1)
          || a.index - b.index);
        const first = entries[0];
        const policy = first.effect.policy ?? 'add';
        const limit = policy === 'replace' ? 1 : first.effect.maxStacks ?? 1;
        if (entries.some(entry => (entry.effect.policy ?? 'add') !== policy || (policy === 'stack' && (entry.effect.maxStacks ?? 1) !== limit))) {
          report('invalid-input', path, '同一覆盖组的覆盖规则与叠层上限必须一致。');
          valid = false;
          continue;
        }
        let slots: Instance[] = policy === 'add' ? entries : [];
        if (policy !== 'add') {
          for (const entry of entries) {
            if (!touch(path)) { valid = false; break; }
            slots = slots.filter(previous => {
              if (!touch(path)) valid = false;
              return previous.view.endMs > entry.view.startMs;
            });
            if (state.exhausted) break;
            slots.push(entry);
            if (slots.length > limit) slots.splice(0, slots.length - limit);
          }
        }
        const selected = state.exhausted
          ? []
          : slots.filter(entry => (entry.view.permanent || entry.view.endMs > ctx.record.timeMs) && entry.view.id !== ctx.excluded);
        for (const instance of selected) {
          if (instance.effect.requiresApplication) {
            const enabled = applications.get((ctx.hitRecord ?? ctx.record).id)?.get(instance.view.id);
            if (enabled === undefined && project.combatBaseline?.mode === 'standard') continue;
            if (enabled === null || enabled === undefined) {
              report('unknown', path, '命中所需的效果实例适用事实尚未确认，不能默认剩余次数或冷却条件满足。');
              valid = false;
              continue;
            }
            if (!enabled) continue;
          }
          if (instance.definition.support?.supported === false) {
            report('unsupported', path, instance.definition.support.reason || '此来源规则仍未完整核验。');
            valid = false;
          }
          trace.dependencies.push(instance.view.id);
          if (!ctx.point.formula.effects.some(e => e.definition === instance.view.definition && e.effect === instance.view.effect && e.action === instance.view.action)) {
            ctx.point.formula.effects.push({ definition: instance.view.definition, effect: instance.view.effect, action: instance.view.action });
          }
          const q = effectValue(instance, { ...ctx, trace });
          if (!q) { valid = false; continue; }
          if (q.unit !== unit || instance.view.unit !== unit) {
            report('unit', path, '效果与接收属性的单位不匹配。');
            valid = false;
            continue;
          }
          value += q.value;
        }
      }
      if (!Number.isFinite(value)) { report('arithmetic', path, '属性计算不是有限值。'); valid = false; }
      trace.value = valid ? value : null;
      return valid ? { value, unit } : null;
    });
  }

  function evaluateHistoryNode(node: Extract<Definition['nodes'][number], { op: 'history' }>, ctx: Context, path: string): Quantity | null {
    if (node.actor && !actors.has(node.actor)) { missing(node.actor, path); return null; }
    if (node.definition && !definitions.has(node.definition)) { missing(node.definition, path); return null; }
    if (node.endMs < node.startMs) { report('invalid-input', path, '历史窗口结束早于开始。'); return null; }
    const trace: AttributeRead = {
      id: `read-${reads.length + 1}`,
      actor: node.actor ?? ctx.actor,
      key: `history:${node.id}`,
      unit: node.mode === 'count' ? 'scalar' : 'damage',
      timeMs: ctx.record.timeMs,
      phase: ctx.phase,
      recordId: ctx.record.id,
      instanceId: ctx.excluded,
      value: null,
      dependencies: [],
    };
    reads.push(trace);
    ctx.trace?.dependencies.push(trace.id);
    let resetPosition = -1;
    for (const resetId of node.resetAt ?? []) {
      const reset = records.get(resetId);
      if (!reset) { missing(resetId, path); return null; }
      if (isBeforeContext(reset, ctx)) resetPosition = Math.max(resetPosition, positions.get(resetId) ?? -1);
    }
    let value = node.initial ?? 0;
    let valid = true;
    for (const record of timeline) {
      if (!touch(path)) return null;
      if (record.kind !== 'damage' || record.timeMs < node.startMs || record.timeMs >= node.endMs || (positions.get(record.id) ?? -1) <= resetPosition) continue;
      if (!isBeforeContext(record, ctx) && !(node.includeCurrent && record.id === ctx.record.id)) continue;
      if ((node.actor && record.actor !== node.actor) || (node.definition && record.definition !== node.definition)) continue;
      trace.dependencies.push(`timeline.${record.id}`);
      if (node.mode === 'count') value++;
      else {
        const damage = evaluateDamage(record);
        if (damage === null) valid = false;
        else value += damage.value;
      }
    }
    if (node.cap !== undefined) value = Math.min(node.cap, value);
    if (!Number.isFinite(value)) { report('arithmetic', path, '历史累计不是有限值。'); return null; }
    trace.value = valid ? value : null;
    return valid ? { value, unit: node.mode === 'count' ? 'scalar' : 'damage' } : null;
  }

  function evaluateGameDamageNode(ctx: Context, path: string): Quantity | null {
    gameDamagePoints.add(ctx.point.id);
    if (staleApplications.has(ctx.record.id)) return null;
    if (!runtime) {
      for (const issue of preparedRuntime && !preparedRuntime.ok ? preparedRuntime.issues : [{ code: 'unknown' as const, message: '角色配装尚未明确。' }]) {
        report(issue.code, path, issue.message);
      }
      return null;
    }
    const readProjectAttribute: Parameters<typeof evaluateRuntimeHit>[4] = (actorId, reference, eventId, phase) => {
      const key = reference.id.replace(/^attribute\./, '');
      if (key === reference.id || !projectAttributeKeys.has(key)) return undefined;
      const sourceRecord = records.get(eventId);
      if (!sourceRecord) return null;
      const unit = key === 'damageBonus' || key === 'defenseIgnore' ? 'scalar' : statUnit(key as StatKey | ReactionBonusKey | HitDamageKey);
      const read = evaluateAttribute(actorId, key, unit, { ...ctx, actor: actorId, record: sourceRecord, phase, hitRecord: ctx.record });
      if (!read) return null;
      return { value: read.value + (key === 'damageBonus' ? options.extraBonus ?? 0 : 0), unit, kind: 'quantity' };
    };
    combatConditions(ctx.actor, ctx.record);
    const real = evaluateRuntimeHit(
      runtime,
      ctx.actor,
      ctx.record,
      {},
      instances.length || options.extraBonus ? readProjectAttribute : undefined,
    );
    ctx.point.real = real;
    for (const issue of real.issues) report(issue.code, path, issue.message);
    const projected = real.structured?.trace.filter(node => node.context && ['attribute', 'effect', 'capture'].includes(node.kind)) ?? [];
    const projectedIds = new Set(projected.map(node => node.id));
    for (const node of projected) {
      const location = node.context;
      if (!location || !['attribute', 'effect'].includes(node.kind)) continue;
      const record = records.get(location.eventId);
      if (!record) continue;
      const id = `structured:${ctx.record.id}:${node.id}`;
      reads.push({
        id,
        actor: location.actorId ?? ctx.actor,
        key: node.nodeId.replace(/^attribute\./, ''),
        unit: node.value?.kind === 'quantity' ? node.value.unit : 'scalar',
        timeMs: record.timeMs,
        phase: location.phase,
        recordId: record.id,
        value: node.state === 'known' && node.value?.kind === 'quantity' ? node.value.value : null,
        dependencies: node.dependencies.filter(dependency => projectedIds.has(dependency)).map(dependency => `structured:${ctx.record.id}:${dependency}`),
        ...(location.effectInstanceId ? { instanceId: location.effectInstanceId } : {}),
      });
      if (location.effectInstanceId) {
        const view = contentViewsById.get(location.effectInstanceId);
        if (view && !ctx.point.formula.effects.some(effect => effect.effect === view.effect && effect.action === view.action)) {
          ctx.point.formula.effects.push({ definition: view.definition, effect: view.effect, action: view.action });
        }
      }
    }
    const value = real.value;
    return value === null ? null : { value, unit: 'damage' };
  }

  function evaluateBinaryOpNode(
    d: Definition,
    node: Extract<Definition['nodes'][number], { op: 'compare' | 'add' | 'subtract' | 'min' | 'max' | 'multiply' | 'divide' }>,
    ctx: Context,
    path: string,
  ): Quantity | null {
    const left = nodeValue(d, node.left, ctx);
    const right = nodeValue(d, node.right, ctx);
    if (!left || !right) return null;
    let unit: QuantityUnit;
    if (['add', 'subtract', 'min', 'max', 'compare'].includes(node.op)) {
      if (left.unit !== right.unit) { report('unit', path, '相加要求相同单位。'); return null; }
      unit = left.unit;
    } else if (node.op === 'multiply') {
      if (left.unit !== 'scalar' && right.unit !== 'scalar') { report('unit', path, '相乘至少需要一个倍率。'); return null; }
      unit = left.unit === 'scalar' ? right.unit : left.unit;
    } else {
      if (right.unit !== 'scalar' && left.unit !== right.unit) { report('unit', path, '相除单位不兼容。'); return null; }
      unit = left.unit === right.unit ? 'scalar' : left.unit;
    }
    const value = node.op === 'compare'
      ? Number(node.comparison === 'lt' ? left.value < right.value
        : node.comparison === 'lte' ? left.value <= right.value
        : node.comparison === 'gt' ? left.value > right.value
        : node.comparison === 'gte' ? left.value >= right.value : left.value === right.value)
      : node.op === 'add' ? left.value + right.value
      : node.op === 'subtract' ? left.value - right.value
      : node.op === 'min' ? Math.min(left.value, right.value)
      : node.op === 'max' ? Math.max(left.value, right.value)
      : node.op === 'multiply' ? left.value * right.value : left.value / right.value;
    if (!Number.isFinite(value)) { report('arithmetic', path, '运算结果不是有限值。'); return null; }
    return { value, unit: node.op === 'compare' ? 'scalar' : unit };
  }

  function nodeValue(d: Definition, id: string, ctx: Context): Quantity | null {
    const path = `timeline.${ctx.record.id}.definitions.${d.id}.nodes.${id}`;
    return withCycleGuard(`node:${d.id}:${id}:${ctxKey(ctx)}:${ctx.excluded ?? ''}`, path, () => {
      recordSource(ctx, d, path);
      if (ctx.trace && !ctx.trace.dependencies.includes(path)) ctx.trace.dependencies.push(path);
      const node = d.nodes.find(n => n.id === id);
      if (!node) { missing(id, path); return null; }
      switch (node.op) {
        case 'constant': return node.quantity;
        case 'input': {
          const actor = actors.get(ctx.actor);
          const q = actor && Object.hasOwn(actor.inputs, node.key) ? actor.inputs[node.key] : undefined;
          if (!q) { report('unknown', path, `输入尚未填写：${node.key}`); return null; }
          if (q.unit !== node.unit) { report('unit', path, '输入单位不匹配。'); return null; }
          return q;
        }
        case 'refinement': {
          const refinement = actors.get(ctx.actor)?.build?.refinement;
          if (!refinement) { report('unknown', path, '规则来源的武器精炼尚未确认。'); return null; }
          return { value: node.values[refinement - 1], unit: node.unit };
        }
        case 'talent-parameter': {
          const build = actors.get(ctx.actor)?.build;
          const skill = build?.character.talents.find(talent => talent.id === node.skillId);
          const value = build && skill ? talentParameterAt(skill, node.parameter, talentRank(build, skill.category)) : undefined;
          if (value === undefined) { report('missing-reference', path, '规则引用的技能参数或天赋等级缺失。'); return null; }
          return { value, unit: node.unit };
        }
        case 'combat-state': {
          const stateValue = combatConditions(node.actor ?? ctx.actor, ctx.record)[node.field];
          if (stateValue == null) { report('unknown', path, `规则依赖的战斗状态尚未确认：${node.field}`); return null; }
          return { value: typeof stateValue === 'boolean' ? Number(stateValue) : stateValue, unit: 'scalar' };
        }
        case 'attribute': {
          const nextCtx = node.at ? jumpToRecord(ctx, node.at, node.phase ?? 'before') : { ...ctx, phase: node.phase ?? ctx.phase };
          return nextCtx ? evaluateAttribute(node.actor ?? ctx.actor, node.key, node.unit, nextCtx) : null;
        }
        case 'capture': {
          const nextCtx = jumpToRecord(ctx, node.at, node.phase ?? 'before');
          if (!nextCtx) return null;
          const trace: AttributeRead = {
            id: `read-${reads.length + 1}`,
            actor: ctx.actor,
            key: `capture:${node.id}`,
            unit: 'scalar',
            timeMs: nextCtx.record.timeMs,
            phase: nextCtx.phase,
            recordId: node.at,
            instanceId: ctx.excluded,
            value: null,
            dependencies: [],
          };
          reads.push(trace);
          ctx.trace?.dependencies.push(trace.id);
          const q = nodeValue(d, node.value, { ...nextCtx, trace });
          if (q) { trace.unit = q.unit; trace.value = q.value; }
          return q;
        }
        case 'history': return evaluateHistoryNode(node, ctx, path);
        case 'condition': {
          const active = readCondition(node.key, path);
          return active === null ? null : nodeValue(d, active ? node.yes : node.no, ctx);
        }
        case 'unsupported': report('unsupported', path, `尚未支持：${node.capability}`); return null;
        case 'game-damage': return evaluateGameDamageNode(ctx, path);
        case 'select': {
          const predicate = nodeValue(d, node.condition, ctx);
          if (!predicate) return null;
          if (predicate.unit !== 'scalar' || ![0, 1].includes(predicate.value)) { report('unit', path, '条件选择要求明确的真假值。'); return null; }
          return nodeValue(d, predicate.value === 1 ? node.yes : node.no, ctx);
        }
        case 'compare':
        case 'add':
        case 'subtract':
        case 'min':
        case 'max':
        case 'multiply':
        case 'divide':
          return evaluateBinaryOpNode(d, node, ctx, path);
      }
    });
  }

  function evaluateDamage(record: RecordEntry): Quantity | null {
    if (completed.has(record.id)) {
      const point = points.get(record.id)!;
      const value = point.value;
      return value === null ? null : { value, unit: 'damage' };
    }
    const path = `timeline.${record.id}`;
    return withCycleGuard(`damage:${record.id}`, path, () => {
      const d = record.definition !== undefined ? definitions.get(record.definition) : undefined;
      const point: DamagePoint = points.get(record.id) ?? {
        id: record.id,
        value: null,
        formula: { definition: record.definition ?? '', root: d?.damage ?? null, effects: [] },
        sources: [],
      };
      points.set(record.id, point);
      if (!d?.damage) { missing('damage', path); completed.add(record.id); return null; }
      if (d.support?.supported === false) {
        report('unsupported', path, d.support.reason || '此伤害规则仍未完整核验。');
        completed.add(record.id);
        return null;
      }
      const ctx: Context = { actor: record.actor, record, phase: 'before', point };
      const base = nodeValue(d, d.damage, ctx);
      const game = gameDamagePoints.has(point.id);
      const bonus: Quantity | null = game ? { value: 0, unit: 'scalar' } : evaluateAttribute(record.actor, 'damageBonus', 'scalar', ctx);
      if (base && base.unit !== 'attack' && base.unit !== 'damage') report('unit', path, '伤害根必须为攻击力或伤害单位。');
      else if (base && bonus) {
        const value = base.value * (1 + bonus.value);
        if (Number.isFinite(value)) point.value = value;
        else report('arithmetic', path, '伤害不是有限值。');
      }
      // Counts describe recorded outcomes, while a missing count keeps the
      // historical single-target theoretical hit convention for older projects.
      if (record.damage) {
        const facts = { ...record.facts, ...subjectFacts(record.damage.facts, { kind: 'event' }) };
        const hit = facts.targetsHit?.value;
        const damaged = facts.targetsDamaged?.value;
        const zero = (hit?.kind === 'quantity' && hit.value === 0)
          || (damaged?.kind === 'quantity' && damaged.value === 0);
        const unknown = !zero && ((facts.targetsHit && hit === null && !(damaged?.kind === 'quantity' && damaged.value > 0))
          || (facts.targetsDamaged && damaged === null));
        if (zero) {
          point.value = 0;
          if (point.real) {
            point.real = {
              ...point.real,
              value: 0,
              diagnostics: [...point.real.diagnostics, '已记录未命中或没有目标受到伤害；上方公式保留理论单次命中值。'],
            };
          }
        } else if (unknown) {
          point.value = null;
          report('unknown', path, '本次命中或受伤目标数尚未确认，无法统计实际伤害。');
        }
      }
      if (point.value === null && point.real?.status === 'complete') {
        point.real = {
          ...point.real,
          status: 'partial',
          value: null,
          diagnostics: [...point.real.diagnostics, '属性依赖未能完整求值。'],
        };
      }
      completed.add(record.id);
      const value = point.value;
      return value === null ? null : { value, unit: 'damage' };
    });
  }

  return {
    evaluateAttribute,
    evaluateDamage,
    reads,
    points,
    stateReads,
  };
}
