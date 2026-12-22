import {
  damageCalculatorSchema,
  definitionKey,
  projectSchema,
  type Build,
  type DamageCalculatorDocument,
  type Project,
} from '@leyline/schema';
import { getArtifactSet, getCharacter, getCharacterActions, getWeapon } from '@leyline/game-data';
import { clonePlain } from '../shared/clone';
import { loadAccountGameData } from '../account/account-presentation';
import { calculatorRequest, parseDamageCalculator } from '../calculator';
import { collectBuildFactKeys, pruneObsoleteProjectFacts } from './project-mutations';

type AccountGameData = Awaited<ReturnType<typeof loadAccountGameData>>;

function isBuiltinEntity(entity: { origin?: string; namespace?: string } | null | undefined): boolean {
  if (!entity || entity.namespace !== 'builtin') return false;
  return entity.origin === undefined || entity.origin === 'builtin';
}

/**
 * Refresh built-in character, weapon, and artifact set definitions on a build to the latest catalog.
 * User-authored custom definitions (`origin !== 'builtin'`) are always preserved untouched.
 */
export async function syncBuildBuiltinDefinitions(
  input: Build,
  cachedData?: AccountGameData,
): Promise<{ build: Build; updated: boolean; removedFactKeys: string[] }> {
  const hasBuiltinChar = isBuiltinEntity(input.character);
  const hasBuiltinWeapon = isBuiltinEntity(input.weapon);
  const hasBuiltinSets = input.sets.some(set => isBuiltinEntity(set));
  if (!hasBuiltinChar && !hasBuiltinWeapon && !hasBuiltinSets) {
    return { build: input, updated: false, removedFactKeys: [] };
  }
  const [character, weapon, sets, data] = await Promise.all([
    hasBuiltinChar ? getCharacter(input.character.id) : Promise.resolve(input.character),
    hasBuiltinWeapon && input.weapon ? getWeapon(input.weapon.id) : Promise.resolve(input.weapon),
    Promise.all(input.sets.map(set => (isBuiltinEntity(set) ? getArtifactSet(set.id) : Promise.resolve(set)))),
    cachedData ? Promise.resolve(cachedData) : loadAccountGameData(),
  ]);
  const next: Build = {
    ...input,
    character,
    weapon,
    sets,
    artifactMain: data.main,
    sources: [...input.sources, ...data.sources.filter(source => !input.sources.some(existing => existing.id === source.id))],
    artifactMainSourceRefs: data.artifactMainSourceRefs,
    dataVersion: data.catalog.version,
  };
  const updated = JSON.stringify(input.character) !== JSON.stringify(next.character)
    || JSON.stringify(input.weapon) !== JSON.stringify(next.weapon)
    || JSON.stringify(input.sets) !== JSON.stringify(next.sets)
    || JSON.stringify(input.artifactMain) !== JSON.stringify(next.artifactMain)
    || input.dataVersion !== next.dataVersion;
  const afterKeys = collectBuildFactKeys(next);
  const removedFactKeys = updated ? [...collectBuildFactKeys(input)].filter(key => !afterKeys.has(key)) : [];
  return { build: updated ? next : input, updated, removedFactKeys };
}

/** Align all built-in definitions in a Project to the latest catalog and prune obsolete facts. */
export async function syncProjectBuiltinDefinitions(
  input: Project,
): Promise<{ project: Project; updated: boolean; prunedFacts: string[] }> {
  const hasAnyBuiltin = input.candidate.actors.some(actor =>
    actor.build && (
      isBuiltinEntity(actor.build.character)
      || isBuiltinEntity(actor.build.weapon)
      || actor.build.sets.some(set => isBuiltinEntity(set))
    ),
  );
  if (!hasAnyBuiltin) return { project: input, updated: false, prunedFacts: [] };
  const data = await loadAccountGameData();
  const project: Project = clonePlain(input);
  let updated = false;
  const removedFactKeys = new Set<string>();

  for (const actor of project.candidate.actors) {
    if (!actor.build) continue;
    const synced = await syncBuildBuiltinDefinitions(actor.build, data);
    if (!synced.updated) continue;
    updated = true;
    actor.build = synced.build;
    for (const key of synced.removedFactKeys) removedFactKeys.add(key);
  }

  const prunedFacts = pruneObsoleteProjectFacts(project, removedFactKeys);
  if (!updated && !prunedFacts.length) return { project: input, updated: false, prunedFacts: [] };
  return { project: projectSchema.parse(project), updated: true, prunedFacts };
}

/** Align all built-in definitions on a DamageCalculatorDocument (including baseline when comparing). */
export async function syncCalculatorDocumentBuiltins(
  input: DamageCalculatorDocument,
): Promise<{ document: DamageCalculatorDocument; updated: boolean; prunedFacts: string[] }> {
  const main = await syncProjectBuiltinDefinitions(input.project);
  const baseline = input.baseline ? await syncProjectBuiltinDefinitions(input.baseline) : undefined;
  const prunedFacts = [...main.prunedFacts, ...(baseline?.prunedFacts ?? [])];
  const updated = main.updated || Boolean(baseline?.updated);
  if (!updated && !prunedFacts.length) return { document: input, updated: false, prunedFacts: [] };
  return {
    document: damageCalculatorSchema.parse({
      ...input,
      project: main.project,
      ...(baseline ? { baseline: baseline.project } : {}),
    }),
    updated: true,
    prunedFacts,
  };
}

/** Parse a saved calculation file and align its built-in definitions to the current catalog. */
export async function openDamageCalculatorFile(content: string): Promise<DamageCalculatorDocument> {
  const parsed = parseDamageCalculator(content);
  const { document } = await syncCalculatorDocumentBuiltins(parsed);
  calculatorRequest(document, 0);
  return document;
}

/**
 * Automatically attaches official `character-actions` definitions from `@leyline/game-data`
 * into `project.actionStates` for actors whose characters provide them and are not yet attached.
 * Kept separate from `project-mutations.ts` so Web Workers never pull in the Vite catalog virtual module.
 */
export async function hydrateProjectActionStates(
  project: Project,
  actorIds?: ReadonlySet<string>,
): Promise<Project> {
  const targetActors = project.candidate.actors.filter(actor =>
    actor.build && (!actorIds || actorIds.has(actor.id)),
  );
  if (targetActors.length) {
    const data = await loadAccountGameData();
    await Promise.all(targetActors.map(async actor => {
      const synced = await syncBuildBuiltinDefinitions(actor.build!, data);
      if (synced.updated) actor.build = synced.build;
    }));
  }
  const existingByActor = new Map((project.actionStates ?? []).map(state => [state.actorId, state]));
  const candidates = project.candidate.actors.filter(actor =>
    actor.build?.character
    && (!existingByActor.has(actor.id) || actor.build.character.namespace === 'builtin')
    && (!actorIds || actorIds.has(actor.id)),
  );
  if (!candidates.length) return project;

  const loaded = await Promise.all(candidates.map(async actor => {
    const actions = await getCharacterActions(actor.build!.character);
    if (!actions) return null;
    const smKey = definitionKey(actions.calculation.stateMachine);
    const sm = actions.calculation.bundle.stateMachines.find(entry => definitionKey(entry.identity) === smKey);
    const declaredKeys = new Set((sm?.states ?? []).map(state => state.key));
    const defaultInitial = Object.fromEntries(
      (sm?.states ?? []).map(state => [state.key, { value: state.inactiveValue, expiresAtMs: null }]),
    );
    const prior = existingByActor.get(actor.id);
    if (prior) {
      const preservedInitial = Object.fromEntries(
        Object.entries(prior.initial).filter(([key]) => declaredKeys.has(key)),
      );
      return {
        ...prior,
        actions,
        initial: { ...defaultInitial, ...preservedInitial },
      };
    }
    return { actorId: actor.id, startMs: 0, actions, initial: defaultInitial };
  }));

  const updatedByActor = new Map(
    loaded
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
      .map(entry => [entry.actorId, entry]),
  );
  if (updatedByActor.size) {
    const nextStates = (project.actionStates ?? []).map(state => updatedByActor.get(state.actorId) ?? state);
    for (const [actorId, entry] of updatedByActor) {
      if (!existingByActor.has(actorId)) nextStates.push(entry);
    }
    project.actionStates = nextStates;
  }
  return project;
}
