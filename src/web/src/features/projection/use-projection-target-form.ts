import { computed, ref, shallowRef, watch, type Ref } from 'vue';
import type {
  FarmingSolverMode,
  FarmingStartMode,
  OptimizerSetConstraint,
  OptimizerStatConstraints,
} from '@leyline/engine';
import type { TeamActorInputOption } from './types';
import {
  syncTeamActorStates,
  type ProjectionTargetSetMode,
  type SetEntry,
  type TeamActorLocalState,
  type TeamActorOptionInput,
} from './projection-options';

/** Manage target set constraint state (4pc / 2+2 / any) synced against available 5-star sets. */
export function useProjectionSetConstraint(
  sets: Ref<readonly SetEntry[]>,
  defaultSetId: Ref<string>,
  options?: { initialMode?: ProjectionTargetSetMode; withIcons?: boolean },
) {
  const setMode = ref<ProjectionTargetSetMode>(options?.initialMode ?? 'set4');
  const primarySetId = ref('');
  const secondSetId = ref('');

  const availableSets = computed(() => {
    const filtered = sets.value.filter(item => item.rarities.includes(5));
    return filtered.length ? filtered : sets.value;
  });

  const setPickerOptions = computed(() =>
    availableSets.value.map(item => (
      options?.withIcons
        ? { id: item.id, name: item.name, icon: item.id }
        : { id: item.id, name: item.name }
    )),
  );

  const setNameMap = computed(() => new Map(sets.value.map(item => [item.id, item.name])));

  watch(
    [defaultSetId, availableSets],
    ([nextDefault, list]) => {
      const validIds = new Set(list.map(item => item.id));
      const fallbackPrimary = (nextDefault && validIds.has(nextDefault)) ? nextDefault : (list[0]?.id ?? '');
      if (!primarySetId.value || (validIds.size > 0 && !validIds.has(primarySetId.value))) {
        primarySetId.value = fallbackPrimary;
      }
      const fallbackSecond = list.find(item => item.id !== primarySetId.value)?.id ?? fallbackPrimary;
      if (!secondSetId.value || (validIds.size > 0 && !validIds.has(secondSetId.value))) {
        secondSetId.value = fallbackSecond;
      }
    },
    { immediate: true },
  );

  const effectivePrimarySetId = computed(() => primarySetId.value || defaultSetId.value || availableSets.value[0]?.id || '');
  const effectiveSecondSetId = computed(() => secondSetId.value || effectivePrimarySetId.value);

  const hasValidSetConstraint = computed(() => {
    if (setMode.value === 'set4') return Boolean(effectivePrimarySetId.value);
    if (setMode.value === 'set22') return Boolean(effectivePrimarySetId.value && effectiveSecondSetId.value);
    return true;
  });

  function buildSetConstraint(): OptimizerSetConstraint {
    if (setMode.value === 'set4' && effectivePrimarySetId.value) {
      return { mode: 'set4', setId: effectivePrimarySetId.value };
    }
    if (setMode.value === 'set22' && effectivePrimarySetId.value && effectiveSecondSetId.value) {
      return { mode: 'set22', pairs: [[effectivePrimarySetId.value, effectiveSecondSetId.value]] };
    }
    return { mode: 'any' };
  }

  return {
    setMode,
    primarySetId,
    secondSetId,
    setPickerOptions,
    setNameMap,
    effectivePrimarySetId,
    effectiveSecondSetId,
    hasValidSetConstraint,
    buildSetConstraint,
  };
}

/** Manage included team actors and their optional target 4-piece set overrides. */
export function useProjectionTeamActors(
  teamActors: Ref<readonly TeamActorOptionInput[] | undefined>,
  sets: Ref<readonly SetEntry[]>,
) {
  const teamActorStates = ref<Record<string, TeamActorLocalState>>({});

  watch(
    () => [teamActors.value, sets.value] as const,
    ([actors, list]) => {
      teamActorStates.value = syncTeamActorStates(actors, list, teamActorStates.value);
    },
    { immediate: true, deep: true },
  );

  const teamActorList = computed(() =>
    (teamActors.value ?? []).map(actor => ({
      ...actor,
      state: teamActorStates.value[actor.actorId] ?? { included: true, targetSetId: '' },
    })),
  );

  const selectedTeamActors = computed<TeamActorInputOption[]>(() =>
    teamActorList.value
      .filter(item => item.state.included)
      .map(item => ({
        actorId: item.actorId,
        actorName: item.actorName,
        setConstraint: item.state.targetSetId ? { mode: 'set4', setId: item.state.targetSetId } : { mode: 'any' },
      })),
  );

  function setActorIncluded(actorId: string, included: boolean) {
    const current = teamActorStates.value[actorId] ?? { included: true, targetSetId: '' };
    teamActorStates.value[actorId] = { ...current, included };
  }

  function setActorTargetSet(actorId: string, targetSetId: string) {
    const current = teamActorStates.value[actorId] ?? { included: true, targetSetId: '' };
    teamActorStates.value[actorId] = { ...current, targetSetId };
  }

  return {
    teamActorList,
    selectedTeamActors,
    setActorIncluded,
    setActorTargetSet,
  };
}

function parsePercentBound(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const num = Number(trimmed);
  return Number.isFinite(num) && num > 0 ? num * 0.01 : undefined;
}

/** Shared minimum ER% and minimum Crit Rate% bound inputs for single-actor projection panels. */
export function useProjectionStatBounds() {
  const constraintsExpanded = ref(false);
  const minErInput = ref('');
  const minCrInput = ref('');

  function buildStatConstraints(): OptimizerStatConstraints | undefined {
    const minEnergyRecharge = parsePercentBound(minErInput.value);
    const minCritRate = parsePercentBound(minCrInput.value);
    if (minEnergyRecharge === undefined && minCritRate === undefined) return undefined;
    return {
      ...(minEnergyRecharge !== undefined ? { minEnergyRecharge } : {}),
      ...(minCritRate !== undefined ? { minCritRate } : {}),
    };
  }

  return {
    constraintsExpanded,
    minErInput,
    minCrInput,
    buildStatConstraints,
  };
}

/** Shared start mode, solver mode, and Monte Carlo trials configuration. */
export function useProjectionSolver(initialStartMode: FarmingStartMode = 'current-build') {
  const startMode = ref<FarmingStartMode>(initialStartMode);
  const solver = ref<FarmingSolverMode>('analytic');
  const trials = ref(600);

  return {
    startMode,
    solver,
    trials,
  };
}

interface ProjectionStalenessSlot {
  /** Current result value for this slot (`null` or `undefined` when empty). */
  result: () => unknown;
  /** Serialized form parameters governing this slot's result. */
  signature: () => string;
}

/**
 * Track per-slot dirty-state staleness between current form parameters and the snapshot
 * captured when each slot's last completed run started.
 *
 * Pending snapshots are committed only when a slot receives a new non-null result,
 * so cancelled/failed runs never corrupt existing clean snapshots and transient mode
 * switches never clear another slot's snapshot.
 */
export function useProjectionStaleness<K extends string>(
  slots: Record<K, ProjectionStalenessSlot>,
  activeSlot: Ref<K>,
  options?: {
    running?: Ref<boolean>;
    onCommit?: (slotKey: K) => void;
    onClear?: (slotKey: K) => void;
  },
) {
  const committedSignatures = shallowRef<Partial<Record<K, string>>>({});
  const pendingSignatures = new Map<K, string>();
  const slotKeys = Object.keys(slots) as K[];

  for (const key of slotKeys) {
    watch(
      slots[key].result,
      (next, prev) => {
        if (next !== null && next !== undefined) {
          if (next === prev) return;
          const committed = pendingSignatures.has(key)
            ? pendingSignatures.get(key)!
            : slots[key].signature();
          pendingSignatures.delete(key);
          committedSignatures.value = {
            ...committedSignatures.value,
            [key]: committed,
          };
          if (prev !== undefined) {
            options?.onCommit?.(key);
          }
          return;
        }
        if (prev !== null && prev !== undefined) {
          pendingSignatures.delete(key);
          if (key in committedSignatures.value) {
            const nextMap = { ...committedSignatures.value };
            delete nextMap[key];
            committedSignatures.value = nextMap;
          }
          options?.onClear?.(key);
        }
      },
      { immediate: true, flush: 'sync' },
    );
  }

  if (options?.running) {
    watch(options.running, (isRunning, wasRunning) => {
      if (wasRunning && !isRunning) {
        pendingSignatures.clear();
      }
    });
  }

  const isStale = computed(() => {
    const key = activeSlot.value;
    const slot = slots[key];
    if (!slot) return false;
    const result = slot.result();
    if (result === null || result === undefined) return false;
    const committed = committedSignatures.value[key];
    return committed !== undefined && committed !== slot.signature();
  });

  function capturePending(slotKey: K = activeSlot.value) {
    const slot = slots[slotKey];
    if (!slot) return;
    pendingSignatures.set(slotKey, slot.signature());
  }

  function clearPending(slotKey?: K) {
    if (slotKey !== undefined) {
      pendingSignatures.delete(slotKey);
    } else {
      pendingSignatures.clear();
    }
  }

  function resetSlot(slotKey: K) {
    pendingSignatures.delete(slotKey);
    if (slotKey in committedSignatures.value) {
      const nextMap = { ...committedSignatures.value };
      delete nextMap[slotKey];
      committedSignatures.value = nextMap;
    }
  }

  function resetAll() {
    pendingSignatures.clear();
    committedSignatures.value = {};
  }

  return {
    isStale,
    capturePending,
    clearPending,
    resetSlot,
    resetAll,
  };
}
