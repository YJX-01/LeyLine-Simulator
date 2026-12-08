import {
  buildRecipientIdentity,
  calculationEffectInstanceId,
  calculatorFactPreset,
  derivedTeamFactKeys,
  effectRecipientMatches,
  grantedBuildEffects,
  hitMatches,
  type CalculatorFactSetting,
} from '@leyline/engine';
import {
  combatObservationUnits,
  definitionKey,
  findBuildHit,
  isTransformative,
  projectSchema,
  putHitFact,
  subjectFacts,
  type CombatFrame,
  type DefinitionRef,
  type EffectDefinition,
  type FactSubject,
  type Project,
  type QuantityUnit,
  type Value,
} from '@leyline/schema';
import { authoredHit } from '@leyline/schema/hit-bindings';
import { calculatorEffectControls } from '../calculator/buffs/controls';
import { clampTimeMs, TIMELINE_MAX_MS } from './timeline-scale';
import { nextRecordId } from './workbench-project';

export const BUFF_DISABLED_FACT_KEY = 'leyline.buffDisabled';
export const BUFF_RECIPIENT_FACT_KEY = 'leyline.buffRecipient';
export const BUFF_FACT_MARKER_PREFIX = 'leyline.bf.';
export const BUFF_APP_MARKER_PREFIX = 'leyline.ba.';
export const DEFAULT_CONDITIONAL_BUFF_DURATION_MS = 10000;

type TimelineRecord = Project['timeline'][number];
type BuildGrant = ReturnType<typeof grantedBuildEffects>[number];
export type SyncableHitTarget = NonNullable<TimelineRecord['damage']> | NonNullable<TimelineRecord['reactionEvent']>;

const MAX_FACT_ID_LENGTH = 160;

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function boundedMarkerKey(prefix: string, body: string): string {
  const full = `${prefix}${body}`;
  if (full.length <= MAX_FACT_ID_LENGTH) return full;
  return `${prefix}h:${fnv1aHex(body)}:${body.slice(-Math.max(1, MAX_FACT_ID_LENGTH - prefix.length - 11))}`;
}

function subjectTag(subject: FactSubject): string {
  if (subject.kind === 'event') return 'e';
  if (subject.kind === 'team') return 'm';
  if (subject.kind === 'target') return `t:${subject.id}`;
  return `a:${subject.id}`;
}

export function buffFactMarkerKey(subject: FactSubject, key: string): string {
  return boundedMarkerKey(BUFF_FACT_MARKER_PREFIX, `${subjectTag(subject)}:${key}`);
}

export function buffAppMarkerKey(instanceId: string): string {
  return boundedMarkerKey(BUFF_APP_MARKER_PREFIX, instanceId);
}

export function isBuffSyncMarkerKey(key: string): boolean {
  return key.startsWith(BUFF_FACT_MARKER_PREFIX) || key.startsWith(BUFF_APP_MARKER_PREFIX);
}

export function clearHitFactSyncMarker(record: TimelineRecord, subject: FactSubject, key: string): void {
  if (!record.facts) return;
  const marker = buffFactMarkerKey(subject, key);
  if (Object.hasOwn(record.facts, marker)) {
    delete record.facts[marker];
    if (!Object.keys(record.facts).length) delete record.facts;
  }
}

export function clearHitAppSyncMarker(record: TimelineRecord, instanceId: string): void {
  if (!record.facts) return;
  const marker = buffAppMarkerKey(instanceId);
  if (Object.hasOwn(record.facts, marker)) {
    delete record.facts[marker];
    if (!Object.keys(record.facts).length) delete record.facts;
  }
}

function encodeSourceIds(sourceIds: readonly string[]): string {
  const unique = [...new Set(sourceIds)];
  const joined = unique.join(',');
  if (joined.length <= MAX_FACT_ID_LENGTH) return joined;
  let result = '';
  for (const id of unique) {
    const candidate = result ? `${result},${id}` : id;
    if (candidate.length > MAX_FACT_ID_LENGTH) break;
    result = candidate;
  }
  return result || unique[0].slice(0, MAX_FACT_ID_LENGTH);
}

export function getSyncableHitTarget(record: TimelineRecord): SyncableHitTarget | undefined {
  if (record.kind !== 'damage') return undefined;
  return record.damage ?? record.reactionEvent;
}

export function getHitRecipientActorIds(record: TimelineRecord): string[] {
  if (record.damage) return [record.actor];
  if (record.reactionEvent) {
    if (record.reactionEvent.triggerActorId) return [record.reactionEvent.triggerActorId];
    const contributors = record.reactionEvent.contributors.map(entry => entry.actorId);
    return contributors.length ? contributors : [record.actor];
  }
  return [record.actor];
}

const reservedRecordFactKeys = new Set<string>([
  ...Object.keys(combatObservationUnits),
  'currentEnergy',
  'energySpent',
  'skillCooldownMs',
  'skillCooldownRemaining',
]);

export function isFieldHandoffEffect(effect: EffectDefinition): boolean {
  return effect.trigger.kind === 'event'
    && !Array.isArray(effect.trigger.selector)
    && effect.trigger.selector.observation?.key === 'handoffFromOwner';
}

export function isStorableBuffRecordFactKey(key: string): boolean {
  return !reservedRecordFactKeys.has(key) && !isBuffSyncMarkerKey(key);
}

export interface ConfirmedBuffResolution {
  record: TimelineRecord;
  ownerId: string;
  ref: DefinitionRef;
  grants: BuildGrant[];
  isEvent: boolean;
  isPermanent: boolean;
  isHandoff: boolean;
  explicit: boolean;
  startMs: number;
  endMs: number;
  maxDurationMs?: number;
  disabled: boolean;
  instanceIds: string[];
  revisionInstanceIds: string[];
  stackControl?: { key: string; max: number; subject?: FactSubject };
  counterSpec?: { fact: string; cap: number; overflowFact?: string };
  manualRecipientId?: string;
}

export function resolveConfirmedBuffGrants(
  project: Project,
  record: TimelineRecord,
): ConfirmedBuffResolution | null {
  const confirmed = record.confirmedBuff;
  if (!confirmed) return null;
  const owner = project.candidate.actors.find(actor => actor.id === record.actor);
  if (!owner?.build) return null;
  const targetKey = definitionKey(confirmed);
  const grants = grantedBuildEffects(owner.build).filter(grant =>
    definitionKey(grant.effect.buff ?? grant.effect.identity) === targetKey,
  );
  if (!grants.length) return null;

  const isEvent = grants.some(grant => grant.effect.trigger.kind === 'event');
  const isPermanent = !isEvent;
  const isHandoff = grants.some(grant => isFieldHandoffEffect(grant.effect));
  const explicit = grants.some(grant => grant.effect.application === 'explicit');
  const intervalDurations = grants.flatMap(grant =>
    grant.effect.lifetime.kind === 'interval' ? [grant.effect.lifetime.durationMs] : [],
  );
  const maxDurationMs = intervalDurations.length ? Math.max(...intervalDurations) : undefined;
  const startMs = clampTimeMs(record.timeMs);
  const durationMs = isEvent && maxDurationMs !== undefined
    ? Math.min(maxDurationMs, confirmed.remainingMs ?? maxDurationMs)
    : Math.max(100, record.durationOverrideMs ?? DEFAULT_CONDITIONAL_BUFF_DURATION_MS);
  const endMs = clampTimeMs(startMs + durationMs);

  const instanceIds: string[] = [];
  const revisionInstanceIds: string[] = [];
  for (const grant of grants) {
    const buffRef = grant.effect.buff ?? grant.effect.identity;
    const id = calculationEffectInstanceId(record.actor, buffRef, isEvent ? record.id : null);
    if (!instanceIds.includes(id)) instanceIds.push(id);
    if (isEvent) {
      if (!revisionInstanceIds.includes(id)) revisionInstanceIds.push(id);
    }
    if (isHandoff && grant.effect.windowFact) {
      const nullId = calculationEffectInstanceId(record.actor, buffRef, null);
      if (!instanceIds.includes(nullId)) instanceIds.push(nullId);
    }
  }

  const factDisabled = record.facts?.[BUFF_DISABLED_FACT_KEY]?.value?.kind === 'boolean'
    && record.facts[BUFF_DISABLED_FACT_KEY].value.value === true;
  const revisionsById = new Map((project.effectRevisions ?? []).map(rev => [rev.instanceId, rev]));
  const revisionDisabled = revisionInstanceIds.length > 0
    && revisionInstanceIds.every(id => revisionsById.get(id)?.disabled === true);
  const permanentRevisionDisabled = isPermanent && instanceIds.length > 0
    && instanceIds.every(id => revisionsById.get(id)?.disabled === true);
  const disabled = factDisabled || revisionDisabled || permanentRevisionDisabled;

  let stackControl: { key: string; max: number; subject?: FactSubject } | undefined;
  let counterSpec: { fact: string; cap: number; overflowFact?: string } | undefined;
  for (const grant of grants) {
    const controls = calculatorEffectControls(
      grant.effect,
      grant.entity.calculation.bundle,
      record.actor,
      record.actor,
      record.actor,
    );
    if (!stackControl && controls.stacks) stackControl = controls.stacks;
    if (!counterSpec && grant.effect.counter) {
      let cap = grant.effect.counter.cap;
      for (const bonus of grant.effect.counter.bonuses) {
        if (owner.build.constellation >= bonus.constellation) cap += bonus.extraCap ?? 0;
      }
      counterSpec = {
        fact: grant.effect.counter.fact,
        cap,
        ...(grant.effect.counter.overflowFact ? { overflowFact: grant.effect.counter.overflowFact } : {}),
      };
    }
  }

  const rawRecipient = record.facts?.[BUFF_RECIPIENT_FACT_KEY]?.value;
  const manualRecipientId = rawRecipient?.kind === 'enum' && project.candidate.actors.some(a => a.id === rawRecipient.value)
    ? rawRecipient.value
    : undefined;

  return {
    record,
    ownerId: record.actor,
    ref: confirmed,
    grants,
    isEvent,
    isPermanent,
    isHandoff,
    explicit,
    startMs,
    endMs,
    maxDurationMs,
    disabled,
    instanceIds,
    revisionInstanceIds,
    stackControl,
    counterSpec,
    manualRecipientId,
  };
}

export function buildHitFrameForRecord(project: Project, record: TimelineRecord): CombatFrame['hit'] {
  if (record.damage) {
    const actor = project.candidate.actors.find(entry => entry.id === record.actor);
    const build = actor?.build;
    const selected = findBuildHit(build, record.damage.hit);
    if (!selected) return null;
    const { talent, hit } = selected;
    const owner = build?.character;
    const selector = authoredHit(owner?.metadata, talent?.id, hit.id)?.family;
    const family = typeof selector === 'string' ? selector : Object.keys(hit.damage)[0] ?? 'ordinary';
    const reaction = record.damage.reaction;
    return {
      skillId: talent?.id ?? null,
      hitId: hit.id,
      category: hit.category,
      element: hit.element,
      family,
      origin: hit.origin,
      reactionId: reaction && reaction !== 'none' && reaction.trigger ? reaction.type : null,
    };
  }
  if (record.reactionEvent) {
    const family = record.reactionEvent.family;
    return {
      skillId: null,
      hitId: null,
      category: null,
      element: record.reactionEvent.element,
      family: isTransformative(family) ? 'transformative' : family,
      origin: 'reaction',
      reactionId: family,
    };
  }
  return null;
}

export function isRecordEligibleForBuffGrant(
  project: Project,
  ownerId: string,
  grant: BuildGrant,
  hitRecord: TimelineRecord,
  manualRecipientId?: string,
): boolean {
  if (!getSyncableHitTarget(hitRecord)) return false;
  const recipientIds = getHitRecipientActorIds(hitRecord);
  if (manualRecipientId && !recipientIds.includes(manualRecipientId)) return false;
  const recipientOk = recipientIds.some(actorId => {
    const recipientActor = project.candidate.actors.find(actor => actor.id === actorId);
    return effectRecipientMatches(
      grant.effect.recipient,
      ownerId,
      actorId,
      buildRecipientIdentity(recipientActor?.build),
    ) !== false;
  });
  if (!recipientOk) return false;
  const frame = buildHitFrameForRecord(project, hitRecord);
  if (hitMatches(grant.effect.appliesTo, frame) === false) return false;
  return true;
}

function parseEffectInstanceId(instanceId: string): [string, string, string, string | null] | null {
  try {
    const parsed: unknown = JSON.parse(instanceId);
    if (!Array.isArray(parsed) || parsed.length !== 4) return null;
    if (typeof parsed[0] !== 'string' || typeof parsed[1] !== 'string' || typeof parsed[2] !== 'string') return null;
    if (parsed[3] !== null && typeof parsed[3] !== 'string') return null;
    return [parsed[0], parsed[1], parsed[2], parsed[3]];
  } catch {
    return null;
  }
}

export function isPermanentConditionalGrant(grant: BuildGrant, ownerId: string): boolean {
  if (grant.effect.trigger.kind !== 'permanent') return false;
  if (grant.effect.application === 'explicit') return true;
  const controls = calculatorEffectControls(grant.effect, grant.entity.calculation.bundle, ownerId, ownerId, ownerId);
  const nonDerivedFields = controls.fields.filter(field =>
    !field.fromTrigger && !(field.subject?.kind === 'team' && derivedTeamFactKeys.has(field.key)),
  );
  return nonDerivedFields.length > 0 || Boolean(controls.stacks) || Boolean(controls.hp) || Boolean(controls.toggleFact);
}

/**
 * Reconciles explicit `effectApplications` and interval-driven condition/stack facts on all damage
 * and standalone reaction hits against the project's `confirmedBuff` records.
 *
 * Every fact or application injected by a buff interval is recorded with source-traceable sync markers
 * on the hit record (`leyline.bf.*` / `leyline.ba.*`). Independent per-hit `recorded` observations
 * and manual `explicit` overrides are never overwritten or stripped, while interval contributions
 * cleanly revert on delete, move, shorten, disable, and re-expand — and overlapping intervals writing
 * the same fact remain effective until all contributing intervals are removed.
 */
export function syncTimelineBuffEffects(
  project: Project,
  options: { skipLockedDamage?: boolean } = {},
): void {
  if (options.skipLockedDamage) return;

  const timelineIds = new Set(project.timeline.map(record => record.id));
  const confirmedById = new Map<string, ConfirmedBuffResolution>();

  for (const record of project.timeline) {
    if (!record.confirmedBuff) continue;
    const resolved = resolveConfirmedBuffGrants(project, record);
    if (!resolved) continue;
    confirmedById.set(record.id, resolved);
  }

  // Step 1: Strip ONLY buff-sync-owned facts and applications (traced by sync markers on `rec.facts`),
  // leaving independent `recorded` observations and `explicit` overrides completely untouched.
  for (const rec of project.timeline) {
    const hitTarget = getSyncableHitTarget(rec);
    if (!hitTarget) continue;

    if (hitTarget.facts?.length && rec.facts) {
      for (const row of hitTarget.facts) {
        for (const [key, fact] of Object.entries(row.values)) {
          const markerKey = buffFactMarkerKey(row.subject, key);
          if (Object.hasOwn(rec.facts, markerKey)) {
            if (fact.provenance === 'recorded') {
              delete row.values[key];
            }
            delete rec.facts[markerKey];
          }
        }
      }
      const remaining = hitTarget.facts.filter(row => Object.keys(row.values).length > 0);
      if (remaining.length) hitTarget.facts = remaining;
      else delete hitTarget.facts;
    }

    if (hitTarget.effectApplications?.length) {
      const filtered = hitTarget.effectApplications.filter(entry => {
        const markerKey = buffAppMarkerKey(entry.instanceId);
        if (rec.facts && Object.hasOwn(rec.facts, markerKey)) {
          delete rec.facts[markerKey];
          return false;
        }
        const parsed = parseEffectInstanceId(entry.instanceId);
        if (!parsed) return true;
        const [, , , sourceId] = parsed;
        if (sourceId !== null) {
          if (!timelineIds.has(sourceId)) return false;
          const confirmed = confirmedById.get(sourceId);
          if (!confirmed) return true;
          if (confirmed.disabled) return false;
          const inWindow = rec.timeMs >= confirmed.startMs && rec.timeMs < confirmed.endMs
            && (rec.timeMs > confirmed.startMs || rec.order > confirmed.record.order);
          if (!inWindow) return false;
          return confirmed.grants.some(grant =>
            grant.effect.application === 'explicit'
            && calculationEffectInstanceId(confirmed.ownerId, grant.effect.buff ?? grant.effect.identity, sourceId) === entry.instanceId
            && isRecordEligibleForBuffGrant(project, confirmed.ownerId, grant, rec, confirmed.manualRecipientId),
          );
        }
        return true;
      });
      if (filtered.length) hitTarget.effectApplications = filtered;
      else delete hitTarget.effectApplications;
    }

    if (rec.facts) {
      for (const key of Object.keys(rec.facts)) {
        if (isBuffSyncMarkerKey(key)) delete rec.facts[key];
      }
      if (!Object.keys(rec.facts).length) delete rec.facts;
    }
  }

  // Step 2: Project active confirmedBuff records onto all eligible hits inside their interval,
  // recording source-traceable sync markers so each contribution can be cleanly revoked later.
  const orderedConfirmed = [...confirmedById.values()].sort(
    (a, b) => a.startMs - b.startMs || a.record.order - b.record.order,
  );
  const factSourcesByRec = new Map<string, Map<string, string[]>>();
  const appSourcesByRec = new Map<string, Map<string, string[]>>();

  const setBuffSyncedFact = (
    rec: TimelineRecord,
    hitTarget: SyncableHitTarget,
    sourceRecordId: string,
    subject: FactSubject,
    key: string,
    value: Value,
  ): void => {
    const markerKey = buffFactMarkerKey(subject, key);
    let written = factSourcesByRec.get(rec.id);
    const alreadyOwned = Boolean(written?.has(markerKey));
    const existing = subjectFacts(hitTarget.facts, subject)?.[key];
    // Preserve independent per-hit observations (`recorded`) and manual overrides (`explicit`).
    if (existing && !alreadyOwned && existing.value !== null && (existing.provenance === 'explicit' || existing.provenance === 'recorded')) {
      return;
    }
    putHitFact(hitTarget.facts ??= [], subject, key, value, 'recorded');
    if (!written) {
      written = new Map<string, string[]>();
      factSourcesByRec.set(rec.id, written);
    }
    const sources = written.get(markerKey) ?? [];
    if (!sources.includes(sourceRecordId)) sources.push(sourceRecordId);
    written.set(markerKey, sources);
    (rec.facts ??= {})[markerKey] = {
      value: { kind: 'enum', value: encodeSourceIds(sources) },
      provenance: 'derived',
      sourceRefs: [],
    };
  };

  const applyBuffFactSetting = (
    rec: TimelineRecord,
    hitTarget: SyncableHitTarget,
    sourceRecordId: string,
    setting: CalculatorFactSetting,
    ownerId: string,
    recordFacts?: TimelineRecord['facts'],
  ): void => {
    const subject = setting.subject ?? { kind: 'actor' as const, id: ownerId };
    if (subject.kind === 'team' && derivedTeamFactKeys.has(setting.key)) return;
    if (setting.key === 'onField') return;
    const overridden = recordFacts?.[setting.key]?.value;
    setBuffSyncedFact(rec, hitTarget, sourceRecordId, subject, setting.key, overridden ?? setting.value);
  };

  const setBuffSyncedApplication = (
    rec: TimelineRecord,
    hitTarget: SyncableHitTarget,
    sourceRecordId: string,
    instanceId: string,
  ): void => {
    const markerKey = buffAppMarkerKey(instanceId);
    let written = appSourcesByRec.get(rec.id);
    const alreadyOwned = Boolean(written?.has(markerKey));
    const existing = hitTarget.effectApplications?.find(entry => entry.instanceId === instanceId);
    // Preserve manual explicit applicability entries.
    if (existing && !alreadyOwned) return;
    if (!existing) {
      hitTarget.effectApplications = [...(hitTarget.effectApplications ?? []), { instanceId, active: true }];
    }
    if (!written) {
      written = new Map<string, string[]>();
      appSourcesByRec.set(rec.id, written);
    }
    const sources = written.get(markerKey) ?? [];
    if (!sources.includes(sourceRecordId)) sources.push(sourceRecordId);
    written.set(markerKey, sources);
    (rec.facts ??= {})[markerKey] = {
      value: { kind: 'enum', value: encodeSourceIds(sources) },
      provenance: 'derived',
      sourceRefs: [],
    };
  };

  for (const confirmed of orderedConfirmed) {
    if (confirmed.disabled) continue;

    for (const rec of project.timeline) {
      const hitTarget = getSyncableHitTarget(rec);
      if (!hitTarget) continue;
      if (rec.timeMs < confirmed.startMs || rec.timeMs >= confirmed.endMs) continue;
      if (confirmed.isEvent && rec.timeMs === confirmed.startMs && rec.order <= confirmed.record.order) continue;

      const recipientIds = getHitRecipientActorIds(rec);
      const primaryRecipientId = recipientIds[0] ?? rec.actor;

      for (const grant of confirmed.grants) {
        // For handoff buffs with a chosen recipient (e.g. TTDS), explicitly mark non-recipient teammates false
        // inside the confirmedBuff window so the engine never falls into missing-fact on unchosen teammates.
        if (
          confirmed.isHandoff
          && confirmed.manualRecipientId
          && grant.effect.windowFact
          && !recipientIds.includes(confirmed.manualRecipientId)
          && !recipientIds.includes(confirmed.ownerId)
        ) {
          for (const actorId of recipientIds) {
            setBuffSyncedFact(
              rec,
              hitTarget,
              confirmed.record.id,
              { kind: 'actor', id: actorId },
              grant.effect.windowFact,
              { kind: 'boolean', value: false },
            );
          }
          continue;
        }
        if (!isRecordEligibleForBuffGrant(project, confirmed.ownerId, grant, rec, confirmed.manualRecipientId)) continue;

        const buffRef = grant.effect.buff ?? grant.effect.identity;
        if (grant.effect.application === 'explicit') {
          const instanceId = calculationEffectInstanceId(
            confirmed.ownerId,
            buffRef,
            confirmed.isEvent ? confirmed.record.id : null,
          );
          setBuffSyncedApplication(rec, hitTarget, confirmed.record.id, instanceId);
        }

        const controls = calculatorEffectControls(
          grant.effect,
          grant.entity.calculation.bundle,
          confirmed.ownerId,
          primaryRecipientId,
          primaryRecipientId,
        );

        // Handoff buffs (e.g. TTDS) manually added via confirmedBuff require recipient windowFact.
        if (confirmed.isHandoff && grant.effect.windowFact) {
          const targetRecipient = confirmed.manualRecipientId ?? primaryRecipientId;
          setBuffSyncedFact(
            rec,
            hitTarget,
            confirmed.record.id,
            { kind: 'actor', id: targetRecipient },
            grant.effect.windowFact,
            { kind: 'boolean', value: true },
          );
        }

        const shouldProjectFacts = confirmed.isPermanent
          || confirmed.isHandoff
          || isPermanentConditionalGrant(grant, confirmed.ownerId)
          || Boolean(controls.stacks)
          || controls.requirements.some(req => req.key !== 'onField');

        if (!shouldProjectFacts) continue;

        // Skip source-event predicates that engine already treats as confirmed on confirmedBuff records.
        const isConfirmedSourceEventPred = confirmed.isEvent
          && grant.effect.predicate?.kind === 'fact'
          && grant.effect.predicate.at === 'source-event'
          && grant.effect.predicate.type.kind === 'boolean';

        if (!isConfirmedSourceEventPred) {
          for (const req of controls.requirements) {
            applyBuffFactSetting(rec, hitTarget, confirmed.record.id, req, confirmed.ownerId, confirmed.record.facts);
          }
          for (const group of controls.anyRequirements ?? []) {
            const branch = group.find(candidate => candidate.every(req => req.key !== 'onField')) ?? group[0];
            for (const req of branch ?? []) {
              applyBuffFactSetting(rec, hitTarget, confirmed.record.id, req, confirmed.ownerId, confirmed.record.facts);
            }
          }
        }

        if (controls.hp) {
          const hpSubject = controls.hp.subject ?? { kind: 'actor' as const, id: confirmed.ownerId };
          const storedHp = confirmed.record.facts?.hpRatio?.value;
          setBuffSyncedFact(
            rec,
            hitTarget,
            confirmed.record.id,
            hpSubject,
            'hpRatio',
            storedHp ?? { kind: 'quantity', unit: 'scalar', value: controls.hp.preset },
          );
        }

        if (controls.stacks) {
          const stackSubject = controls.stacks.subject ?? { kind: 'actor' as const, id: confirmed.ownerId };
          const stored = confirmed.record.facts?.[controls.stacks.key]?.value;
          const count = stored?.kind === 'quantity' ? stored.value : controls.stacks.max;
          setBuffSyncedFact(
            rec,
            hitTarget,
            confirmed.record.id,
            stackSubject,
            controls.stacks.key,
            { kind: 'quantity', unit: 'count', value: Math.max(0, Math.min(controls.stacks.max, Math.round(count))) },
          );
        }

        for (const field of controls.fields) {
          if (field.fromTrigger || !field.subject || field.key === 'onField' || field.key === 'hpRatio') continue;
          if (field.subject.kind === 'team' && derivedTeamFactKeys.has(field.key)) continue;
          if (field.subject.kind === 'event') continue;
          const stored = confirmed.record.facts?.[field.key]?.value;
          if (stored !== undefined && stored !== null) {
            setBuffSyncedFact(rec, hitTarget, confirmed.record.id, field.subject, field.key, stored);
          } else if (confirmed.isPermanent) {
            const existing = subjectFacts(hitTarget.facts, field.subject)?.[field.key];
            if (!existing || existing.value === null) {
              setBuffSyncedFact(
                rec,
                hitTarget,
                confirmed.record.id,
                field.subject,
                field.key,
                calculatorFactPreset(field, primaryRecipientId),
              );
            }
          }
        }
      }
    }
  }
}

export interface AddTimelineBuffParams {
  actorId: string;
  ref: DefinitionRef;
  startMs: number;
  durationMs?: number;
  stacks?: number;
  counterValue?: number;
  recipientId?: string;
}

/**
 * Adds a timed event buff or permanent conditional buff interval record on the timeline,
 * positions its order cleanly before same-millisecond damage hits, and syncs all eligible hits.
 */
export function addTimelineBuffRecord(project: Project, params: AddTimelineBuffParams): string {
  const actor = project.candidate.actors.find(entry => entry.id === params.actorId);
  if (!actor?.build) throw new Error('请选择持有增益的队员。');

  const startMs = clampTimeMs(Math.round(params.startMs));
  const targetKey = definitionKey(params.ref);
  const grants = grantedBuildEffects(actor.build).filter(grant =>
    definitionKey(grant.effect.buff ?? grant.effect.identity) === targetKey,
  );
  const isEvent = grants.some(grant => grant.effect.trigger.kind === 'event');
  const isHandoff = grants.some(grant => isFieldHandoffEffect(grant.effect));
  const intervalDurations = grants.flatMap(grant =>
    grant.effect.lifetime.kind === 'interval' ? [grant.effect.lifetime.durationMs] : [],
  );
  const maxDurationMs = intervalDurations.length ? Math.max(...intervalDurations) : undefined;

  // Insert before any damage record at the exact same timestamp so event-order checks succeed.
  const sameMsDamages = project.timeline.filter(entry => entry.timeMs === startMs && entry.kind === 'damage');
  let order: number;
  if (sameMsDamages.length > 0) {
    order = Math.min(...sameMsDamages.map(entry => entry.order));
    for (const entry of project.timeline) {
      if (entry.timeMs === startMs && entry.order >= order) entry.order++;
    }
  } else {
    order = Math.max(-1, ...project.timeline.map(entry => entry.order)) + 1;
  }

  const confirmedBuff: NonNullable<TimelineRecord['confirmedBuff']> = { ...params.ref };
  if (isEvent && maxDurationMs !== undefined && params.durationMs !== undefined) {
    const clamped = Math.max(1, Math.min(maxDurationMs, Math.round(params.durationMs)));
    if (clamped < maxDurationMs) confirmedBuff.remainingMs = clamped;
  }

  const facts: NonNullable<TimelineRecord['facts']> = {};
  for (const grant of grants) {
    const controls = calculatorEffectControls(
      grant.effect,
      grant.entity.calculation.bundle,
      actor.id,
      actor.id,
      actor.id,
    );
    if (controls.stacks && isStorableBuffRecordFactKey(controls.stacks.key)) {
      const value = params.stacks !== undefined
        ? Math.max(0, Math.min(controls.stacks.max, Math.round(params.stacks)))
        : controls.stacks.max;
      facts[controls.stacks.key] = {
        value: { kind: 'quantity', unit: 'count', value },
        provenance: 'explicit',
        sourceRefs: [],
      };
    }
    if (grant.effect.counter && isStorableBuffRecordFactKey(grant.effect.counter.fact)) {
      let cap = grant.effect.counter.cap;
      for (const bonus of grant.effect.counter.bonuses) {
        if (actor.build.constellation >= bonus.constellation) cap += bonus.extraCap ?? 0;
      }
      if (params.counterValue !== undefined) {
        const value = Math.max(0, Math.min(cap, params.counterValue));
        facts[grant.effect.counter.fact] = {
          value: { kind: 'quantity', unit: 'scalar', value },
          provenance: 'explicit',
          sourceRefs: [],
        };
      }
    }
  }

  if (isHandoff) {
    const recipientId = params.recipientId
      ?? project.candidate.actors.find(member => member.id !== actor.id)?.id;
    if (recipientId) {
      facts[BUFF_RECIPIENT_FACT_KEY] = {
        value: { kind: 'enum', value: recipientId },
        provenance: 'explicit',
        sourceRefs: [],
      };
    }
  }

  const id = nextRecordId(project);
  const record: TimelineRecord = {
    id,
    actor: actor.id,
    timeMs: startMs,
    order,
    kind: 'state-change',
    definition: actor.character,
    confirmedBuff,
    ...(!isEvent
      ? { durationOverrideMs: Math.max(100, Math.min(TIMELINE_MAX_MS, Math.round(params.durationMs ?? DEFAULT_CONDITIONAL_BUFF_DURATION_MS))) }
      : {}),
    ...(Object.keys(facts).length ? { facts } : {}),
  };

  project.timeline.push(record);
  syncTimelineBuffEffects(project);
  projectSchema.parse(project);
  return id;
}

/**
 * Updates `project.effectRevisions` for one or more engine effect instance IDs.
 * Removes redundant revisions when an instance is enabled with no numeric override.
 */
export function applyEffectRevision(
  project: Project,
  instanceIds: readonly string[],
  patch: { disabled?: boolean; value?: { value: number; unit: QuantityUnit } | null },
): void {
  if (!instanceIds.length) return;
  const revisions = [...(project.effectRevisions ?? [])];
  for (const instanceId of instanceIds) {
    const idx = revisions.findIndex(entry => entry.instanceId === instanceId);
    const existing = idx >= 0 ? revisions[idx] : undefined;
    const nextDisabled = patch.disabled !== undefined ? patch.disabled : (existing?.disabled ?? false);
    const nextValue = patch.value === undefined ? existing?.value : patch.value === null ? undefined : patch.value;
    if (!nextDisabled && !nextValue) {
      if (idx >= 0) revisions.splice(idx, 1);
    } else {
      const nextEntry = { instanceId, disabled: nextDisabled, ...(nextValue ? { value: nextValue } : {}) };
      if (idx >= 0) revisions[idx] = nextEntry;
      else revisions.push(nextEntry);
    }
  }
  if (revisions.length) project.effectRevisions = revisions;
  else delete project.effectRevisions;
}
