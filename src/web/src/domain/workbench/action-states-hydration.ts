import { definitionKey, type Project } from '@leyline/schema';
import { getCharacterActions } from '@leyline/game-data';

/**
 * Automatically attaches official `character-actions` definitions from `@leyline/game-data`
 * into `project.actionStates` for actors whose characters provide them and are not yet attached.
 * Kept separate from `real-project.ts` so Web Workers never pull in the Vite catalog virtual module.
 */
export async function hydrateProjectActionStates(
  project: Project,
  actorIds?: ReadonlySet<string>,
): Promise<Project> {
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
