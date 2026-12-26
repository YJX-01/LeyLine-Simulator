import { clonePlain, syncReplacedActorSetBuffs } from '@leyline/engine';
import type { Build, DamageCalculatorDocument, Project, StatKey } from '@leyline/schema';
import type { AccountArtifact, AccountCharacter, LocalAccount } from '../../domain/account/account';
import { applyAccountArtifact } from '../../domain/account/account-presentation';
import { buildRollBasis } from '../../domain/account/effective-roll-basis';
import {
  applyTimelineCandidateBuildsToDraft,
  buildCandidateBuild,
  nextUniqueLoadoutName,
} from '../../domain/analysis/target-derivation';
import { useAccountStore } from '../../stores/account/account';
import { useArtifactCombinationsStore } from '../../stores/library/artifact-combinations';
import { useCharacterLoadoutsStore } from '../../stores/library/character-loadouts';
import {
  useCalculatorSessionStore,
  type CalculatorSessionSnapshot,
} from '../../stores/workspace/calculator-session';
import { useToastStore } from '../../stores/workspace/toast';

interface ArtifactWritebackCalculatorInput {
  targetBuild: Build;
  actorId: string;
  pieces: readonly AccountArtifact[];
  inventory?: readonly AccountArtifact[];
  inventoryAccountId?: string;
  isTimelineSource?: boolean;
  isViewingSaved?: boolean;
  liveSnapshot?: CalculatorSessionSnapshot;
  activeDocument?: DamageCalculatorDocument;
  timelineProject?: Project;
  isStillCurrent?: () => boolean;
}

interface ArtifactWritebackCombinationInput {
  items: readonly AccountArtifact[];
  effectiveStats: readonly StatKey[];
  referenceName: string;
  targetBuild?: Build;
  alias?: string;
}

interface ArtifactWritebackLoadoutInput {
  character: AccountCharacter;
  pieces: readonly AccountArtifact[];
  baseName: string;
  extraUsedNames?: ReadonlySet<string>;
}

interface ArtifactWritebackTimelineCommand {
  command: (mutate: (draft: Project) => void, options?: { skipSpawn?: boolean }) => void;
}

interface ArtifactWritebackInventoryInput {
  items: readonly AccountArtifact[];
  onCommit?: (nextAccount: LocalAccount) => void;
}

type ArtifactWritebackDeps = {
  account?: ReturnType<typeof useAccountStore>;
  combinations?: ReturnType<typeof useArtifactCombinationsStore>;
  loadouts?: ReturnType<typeof useCharacterLoadoutsStore>;
  calculatorSession?: ReturnType<typeof useCalculatorSessionStore>;
  toast?: ReturnType<typeof useToastStore>;
};

const DEFAULT_EFFECTIVE_STATS: readonly StatKey[] = [
  'critRate',
  'critDamage',
  'attackPercent',
  'elementalMastery',
  'energyRecharge',
];

function buildCalculatorImportDocument(
  actorId: string,
  targetBuild: Build,
  nextBuild: Build,
  activeDocument?: DamageCalculatorDocument,
  timelineProject?: Project,
): DamageCalculatorDocument {
  if (activeDocument) {
    const cloned = clonePlain(activeDocument);
    delete cloned.baseline;
    cloned.project = {
      ...cloned.project,
      candidate: {
        ...cloned.project.candidate,
        actors: cloned.project.candidate.actors.map(actor =>
          actor.id === actorId ? { ...actor, build: nextBuild } : actor,
        ),
      },
    };
    return cloned;
  }
  if (timelineProject) {
    const clonedProject = clonePlain(timelineProject);
    clonedProject.candidate = {
      ...clonedProject.candidate,
      actors: clonedProject.candidate.actors.map(actor => {
        if (actor.id !== actorId) return actor;
        const updated = { ...actor, build: nextBuild };
        delete updated.accountSnapshot;
        return updated;
      }),
    };
    if (clonedProject.buffs !== undefined) {
      const syncedBuffs = syncReplacedActorSetBuffs(clonedProject, clonedProject, [
        { actorId, origBuild: targetBuild, nextBuild },
      ]);
      if (syncedBuffs !== undefined) clonedProject.buffs = syncedBuffs;
    }
    const recordId = clonedProject.timeline.find(entry => entry.kind === 'damage' && entry.actor === actorId)?.id;
    return {
      kind: 'damage-calculator',
      project: clonedProject,
      actorId,
      ...(recordId ? { recordId } : {}),
    };
  }
  throw new Error('请先在伤害计算或时间轴中选择有效目标。');
}

/**
 * Shared explicit artifact writeback actions (apply to calculator/timeline, save as combination,
 * save as character loadout, or add generated artifacts to inventory) for optimizer and projection views.
 */
export function useArtifactWriteback(deps?: ArtifactWritebackDeps) {
  const account = deps?.account ?? useAccountStore();
  const combinations = deps?.combinations ?? useArtifactCombinationsStore();
  const loadouts = deps?.loadouts ?? useCharacterLoadoutsStore();
  const calculatorSession = deps?.calculatorSession ?? useCalculatorSessionStore();
  const toast = deps?.toast ?? useToastStore();

  async function applyPiecesToCalculator(
    input: ArtifactWritebackCalculatorInput,
  ): Promise<'applied' | 'imported' | 'stale'> {
    const nextBuild = await buildCandidateBuild(
      input.targetBuild,
      input.pieces,
      input.inventory ?? [],
      input.inventoryAccountId ?? '',
    );
    if (input.isStillCurrent && !input.isStillCurrent()) return 'stale';
    if (!input.isTimelineSource && !input.isViewingSaved && input.liveSnapshot) {
      if (input.liveSnapshot.accountId !== account.account.id) return 'stale';
      calculatorSession.requestApplyBuild(input.liveSnapshot.accountId, nextBuild);
      return 'applied';
    }
    const importDoc = buildCalculatorImportDocument(
      input.actorId,
      input.targetBuild,
      nextBuild,
      input.isTimelineSource ? undefined : input.activeDocument,
      input.timelineProject,
    );
    calculatorSession.requestImport(account.account.id, importDoc);
    return 'imported';
  }

  function applyBuildsToTimeline(
    axisStore: ArtifactWritebackTimelineCommand,
    nextBuilds: ReadonlyMap<string, Build>,
  ): number {
    if (!nextBuilds.size) return 0;
    axisStore.command(draft => applyTimelineCandidateBuildsToDraft(draft, nextBuilds), { skipSpawn: true });
    return nextBuilds.size;
  }

  function saveCombination(input: ArtifactWritebackCombinationInput) {
    const items = input.items.filter(item => Boolean(item.real));
    const stats = input.effectiveStats.length ? [...input.effectiveStats] : [...DEFAULT_EFFECTIVE_STATS];
    const basis = input.targetBuild ? buildRollBasis(input.targetBuild) : undefined;
    return combinations.save(
      account.account,
      items,
      stats,
      input.referenceName,
      input.alias ?? '',
      undefined,
      undefined,
      basis,
    );
  }

  function saveLoadout(input: ArtifactWritebackLoadoutInput): string {
    const equipment: AccountCharacter['equipment'] = { ...input.character.equipment };
    for (const piece of input.pieces) equipment[piece.slot] = piece.id;
    const updatedCharacter: AccountCharacter = { ...input.character, equipment };
    const existingNames = new Set(
      loadouts.loadouts
        .filter(entry => entry.accountId === account.account.id && entry.characterId === input.character.id)
        .map(entry => entry.name),
    );
    if (input.extraUsedNames) {
      for (const name of input.extraUsedNames) existingNames.add(name);
    }
    const finalName = nextUniqueLoadoutName(input.baseName, existingNames);
    loadouts.save(finalName, account.account, updatedCharacter);
    return finalName;
  }

  function addArtifactsToInventory(input: ArtifactWritebackInventoryInput): number {
    const draft = clonePlain(account.account);
    let added = 0;
    for (const item of input.items) {
      if (!item.real) continue;
      const cloned = clonePlain(item);
      delete cloned.inventoryId;
      applyAccountArtifact(draft, cloned);
      added++;
    }
    if (added > 0) {
      if (input.onCommit) input.onCommit(draft);
      else account.commitEdit(draft);
    }
    return added;
  }

  return {
    applyPiecesToCalculator,
    applyBuildsToTimeline,
    saveCombination,
    saveLoadout,
    addArtifactsToInventory,
    toast,
  };
}
