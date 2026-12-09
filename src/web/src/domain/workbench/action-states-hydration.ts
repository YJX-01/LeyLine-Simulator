import {
  damageCalculatorSchema,
  definitionKey,
  projectSchema,
  type Build,
  type DamageCalculatorDocument,
  type Project,
} from '@leyline/schema';
import { getArtifactSet, getCharacter, getCharacterActions, getWeapon } from '@leyline/game-data';
import { loadAccountGameData } from '../account/account-presentation';
import { collectBuildFactKeys, pruneObsoleteProjectFacts } from './workbench-project';

type AccountGameData = Awaited<ReturnType<typeof loadAccountGameData>>;

function isBuiltinEntity(entity: { origin?: string; namespace?: string } | null | undefined): boolean {
  return Boolean(entity && entity.origin === 'builtin' && entity.namespace === 'builtin');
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
  const project: Project = JSON.parse(JSON.stringify(input));
  let updated = false;
  const removedFactKeys = new Set<string>();

  for (const actor of project.candidate.actors) {
    if (!actor.build) continue;
    const synced = await syncBuildBuiltinDefinitions(actor.build, data);
    if (!synced.updated) continue;
    updated = true;
    actor.build = synced.build;
    for (const key of synced.removedFactKeys) removedFactKeys.add(key);

    const definitionIds = new Set(
      [actor.character, actor.weapon, ...project.timeline.filter(record => record.actor === actor.id).map(record => record.definition)]
        .filter((id): id is string => Boolean(id)),
    );
    for (const definition of project.definitions) {
      if (
        definitionIds.has(definition.id)
        && !definition.effects.length
        && (!definition.nodes.length || definition.nodes.every(node => node.op === 'game-damage'))
        && definition.version !== synced.build.dataVersion
      ) {
        definition.version = synced.build.dataVersion;
      }
    }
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

/**
 * Automatically attaches official `character-actions` definitions from `@leyline/game-data`
 * into `project.actionStates` for actors whose characters provide them and are not yet attached.
 * Kept separate from `real-project.ts` so Web Workers never pull in the Vite catalog virtual module.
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
  const existing = new Set((project.actionStates ?? []).map(state => state.actorId));
  const candidates = project.candidate.actors.filter(actor =>
    actor.build?.character
    && !existing.has(actor.id)
    && (!actorIds || actorIds.has(actor.id)),
  );
  if (!candidates.length) return project;

  const loaded = await Promise.all(candidates.map(async actor => {
    const actions = await getCharacterActions(actor.build!.character);
    if (!actions) return null;
    const smKey = definitionKey(actions.calculation.stateMachine);
    const sm = actions.calculation.bundle.stateMachines.find(entry => definitionKey(entry.identity) === smKey);
    const initial = Object.fromEntries(
      (sm?.states ?? []).map(state => [state.key, { value: state.inactiveValue, expiresAtMs: null }]),
    );
    return { actorId: actor.id, startMs: 0, actions, initial };
  }));

  const additions = loaded.filter((entry): entry is NonNullable<typeof entry> => entry !== null);
  if (additions.length) {
    project.actionStates = [...(project.actionStates ?? []), ...additions];
  }
  return project;
}
