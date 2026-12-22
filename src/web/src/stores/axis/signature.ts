import type { Project } from '@leyline/schema';
import { markRaw, toRaw } from 'vue';
import { clonePlain } from '../../domain/shared/clone';
import { fileSignature } from '../../domain/shared/file-signature';

const heavyCanonicalCache = new WeakMap<object, { guard: string; json: string }>();

function heavyObjectGuard(obj: unknown): string {
  if (!obj || typeof obj !== 'object') return '';
  const record = obj as Record<string, unknown>;
  if (record.kind === 'calculation-build') {
    const talents = record.talents as { normal?: unknown; skill?: unknown; burst?: unknown } | undefined;
    return `b|${record.level}|${record.ascension}|${record.constellation}|${record.refinement}|${record.weaponLevel}|${record.weaponAscension}|${talents?.normal}|${talents?.skill}|${talents?.burst}|${Array.isArray(record.artifacts) ? record.artifacts.length : -1}`;
  }
  return 's';
}

function cachedHeavyCanonical(obj: object): string {
  const raw = toRaw(obj);
  const guard = heavyObjectGuard(raw);
  const cached = heavyCanonicalCache.get(raw);
  if (cached && cached.guard === guard) return cached.json;
  const json = fileSignature(raw);
  heavyCanonicalCache.set(raw, { guard, json });
  return json;
}

/**
 * Exact byte-for-byte `canonicalJson(project)` using a WeakMap cache for immutable heavy subtrees
 * (`actor.build`, `actionStates[].actions`, `reactionRules`).
 */
export function fastProjectSignature(input: Project): string {
  const raw = toRaw(input);
  const replacements: [string, string][] = [];
  const stash = (obj: object): string => {
    const token = `__LEYLINE_HEAVY_${replacements.length}__`;
    replacements.push([JSON.stringify(token), cachedHeavyCanonical(obj)]);
    return token;
  };
  const light = {
    ...raw,
    candidate: {
      ...toRaw(raw.candidate),
      actors: raw.candidate.actors.map(actor => {
        const a = toRaw(actor);
        return a.build ? { ...a, build: stash(a.build) } : a;
      }),
    },
    ...(raw.actionStates ? {
      actionStates: raw.actionStates.map(state => {
        const s = toRaw(state);
        return { ...s, actions: stash(s.actions) };
      }),
    } : {}),
    ...(raw.reactionRules ? { reactionRules: stash(raw.reactionRules) } : {}),
  };
  let output = fileSignature(light);
  for (const [needle, value] of replacements) {
    output = output.replace(needle, () => value);
  }
  return output;
}

export function markHeavySubtreesRaw<T extends Project>(input: T): T {
  for (const actor of input.candidate.actors) {
    if (actor.build && typeof actor.build === 'object') markRaw(toRaw(actor.build));
  }
  if (input.actionStates) {
    for (const state of input.actionStates) {
      if (state.actions && typeof state.actions === 'object') markRaw(toRaw(state.actions));
    }
  }
  if (input.reactionRules && typeof input.reactionRules === 'object') markRaw(toRaw(input.reactionRules));
  if (input.combatBaseline && typeof input.combatBaseline === 'object') markRaw(toRaw(input.combatBaseline));
  return input;
}

function clonePlainLight<T>(value: T): T {
  if (value === undefined) return value;
  return clonePlain(toRaw(value));
}

/**
 * Clones all lightweight mutable fields of a Project while sharing immutable heavy subtree
 * references (`actor.build`, `actionStates[].actions`, `reactionRules`, `combatBaseline`).
 */
export function cloneProjectShallowHeavy(source: Project): Project {
  const raw = toRaw(source);
  const rawCandidate = toRaw(raw.candidate);
  const actors = rawCandidate.actors.map(actor => {
    const a = toRaw(actor);
    const { build, accountSnapshot, ...rest } = a;
    const cloned = clonePlainLight(rest) as Project['candidate']['actors'][number];
    if (accountSnapshot !== undefined) cloned.accountSnapshot = clonePlainLight(toRaw(accountSnapshot));
    if (build !== undefined) cloned.build = markRaw(toRaw(build));
    return cloned;
  });
  const next: Project = {
    ...(raw.seed !== undefined ? { seed: raw.seed } : {}),
    ...(raw.calculationProfile !== undefined ? { calculationProfile: raw.calculationProfile } : {}),
    id: raw.id,
    ...(raw.name !== undefined ? { name: raw.name } : {}),
    candidate: { id: rawCandidate.id, actors },
    ...(raw.effectRevisions !== undefined ? { effectRevisions: clonePlainLight(toRaw(raw.effectRevisions)) } : {}),
    conditions: clonePlainLight(toRaw(raw.conditions)),
    ...(raw.sceneEffects !== undefined ? { sceneEffects: clonePlainLight(toRaw(raw.sceneEffects)) } : {}),
    ...(raw.combatBaseline !== undefined ? { combatBaseline: markRaw(toRaw(raw.combatBaseline)) } : {}),
    ...(raw.stateOverrides !== undefined ? { stateOverrides: clonePlainLight(toRaw(raw.stateOverrides)) } : {}),
    ...(raw.buffs !== undefined ? { buffs: clonePlainLight(toRaw(raw.buffs)) } : {}),
    ...(raw.reactionRules !== undefined ? { reactionRules: markRaw(toRaw(raw.reactionRules)) } : {}),
    ...(raw.actionStates !== undefined ? {
      actionStates: raw.actionStates.map(state => {
        const s = toRaw(state);
        return {
          actorId: s.actorId,
          startMs: s.startMs,
          initial: clonePlainLight(toRaw(s.initial)),
          actions: markRaw(toRaw(s.actions)),
        };
      }),
    } : {}),
    ...(raw.timing !== undefined ? { timing: clonePlainLight(toRaw(raw.timing)) } : {}),
    ...(raw.enemy !== undefined ? { enemy: clonePlainLight(toRaw(raw.enemy)) } : {}),
    ...(raw.enemySegments !== undefined ? { enemySegments: clonePlainLight(toRaw(raw.enemySegments)) } : {}),
    timeline: clonePlainLight(toRaw(raw.timeline)),
    objective: clonePlainLight(toRaw(raw.objective)),
  };
  return next;
}
