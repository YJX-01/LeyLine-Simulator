import { toRaw } from 'vue';
import { syncReplacedActorSetBuffs } from '@leyline/engine';
import {
  createTalentRankReader,
  findBuildHit,
  type Build,
  type DamageCalculatorDocument,
  type Project,
} from '@leyline/schema';
import type { AccountArtifact, AccountCharacter } from '../../domain/account/account';
import { calculationArtifact, resolveBuildEquipment } from '../../domain/account/build-snapshot';
import { collectEquippedOutsideTeamIds, forceExpectedCritProject } from '../../domain/analysis/optimization';
import type { OptimizationCandidateView } from '../../domain/analysis/types';
import { calculatorHitChoices, calculatorHitElement, calculatorOnFieldActor, resolveDamagePresentation } from '../../domain/calculator';
import { damageFamilyLabel } from '../../domain/shared/workbench-labels';
import { resolveDamageRecordIdsInRange, resolveSelectedDamageRecordIds } from '../../domain/timeline';
import type { TimelineTimeRange } from '../../stores/axis/axis-editor';
import type { TimelineAnalysisScope } from '../../stores/workspace/calculator-session';

type DocumentTimelineRecord = DamageCalculatorDocument['project']['timeline'][number];
type DocumentActor = DamageCalculatorDocument['project']['candidate']['actors'][number];

function cloneRawDocument(doc: DamageCalculatorDocument): DamageCalculatorDocument {
  return JSON.parse(JSON.stringify(toRaw(doc))) as DamageCalculatorDocument;
}

export function deriveSavedDamageContext(
  doc: DamageCalculatorDocument,
  record: DocumentTimelineRecord | undefined,
  owner: DocumentActor | undefined,
  activeActor: DocumentActor | undefined,
) {
  const queryCharacter = owner?.build?.character;
  const standalone = !record?.damage?.hit.hitId ? record?.reactionEvent : undefined;
  let selectedLabel = '';
  if (standalone) {
    selectedLabel = damageFamilyLabel(standalone.family);
  } else if (record?.damage?.hit.hitId && queryCharacter) {
    const choices = calculatorHitChoices(
      queryCharacter,
      owner?.build,
      createTalentRankReader(doc.project.candidate.actors),
      queryCharacter.metadata.calculator,
      doc.project.candidate.actors,
      owner?.id,
    );
    const matched = choices.find(choice =>
      choice.ref.definition.group === record.damage!.hit.definition.group
      && choice.ref.definition.namespace === record.damage!.hit.definition.namespace
      && choice.ref.definition.id === record.damage!.hit.definition.id
      && choice.hitId === record.damage!.hit.hitId,
    );
    if (matched) {
      const name = matched.alias && matched.alias !== matched.name ? `${matched.alias}（${matched.name}）` : matched.name;
      selectedLabel = `${matched.code} ${name}`;
    } else {
      selectedLabel = findBuildHit(owner?.build, record.damage.hit)?.hit.name ?? '';
    }
  }
  const roleName = queryCharacter?.identity.name
    ?? owner?.name
    ?? activeActor?.build?.character.identity.name
    ?? activeActor?.name;
  return {
    selectedLabel,
    roleName,
    teamName: doc.team?.name,
    standalone,
  };
}

export function resolveActiveAccountCharacter(
  characters: readonly AccountCharacter[],
  linkedId: string | undefined,
  baseCharacterId: string | undefined,
  roleName: string | undefined,
): AccountCharacter | undefined {
  if (linkedId) {
    const linked = characters.find(entry => entry.id === linkedId);
    if (linked) return linked;
  }
  if (baseCharacterId) {
    const matched = characters.find(
      entry => (entry.build?.character.id ?? entry.showcase?.build.character.id ?? entry.id) === baseCharacterId,
    );
    if (matched) return matched;
  }
  if (roleName) return characters.find(entry => entry.name === roleName);
  return undefined;
}

export function collectEquippedByOthersIds(
  characters: readonly AccountCharacter[],
  selfId: string | undefined,
  selfCharId: string | undefined,
): string[] {
  const ids = new Set<string>();
  for (const character of characters) {
    const entryCharId = character.build?.character.id ?? character.showcase?.build.character.id ?? character.id;
    if ((selfId && character.id === selfId) || (selfCharId && entryCharId === selfCharId)) continue;
    for (const artifactId of Object.values(character.equipment)) {
      if (artifactId) ids.add(artifactId);
    }
  }
  return [...ids];
}

export async function buildCandidateBuild(
  baseBuild: Build,
  pieces: OptimizationCandidateView['pieces'],
  accountArtifacts: readonly AccountArtifact[],
  accountId: string,
): Promise<Build> {
  const rawBase = JSON.parse(JSON.stringify(toRaw(baseBuild))) as Build;
  const calcArtifacts: Build['artifacts'] = [];
  for (const piece of pieces) {
    if (!piece.real) throw new Error('候选取件缺少数值属性记录。');
    const source = accountArtifacts.find(entry => entry.id === piece.id) ?? piece;
    calcArtifacts.push(calculationArtifact(toRaw(source.real!), accountId));
  }
  const resolved = await resolveBuildEquipment(calcArtifacts, { sets: rawBase.sets });
  const nextBuild: Build = {
    ...rawBase,
    artifacts: resolved.artifacts,
    sets: resolved.sets,
  };
  delete nextBuild.theoreticalSetSlots;
  return nextBuild;
}

export function createCandidateComparisonDocument(
  doc: DamageCalculatorDocument,
  nextBuild: Build,
): DamageCalculatorDocument {
  const rawDoc = cloneRawDocument(doc);
  const baselineProject = cloneRawDocument(doc).project;
  return {
    ...rawDoc,
    project: {
      ...rawDoc.project,
      candidate: {
        ...rawDoc.project.candidate,
        actors: rawDoc.project.candidate.actors.map(actor =>
          actor.id === doc.actorId ? { ...actor, build: nextBuild } : actor,
        ),
      },
    },
    baseline: baselineProject,
  };
}

export function nextUniqueLoadoutName(baseName: string, existingNames: ReadonlySet<string>): string {
  let finalName = baseName;
  let suffix = 2;
  while (existingNames.has(finalName)) {
    finalName = `${baseName} (${suffix++})`;
  }
  return finalName;
}

export { collectEquippedOutsideTeamIds, forceExpectedCritProject };

/** Return whether a timeline damage/reaction record was authored in a non-expected crit mode. */
export function recordNeedsExpectedReeval(
  project: Project,
  record: DocumentTimelineRecord,
): boolean {
  if (record.damage) {
    if (record.damage.crit === 'expected' || record.damage.crit === null) return false;
    const build = project.candidate.actors.find(entry => entry.id === record.actor)?.build;
    if (findBuildHit(build, record.damage.hit)?.hit.critical === 'always') return false;
    return true;
  }
  if (record.reactionEvent) {
    return record.reactionEvent.contributors.some(owner => owner.crit !== 'expected');
  }
  return false;
}

/** Build resolved `Build` snapshots for every actor included in a timeline optimization candidate. */
export async function buildTimelineCandidateBuilds(
  project: Project,
  candidate: OptimizationCandidateView,
  accountArtifacts: readonly AccountArtifact[],
  accountId: string,
): Promise<Map<string, Build>> {
  const actorChoices = candidate.actors?.length
    ? candidate.actors.map(entry => ({ actorId: entry.actorId, pieces: entry.pieces }))
    : [];
  const nextBuilds = new Map<string, Build>();
  for (const choice of actorChoices) {
    const baseBuild = project.candidate.actors.find(entry => entry.id === choice.actorId)?.build;
    if (!baseBuild) continue;
    nextBuilds.set(
      choice.actorId,
      await buildCandidateBuild(baseBuild, choice.pieces, accountArtifacts, accountId),
    );
  }
  return nextBuilds;
}

/** Apply optimized builds onto a mutable timeline project draft and sync changed artifact-set buffs. */
export function applyTimelineCandidateBuildsToDraft(
  draft: Project,
  nextBuildsByActorId: ReadonlyMap<string, Build>,
): void {
  const replacedActors: { actorId: string; origBuild: Build; nextBuild: Build }[] = [];
  for (const actor of draft.candidate.actors) {
    const nextBuild = nextBuildsByActorId.get(actor.id);
    if (!nextBuild || !actor.build) continue;
    replacedActors.push({ actorId: actor.id, origBuild: actor.build, nextBuild });
    actor.build = nextBuild;
    delete actor.accountSnapshot;
  }

  if (draft.buffs !== undefined && replacedActors.length > 0) {
    const syncedBuffs = syncReplacedActorSetBuffs(draft, draft, replacedActors);
    if (syncedBuffs !== undefined) {
      draft.buffs = syncedBuffs;
    }
  }
}

/** Build a cloned preview Project for comparing a timeline optimization candidate before applying. */
export function createTimelinePreviewProject(
  project: Project,
  nextBuildsByActorId: ReadonlyMap<string, Build>,
): Project {
  const cloned = JSON.parse(JSON.stringify(toRaw(project))) as Project;
  applyTimelineCandidateBuildsToDraft(cloned, nextBuildsByActorId);
  return cloned;
}

/** Build timeline damage record ID lists for each scope option (`selection`, `time-range`, `objective`, `all`). */
export function resolveTimelineScopeRecordIds(
  project: Project | undefined,
  selectedIds: readonly string[],
  pinnedIds: readonly string[] = [],
  timeRange: TimelineTimeRange | null = null,
): Record<TimelineAnalysisScope, string[]> {
  if (!project) return { selection: [], 'time-range': [], objective: [], all: [] };
  const allIds = resolveSelectedDamageRecordIds(
    project,
    project.timeline.filter(entry => entry.kind === 'damage').map(entry => entry.id),
  );
  const liveSelectedIds = resolveSelectedDamageRecordIds(project, selectedIds);
  const selectionIds = selectedIds.length > 0
    ? liveSelectedIds
    : resolveSelectedDamageRecordIds(project, pinnedIds);
  const rangeIds = resolveDamageRecordIdsInRange(project, timeRange);
  const objectiveIds = project.objective.damageIds
    ? resolveSelectedDamageRecordIds(project, project.objective.damageIds)
    : allIds;
  return {
    selection: selectionIds,
    'time-range': rangeIds,
    objective: objectiveIds,
    all: allIds,
  };
}

/** Compute the maximum timestamp across timeline records and buff intervals for range controls. */
export function computeTimelineDurationBoundsMs(project: Project | undefined): number {
  if (!project) return 0;
  let maxMs = 0;
  for (const rec of project.timeline) maxMs = Math.max(maxMs, rec.timeMs);
  for (const buff of project.buffs ?? []) maxMs = Math.max(maxMs, buff.endMs);
  return maxMs;
}

/** Resolve visual tone/element presentation for a calculator damage entry. */
export function resolveCalculatorVisual(
  doc: DamageCalculatorDocument | undefined,
  record: DocumentTimelineRecord | undefined,
  owner: DocumentActor | undefined,
  request: NonNullable<DocumentTimelineRecord['damage']>,
  selected: ReturnType<typeof findBuildHit>,
  standalone: DocumentTimelineRecord['reactionEvent'],
  real: Parameters<typeof resolveDamagePresentation>[0]['real'],
) {
  let resolvedElement = standalone?.element ?? selected?.hit.element;
  if (!standalone && selected && doc && owner) {
    const timeMs = record?.timeMs ?? 0;
    if (selected.hit.coordinated) {
      const dealer = calculatorOnFieldActor(doc.project, request, timeMs, record?.id);
      resolvedElement = dealer?.build?.character.identity.element ?? dealer?.element ?? resolvedElement;
    } else {
      resolvedElement = calculatorHitElement(doc.project, request, selected, owner.id, timeMs, record?.id) ?? resolvedElement;
    }
  }
  return resolveDamagePresentation({ element: resolvedElement, reaction: request.reaction, real, standalone });
}
