import { findCharacterHit, preservedTimelineFields, type EffectInstance, type Project } from '@leyline/schema';
import { resolveCombatChanges } from '../calculation/project/combat-changes';
import { evaluateProjectStates, runtimeEffectViews, updateHitOccurrences } from '../calculation/project/project';
import type { ActionStateRuns, CombatChangeEntry, GraphState, Instance, RecordEntry } from './types';

/** Validate duplicate identifiers, legacy fields, missing actors/definitions, and objective targets. */
export function validateProjectStructure(state: GraphState): void {
  const { project, definitions, actors, timeline, records, report, missing } = state;
  const unique = (ids: string[], path: string) => {
    if (new Set(ids).size !== ids.length) report('duplicate-id', path, '标识重复。');
  };
  unique(project.definitions.map(d => d.id), 'definitions');
  unique(project.candidate.actors.map(a => a.id), 'candidate.actors');
  unique(timeline.map(r => r.id), 'timeline');
  unique((project.effectRevisions ?? []).map(r => r.instanceId), 'effectRevisions');
  for (const d of definitions.values()) {
    unique(d.nodes.map(n => n.id), `definitions.${d.id}.nodes`);
    unique(d.effects.map(e => e.id), `definitions.${d.id}.effects`);
    for (const e of d.effects) if (e.action && !definitions.has(e.action)) missing(e.action, `definitions.${d.id}.effects.${e.id}`);
  }
  for (const r of timeline) {
    const preserved: string[] = preservedTimelineFields.filter(key => Object.hasOwn(r, key));
    if (r.confirmedBuff?.recipientId) preserved.push('confirmedBuff.recipientId');
    if (preserved.length) {
      state.diagnostics.push({
        code: 'unsupported',
        path: `timeline.${r.id}`,
        message: '当前计算未使用此记录中的旧版字段：' + preserved.join('、') + '。原始记录仍保存在工程中。',
      });
    }
    if (!actors.has(r.actor)) missing(r.actor, `timeline.${r.id}.actor`);
    if (r.definition !== undefined && !definitions.has(r.definition)) missing(r.definition, `timeline.${r.id}.definition`);
  }
  for (const id of project.objective.damageIds ?? []) {
    if (records.get(id)?.kind !== 'damage') missing(id, 'objective.damageIds');
  }
}

/** Check whether an authored effect instance filter matches a timeline hit record. */
export function matchesEffectHit(
  instance: Instance,
  record: RecordEntry,
  actors: Map<string, Project['candidate']['actors'][number]>,
): boolean {
  const filter = instance.effect.appliesTo;
  if (!filter) return true;
  const damage = record.damage;
  const skill = findCharacterHit(actors.get(record.actor)?.build?.character, damage?.hit)?.talent;
  const hit = damage && skill?.hits.find(entry => entry.id === damage.hit.hitId);
  return !!damage && (!filter.skillId || filter.skillId === skill?.id)
    && (filter.hitIndex === undefined || filter.hitIndex === skill?.hits.findIndex(entry => entry.id === damage.hit.hitId))
    && (!filter.category || !!skill && !!hit && filter.category === (hit.category ?? skill.category))
    && (!filter.element || !!skill && !!hit && filter.element === (hit.element ?? skill.element));
}

/** Expand authored definition effects across timeline actions and verify stacking/group consistency. */
export function collectEffectInstances(state: GraphState): Instance[] {
  const { actors, definitions, timeline, revisions, report, missing, touch } = state;
  const actionGroups = new Map<string, RecordEntry[]>();
  for (const record of timeline) {
    if (record.kind === 'action') {
      const key = JSON.stringify([record.actor, record.definition]);
      const list = actionGroups.get(key) ?? [];
      list.push(record);
      actionGroups.set(key, list);
    }
  }
  const instances: Instance[] = [];
  for (const actor of actors.values()) {
    const sources = (['character', 'weapon'] as const).flatMap(slot => {
      if (slot === 'weapon' && actor.build?.weapon === null) return [];
      const slotId = actor[slot];
      if (slotId === undefined) return [];
      const definition = definitions.get(slotId);
      if (!definition) { missing(slotId, `candidate.actors.${actor.id}.${slot}`); return []; }
      return [{ slot: slot as string, definition, content: undefined as EffectInstance['content'] }];
    });
    for (const { slot, definition: d, content } of sources) {
      for (const effect of d.effects) {
        const triggers: { record?: RecordEntry; unconfirmed?: true }[] = [];
        if (effect.trigger) {
          for (const record of timeline) {
            if (!touch('effects.triggers')) break;
            if (record.actor !== actor.id || record.kind !== effect.trigger.kind) continue;
            const skillId = record.kind === 'damage'
              ? findCharacterHit(actors.get(record.actor)?.build?.character, record.damage?.hit)?.talent.id
              : record.skillId;
            const skill = actor.build?.character.talents.find(talent => talent.id === skillId);
            if (!skillId) triggers.push({ record, unconfirmed: true });
            else if (skill && (!effect.trigger.skillId || effect.trigger.skillId === skillId)
              && (!effect.trigger.category || effect.trigger.category === skill.category)) triggers.push({ record });
          }
        } else if (effect.action) {
          triggers.push(...(actionGroups.get(JSON.stringify([actor.id, effect.action])) ?? []).map(record => ({ record })));
        } else {
          triggers.push({});
        }
        for (const { record: trigger, unconfirmed } of triggers) {
          if (!touch('effects')) break;
          const identity: (string | null)[] = [actor.id, slot, d.id, d.version, effect.id, trigger?.id ?? null];
          if (actor.build && (slot === 'character' || slot === 'weapon')) identity.push(actor.build[slot]?.id ?? null, actor.build.dataVersion);
          const id = JSON.stringify(identity);
          const recipient = effect.recipient ?? 'self';
          if (recipient !== 'self' && recipient !== 'team' && !actors.has(recipient)) missing(recipient, `effects.${id}.recipient`);
          instances.push({
            definition: d,
            effect,
            trigger,
            index: instances.length,
            view: {
              id,
              owner: actor.id,
              slot,
              definition: d.id,
              version: d.version,
              effect: effect.id,
              action: trigger?.id ?? null,
              startMs: (trigger?.timeMs ?? 0) + effect.startMs,
              endMs: (trigger?.timeMs ?? 0) + effect.endMs,
              recipient,
              attribute: effect.attribute ?? 'damageBonus',
              unit: effect.unit ?? 'scalar',
              disabled: revisions.get(id)?.disabled ?? false,
              ...(content ? { content } : {}),
              ...(effect.permanent ? { permanent: true as const } : {}),
              ...(effect.requiresApplication ? { requiresApplication: true as const } : {}),
              ...(unconfirmed ? { unconfirmed } : {}),
            },
          });
        }
        if (state.exhausted) break;
      }
      if (state.exhausted) break;
    }
    if (state.exhausted) break;
  }

  const groupRules = new Map<string, string>();
  for (const instance of instances) {
    const view = instance.view;
    if (!instance.effect.group) continue;
    const recipients = view.recipient === 'team' ? [...actors.keys()] : [view.recipient === 'self' ? view.owner : view.recipient];
    for (const recipient of recipients) {
      if (!touch('effects.groups')) break;
      const key = JSON.stringify([recipient, view.attribute, instance.effect.group]);
      const policy = instance.effect.policy ?? 'add';
      const rule = JSON.stringify([policy, policy === 'stack' ? instance.effect.maxStacks ?? 1 : null]);
      const previous = groupRules.get(key);
      if (previous !== undefined && previous !== rule) {
        report('invalid-input', `effects.groups.${key}`, '同一覆盖组的覆盖规则与叠层上限必须一致。');
      }
      groupRules.set(key, rule);
    }
    if (state.exhausted) break;
  }
  return instances;
}

/** Reconcile runtime content effect views, stale revisions, and per-hit explicit applications. */
export function reconcileRevisionsAndApplications(
  state: GraphState,
  instances: Instance[],
  healingChanges: readonly CombatChangeEntry[],
): {
  actionStateRuns: ActionStateRuns | undefined;
  combatChanges: CombatChangeEntry[];
  unrecordedCount: number;
  contentViews: EffectInstance[];
  applications: Map<string, Map<string, boolean | null>>;
  staleApplications: Set<string>;
} {
  const { project, runtime, timeline, actors, revisions, report, touch } = state;
  if (runtime) runtime.projectApplications = new Set(instances.map(instance => instance.view.id));
  const actionStateRuns = runtime && project.actionStates?.length ? evaluateProjectStates(runtime, project.actionStates) : undefined;
  if (runtime && actionStateRuns) updateHitOccurrences(runtime, project.timeline);
  const combatChanges = [...healingChanges, ...(runtime ? resolveCombatChanges(project, runtime) : [])];
  const unrecorded = [...runtime?.followUps.values() ?? []].filter(row => row.remaining > 0);
  for (const row of unrecorded) {
    report(
      'unknown',
      'timeline.' + row.source + '.followUp',
      row.hit + ' 尚缺 ' + row.remaining + ' 段追加攻击的命中时刻' + (row.uncertain ? '和触发确认' : '') + '。',
    );
  }
  const contentViews = runtime ? runtimeEffectViews(runtime, () => touch('effects.content')) : [];
  const contentIds = new Set(contentViews.map(view => view.id));
  if (runtime?.context.effectRevisions) {
    runtime.context.effectRevisions = runtime.context.effectRevisions.filter(item => contentIds.has(item.instanceId));
  }
  const instanceIds = new Set([...instances.map(i => i.view.id), ...contentIds]);
  for (const view of contentViews) {
    const revision = revisions.get(view.id);
    view.disabled = Boolean(view.disabled || revision?.disabled);
    if (revision?.value && view.modifiers?.some(modifier => modifier.unit !== revision.value!.unit)) {
      report('unit', `effectRevisions.${view.id}`, '效果修订单位与原效果不匹配。');
    }
  }
  for (const revision of project.effectRevisions ?? []) {
    if (!instanceIds.has(revision.instanceId)) {
      report('stale-revision', `effectRevisions.${revision.instanceId}`, '来源已删除、换装或版本变化，此修订待核对，未附着到其他实例。');
    }
  }
  const instancesById = new Map(instances.map(instance => [instance.view.id, instance]));
  const applications = new Map<string, Map<string, boolean | null>>();
  const staleApplications = new Set<string>();
  applicationRecords: for (const record of timeline) {
    for (const application of record.damage?.effectApplications ?? []) {
      const instance = instancesById.get(application.instanceId);
      const path = `timeline.${record.id}.damage.effectApplications`;
      if (!touch(path)) break applicationRecords;
      if (!instance && contentIds.has(application.instanceId)) continue;
      if (!instance) {
        staleApplications.add(record.id);
        report('stale-revision', path, '命中适用事实的来源已删除、换装或版本变化，保留待核对，未附着到其他实例。');
        continue;
      }
      const view = instance.view;
      const ordered = !instance.trigger || instance.trigger.timeMs < record.timeMs || instance.trigger.timeMs === record.timeMs && instance.trigger.order < record.order;
      if (!instance.effect.requiresApplication || !matchesEffectHit(instance, record, actors) || record.kind !== 'damage'
        || (view.recipient === 'self' ? view.owner !== record.actor : view.recipient !== 'team' && view.recipient !== record.actor)
        || (!view.permanent && (record.timeMs < view.startMs || record.timeMs >= view.endMs || !ordered))) {
        report('invalid-input', path, '命中适用事实必须引用此时作用于该队员和命中类型、且要求显式事实的效果实例。');
        continue;
      }
      const values = applications.get(record.id) ?? new Map<string, boolean | null>();
      values.set(view.id, application.active);
      applications.set(record.id, values);
    }
  }

  return {
    actionStateRuns,
    combatChanges,
    unrecordedCount: unrecorded.length,
    contentViews,
    applications,
    staleApplications,
  };
}
