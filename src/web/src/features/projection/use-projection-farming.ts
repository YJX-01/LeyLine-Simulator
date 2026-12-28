import { computed, ref, watch, type Ref } from 'vue';
import {
  presetEnhanceStrategy,
  type EnhanceStrategyPreset,
  type FarmingChannelConfig,
  type FarmingEvolutionResult,
  type FarmingRoiCompareResult,
} from '@leyline/engine';
import type { ProjectionTaskFor } from './types';
import type { SetEntry, TeamActorOptionInput } from './projection-options';
import {
  useProjectionSetConstraint,
  useProjectionSolver,
  useProjectionStaleness,
  useProjectionStatBounds,
  useProjectionTeamActors,
} from './use-projection-target-form';

export interface EditableFarmingChannel {
  id: string;
  label: string;
  domainSetId: string;
  companionSetId: string;
  strongboxSetId: string;
  strategyPreset: EnhanceStrategyPreset;
  elixirEnabled: boolean;
}

export type EditableFarmingChannelPatch = Partial<Omit<EditableFarmingChannel, 'id'>>;

type FarmingScope = 'single' | 'team';
type FarmingSlotKey = 'evolution' | 'roi' | 'team-evolution' | 'team-roi';

type FarmingRunEmission =
  | { kind: 'evolution'; options: Omit<ProjectionTaskFor<'evolution'>, 'subkind' | 'document' | 'target' | 'actorId' | 'candidateSets' | 'inventory'> }
  | { kind: 'team-evolution'; options: Omit<ProjectionTaskFor<'team-evolution'>, 'subkind' | 'document' | 'target' | 'actorId' | 'candidateSets' | 'inventory'> }
  | { kind: 'roi'; options: Omit<ProjectionTaskFor<'roi'>, 'subkind' | 'document' | 'target' | 'actorId' | 'candidateSets' | 'inventory'> }
  | { kind: 'team-roi'; options: Omit<ProjectionTaskFor<'team-roi'>, 'subkind' | 'document' | 'target' | 'actorId' | 'candidateSets' | 'inventory'> };

const RESIN_PER_RUN = 20;
const AUTO_BASE_LABEL = '纯刷目标副本';

interface UseProjectionFarmingInputs {
  sets: Ref<readonly SetEntry[]>;
  defaultSetId: Ref<string>;
  canRun: Ref<boolean>;
  running: Ref<boolean>;
  isTeamMode: Ref<boolean>;
  teamActors: Ref<readonly TeamActorOptionInput[] | undefined>;
  evolutionResult: Ref<FarmingEvolutionResult | null>;
  teamEvolutionResult: Ref<FarmingEvolutionResult | null>;
  roiResult: Ref<FarmingRoiCompareResult | null>;
  teamRoiResult: Ref<FarmingRoiCompareResult | null>;
}

/**
 * Manage unified farming projection state (1 channel runs growth evolution; 2-3 channels run ROI
 * comparison automatically), team actor overrides, channel validation, and dirty staleness tracking.
 */
export function useProjectionFarming(inputs: UseProjectionFarmingInputs) {
  let nextChannelSeq = 2;
  const autoLabels = new Map<string, string>();

  const setForm = useProjectionSetConstraint(inputs.sets, inputs.defaultSetId);
  const teamForm = useProjectionTeamActors(inputs.teamActors, inputs.sets);
  const statBounds = useProjectionStatBounds();
  const solverForm = useProjectionSolver('current-build');

  const maxRuns = ref(180);
  const resinPerDay = ref(180);
  const lastRunModeByScope = ref<Record<FarmingScope, 'evolution' | 'roi' | null>>({
    single: null,
    team: null,
  });

  const channels = ref<EditableFarmingChannel[]>([
    {
      id: 'ch-1',
      label: '',
      domainSetId: '',
      companionSetId: '',
      strongboxSetId: '',
      strategyPreset: 'standard',
      elixirEnabled: false,
    },
  ]);

  watch(
    [inputs.defaultSetId, inputs.sets],
    ([nextDefault, list]) => {
      const validIds = new Set(list.map(item => item.id));
      const fallbackPrimary = (nextDefault && validIds.has(nextDefault)) ? nextDefault : (list[0]?.id ?? '');
      let changed = false;
      const nextChannels = channels.value.map(ch => {
        const domainSetId = (!ch.domainSetId || (validIds.size > 0 && !validIds.has(ch.domainSetId)))
          ? fallbackPrimary
          : ch.domainSetId;
        const companionSetId = (ch.companionSetId && validIds.size > 0 && !validIds.has(ch.companionSetId))
          ? ''
          : ch.companionSetId;
        const strongboxSetId = (ch.strongboxSetId && validIds.size > 0 && !validIds.has(ch.strongboxSetId))
          ? ''
          : ch.strongboxSetId;
        if (domainSetId === ch.domainSetId && companionSetId === ch.companionSetId && strongboxSetId === ch.strongboxSetId) {
          return ch;
        }
        changed = true;
        return { ...ch, domainSetId, companionSetId, strongboxSetId };
      });
      if (changed) channels.value = nextChannels;
    },
    { immediate: true },
  );

  const isCompareMode = computed(() => channels.value.length >= 2);
  const equivalentResin = computed(() => maxRuns.value * RESIN_PER_RUN);
  const equivalentDays = computed(() => (equivalentResin.value / Math.max(1, resinPerDay.value)).toFixed(1));
  const activeScope = computed<FarmingScope>(() => (inputs.isTeamMode.value ? 'team' : 'single'));

  const activeEvolutionResult = computed(() =>
    (inputs.isTeamMode.value ? inputs.teamEvolutionResult.value : inputs.evolutionResult.value) ?? null,
  );
  const activeRoiResult = computed(() =>
    (inputs.isTeamMode.value ? inputs.teamRoiResult.value : inputs.roiResult.value) ?? null,
  );

  const displayMode = computed<'evolution' | 'roi' | null>(() => {
    const hasEvo = Boolean(activeEvolutionResult.value?.points.length);
    const hasRoi = Boolean(activeRoiResult.value?.entries.length);
    const preferred = lastRunModeByScope.value[activeScope.value];
    if (preferred === 'roi' && hasRoi) return 'roi';
    if (preferred === 'evolution' && hasEvo) return 'evolution';
    if (isCompareMode.value && hasRoi) return 'roi';
    if (hasEvo) return 'evolution';
    if (hasRoi) return 'roi';
    return null;
  });

  const hasActiveResult = computed(() => displayMode.value !== null);

  function buildSignature(mode: 'evolution' | 'roi', team: boolean): string {
    return JSON.stringify({
      startMode: solverForm.startMode.value,
      solver: solverForm.solver.value,
      ...(solverForm.solver.value === 'monte-carlo' ? { trials: solverForm.trials.value } : {}),
      maxRuns: maxRuns.value,
      resinPerDay: resinPerDay.value,
      ...(team
        ? { actors: teamForm.selectedTeamActors.value }
        : {
            setMode: setForm.setMode.value,
            ...(setForm.setMode.value !== 'any' ? { primarySetId: setForm.effectivePrimarySetId.value } : {}),
            ...(setForm.setMode.value === 'set22' ? { secondSetId: setForm.effectiveSecondSetId.value } : {}),
            minEr: statBounds.minErInput.value.trim(),
            minCr: statBounds.minCrInput.value.trim(),
          }),
      channels: channels.value.map(ch => ({
        ...(mode === 'roi' ? { label: ch.label.trim() } : {}),
        domainSetId: ch.domainSetId,
        ...(team ? { companionSetId: ch.companionSetId } : {}),
        strongboxSetId: ch.strongboxSetId,
        strategyPreset: ch.strategyPreset,
        elixirEnabled: ch.elixirEnabled,
      })),
    });
  }

  const activeSlot = computed<FarmingSlotKey>(() => {
    const mode = displayMode.value ?? (isCompareMode.value ? 'roi' : 'evolution');
    if (inputs.isTeamMode.value) return mode === 'roi' ? 'team-roi' : 'team-evolution';
    return mode === 'roi' ? 'roi' : 'evolution';
  });

  function setLastRunModeForSlot(slotKey: FarmingSlotKey) {
    const scope: FarmingScope = slotKey.startsWith('team-') ? 'team' : 'single';
    const mode: 'evolution' | 'roi' = slotKey.endsWith('roi') ? 'roi' : 'evolution';
    lastRunModeByScope.value = {
      ...lastRunModeByScope.value,
      [scope]: mode,
    };
  }

  function clearLastRunModeForSlot(slotKey: FarmingSlotKey) {
    const scope: FarmingScope = slotKey.startsWith('team-') ? 'team' : 'single';
    const mode: 'evolution' | 'roi' = slotKey.endsWith('roi') ? 'roi' : 'evolution';
    if (lastRunModeByScope.value[scope] === mode) {
      lastRunModeByScope.value = {
        ...lastRunModeByScope.value,
        [scope]: null,
      };
    }
  }

  const staleness = useProjectionStaleness<FarmingSlotKey>(
    {
      evolution: {
        result: () => inputs.evolutionResult.value,
        signature: () => buildSignature('evolution', false),
      },
      roi: {
        result: () => inputs.roiResult.value,
        signature: () => buildSignature('roi', false),
      },
      'team-evolution': {
        result: () => inputs.teamEvolutionResult.value,
        signature: () => buildSignature('evolution', true),
      },
      'team-roi': {
        result: () => inputs.teamRoiResult.value,
        signature: () => buildSignature('roi', true),
      },
    },
    activeSlot,
    {
      running: inputs.running,
      onCommit: setLastRunModeForSlot,
      onClear: clearLastRunModeForSlot,
    },
  );

  const isStale = computed(() => hasActiveResult.value && staleness.isStale.value);

  const canStart = computed(() => {
    if (!inputs.canRun.value || inputs.running.value || channels.value.length === 0) return false;
    if (inputs.isTeamMode.value) {
      if (teamForm.selectedTeamActors.value.length === 0) return false;
    } else if (!setForm.hasValidSetConstraint.value) {
      return false;
    }
    return channels.value.every(ch => Boolean(ch.domainSetId));
  });

  function resolveChannelLabel(ch: EditableFarmingChannel, index: number): string {
    const trimmed = ch.label.trim();
    if (trimmed) return trimmed;
    const setName = setForm.setNameMap.value.get(ch.domainSetId);
    if (!isCompareMode.value && setName) return setName;
    return `方案 ${index + 1}`;
  }

  function addChannel() {
    if (channels.value.length >= 3 || inputs.running.value) return;
    const base = channels.value[0];
    const fallbackSetId = base?.domainSetId || setForm.effectivePrimarySetId.value;
    const nextIndex = channels.value.length;
    const nextList = channels.value.map((ch, idx) => {
      if (idx === 0 && nextIndex === 1 && !ch.label.trim()) {
        autoLabels.set(ch.id, AUTO_BASE_LABEL);
        return { ...ch, label: AUTO_BASE_LABEL };
      }
      return ch;
    });
    const newId = `ch-${nextChannelSeq++}`;
    const newLabel = nextIndex === 1 ? '目标副本+还圣奥迹' : '目标副本+祝圣之霜';
    autoLabels.set(newId, newLabel);
    nextList.push({
      id: newId,
      label: newLabel,
      domainSetId: fallbackSetId,
      companionSetId: base?.companionSetId ?? '',
      strongboxSetId: fallbackSetId,
      strategyPreset: base?.strategyPreset ?? 'standard',
      elixirEnabled: nextIndex >= 2,
    });
    channels.value = nextList;
  }

  function updateChannel(index: number, patch: EditableFarmingChannelPatch) {
    if (inputs.running.value) return;
    const current = channels.value[index];
    if (!current) return;
    if ('label' in patch) {
      autoLabels.delete(current.id);
    }
    const next = { ...current, ...patch };
    channels.value = channels.value.map((ch, idx) => (idx === index ? next : ch));
  }

  function removeChannel(index: number) {
    if (channels.value.length <= 1 || inputs.running.value) return;
    const removed = channels.value[index];
    if (removed) autoLabels.delete(removed.id);
    const nextList = channels.value.filter((_, idx) => idx !== index);
    if (nextList.length === 1) {
      const only = nextList[0];
      if (autoLabels.get(only.id) === only.label) {
        autoLabels.delete(only.id);
        nextList[0] = { ...only, label: '' };
      }
    }
    channels.value = nextList;
  }

  function resetScopeSnapshots() {
    if (inputs.isTeamMode.value) {
      staleness.resetSlot('team-evolution');
      staleness.resetSlot('team-roi');
      lastRunModeByScope.value = { ...lastRunModeByScope.value, team: null };
    } else {
      staleness.resetSlot('evolution');
      staleness.resetSlot('roi');
      lastRunModeByScope.value = { ...lastRunModeByScope.value, single: null };
    }
  }

  function buildChannelConfig(ch: EditableFarmingChannel, index: number): FarmingChannelConfig {
    const primary = ch.domainSetId;
    const isDistinctSet22 = !inputs.isTeamMode.value
      && setForm.setMode.value === 'set22'
      && Boolean(setForm.effectivePrimarySetId.value)
      && Boolean(setForm.effectiveSecondSetId.value)
      && setForm.effectivePrimarySetId.value !== setForm.effectiveSecondSetId.value;
    const companionSetId = inputs.isTeamMode.value
      ? (ch.companionSetId && ch.companionSetId !== primary ? ch.companionSetId : undefined)
      : isDistinctSet22
        ? (primary === setForm.effectivePrimarySetId.value
          ? setForm.effectiveSecondSetId.value
          : primary === setForm.effectiveSecondSetId.value
            ? setForm.effectivePrimarySetId.value
            : undefined)
        : undefined;
    return {
      id: ch.id,
      label: resolveChannelLabel(ch, index),
      domainSetId: primary,
      companionSetId,
      strongboxSetId: ch.strongboxSetId || undefined,
      elixirSchedule: ch.elixirEnabled ? { everyRuns: 90, slot: 'auto-weakest' } : undefined,
      strategy: presetEnhanceStrategy(ch.strategyPreset),
    };
  }

  function buildRunEmission(): FarmingRunEmission | null {
    if (!canStart.value) return null;
    const builtChannels = channels.value.map((ch, idx) => buildChannelConfig(ch, idx));
    const statConstraints = !inputs.isTeamMode.value ? statBounds.buildStatConstraints() : undefined;

    if (builtChannels.length === 1) {
      const channel = builtChannels[0];
      if (inputs.isTeamMode.value) {
        staleness.capturePending('team-evolution');
        return {
          kind: 'team-evolution',
          options: {
            actors: teamForm.selectedTeamActors.value,
            startMode: solverForm.startMode.value,
            solver: solverForm.solver.value,
            channel,
            maxRuns: maxRuns.value,
            resinPerDay: resinPerDay.value,
            trials: solverForm.trials.value,
          },
        };
      }
      staleness.capturePending('evolution');
      return {
        kind: 'evolution',
        options: {
          startMode: solverForm.startMode.value,
          solver: solverForm.solver.value,
          setConstraint: setForm.buildSetConstraint(),
          statConstraints,
          channel,
          maxRuns: maxRuns.value,
          resinPerDay: resinPerDay.value,
          trials: solverForm.trials.value,
        },
      };
    }

    const shared = {
      startMode: solverForm.startMode.value,
      solver: solverForm.solver.value,
      runs: maxRuns.value,
      resinPerDay: resinPerDay.value,
      channels: builtChannels,
      trials: solverForm.trials.value,
    };
    if (inputs.isTeamMode.value) {
      staleness.capturePending('team-roi');
      return {
        kind: 'team-roi',
        options: {
          actors: teamForm.selectedTeamActors.value,
          ...shared,
        },
      };
    }
    staleness.capturePending('roi');
    return {
      kind: 'roi',
      options: {
        setConstraint: setForm.buildSetConstraint(),
        statConstraints,
        ...shared,
      },
    };
  }

  return {
    ...setForm,
    ...teamForm,
    ...statBounds,
    ...solverForm,
    maxRuns,
    resinPerDay,
    channels,
    isCompareMode,
    equivalentResin,
    equivalentDays,
    activeEvolutionResult,
    activeRoiResult,
    displayMode,
    hasActiveResult,
    isStale,
    clearPending: staleness.clearPending,
    resetScopeSnapshots,
    canStart,
    addChannel,
    updateChannel,
    removeChannel,
    buildRunEmission,
  };
}
