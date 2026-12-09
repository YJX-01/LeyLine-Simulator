import { DEFAULT_COMBAT_BASELINE, damageCalculatorSchema, definitionKey, matchingSceneHits, projectSchema, type AccountCharacter, type AxisRequest, type Build, type DamageCalculatorDocument, type DamageRequest, type Enemy, type LocalAccount, type Project, type SceneHitRequest } from '@leyline/schema';
import { APP_VERSION } from '@leyline/schema/version';
import { readWorkbenchDocument } from '../../shared/content-document';
import { fileSignature } from '../../shared/file-signature';
import { syncBuildBuiltinDefinitions, syncCalculatorDocumentBuiltins } from '../../workbench/action-states-hydration';
import { addActorFromBuild } from '../../workbench/real-project';
import { withoutAutoExpand } from '../hits/conditions';
import { createEmptyProject, nextRecordId, pruneObsoleteProjectFacts } from '../../workbench/workbench-project';
import { accountSlotLabels, cloneAccount, type AccountArtifact, type AccountSlot } from '../../account/account';
import { calculationArtifact, physicalArtifact, resolveBuildEquipment } from '../../account/build-snapshot';
import { matchingInventoryArtifact, orderedArtifactContent } from '../../account/showcase-inventory';
import { prepareStructuredBuilds } from '@leyline/engine';
export { addCalculatorCapture, calculatorCritProject, prepareCalculatorEvaluationProject, reconcileCalculatorHitState } from './evaluation-project';
export { syncCalculatorDocumentBuiltins } from '../../workbench/action-states-hydration';

/** Read wearing references even when Mona supplied no cultivation/weapon build. Never borrow a showcase. */
export async function readCalculatorSource(account: LocalAccount, characterId: string, kind: 'local' | 'showcase') {
  const entry = account.characters.find(character => character.id === characterId);
  if (!entry) throw new Error('所选角色已不存在。');
  const character: AccountCharacter = JSON.parse(JSON.stringify(entry));
  if (kind === 'showcase') {
    if (!character.showcase) throw new Error('所选来源没有展柜配装。');
    character.build = (await syncBuildBuiltinDefinitions(character.showcase.build)).build;
    character.equipment = {};
    return { character, equipment: undefined };
  }
  const artifacts: Build['artifacts'] = Object.entries(character.equipment).map(([slot, id]) => {
    const item = account.artifacts.find(item => item.id === id);
    if (!item?.real || item.mona?.setIdentityPending || item.slot !== slot) throw new Error('本地装备的数值或套装身份待补全。');
    return calculationArtifact(JSON.parse(JSON.stringify(item.real)), item.inventoryId === null ? undefined : account.id);
  });
  if (character.build) {
    character.build = (await syncBuildBuiltinDefinitions(character.build)).build;
  }
  const equipment = await resolveBuildEquipment(artifacts, character.build);
  if (character.build) Object.assign(character.build, equipment);
  return { character, equipment };
}

/** Present independent calculation snapshots in the shared character editor. */
export function calculatorSnapshotDraft(account: LocalAccount, build: Build, preferredCharacterId?: string) {
  const current = (preferredCharacterId ? account.characters.find(entry => entry.id === preferredCharacterId) : undefined)
    ?? account.characters.find(entry => {
      const definition = entry.build?.character ?? entry.showcase?.build.character;
      return definition ? definition.id === build.character.id && definition.namespace === build.character.namespace
        : build.character.namespace === 'builtin' && entry.name === build.character.identity.name;
    });
  const draft = cloneAccount(account);
  const character: AccountCharacter = {
    ...current, id: current?.id ?? crypto.randomUUID(), name: build.character.identity.name,
    attack: 0, weapon: build.weapon?.name ?? '', equipment: {}, build,
  };
  for (const piece of build.artifacts) {
    const snapshot: AccountArtifact = {
      id: piece.id, slot: piece.slot, real: physicalArtifact(piece), attack: 0,
      name: `${build.sets.find(set => set.id === piece.setId)?.name ?? '圣遗物'} ${accountSlotLabels[piece.slot]}`,
    };
    const local = piece.inventory?.accountId === account.id
      ? draft.artifacts.find(item => item.id === piece.inventory?.itemId) : undefined;
    if (local?.real && local.inventoryId !== null && !local.mona?.setIdentityPending
      && orderedArtifactContent(local, build.artifactMain) === orderedArtifactContent(snapshot, build.artifactMain)) {
      character.equipment[piece.slot] = local.id;
    } else {
      const id = crypto.randomUUID();
      draft.artifacts.push({ ...snapshot, id, real: { ...snapshot.real!, id }, inventoryId: null });
      character.equipment[piece.slot] = id;
    }
  }
  if (current) draft.characters[draft.characters.findIndex(entry => entry.id === current.id)] = character;
  else draft.characters.push(character);
  return { account: draft, character };
}

/** Hide false unstored badges in snapshot details when an equivalent inventory artifact exists locally. */
export function displaySnapshotArtifact(
  item: AccountArtifact,
  account: LocalAccount,
  main?: Build['artifactMain'],
  wornId?: string,
): AccountArtifact {
  if (item.inventoryId === null && matchingInventoryArtifact(account, item, main, wornId)) {
    return { ...item, inventoryId: undefined };
  }
  return item;
}

/** Relink matching local inventory artifacts and prune redundant detached copies before saving a snapshot locally. */
export function relinkSnapshotInventory(
  draft: LocalAccount,
  characterId: string,
  main?: Build['artifactMain'],
  preferredEquipment?: Partial<Record<AccountSlot, string>>,
): void {
  const entry = draft.characters.find(candidate => candidate.id === characterId);
  if (!entry) return;
  const removedIds = new Set<string>();
  for (const [slot, id] of Object.entries(entry.equipment) as [AccountSlot, string][]) {
    const item = draft.artifacts.find(candidate => candidate.id === id);
    if (!item || item.inventoryId !== null) continue;
    const matched = matchingInventoryArtifact(draft, item, main, preferredEquipment?.[slot]);
    if (!matched) continue;
    entry.equipment[slot] = matched.id;
    removedIds.add(item.id);
  }
  if (!removedIds.size) return;
  const stillReferenced = new Set(draft.characters.flatMap(candidate => Object.values(candidate.equipment)));
  draft.artifacts = draft.artifacts.filter(candidate => !removedIds.has(candidate.id) || stillReferenced.has(candidate.id));
}

/** Resolve a detached character draft into a standalone Build, keeping local inventory links only when unchanged. */
export async function resolveSnapshotDraftBuild(
  draft: LocalAccount,
  snapshot: LocalAccount,
  characterId: string,
  owner: LocalAccount,
): Promise<Build> {
  const { character: resolved } = await readCalculatorSource(draft, characterId, 'local');
  const build = resolved.build!;
  const before = snapshot.characters.find(entry => entry.id === characterId);
  build.artifacts = build.artifacts.map(piece => {
    const previous = before?.build?.artifacts.find(artifact => artifact.slot === piece.slot);
    const initialItem = snapshot.artifacts.find(item => item.id === before?.equipment[piece.slot]);
    const currentItem = owner.artifacts.find(item => item.id === piece.id);
    if (piece.id === initialItem?.id && previous && fileSignature(initialItem.real) === fileSignature(physicalArtifact(piece))) return previous;
    return fileSignature(currentItem?.real) === fileSignature(physicalArtifact(piece)) ? piece : { ...piece, inventory: null };
  });
  return build;
}

/**
 * A user-selected single query built on the same shell-less native Project + combatBaseline model as the timeline.
 * Never expands an action into an attack sequence.
 */
export function createDamageCalculation(build: Build, damage: DamageRequest, enemy: Enemy): DamageCalculatorDocument {
  const project = createEmptyProject();
  project.combatBaseline = { ...DEFAULT_COMBAT_BASELINE };
  project.buffs = [];
  project.enemy = enemy;
  const actorId = addActorFromBuild(project, build);
  damage = { ...damage, ...(damage.facts ? { facts: damage.facts.map(row => row.subject.kind === 'actor' && row.subject.id === 'owner'
    ? { ...row, subject: { kind: 'actor', id: actorId } } : row) } : {}) };
  const recordId = nextRecordId(project);
  project.timeline.push({ id: recordId, actor: actorId, timeMs: 0, order: 0, kind: 'damage', damage });
  return damageCalculatorSchema.parse({ schemaVersion: APP_VERSION, kind: 'damage-calculator', project, actorId, recordId });
}

export function calculatorSceneHits(project: Project | undefined) {
  const choices = new Map((project?.sceneEffects ?? []).filter(({ definition }) => definition.hits?.length)
    .map(({ definition }) => [definitionKey(definition), definition]));
  return [...choices.values()];
}

export function addCalculatorSceneHit(project: Project, actorId: string, scene: SceneHitRequest['scene'], timeMs: number, replaceId?: string) {
  const previous = project.timeline.find(record => record.id === replaceId);
  if (replaceId && (!previous || previous.kind !== 'damage' || previous.actor !== actorId)) throw new Error('场景冲击的计算记录已失效。');
  if (!matchingSceneHits(project.sceneEffects, scene).length) throw new Error('请先选择对应难度的场景效果。');
  const id = previous?.id ?? nextRecordId(project);
  const shellDefId = project.definitions.some(def => def.id === `${actorId}-real-damage`) ? `${actorId}-real-damage` : undefined;
  const record: Project['timeline'][number] = {
    id, actor: actorId, timeMs, order: previous?.order ?? Math.max(-1, ...project.timeline.map(entry => entry.order)) + 1,
    kind: 'damage', ...(shellDefId ? { definition: shellDefId } : {}),
    sceneHit: { scene, elementLevelCo: 1, triggered: true, targetHit: true },
  };
  project.timeline = previous ? project.timeline.map(entry => entry.id === id ? record : entry) : [...project.timeline, record];
  if (!previous && project.objective.damageIds) project.objective.damageIds.push(id);
  return id;
}

export function calculatorRequest(input: DamageCalculatorDocument, taskId: number): AxisRequest {
  const document = damageCalculatorSchema.parse(input);
  for (const project of [document.project, ...document.baseline ? [document.baseline] : []]) {
    const prepared = prepareStructuredBuilds(project.candidate.actors.map(({ id, build, element }) => ({ id, build, element })), project.reactionRules, project.sceneEffects);
    if (!prepared.ok) throw new Error(prepared.diagnostics.map(diagnostic => diagnostic.message).join('；'));
  }
  return calculatorWorkerRequest(document, taskId);
}

/** The Worker prepares and validates the team when evaluating. File imports are checked before installation. */
export function calculatorWorkerRequest(document: DamageCalculatorDocument, taskId: number): AxisRequest {
  if (!document.baseline) return { taskId, session: 1, revision: taskId, project: withoutAutoExpand(document.project) };
  const baseline = withoutAutoExpand(document.baseline);
  for (const key of ['timeline', 'buffs', 'conditions', 'enemy', 'combatStates', 'sceneEffects', 'reactionRules', 'actionStates', 'objective', 'effectRevisions', 'definitions'] as const) {
    if (JSON.stringify(baseline[key]) !== JSON.stringify(document.project[key])) throw new Error('同轴比较须保留基准的记录、条件与定义，请先结束对照。');
  }
  if (baseline.candidate.actors.length !== document.project.candidate.actors.length) throw new Error('比较队员已变化。');
  const replacements = document.project.candidate.actors.flatMap(actor => {
    const before = baseline.candidate.actors.find(entry => entry.id === actor.id);
    if (before && !before.build && !actor.build && before.element === actor.element) return [];
    if (!before?.build || !actor.build || actor.build.character.id !== before.build.character.id) throw new Error('比较须使用同一角色的完整配装。');
    return [{ actorId: actor.id, build: actor.build }];
  });
  return { taskId, session: 1, revision: taskId, project: baseline, candidates: [{ id: 'calculator-candidate', name: '当前候选', replacements }] };
}

export function parseDamageCalculator(content: string): DamageCalculatorDocument {
  if (new TextEncoder().encode(content).byteLength > 8 * 1024 * 1024) throw new Error('计算文件超过8 MiB。');
  return readWorkbenchDocument('damage-calculator', JSON.parse(content), data => {
    if (data && typeof data === 'object' && 'project' in data) {
      const doc = data as Partial<DamageCalculatorDocument>;
      if (doc.project?.candidate?.actors && Array.isArray(doc.project.timeline)) pruneObsoleteProjectFacts(doc.project);
      if (doc.baseline?.candidate?.actors && Array.isArray(doc.baseline.timeline)) pruneObsoleteProjectFacts(doc.baseline);
    }
    const document = damageCalculatorSchema.parse(data);
    calculatorRequest(document, 0);
    return document;
  }, content);
}

/** Parse a calculation file and automatically align all built-in definitions to the latest catalog. */
export async function openDamageCalculatorFile(content: string): Promise<DamageCalculatorDocument> {
  const parsed = parseDamageCalculator(content);
  const { document } = await syncCalculatorDocumentBuiltins(parsed);
  calculatorRequest(document, 0);
  return document;
}

export function copyProjectForCalculator(input: Project): DamageCalculatorDocument {
  const project = projectSchema.parse(withoutAutoExpand(input));
  const record = project.timeline.find(record => record.kind === 'damage' && (record.damage || record.reactionEvent || record.sceneHit));
  const actorId = record?.actor ?? project.candidate.actors.find(actor => actor.build)?.id;
  if (!actorId) throw new Error('当前轴没有完整配装，请先准备队伍。');
  return damageCalculatorSchema.parse({ schemaVersion: APP_VERSION, kind: 'damage-calculator', project, actorId, ...(record ? { recordId: record.id } : {}) });
}
