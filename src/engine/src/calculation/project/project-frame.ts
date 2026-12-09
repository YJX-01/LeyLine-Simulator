import { authoredHit } from '@leyline/schema/hit-bindings';
import {
  findBuildHit, isTransformative, subjectFacts,
  type Build, type CalculationAssumption, type CalculationEvent, type CalculationFact, type CalculationFeasibility, type CalculationTraceNode,
  type CombatConditions, type CombatContext, type CombatFrame, type Project, type StructuredCombatSetup, type Value,
} from '@leyline/schema';
import type { PreparedStructuredTeam } from '../build/build-context';
import { eventOrder } from '../runtime/effects';
import { resolveCombatHitElement } from '../runtime/party-infusion';
import type { deriveActorDeclarativeStates } from './actor-states';
import { hitBaseRequiredCountFacts } from './condition-presets';

export interface ProjectRuntime {
  team: PreparedStructuredTeam;
  context: CombatContext;
  setup: StructuredCombatSetup;
  builds: Map<string, Build>;
  projectApplications: Set<string>;
  feasibility: CalculationFeasibility[];
  sceneEffects: Project['sceneEffects'];
  followUps: ReturnType<typeof deriveActorDeclarativeStates>['followUps'];
}

type RecordEntry = Project['timeline'][number];

const quantity = (unit: Extract<Value, { kind: 'quantity' }>['unit'], value: number): Value => ({ kind: 'quantity', unit, value });
const fact = (value: Value | null): CalculationFact => ({ value, provenance: 'explicit', sourceRefs: [] });
const preset = (value: Value | null): CalculationFact => ({ value, provenance: 'preset', sourceRefs: [] });

export const conditionsFacts = (conditions: CombatConditions = {}): Record<string, CalculationFact> =>
  Object.fromEntries(
    Object.entries(conditions)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [key, fact(value === null ? null : typeof value === 'boolean' ? { kind: 'boolean', value } : quantity('scalar', value!))]),
  );

export function mergeAssumptions(...lists: (readonly CalculationAssumption[] | undefined)[]): CalculationAssumption[] {
  const merged: CalculationAssumption[] = [];
  const seen = new Set<string>();
  for (const list of lists) {
    if (!list) continue;
    for (const entry of list) {
      const key = JSON.stringify([entry.category, entry.subject, entry.key]);
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(entry);
    }
  }
  return merged;
}

const PRESET_ASSUMPTION_META: Record<string, { category: CalculationAssumption['category']; subject: 'actor' | 'target' | 'event'; label: string | ((value: Value | null) => string) }> = {
  onField: { category: 'actor-state', subject: 'actor', label: value => value?.kind === 'boolean' && value.value ? '默认站场' : '默认后台' },
  hpRatio: { category: 'actor-state', subject: 'actor', label: '默认生命比例' },
  shielded: { category: 'actor-state', subject: 'actor', label: '默认护盾状态' },
  nightsoul: { category: 'actor-state', subject: 'actor', label: '默认非夜魂加持状态' },
  nearbyEnemies: { category: 'hit-setup', subject: 'target', label: '默认周边目标数' },
  targetHpRatio: { category: 'hit-setup', subject: 'target', label: '默认目标生命比例' },
  targetsHit: { category: 'hit-setup', subject: 'event', label: '默认命中目标数' },
  targetsDamaged: { category: 'hit-setup', subject: 'event', label: '默认受伤害目标数' },
};

export function collectTraceAssumptions(actorId: string, trace: readonly CalculationTraceNode[]): CalculationAssumption[] {
  return trace.flatMap(node => {
    const meta = node.provenance === 'preset' ? PRESET_ASSUMPTION_META[node.nodeId] : undefined;
    if (!meta) return [];
    const subject = meta.subject === 'actor' ? `actor:${actorId}` : meta.subject;
    const label = typeof meta.label === 'function' ? meta.label(node.value) : meta.label;
    return [{ category: meta.category, subject, key: node.nodeId, value: node.value, label }];
  });
}

export function resolveSnapshotCaptures(
  hit: NonNullable<ReturnType<typeof findBuildHit>>['hit'],
  actorId: string,
  context: CombatContext,
  record: RecordEntry,
  captures: CombatFrame['captures'],
): { sourceEventId: string | null; assumptions: CalculationAssumption[] } {
  const slots = new Map<string, (typeof hit.base.captures)[number]>();
  for (const slot of [...hit.base.captures, ...Object.values(hit.damage).flatMap(branch => branch.captures)]) {
    if (!slots.has(slot.id)) slots.set(slot.id, slot);
  }
  const current = context.events.find(event => event.id === record.id);
  const assumptions: CalculationAssumption[] = [];
  let sourceEventId: string | null = record.damage?.capture?.recordId ?? null;
  const pickLatest = (slot: (typeof hit.base.captures)[number], kinds: readonly CalculationEvent['kind'][]) => {
    if (!current) return undefined;
    let best: CalculationEvent | undefined;
    for (const candidate of context.events) {
      if (!kinds.includes(candidate.kind) || candidate.actorId !== actorId || candidate.skillId !== slot.sourceSkillId
        || candidate.occurred === false || candidate.occurred === null || (eventOrder(candidate, current, true) ?? 1) >= 0) continue;
      if (!best || (eventOrder(best, candidate, true) ?? 0) < 0) best = candidate;
    }
    return best;
  };
  for (const slot of slots.values()) {
    if (Object.hasOwn(captures, slot.id)) continue;
    const matched = hit.snapshot?.sourceKind === 'capture-only'
      ? pickLatest(slot, ['capture']) ?? pickLatest(slot, ['action'])
      : pickLatest(slot, ['capture', 'action']);
    if (matched) {
      captures[slot.id] = { eventId: matched.id, phase: slot.allowedPhases.includes('after') ? 'after' : slot.allowedPhases[0] ?? 'before' };
      sourceEventId ??= matched.id;
    } else {
      captures[slot.id] = { eventId: record.id, phase: 'before', virtual: true };
      assumptions.push({ category: 'hit-premise', subject: `capture:${slot.id}`, key: slot.id, value: { kind: 'enum', value: record.id }, label: '按本击时刻面板即时锁面板' });
    }
  }
  return { sourceEventId, assumptions };
}

function applyHitInputDefaults(
  selected: NonNullable<ReturnType<typeof findBuildHit>>,
  actorId: string,
  constellation: number,
  event: CalculationEvent | undefined,
  facts: Record<string, CalculationFact>,
  factOverrides: CombatFrame['factOverrides'],
): void {
  const needsCount = (existing: CalculationFact | undefined) =>
    !existing || (existing.provenance === 'preset' && existing.value?.kind === 'quantity' && existing.value.value < 1);
  for (const setting of hitBaseRequiredCountFacts(selected, actorId, constellation)) {
    if (setting.subject?.kind === 'event') {
      if (needsCount(facts[setting.key] ?? event?.facts[setting.key])) facts[setting.key] = preset(setting.value);
    } else {
      const targetId = setting.subject?.kind === 'actor' ? setting.subject.id : actorId;
      let entry = factOverrides.find(row => row.subject.kind === 'actor' && row.subject.id === targetId);
      if (!entry) { entry = { subject: { kind: 'actor', id: targetId }, facts: {} }; factOverrides.push(entry); }
      if (needsCount(entry.facts[setting.key])) entry.facts[setting.key] = preset(setting.value);
    }
  }
  for (const input of selected.talent?.inputs ?? []) {
    if (input.usage !== 'healing' && !(facts[input.id] ?? event?.facts[input.id])) facts[input.id] = preset(quantity(input.type.unit, input.min));
  }
  const readyFact = selected.hit.coordinated?.readyFact;
  if (readyFact && !(facts[readyFact] ?? event?.facts[readyFact])) facts[readyFact] = preset({ kind: 'boolean', value: true });
}

export function buildProjectFrame(
  runtime: ProjectRuntime,
  actorId: string,
  record: RecordEntry,
  conditions: CombatConditions = {},
  query = record.damage,
  phase: CombatFrame['phase'] = 'before',
): { frame: CombatFrame; assumptions: CalculationAssumption[] } {
  const build = runtime.builds.get(actorId), source = record.actor === actorId ? undefined : findBuildHit(runtime.builds.get(record.actor), query?.hit);
  const selected = findBuildHit(build, query?.hit) ?? (source?.hit.coordinated ? source : undefined);
  const skill = selected?.talent, hit = selected?.hit;
  const dealer = hit?.coordinated ? runtime.context.events.find(event => event.id === record.id)?.actorId : undefined;
  const dealerElement = dealer ? runtime.builds.get(dealer)?.character.identity.element : undefined;
  const rows = query?.facts ?? record.reactionEvent?.facts ?? [];
  const factOverrides: CombatFrame['factOverrides'] = rows.flatMap(row => row.subject.kind === 'event' ? [] : [{ subject: row.subject, facts: { ...row.values } }]);
  const current = factOverrides.find(entry => entry.subject.kind === 'actor' && entry.subject.id === actorId);
  const inherited = conditionsFacts(conditions);
  if (current) current.facts = { ...inherited, ...current.facts };
  else factOverrides.push({ subject: { kind: 'actor', id: actorId }, facts: inherited });
  const captureSlots = hit ? [...hit.base.captures, ...Object.values(hit.damage).flatMap(branch => branch.captures)] : [];
  const captures: CombatFrame['captures'] = Object.fromEntries(captureSlots.flatMap(slot => record.damage?.capture?.recordId && record.damage.capture.phase
    ? [[slot.id, { eventId: record.damage.capture.recordId, phase: record.damage.capture.phase }]] : []));
  const facts = { ...subjectFacts(rows, { kind: 'event' }) };
  const event = runtime.context.events.find(e => e.id === record.id);
  if (hit?.elementBy && (!facts[hit.elementBy] || facts[hit.elementBy].provenance === 'preset')) {
    const parent = record.derivedFrom?.actionRecordId ?? record.damage?.capture?.recordId;
    const absorbed = parent && runtime.context.events.find(e => e.id === parent)?.facts[hit.elementBy];
    if (absorbed) facts[hit.elementBy] = absorbed;
  }
  if (event?.facts.partyInfusion?.provenance === 'derived' && (!facts.partyInfusion || facts.partyInfusion.provenance === 'preset')) {
    facts.partyInfusion = event.facts.partyInfusion;
  }
  for (const input of skill?.inputs ?? []) {
    const value = event?.facts[input.id];
    if (value?.provenance === 'derived' && (!facts[input.id] || facts[input.id].provenance === 'preset')) facts[input.id] = value;
  }
  const counter = skill?.castWindow?.hitCounter;
  if (counter && hit && counter.hits.includes(hit.id) && !facts[counter.input]) {
    const state = runtime.context.events.find(e => e.id === record.id)?.derivedStates?.before[actorId];
    const counterFact = state?.[counter.input];
    if (state?.[skill!.castWindow!.fact]?.value?.value === true && counterFact && (!runtime.context.defaultResolution || counterFact.value !== null)) {
      facts[counter.input] = counterFact;
    }
  }
  const contact = [skill?.castWindow?.contact, skill?.castWindow?.followUp].find(rule => rule && rule.hit === hit?.id);
  if (contact) {
    const ready = runtime.context.events.find(e => e.id === record.id)?.facts[contact.ready];
    if (ready?.provenance === 'derived' && (!facts[contact.ready] || ready.value?.value !== true)) facts[contact.ready] = ready;
  }
  let sourceEventId: string | null = record.damage?.capture?.recordId ?? null;
  const assumptions: CalculationAssumption[] = [];
  const ownerBuild = runtime.builds.get(record.actor) ?? build;
  if (runtime.context.defaultResolution && selected && ownerBuild) {
    const resolved = resolveSnapshotCaptures(selected.hit, actorId, runtime.context, record, captures);
    sourceEventId = resolved.sourceEventId;
    assumptions.push(...resolved.assumptions);
    applyHitInputDefaults(selected, actorId, ownerBuild.constellation, event, facts, factOverrides);
  }
  const frame: CombatFrame = {
    ownerId: actorId, recipientId: actorId, contributorId: null, targetId: 'target', eventId: record.id, sourceEventId, phase,
    facts, actorFacts: {}, captures,
    applications: (record.damage?.effectApplications ?? record.reactionEvent?.effectApplications ?? []).filter(application => !runtime.projectApplications.has(application.instanceId)),
    factOverrides, hit: null,
  };
  if (hit) {
    const owner = runtime.builds.get(record.actor)?.character;
    const selector = authoredHit(owner?.metadata, skill?.id, hit.id)?.family;
    const family = typeof selector === 'string' ? selector : Object.keys(hit.damage)[0] ?? 'ordinary';
    frame.hit = {
      skillId: skill?.id ?? null, hitId: hit.id, category: hit.category,
      element: dealerElement ?? resolveCombatHitElement(runtime.team.program, runtime.context, frame, hit, family, skill?.category === 'normal', build, runtime.builds.values()).element,
      family, origin: hit.origin, reactionId: query?.reaction && query.reaction !== 'none' && query.reaction.trigger ? query.reaction.type : null,
    };
  } else if (record.reactionEvent) {
    frame.hit = {
      skillId: null, hitId: null, category: null, element: record.reactionEvent.element, origin: 'reaction',
      family: isTransformative(record.reactionEvent.family) ? 'transformative' : record.reactionEvent.family, reactionId: record.reactionEvent.family,
    };
  }
  return { frame, assumptions };
}
