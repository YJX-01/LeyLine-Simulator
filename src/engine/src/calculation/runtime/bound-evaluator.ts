import {
  calculationJsonPointer,
  valueMatchesType,
  type BoundFormula,
  type CalculationActorSelector,
  type CalculationBinding,
  type CalculationFact,
  type CalculationReadTime,
  type CombatContext,
  type CombatFrame,
  type DefinitionRef,
  type EvaluatedValue,
  type FormulaEvaluation,
  type Value,
  type ValueType,
} from '@leyline/schema';
import type { CompiledCalculation, CompiledData } from '../core/compile';
import { interpretFormula } from '../core/interpret';
import type { CalculationSession, TraceOrigin } from '../core/session';
import {
  hasMultipleOnField,
  readTalentParameter,
  readTeamAttribute,
  readTeamCountOrRegion,
  resolveReadTime,
  resolveSourceTime,
  skillLevelBonusKey,
} from './binding-readers';
import {
  collectEffectContributions,
  combineContributions,
  combineReplaceContributions,
  computeExcludedInstances,
  getModifierPortMap,
  type ContributionHost,
  type RuntimeReadFrame,
} from './contribution-merge';
import {
  computeConfirmedPredicateDefaults,
  evaluateFactBinding,
  type FactResolutionHost,
} from './default-resolution';
import { emptyDeps, emptyExcluded, emptyInputs, emptyReasons, fastDefinitionKey, fastDefinitionPartKey, firstOwn, originOf, own, part, stateFrameKey, subjectKey } from './definition-cache';
import { collectEffectInstances, type EffectInstance } from './effects';
import { readExplicitFact, readIntervalStateFact, readScopedFact, readTargetInputAt, type FactLookupStore } from './fact-readers';

export { emptyExcluded, fastDefinitionKey, hasMultipleOnField, originOf };

export type BoundAttributeReader = (actorId: string, key: DefinitionRef, eventId: string, phase: CombatFrame['phase']) => Value | null | undefined;

const emptyInstances: readonly EffectInstance[] = [];

/** All reads and memo entries belong to this invocation, including hypothetical candidate evaluations. */
export class BoundEvaluator implements ContributionHost, FactResolutionHost {
  readonly actors: Map<string, CombatContext['actors'][number]>;
  readonly targets: Map<string, CombatContext['targets'][number]>;
  readonly events: Map<string, CombatContext['events'][number]>;
  readonly instances: EffectInstance[];
  readonly instancesByAttr = new Map<string, EffectInstance[]>();
  readonly instancesByPort = new Map<string, EffectInstance[]>();
  readonly effectRevisions = new Map<string, NonNullable<CombatContext['effectRevisions']>[number]>();
  readonly intervals = new Map<string, CombatContext['factIntervals']>();
  readonly overrides = new Map<string, CalculationFact>();
  readonly stateFrames = new Map<string, CalculationFact>();
  readonly memo = new Map<string, EvaluatedValue>();
  readonly active = new Set<string>();
  readonly confirmedPredicateCache = new Map<string, ReadonlyMap<string, Value>>();
  readonly keyOf = fastDefinitionKey;
  readonly subjectKey = subjectKey;
  readonly templateOf = (ref: DefinitionRef) => this.data.formulas.get(fastDefinitionKey(ref))?.configuration.template;
  private readonly factStore: FactLookupStore;
  private readonly talentOps;

  constructor(
    readonly program: CompiledCalculation,
    readonly data: CompiledData,
    readonly context: CombatContext,
    readonly invocation: BoundFormula,
    readonly session: CalculationSession,
    readonly initialFrame: CombatFrame,
    readonly attributeReader?: BoundAttributeReader,
  ) {
    this.actors = new Map(context.actors.map(actor => [actor.id, actor]));
    this.targets = new Map(context.targets.map(target => [target.id, target]));
    this.events = new Map(context.events.map(event => [event.id, event]));
    for (const revision of context.effectRevisions ?? []) {
      if (!this.effectRevisions.has(revision.instanceId)) this.effectRevisions.set(revision.instanceId, revision);
    }
    for (const interval of context.factIntervals) {
      for (const field of Object.keys(interval.facts)) {
        const key = subjectKey(interval.subject, field);
        const entries = this.intervals.get(key) ?? [];
        entries.push(interval);
        this.intervals.set(key, entries);
      }
    }
    for (const entries of this.intervals.values()) entries.sort((a, b) => a.startMs - b.startMs);
    for (const override of initialFrame.factOverrides) {
      for (const [field, fact] of Object.entries(override.facts)) {
        this.overrides.set(subjectKey(override.subject, field), fact);
      }
    }
    for (const entry of context.stateFrames ?? []) {
      for (const [field, fact] of Object.entries(entry.facts)) {
        this.stateFrames.set(stateFrameKey(entry.subject, field, entry.eventId, entry.phase), fact);
      }
    }
    this.instances = collectEffectInstances(data, context, initialFrame.targetId, () => !session.enter(undefined, 'effect-instance', 1));
    for (let i = 0; i < this.instances.length; i++) {
      const instance = this.instances[i];
      const target = instance.definition.target;
      const bucket = target.kind === 'attribute' ? this.instancesByAttr : this.instancesByPort;
      const key = target.kind === 'attribute' ? fastDefinitionKey(target.attribute) : `${fastDefinitionKey(target.formula)}|${target.port}`;
      let list = bucket.get(key);
      if (!list) {
        list = [];
        bucket.set(key, list);
      }
      list.push(instance);
    }
    this.factStore = {
      events: this.events,
      intervals: this.intervals,
      overrides: this.overrides,
      stateFrames: this.stateFrames,
      initialEventId: initialFrame.eventId,
      subjects: { team: context.team, actors: this.actors, targets: this.targets },
    };
    this.talentOps = {
      actor: this.actor.bind(this),
      missing: this.missing.bind(this),
      readFact: this.readFact.bind(this),
      attribute: this.attribute.bind(this),
    };
  }

  silent(frame: RuntimeReadFrame): boolean {
    return Boolean(frame.instance !== null || frame.ignorePresets);
  }

  missing(origin: TraceOrigin, key: string, type: ValueType, scope: string, silent = false): EvaluatedValue {
    if (silent) return this.session.emit(origin, key, emptyDeps, null, 'unknown', emptyReasons, 'read');
    return this.session.missing(origin, key, type, scope, '/context' + calculationJsonPointer([scope, key]));
  }

  actor(selector: CalculationActorSelector, frame: RuntimeReadFrame, origin: TraceOrigin): string | EvaluatedValue {
    const id = selector.role === 'owner' ? frame.ownerId
      : selector.role === 'recipient' ? frame.recipientId
        : selector.role === 'contributor' ? frame.contributorId
          : selector.role === 'fact-actor' ? firstOwn(frame.actorFacts, this.context.team.actorFacts, selector.input) : null;
    return id == null
      ? this.missing(origin, selector.role === 'fact-actor' ? selector.input : selector.role, { kind: 'enum', values: [...this.actors.keys()] }, 'actor', this.silent(frame))
      : this.actors.has(id) ? id : this.session.invalid(origin, 'actor', '/frame', '队员引用已失效。', 'stale-reference');
  }

  readFact(origin: TraceOrigin, key: string, type: ValueType, scope: string, fact: CalculationFact | undefined, silent = false): EvaluatedValue {
    if (fact?.value == null) return this.missing(origin, key, type, scope, silent);
    const result = valueMatchesType(fact.value, type)
      ? this.session.known(origin, key, fact.value)
      : this.session.invalid(origin, key, '/context' + calculationJsonPointer([scope, key]), '事实类型或单位不匹配。', 'unit-mismatch');
    if (!this.session.fast) {
      const trace = this.session.trace.at(-1);
      if (trace?.id === result.traceId) {
        trace.provenance = fact.provenance;
        trace.sourceRefs = [...new Set([...trace.sourceRefs, ...fact.sourceRefs])];
      }
    }
    return result;
  }

  explicitFact(subject: CombatContext['factIntervals'][number]['subject'], key: string, frame: RuntimeReadFrame): CalculationFact | undefined {
    return readExplicitFact(this.factStore, subject, key, frame);
  }

  intervalStateFact(subject: CombatContext['factIntervals'][number]['subject'], key: string, frame: RuntimeReadFrame): CalculationFact | undefined {
    return readIntervalStateFact(this.factStore, subject, key, frame);
  }

  confirmedPredicateDefaults(instance: EffectInstance): ReadonlyMap<string, Value> {
    const buffKey = fastDefinitionKey(instance.definition.buff ?? instance.definition.identity);
    const cacheKey = `${part(instance.owner.id)}|${part(buffKey)}`;
    const cached = this.confirmedPredicateCache.get(cacheKey);
    if (cached) return cached;
    const merged = computeConfirmedPredicateDefaults(this.instances, instance, buffKey, this.templateOf, fastDefinitionKey);
    this.confirmedPredicateCache.set(cacheKey, merged);
    return merged;
  }

  targetInputAt(target: CombatContext['targets'][number], key: string, frame: RuntimeReadFrame): CalculationFact | undefined {
    return readTargetInputAt(this.events, target, key, frame);
  }

  scopedFact(subject: CombatContext['factIntervals'][number]['subject'], key: string, frame: RuntimeReadFrame): CalculationFact | undefined {
    return readScopedFact(this.factStore, subject, key, frame);
  }

  sourceTime(frame: RuntimeReadFrame, origin: TraceOrigin, phase: RuntimeReadFrame['phase']): RuntimeReadFrame | EvaluatedValue {
    return resolveSourceTime(this, frame, origin, phase);
  }

  time(at: CalculationReadTime, frame: RuntimeReadFrame, origin: TraceOrigin, attribute: DefinitionRef, actorId: string): RuntimeReadFrame | EvaluatedValue {
    return resolveReadTime(this, at, frame, origin, attribute, actorId);
  }

  private evalAttributeOrEnemyBinding(
    binding: Extract<CalculationBinding, { kind: 'attribute' | 'enemy' }>,
    frame: RuntimeReadFrame,
    origin: TraceOrigin,
    depth: number,
  ): EvaluatedValue {
    const actorId = binding.kind === 'enemy' ? frame.targetId : this.actor(binding.actor, frame, origin);
    if (typeof actorId !== 'string') return actorId;
    const at = this.time(binding.at, frame, origin, binding.key, actorId);
    if ('state' in at) return at;
    const excluded = binding.kind === 'attribute' && (binding.excludeCurrentEffect || binding.excludeExtraAttack || binding.excludeOwnerBuffs)
      ? computeExcludedInstances(this.instances, frame.excluded, frame.instance, actorId, binding, fastDefinitionKey)
      : frame.excluded;
    const nextFrame = at === frame && excluded === frame.excluded ? frame : { ...at, excluded };
    const value = this.attribute(binding.key, actorId, nextFrame, depth + 1, binding.kind === 'attribute' && binding.excludeNonConvertible);
    if (binding.at.kind !== 'capture') return value;
    if (this.session.fast && value.state === 'known' && !this.session.budgetValue) return value;
    return this.session.emit(
      origin,
      binding.at.slot,
      this.session.fast ? emptyDeps : [value.traceId],
      value.state === 'known' ? value.value : null,
      value.state,
      value.state === 'known' ? emptyReasons : value.reasons,
      'capture',
      { eventId: at.eventId, phase: at.phase, actorId, captureSlot: binding.at.slot },
    );
  }

  binding(binding: CalculationBinding, frame: RuntimeReadFrame, origin: TraceOrigin, depth: number, bounds?: { min?: number; max?: number }): EvaluatedValue {
    const exhausted = this.session.enter(origin, binding.kind, depth);
    if (exhausted) return exhausted;
    const silentMissing = this.silent(frame);
    if (binding.kind === 'constant') return this.session.known(origin, 'constant', binding.value);
    if (binding.kind === 'formula') return this.formula(binding.formula, binding.inputs, binding.output, frame, depth + 1, false).outputs[binding.output];
    if (binding.kind === 'actor-state') {
      const actorId = this.actor(binding.actor, frame, origin);
      if (typeof actorId !== 'string') return actorId;
      const value = this.actors.get(actorId)![binding.property];
      return value === null
        ? this.missing(origin, binding.property, { kind: 'quantity', unit: 'count' }, 'actor-build', silentMissing)
        : this.session.known(origin, binding.property, { kind: 'quantity', unit: 'count', value });
    }
    if (binding.kind === 'team-attribute') return readTeamAttribute(this, binding, frame, origin, depth);
    if (binding.kind === 'team-count' || binding.kind === 'team-region') return readTeamCountOrRegion(this, binding, frame, origin, silentMissing);
    if (binding.kind === 'refinement-parameter') {
      const actor = this.actors.get(frame.ownerId)!;
      if (actor.refinement === null) return this.missing(origin, 'refinement', binding.type, 'actor-build', silentMissing);
      return this.session.known(origin, 'refinement', { kind: 'quantity', unit: binding.type.unit, value: binding.values[actor.refinement - 1] }, [], binding.type);
    }
    if (binding.kind === 'talent-parameter') {
      return readTalentParameter(
        { context: this.context, actors: this.actors, hasSkillLevelBonus: this.instancesByAttr.has(skillLevelBonusKey), session: this.session, ops: this.talentOps },
        binding, frame, origin, depth, silentMissing,
      );
    }
    if (binding.kind === 'fact') return evaluateFactBinding(this, binding, frame, origin, silentMissing, bounds);
    return this.evalAttributeOrEnemyBinding(binding, frame, origin, depth);
  }

  formula(reference: DefinitionRef, bindings: Record<string, CalculationBinding>, output: string, frame: RuntimeReadFrame, depth: number, ports: boolean): FormulaEvaluation {
    const formula = this.data.formulas.get(fastDefinitionKey(reference))!;
    const origin = formula;
    const portMap = ports ? getModifierPortMap(formula, reference, fastDefinitionKey) : null;
    return interpretFormula(this.program, reference, emptyInputs, { outputs: [output] }, {
      session: this.session,
      depth,
      resolveInput: (key, spec, inputDepth) => {
        const portInfo = portMap?.get(key);
        if (portInfo) {
          if (portInfo.port.scope === 'contributor' && frame.contributorId === null) {
            return this.missing(origin, 'contributor', { kind: 'enum', values: [...this.actors.keys()] }, 'actor', this.silent(frame));
          }
          const portFrame = portInfo.port.scope === 'contributor' ? { ...frame, recipientId: frame.contributorId! } : frame;
          const contributions = collectEffectContributions(this, portFrame, origin, inputDepth + 1, this.instancesByPort.get(portInfo.portKey) ?? emptyInstances);
          return combineContributions(origin, key, this.session.known(origin, portInfo.neutralId, portInfo.port.neutral), contributions, portInfo.port.combine, spec.type, this);
        }
        const binding = own(bindings, key);
        return binding ? this.binding(binding, frame, origin, inputDepth + 1, spec) : undefined;
      },
    });
  }

  attribute(reference: DefinitionRef, actorId: string, frame: RuntimeReadFrame, depth: number, excludeNonConvertible = false): EvaluatedValue {
    const refKey = fastDefinitionKey(reference);
    const definition = this.data.attributes.get(refKey)!;
    const origin = originOf(definition);
    const excludedKey = frame.excluded.size === 0 ? ''
      : frame.excluded.size === 1 ? part(frame.excluded.values().next().value)
        : [...frame.excluded].sort().map(part).join(',');
    const key = `${fastDefinitionPartKey(reference)}|${part(actorId)}|${part(frame.ownerId)}|${part(frame.recipientId)}|${part(frame.contributorId)}|${part(frame.targetId)}|${part(frame.eventId)}|${frame.phase}|${part(frame.sourceEventId)}|${part(frame.instance?.id)}|${excludeNonConvertible ? 1 : 0}|${frame.ignorePresets ? 1 : 0}|${frame.excludeOffPanel ? 1 : 0}|${excludedKey}`;
    const memoized = this.memo.get(key);
    if (memoized !== undefined) return memoized;
    const exhausted = this.session.enter(origin, definition.identity.id, depth);
    if (exhausted) return exhausted;
    const silentMissing = this.silent(frame);
    const external = frame.excluded.size || excludeNonConvertible ? undefined : this.attributeReader?.(actorId, reference, frame.eventId, frame.phase);
    if (external !== undefined) {
      const read = external === null
        ? this.missing(origin, reference.id, definition.type, 'project-attribute', silentMissing)
        : this.session.known(origin, reference.id, external, emptyDeps, definition.type);
      const value = this.session.fast && read.state === 'known' && !this.session.budgetValue
        ? read
        : this.session.emit(
          origin, reference.id, this.session.fast ? emptyDeps : [read.traceId],
          read.state === 'known' ? read.value : null, read.state,
          read.state === 'known' ? emptyReasons : read.reasons, 'attribute',
          { eventId: frame.eventId, phase: frame.phase, actorId },
        );
      this.memo.set(key, value);
      return value;
    }
    if (this.active.has(key)) {
      return this.session.invalid(origin, definition.identity.id, '/attributes', '属性与效果存在依赖循环；需要显式排除当前效果或修正规则。', 'cycle');
    }
    this.active.add(key);
    const contribFrame = definition.scope === 'target' || frame.recipientId === actorId ? frame : { ...frame, recipientId: actorId };
    const contributions = collectEffectContributions(this, contribFrame, origin, depth + 1, this.instancesByAttr.get(refKey) ?? emptyInstances, excludeNonConvertible);
    let value: EvaluatedValue;
    if (definition.combine === 'replace' && contributions.length) {
      value = combineReplaceContributions(origin, definition.identity.id, contributions, definition.type, this);
    } else {
      let base: EvaluatedValue;
      if (definition.base.kind === 'input') {
        const subject = definition.scope === 'target' ? this.targets.get(frame.targetId)! : definition.scope === 'team' ? this.context.team : this.actors.get(actorId)!;
        const inputFact = definition.scope === 'hit'
          ? own(frame.facts, definition.base.key)
          : (definition.scope === 'target' ? this.targetInputAt(subject as CombatContext['targets'][number], definition.base.key, frame) : undefined)
            ?? own(subject.inputs, definition.base.key);
        base = this.readFact(origin, definition.base.key, definition.type, definition.scope === 'team' ? 'team' : actorId, inputFact, silentMissing);
      } else {
        const baseFrame: RuntimeReadFrame = definition.scope === 'target' || definition.scope === 'team' || (frame.ownerId === actorId && frame.recipientId === actorId)
          ? frame.evaluatingStage || frame.optionalActivation ? { ...frame, evaluatingStage: undefined, optionalActivation: undefined } : frame
          : { ...frame, ownerId: actorId, recipientId: actorId, evaluatingStage: undefined, optionalActivation: undefined };
        base = this.binding(definition.base, baseFrame, origin, depth + 1);
      }
      value = combineContributions(origin, definition.identity.id, base, contributions, definition.combine, definition.type, this);
    }
    if (value.state === 'known' && value.value.kind === 'quantity' && definition.bounds) {
      value = this.session.known(
        origin, this.session.fast ? 'bounds' : definition.identity.id + '.bounds',
        { kind: 'quantity', unit: value.value.unit, value: Math.min(definition.bounds.max ?? Infinity, Math.max(definition.bounds.min ?? -Infinity, value.value.value)) },
        this.session.fast ? emptyDeps : [value.traceId], definition.type,
      );
    }
    const result = this.session.fast && value.state === 'known' && !this.session.budgetValue
      ? value
      : this.session.emit(
        origin, definition.identity.id, this.session.fast ? emptyDeps : [value.traceId],
        value.state === 'known' ? value.value : null, value.state,
        value.state === 'known' ? emptyReasons : value.reasons, 'attribute',
        { eventId: frame.eventId, phase: frame.phase, actorId },
      );
    this.active.delete(key);
    this.memo.set(key, result);
    return result;
  }
}
