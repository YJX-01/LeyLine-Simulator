import {
  APP_VERSION,
  definitionKey,
  subjectFacts,
  type EffectDefinition,
  type EffectInstance,
  type QuantityUnit,
} from '@leyline/schema';
import { grantedSceneEffects } from '../build/build-context';
import { compiledData, type CompiledData } from '../core/compile';
import { buffEndMs, collectEffectInstances } from '../runtime/effects';
import { grantedGleamEffects, grantedPolarFieldEffects, grantedResonances } from '../runtime/grants';
import type { ProjectRuntime } from './project-frame';

type EffectGlobalMeta = { kind: 'resonance' | 'gleam' | 'scene' | 'field'; label: string };

function collectGlobalEffectMeta(runtime: ProjectRuntime): Map<string, EffectGlobalMeta> {
  const globalMetaByKey = new Map<string, EffectGlobalMeta>();
  const actorMembers = runtime.context.actors.map(actor => ({
    id: actor.id,
    build: runtime.builds.get(actor.id),
    element: actor.identity?.element,
  }));
  const resonances = grantedResonances(actorMembers);
  if (resonances) {
    for (const grant of resonances.grants) {
      globalMetaByKey.set(
        `${resonances.ownerId}|${definitionKey(grant.effect.identity)}`,
        { kind: 'resonance', label: grant.resonance ?? '元素共鸣' },
      );
    }
  }
  const polarField = grantedPolarFieldEffects(actorMembers);
  if (polarField) {
    for (const grant of polarField.grants) {
      globalMetaByKey.set(
        `${polarField.ownerId}|${definitionKey(grant.effect.identity)}`,
        { kind: 'field', label: grant.field ?? '极星辉域' },
      );
    }
  }
  for (const [ownerId, grants] of grantedGleamEffects(actorMembers)) {
    for (const grant of grants) {
      globalMetaByKey.set(
        `${ownerId}|${definitionKey(grant.effect.identity)}`,
        { kind: 'gleam', label: grant.gleam ?? '月兆满辉' },
      );
    }
  }
  for (const [ownerId, grants] of grantedSceneEffects(runtime.team)) {
    for (const grant of grants) {
      globalMetaByKey.set(
        `${ownerId}|${definitionKey(grant.effect.identity)}`,
        { kind: 'scene', label: grant.scene?.name ?? '场景效果' },
      );
    }
  }
  return globalMetaByKey;
}

function resolveEffectOwnerEntity(
  runtime: ProjectRuntime,
  actorId: string,
  reference: { namespace: string; id: string },
): string {
  const build = runtime.builds.get(actorId)!;
  const refKey = definitionKey(reference);
  return [build.weapon, ...build.sets, build.character].find(entity =>
    entity?.calculation.bundle.effects.some(effect => definitionKey(effect.identity) === refKey),
  )?.id ?? build.character.id;
}

function resolveEffectUnit(data: CompiledData, target: EffectDefinition['target']): QuantityUnit {
  const type = target.kind === 'attribute'
    ? data.attributes.get(definitionKey(target.attribute))!.type
    : data.formulas.get(definitionKey(target.formula))!.definition.modifierPorts![target.port].type;
  return type.kind === 'quantity' ? type.unit : 'scalar';
}

function hasObservedWindowFact(runtime: ProjectRuntime, ownerId: string, windowFact: string): boolean {
  const subject = { kind: 'actor' as const, id: ownerId };
  const owner = runtime.context.actors.find(actor => actor.id === ownerId);
  if (owner?.facts[windowFact]) return true;
  if (runtime.context.events.some(event =>
    subjectFacts(event.subjectFacts, subject)?.[windowFact]
    || event.derivedStates?.before[subject.id]?.[windowFact]
    || event.derivedStates?.after[subject.id]?.[windowFact],
  )) {
    return true;
  }
  return [...runtime.context.factIntervals, ...(runtime.context.stateFrames ?? [])].some(entry =>
    entry.subject.kind === 'actor' && entry.subject.id === subject.id && entry.facts[windowFact],
  );
}

/** Project collected runtime effect instances into UI/API-facing EffectInstance view objects. */
export function runtimeEffectViews(runtime: ProjectRuntime, visit: () => boolean): EffectInstance[] {
  const data = compiledData(runtime.team.program)!;
  const globalMetaByKey = collectGlobalEffectMeta(runtime);
  const views = new Map<string, EffectInstance>();
  for (const instance of collectEffectInstances(data, runtime.context, 'target', visit)) {
    const interval = instance.buffInterval;
    const windowFact = instance.definition.windowFact;
    if (!instance.source && !interval && windowFact && !hasObservedWindowFact(runtime, instance.owner.id, windowFact)) {
      continue;
    }
    const modifier = {
      definition: instance.definition.identity.id,
      attribute: instance.definition.target.kind === 'attribute'
        ? instance.definition.target.attribute.id.replace(/^attribute\./, '')
        : instance.definition.target.port,
      unit: resolveEffectUnit(data, instance.definition.target),
    };
    const previous = views.get(instance.id);
    if (previous) {
      previous.modifiers!.push(modifier);
      continue;
    }
    const revision = runtime.context.effectRevisions?.find(entry => entry.instanceId === instance.id);
    const globalMeta = globalMetaByKey.get(`${instance.owner.id}|${definitionKey(instance.definition.identity)}`);
    views.set(instance.id, {
      id: instance.id,
      owner: instance.owner.id,
      slot: 'content',
      definition: instance.definition.identity.id,
      version: runtime.builds.get(instance.owner.id)?.dataVersion ?? APP_VERSION,
      effect: instance.definition.identity.id,
      action: interval?.id ?? instance.source?.id ?? null,
      startMs: interval?.startMs ?? instance.source?.timeMs ?? 0,
      endMs: interval ? interval.endMs : buffEndMs(instance.definition, instance.source, instance.until),
      recipient: interval?.recipientId
        ?? (instance.definition.recipient.role === 'target'
          ? 'target'
          : instance.definition.recipient.role === 'team'
            ? 'team'
            : instance.owner.id),
      attribute: modifier.attribute,
      unit: modifier.unit,
      modifiers: [modifier],
      disabled: Boolean(interval?.disabled || revision?.disabled),
      ...(!instance.triggerKnown ? { unconfirmed: true as const } : {}),
      ...(globalMeta ? { globalKind: globalMeta.kind, globalLabel: globalMeta.label } : {}),
      content: { entity: resolveEffectOwnerEntity(runtime, instance.owner.id, instance.definition.identity), rule: instance.definition.identity.id },
      ...(!interval && instance.definition.lifetime.kind === 'permanent' ? { permanent: true as const } : {}),
      ...(!interval && instance.definition.application === 'explicit' ? { requiresApplication: true as const } : {}),
    });
  }
  return [...views.values()];
}
