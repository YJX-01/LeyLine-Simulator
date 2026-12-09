import { toRaw } from 'vue';
import {
  createTalentRankReader,
  findBuildHit,
  type Build,
  type DamageCalculatorDocument,
} from '@leyline/schema';
import type { AccountArtifact, AccountCharacter } from '../../domain/account/account';
import { calculationArtifact, resolveBuildEquipment } from '../../domain/account/build-snapshot';
import type { OptimizationCandidateView } from '../../domain/analysis/types';
import { calculatorHitChoices } from '../../domain/calculator';
import { damageFamilyLabel } from '../../domain/shared/workbench-labels';

type DocumentTimelineRecord = DamageCalculatorDocument['project']['timeline'][number];
type DocumentActor = DamageCalculatorDocument['project']['candidate']['actors'][number];

export function cloneRawDocument(doc: DamageCalculatorDocument): DamageCalculatorDocument {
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
