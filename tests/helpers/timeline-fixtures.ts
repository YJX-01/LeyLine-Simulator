import {
  characterHitRef,
  projectSchema,
  type ArtifactSetDefinition,
  type Build,
  type CalculationBundle,
  type CharacterActionsDefinition,
  type CharacterDefinition,
  type CombatActor,
  type CombatContext,
  type DamageRequest,
  type DamageScalingStat,
  type EffectDefinition,
  type FormulaEvaluation,
  type Project,
  type StateMachineRequest,
  type Value,
} from '@leyline/schema';
import { compileStructuredCharacter, evaluateBoundFormula } from '@leyline/engine';
import { readCalculationLibrary as assembleLibrary } from '../../tools/lib/catalog/calculation-library.mjs';
import { createRuntimeCatalog } from '../../tools/lib/catalog/runtime-catalog.mjs';
import { loadTestBuild } from './test-fixtures';

export { loadTestBuild };

const ALL_SLOTS = ['flower', 'plume', 'sands', 'goblet', 'circlet'] as const;

let cachedLibrary: CalculationBundle | undefined;
let cachedRuntimeCatalog: ReturnType<typeof createRuntimeCatalog> | undefined;

/** Return a mutable clone of the assembled full calculation library (cached across calls). */
export function readCalculationLibrary(): CalculationBundle {
  if (!cachedLibrary) {
    cachedLibrary = assembleLibrary() as CalculationBundle;
  }
  return structuredClone(cachedLibrary);
}

/** Create an empty schema-valid Project with default level-90 enemy resistances. */
export function createTimelineProject(id = 'timeline-test', name?: string): Project {
  return projectSchema.parse({
    id,
    ...(name ? { name } : {}),
    candidate: { id: `${id}-candidate`, actors: [] },
    conditions: {},
    enemy: {
      level: 90,
      resistances: {
        pyro: 0.1,
        hydro: 0.1,
        electro: 0.1,
        cryo: 0.1,
        dendro: 0.1,
        anemo: 0.1,
        geo: 0.1,
        physical: 0.1,
      },
      defenseReduction: 0,
      defenseIgnore: 0,
    },
    timeline: [],
    objective: {},
  });
}

/** Add an actor backed by a Build snapshot to a timeline Project and return its actor ID. */
export function addTimelineActor(project: Project, build: Build, id?: string, name?: string): string {
  const actorId = id ?? build.character.id;
  project.candidate.actors.push({
    id: actorId,
    name: name ?? build.character.identity.name,
    character: `${actorId}-character`,
    weapon: `${actorId}-weapon`,
    element: build.character.identity.element,
    inputs: {},
    build,
  });
  return actorId;
}

/** Append a skill action record to a timeline Project and return its record ID. */
export function addTimelineAction(
  project: Project,
  actorId: string,
  skillId: string,
  timeMs: number,
  extra: Partial<Project['timeline'][number]> = {},
): string {
  const id = extra.id ?? `act-${project.timeline.length + 1}`;
  project.timeline.push({
    id,
    actor: actorId,
    kind: 'action',
    skillId,
    timeMs,
    order: project.timeline.length,
    ...extra,
  });
  return id;
}

/** Append a damage hit record to a timeline Project and return its record ID. */
export function addTimelineHit(
  project: Project,
  actorId: string,
  hitId: string,
  timeMs: number,
  options: {
    id?: string;
    crit?: DamageRequest['crit'];
    reaction?: DamageRequest['reaction'];
    sourceEventIds?: string[];
    capture?: DamageRequest['capture'];
    order?: number;
  } = {},
): string {
  const actor = project.candidate.actors.find(entry => entry.id === actorId);
  if (!actor?.build) throw new Error(`Missing build for actor ${actorId}`);
  const id = options.id ?? `hit-${project.timeline.length + 1}`;
  project.timeline.push({
    id,
    actor: actorId,
    kind: 'damage',
    definition: `${actorId}-real-damage`,
    timeMs,
    order: options.order ?? project.timeline.length,
    damage: {
      hit: characterHitRef(actor.build.character, hitId),
      crit: options.crit ?? 'expected',
      reaction: options.reaction ?? 'none',
      ...(options.capture ? { capture: options.capture } : {}),
    },
    ...(options.sourceEventIds?.length ? { sourceEventIds: options.sourceEventIds } : {}),
  });
  return id;
}

/** Append a field-switch state-change record to a timeline Project and return its record ID. */
export function addTimelineFieldSwitch(
  project: Project,
  actorId: string,
  timeMs: number,
  extra: Partial<Project['timeline'][number]> = {},
): string {
  const id = extra.id ?? `sw-${project.timeline.length + 1}`;
  project.timeline.push({
    id,
    actor: actorId,
    kind: 'state-change',
    definition: `${actorId}-character`,
    timeMs,
    order: project.timeline.length,
    fieldSwitch: { crit: 'expected', reaction: 'none' },
    actionKind: 'swap',
    ...extra,
  });
  return id;
}

/** Attach or replace a character action state machine definition on a timeline Project. */
export function attachCharacterActions(
  project: Project,
  actorId: string,
  actions: CharacterActionsDefinition,
  options: { startMs?: number; initial?: StateMachineRequest['initial'] } = {},
): void {
  const entry = {
    actorId,
    actions,
    startMs: options.startMs ?? 0,
    initial: options.initial ?? {},
  };
  const current = project.actionStates ?? [];
  const existingIdx = current.findIndex(item => item.actorId === actorId);
  if (existingIdx >= 0) {
    current[existingIdx] = entry;
    project.actionStates = current;
  } else {
    project.actionStates = [...current, entry];
  }
}

async function resolveArtifactSet(setId: string): Promise<ArtifactSetDefinition> {
  try {
    const gameData = await import('@leyline/game-data');
    return await gameData.getArtifactSet(setId);
  } catch {
    cachedRuntimeCatalog ??= createRuntimeCatalog();
    const runtime = await cachedRuntimeCatalog;
    return await runtime.get('sets', setId) as ArtifactSetDefinition;
  }
}

/** Attach a 4-piece theoretical artifact set to a cloned Build without mutating frozen inputs. */
export async function attachFourPieceSet(
  build: Build,
  setOrId: string | ArtifactSetDefinition,
): Promise<Build> {
  const set = typeof setOrId === 'string' ? await resolveArtifactSet(setOrId) : setOrId;
  const freeSlots = ALL_SLOTS.filter(slot => !build.artifacts.some(piece => piece.slot === slot));
  if (freeSlots.length < 4) {
    throw new Error(`Cannot attach 4-piece set ${set.id}: only ${freeSlots.length} empty slots remain.`);
  }
  const sets = build.sets.some(entry => entry.id === set.id) ? [...build.sets] : [...build.sets, set];
  return {
    ...build,
    sets,
    theoreticalSetSlots: freeSlots.slice(0, 4).map(slot => ({ slot, setId: set.id })),
  };
}

/** Resolve the hit ID at the given index inside a character talent category. */
export function firstHitId(
  build: Build,
  category: 'normal' | 'skill' | 'burst',
  index = 0,
  hitCategory?: 'normal' | 'charged' | 'plunge',
): string {
  const talent = build.character.talents.find(entry => entry.category === category);
  if (!talent) throw new Error(`Missing ${category} talent on ${build.character.id}`);
  const hits = hitCategory ? talent.hits.filter(hit => hit.category === hitCategory) : talent.hits;
  const found = hits[index];
  if (!found) throw new Error(`Missing hit #${index} on ${talent.id}`);
  return found.id;
}

/** Attach a synthetic interval-based attribute effect to a Build, cloning frozen character data. */
export function attachTimedEffect(
  build: Build,
  params: {
    id: string;
    skillId: string;
    attributeId: string;
    value: number;
    durationMs: number;
  },
): void {
  const sourceId = build.character.calculation.bundle.sources[0].id;
  const effect: EffectDefinition = {
    identity: { namespace: 'custom:test', id: params.id },
    sources: [sourceId],
    activation: {},
    recipient: { role: 'owner' },
    trigger: {
      kind: 'event',
      selector: { kinds: ['action'], actor: 'owner', target: 'any', skillIds: [params.skillId] },
    },
    lifetime: { kind: 'interval', durationMs: params.durationMs, phase: 'after' },
    target: { kind: 'attribute', attribute: { namespace: 'builtin', id: params.attributeId } },
    appliesTo: {},
    application: 'always',
    priority: 0,
    stacking: { group: params.id, scope: 'owner', policy: 'replace', maxStacks: 1, retain: 'latest' },
    value: { kind: 'constant', value: { kind: 'quantity', unit: 'scalar', value: params.value } },
  };
  if (Object.isFrozen(build.character)) {
    build.character = structuredClone(build.character);
  }
  build.character.calculation.bundle.effects.push(effect);
  build.character.calculation.ruleIds.push(effect.identity);
}

/** Construct a minimal custom CharacterActionsDefinition for timeline state machine tests. */
export function makeCustomActionsDef(
  build: Build,
  actions: CharacterActionsDefinition['actions'],
): CharacterActionsDefinition {
  const smRef = { namespace: 'custom:test', id: `${build.character.id}.test.sm` };
  return {
    kind: 'character-actions',
    identity: { namespace: 'custom:test', id: `${build.character.id}.test.actions` },
    character: { namespace: build.character.namespace, id: build.character.id },
    sources: ['test.source'],
    actions,
    calculation: {
      stateMachine: smRef,
      bundle: {
        sources: [{ id: 'test.source', kind: 'author', name: 'Test source' }],
        formulas: [],
        tables: [],
        attributes: [],
        effects: [],
        aggregates: [],
        stateMachines: [
          {
            identity: smRef,
            template: { id: 'event-state' },
            sources: ['test.source'],
            states: [
              {
                key: 'ready',
                type: { kind: 'boolean' },
                kind: 'value',
                inactiveValue: { kind: 'boolean', value: false },
                capacity: null,
                overflow: 'retain-latest',
                expireUpdates: [],
              },
            ],
            requirements: [],
            transitions: [],
          },
        ],
      },
    },
    gaps: [],
  };
}

/** Select a catalog hit reference by skill ID and hit index. */
export function selectCatalogHit(
  build: Pick<Build, 'character'>,
  skillId: string,
  index: number,
): Pick<DamageRequest, 'hit'> {
  const hit = build.character.talents.find(skill => skill.id === skillId)?.hits[index];
  return { hit: characterHitRef(build.character, hit?.id ?? 'missing-hit') };
}

/** Isolate a declared base binding using independent values from the catalog sources. */
export function evaluateCatalogBase(
  character: CharacterDefinition,
  talentId: string,
  hitIndex: number,
  level: number,
  read: (stat: DamageScalingStat) => number | null,
  inputs: Record<string, number | null> = {},
): FormulaEvaluation {
  const compiled = compileStructuredCharacter(character);
  if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics));
  const talent = character.talents.find(entry => entry.id === talentId)!;
  const hit = talent.hits[hitIndex];
  const fact = (value: Value | null) => ({ value, provenance: 'explicit' as const, sourceRefs: [] });
  const numeric = (unit: 'scalar' | 'count' | DamageScalingStat, value: number | null) =>
    fact(value === null ? null : { kind: 'quantity', unit, value });
  const actor: CombatActor = {
    id: character.id,
    ascension: 0,
    constellation: 0,
    refinement: 1,
    effects: [],
    setCounts: {},
    facts: {},
    actorFacts: {},
    identity: { element: character.identity.element, sourceRefs: character.sources },
    talents: character.talents.map(entry => ({
      id: entry.id,
      level,
      sourceRefs: entry.sources,
      parameters: entry.parameters.map(parameter => ({
        id: parameter.id,
        type: parameter.unit === 'ratio' || parameter.unit === 'scalar' ? { kind: 'quantity', unit: 'scalar' } : null,
        values: parameter.values.map(value =>
          parameter.unit === 'ratio' || parameter.unit === 'scalar' ? { kind: 'quantity', unit: 'scalar', value } : null),
      })),
    })),
    inputs: {
      whiteHp: numeric('hp', read('hp')),
      whiteAttack: numeric('attack', read('attack')),
      whiteDefense: numeric('defense', read('defense')),
      hpPercent: numeric('scalar', 0),
      attackPercent: numeric('scalar', 0),
      defensePercent: numeric('scalar', 0),
      flatHp: numeric('hp', 0),
      flatAttack: numeric('attack', 0),
      flatDefense: numeric('defense', 0),
      elementalMastery: numeric('elementalMastery', read('elementalMastery')),
    },
  };
  const context: CombatContext = {
    actors: [actor],
    targets: [{ id: 'target', inputs: {}, facts: {} }],
    team: { inputs: {}, facts: {}, actorFacts: {} },
    sources: [],
    factIntervals: [],
    events: [
      {
        id: 'hit',
        kind: 'hit',
        actorId: actor.id,
        targetIds: ['target'],
        timeMs: 1,
        order: 1,
        skillId: talentId,
        hitId: hit.id,
        category: hit.category,
        sourceEventIds: [],
        facts: {},
      },
    ],
  };
  const captures = Object.fromEntries(hit.base.captures.map(slot => {
    const id = `capture-${slot.id}`;
    context.events.unshift({
      id,
      kind: 'capture',
      actorId: actor.id,
      targetIds: [],
      timeMs: 0,
      order: 0,
      skillId: slot.sourceSkillId,
      sourceEventIds: [],
      facts: {},
    });
    return [slot.id, { eventId: id, phase: slot.allowedPhases[0] }];
  }));
  const facts = Object.fromEntries(Object.entries(inputs).map(([key, value]) => [
    key,
    numeric(talent.inputs?.find(input => input.id === key)?.type.unit === 'count' ? 'count' : 'scalar', value),
  ]));
  return evaluateBoundFormula(compiled.program, context, hit.base, {
    ownerId: actor.id,
    recipientId: actor.id,
    contributorId: null,
    targetId: 'target',
    eventId: 'hit',
    sourceEventId: null,
    phase: 'before',
    facts,
    actorFacts: {},
    captures,
    applications: [],
    factOverrides: [],
    hit: {
      skillId: talentId,
      hitId: hit.id,
      category: hit.category,
      element: hit.element,
      family: 'ordinary',
      origin: 'talent',
      reactionId: null,
    },
  });
}

/** Extract the first known numeric output value from a FormulaEvaluation. */
export function catalogBaseValue(result: FormulaEvaluation): number | null {
  const value = Object.values(result.outputs)[0];
  return value?.state === 'known' && value.value.kind === 'quantity' ? value.value.value : null;
}

/** Build event-scoped numeric fact rows for damage requests. */
export function eventCounts(values: Record<string, number | null>): NonNullable<DamageRequest['facts']> {
  return [
    {
      subject: { kind: 'event' },
      values: Object.fromEntries(Object.entries(values).map(([id, value]) => [
        id,
        {
          value: value === null ? null : { kind: 'quantity', unit: id === 'resolve' ? 'scalar' : 'count', value },
          provenance: 'explicit',
          sourceRefs: [],
        },
      ])),
    },
  ];
}

/** Build an actor-scoped HP ratio fact row for damage requests. */
export function hpFacts(actor: string, ratio: number | null): NonNullable<DamageRequest['facts']> {
  return [
    {
      subject: { kind: 'actor', id: actor },
      values: {
        hpRatio: {
          value: ratio === null ? null : { kind: 'quantity', unit: 'scalar', value: ratio },
          provenance: 'explicit',
          sourceRefs: [],
        },
      },
    },
  ];
}
