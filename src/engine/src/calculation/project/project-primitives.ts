import { combatFactDeclaration } from '@leyline/schema/buffs';
import {
  DEFAULT_COMBAT_BASELINE,
  actorConditions,
  calculationBundleSchema,
  combatStateFields,
  createFieldPresenceReader,
  definitionKey,
  elements,
  findBuildHit,
  millisecondsSchema,
  projectReactionSchema,
  subjectFacts,
  type Build,
  type CalculationBundle,
  type CalculationFact,
  type CalculationTraceNode,
  type CombatConditions,
  type CombatStateField,
  type CombatStateRead,
  type Enemy,
  type HitFacts,
  type Project,
  type ProjectReaction,
} from '@leyline/schema';

const EVENT_FACT_WHITELIST = new Set([
  'targetsDamaged', 'criticalTargets', 'triggerRoll', 'stellarAttachments',
  'chrysosShieldDamage', 'recoveryOrbBaseHealing', 'recoveryOrbBaseStamina', 'frostglow',
]);

export const SINGLE_CONTRIBUTOR_LUNAR_ELEMENTS = { 'lunar-charged': 'electro', 'lunar-crystallize': 'geo' } as const;
export type SingleContributorReaction = ProjectReaction['family'];
export type AnalysisCritMode = 'expected' | 'critical' | 'noncritical';

export function applyForcedCritMode(
  record: Project['timeline'][number],
  mode: AnalysisCritMode | undefined,
  build?: Build,
): Project['timeline'][number] {
  if (!mode) return record;
  if (record.damage) {
    if (record.damage.crit === mode) return record;
    if (build && findBuildHit(build, record.damage.hit)?.hit.critical === 'always') return record;
    return {
      ...record,
      damage: {
        ...record.damage,
        crit: mode,
      },
    };
  }
  if (record.reactionEvent) {
    const rx = record.reactionEvent;
    if ((mode === 'expected' && rx.jointCrit) || (!rx.jointCrit && rx.contributors.every(o => o.crit === mode))) {
      return record;
    }
    return {
      ...record,
      reactionEvent: {
        ...rx,
        jointCrit: undefined,
        contributors: rx.contributors.map(o => ({ ...o, crit: mode })),
      },
    };
  }
  return record;
}

/** Return a shallow-cloned project with target records switched to the given crit mode, honoring guaranteed-crit hits. */
export function projectWithCritModes(
  project: Project,
  recordIds: readonly string[],
  mode: AnalysisCritMode,
): Project {
  const idSet = new Set(recordIds);
  let changed = false;
  const timeline = project.timeline.map(hit => {
    if (!idSet.has(hit.id)) return hit;
    const build = hit.damage ? project.candidate.actors.find(actor => actor.id === hit.actor)?.build : undefined;
    const next = applyForcedCritMode(hit, mode, build);
    if (next !== hit) changed = true;
    return next;
  });
  return changed ? { ...project, timeline } : project;
}

/** Fast deep clone for JSON-plain objects (primitives, plain objects, arrays); unwraps proxies without JSON serialization. */
export function clonePlain<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(item => clonePlain(item)) as unknown as T;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    const entry = (value as Record<string, unknown>)[key];
    if (entry !== undefined) out[key] = clonePlain(entry);
  }
  return out as T;
}

export function createDefaultEnemy(level = 90): Enemy {
  return {
    level,
    resistances: Object.fromEntries(elements.map(element => [element, 0.1])) as Enemy['resistances'],
    defenseReduction: 0,
    defenseIgnore: 0,
  };
}

export function nextTimelineRecordId(project: Project): string {
  const used = new Set<string>(project.timeline.map(record => record.id));
  let index = used.size + 1;
  while (used.has(`record-${index}`)) index++;
  return `record-${index}`;
}

/** Collect trace nodes belonging to the same formula definition reachable from `rootId`, indexed by `nodeId`. */
export function collectFormulaNodes(
  rootId: string | undefined,
  traceById: ReadonlyMap<string, CalculationTraceNode>,
): Map<string, CalculationTraceNode> {
  const map = new Map<string, CalculationTraceNode>();
  if (!rootId) return map;
  const root = traceById.get(rootId);
  if (!root) return map;
  const targetKey = definitionKey(root.definition);
  const seen = new Set<string>();
  const pending = [rootId];
  while (pending.length) {
    const id = pending.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const node = traceById.get(id);
    if (!node || definitionKey(node.definition) !== targetKey) continue;
    if (!map.has(node.nodeId)) map.set(node.nodeId, node);
    pending.push(...node.dependencies);
  }
  return map;
}

/** Compare two timeline records by timeMs, order, and code-unit ID ordering. */
export function compareTimelineRecords(
  a: { timeMs: number; order: number; id: string },
  b: { timeMs: number; order: number; id: string },
): number {
  return a.timeMs - b.timeMs || a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** Determine whether a damage record should proceed, evaluate to zero, or stay unknown based on target counts. */
export function checkHitOutcome(record: Project['timeline'][number]): 'proceed' | 'zero' | 'unknown' {
  if (!record.damage) return 'proceed';
  const facts = { ...record.facts, ...subjectFacts(record.damage.facts, { kind: 'event' }) };
  const hit = facts.targetsHit?.value;
  const damaged = facts.targetsDamaged?.value;
  const zero = (hit?.kind === 'quantity' && hit.value === 0)
    || (damaged?.kind === 'quantity' && damaged.value === 0);
  if (zero) return 'zero';
  const unknown = (facts.targetsHit && hit === null && !(damaged?.kind === 'quantity' && damaged.value > 0))
    || (facts.targetsDamaged && damaged === null);
  return unknown ? 'unknown' : 'proceed';
}

function nextTimelineOrder(project: Project): number {
  let max = -1;
  for (const entry of project.timeline) if (entry.order > max) max = entry.order;
  return max + 1;
}

export function collectBuildFactKeys(build: Build): Set<string> {
  const keys = new Set<string>();
  for (const source of [build.character, build.weapon, ...build.sets]) {
    for (const key of Object.keys(source?.metadata.facts ?? {})) keys.add(key);
  }
  return keys;
}

function isDeclaredEventFactKey(
  entity: NonNullable<ReturnType<typeof findBuildHit>>['entity'],
  talent: NonNullable<ReturnType<typeof findBuildHit>>['talent'],
  key: string,
  partyBuilds: readonly Build[],
): boolean {
  if (EVENT_FACT_WHITELIST.has(key) || talent?.inputs?.some(input => input.id === key)) return true;
  if ('talents' in entity.metadata && entity.metadata.talents.some(skill => skill.inputs?.some(c => c.id === key))) return true;
  if (combatFactDeclaration(entity.metadata.facts, key)?.scope === 'query') return true;
  return partyBuilds.some(build =>
    [build.character, build.weapon, ...build.sets].some(source => source?.metadata.facts?.[key]?.scope === 'query'),
  );
}

function pruneObsoleteFactsOnRows(
  rows: HitFacts | undefined,
  removedFactKeys: ReadonlySet<string>,
  pruned: string[],
  eventKeyDeclared?: (key: string) => boolean,
): HitFacts | undefined {
  if (!rows?.length) return rows;
  const nextRows: HitFacts = [];
  for (const row of rows) {
    const keptValues: Record<string, CalculationFact> = {};
    for (const [key, fact] of Object.entries(row.values)) {
      const keep = row.subject.kind === 'event' && eventKeyDeclared ? eventKeyDeclared(key) : !removedFactKeys.has(key);
      if (keep) keptValues[key] = fact;
      else pruned.push(key);
    }
    if (Object.keys(keptValues).length > 0) nextRows.push({ subject: row.subject, values: keptValues });
  }
  return nextRows.length ? nextRows : undefined;
}

/** Remove obsolete fact keys deleted from newer built-in metadata so upgraded projects pass strict schema checks. */
export function pruneObsoleteProjectFacts(
  project: Project,
  removedFactKeys: ReadonlySet<string> = new Set(),
): string[] {
  const pruned: string[] = [];
  const buildsByActorId = new Map<string, Build>();
  const partyBuilds: Build[] = [];
  for (const actor of project.candidate.actors) {
    if (!actor.build) continue;
    buildsByActorId.set(actor.id, actor.build);
    partyBuilds.push(actor.build);
  }
  const activePartyFactKeys = new Set<string>();
  for (const build of partyBuilds) for (const key of collectBuildFactKeys(build)) activePartyFactKeys.add(key);
  const trulyRemoved = new Set([...removedFactKeys].filter(key => !activePartyFactKeys.has(key)));

  for (const record of project.timeline) {
    const build = buildsByActorId.get(record.actor);
    if (record.damage && build) {
      const found = findBuildHit(build, record.damage.hit);
      if (found) {
        const cleaned = pruneObsoleteFactsOnRows(record.damage.facts, trulyRemoved, pruned, k => isDeclaredEventFactKey(found.entity, found.talent, k, partyBuilds));
        if (cleaned) record.damage.facts = cleaned;
        else delete record.damage.facts;
      }
    }
    if (record.reactionEvent?.facts && trulyRemoved.size > 0) {
      const cleaned = pruneObsoleteFactsOnRows(record.reactionEvent.facts, trulyRemoved, pruned);
      if (cleaned) record.reactionEvent.facts = cleaned;
      else delete record.reactionEvent.facts;
    }
    if (record.captureFacts && trulyRemoved.size > 0) {
      const cleaned = pruneObsoleteFactsOnRows(record.captureFacts, trulyRemoved, pruned);
      if (cleaned) record.captureFacts = cleaned;
      else delete record.captureFacts;
    }
  }
  return pruned;
}

/** Append an explicit attribute capture anchor for a built actor skill at a valid millisecond timestamp. */
export function appendAttributeCapture(project: Project, actorId: string, skillId: string, timeMs: number): string {
  const actor = project.candidate.actors.find(entry => entry.id === actorId);
  if (!actor?.build?.character.talents.some(skill => skill.id === skillId)) {
    throw new Error(`Invalid attribute capture source skill "${skillId}" for actor "${actorId}".`);
  }
  const id = nextTimelineRecordId(project);
  project.timeline.push({ id, actor: actorId, kind: 'capture', skillId, timeMs: millisecondsSchema.parse(timeMs), order: nextTimelineOrder(project) });
  return id;
}

/** Append or replace a single-contributor reaction damage record and bind reaction rules onto the project. */
export function appendSingleContributorReaction(
  project: Project,
  actorId: string,
  family: SingleContributorReaction,
  element: ProjectReaction['element'],
  timeMs: number,
  rules: CalculationBundle,
  replaceId?: string,
  coefficient?: number,
): string {
  const actor = project.candidate.actors.find(entry => entry.id === actorId);
  if (!actor?.build) throw new Error(`Actor "${actorId}" does not have a build.`);
  const previous = replaceId ? project.timeline.find(r => r.id === replaceId) : undefined;
  if (replaceId && (!previous || previous.kind !== 'damage' || previous.actor !== actorId)) {
    throw new Error(`Referenced damage record "${replaceId}" is invalid for actor "${actorId}".`);
  }
  const validTimeMs = millisecondsSchema.parse(timeMs);
  const id = previous?.id ?? nextTimelineRecordId(project);
  const order = previous?.order ?? nextTimelineOrder(project);
  if (previous) {
    const broken = project.timeline.find(
      e => e.particleSource === id && (validTimeMs > e.timeMs || (validTimeMs === e.timeMs && order >= e.order)),
    );
    if (broken) throw new Error(`Particle pickup "${broken.id}" cannot precede its source record "${id}".`);
  }
  const reactionEvent = projectReactionSchema.parse({
    family,
    element,
    triggerActorId: actorId,
    coefficient,
    contributors: [{ actorId, qualified: true, crit: 'noncritical' }],
  });
  project.reactionRules = project.reactionRules === rules ? rules : calculationBundleSchema.parse(rules);
  const record: Project['timeline'][number] = { id, actor: actorId, timeMs: validTimeMs, order, kind: 'damage', reactionEvent };
  if (previous) {
    project.timeline = project.timeline.map(r => (r.id === id ? record : r));
  } else {
    project.timeline.push(record);
    if (project.objective.damageIds && !project.objective.damageIds.includes(id)) project.objective.damageIds.push(id);
  }
  return id;
}

// ---------------------------------------------------------------------------
// Combat state reader
// ---------------------------------------------------------------------------

type CombatStateRecordEntry = Pick<Project['timeline'][number], 'actor' | 'id' | 'timeMs' | 'kind' | 'damage'> & { order?: number };

/** Build a per-run index. All overrides must already pass projectSchema. */
export function createCombatStateReader(project: Project) {
  const presence = createFieldPresenceReader(project);
  const cache = new Map<string, { conditions: CombatConditions; reads: CombatStateRead[] }>();
  return (actor: string, record: CombatStateRecordEntry) => {
    const key = JSON.stringify([actor, record.id, record.timeMs, record.order]);
    const cached = cache.get(key);
    if (cached) return cached;
    const conditions: CombatConditions = {};
    const reads: CombatStateRead[] = [];
    function readField(field: CombatStateField) {
      const override = record.kind === 'damage' ? actorConditions(record.damage?.facts, actor)[field] : undefined;
      if (field === 'onField') {
        const state = presence(actor, record.timeMs, record.order, false, record.damage?.facts);
        if (state) conditions.onField = state.value;
        reads.push({ actor, field, timeMs: record.timeMs, recordId: record.id, value: state?.value ?? null,
          source: state?.source === 'default' ? 'preset' : state?.source ?? 'unknown',
          intervalId: null,
          ...(state?.source === 'default' ? { provenance: 'preset' as const } : {}),
          ...(state?.source === 'switch' ? { sourceEventId: state.id } : {}) });
        return;
      }
      const baseline = project.combatBaseline?.[field] ?? DEFAULT_COMBAT_BASELINE[field];
      const value = override !== undefined ? override : baseline;
      if (value !== undefined) Object.assign(conditions, { [field]: value });
      reads.push({ actor, field, timeMs: record.timeMs, recordId: record.id, value: value ?? null,
        source: override !== undefined ? 'override' : 'preset', intervalId: null,
        ...(override === undefined ? { provenance: 'preset' as const } : {}) });
    }
    for (const field of combatStateFields) readField(field);
    const result = { conditions, reads };
    cache.set(key, result);
    return result;
  };
}
