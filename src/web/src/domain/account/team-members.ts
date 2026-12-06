import { buildSchema, idSchema, projectSchema, type Build, type Project } from '@leyline/schema';
import { accountSlots, accountSlotLabels, type AccountArtifact, type LocalAccount } from './account';
import type { AccountConfiguration } from './account-configurations';
import { calculationArtifact } from './build-snapshot';
import { fileSignature } from '../shared/file-signature';
import { artifactValueSignature } from './showcase-inventory';

export type TeamMember = Project['candidate']['actors'][number];
export interface TeamConfigurationRef { accountId: string; characterId: string; presetId: string }
export interface TeamSlot { actorId: string; configuration?: TeamConfigurationRef }
export interface SavedTeam { id: string; accountId?: string; name: string; project: Project; favorite?: number; slots?: (TeamSlot | null)[] }
export const teamSize = 4;
export const teamNameLimit = 160;

export function readTeamSlots(input: unknown, project: Project): (TeamSlot | null)[] | undefined {
  if (input === undefined) return undefined;
  if (!Array.isArray(input) || input.length < teamSize || input.length > 100) throw new Error('队员槽格式无效。');
  const slots = input.map(raw => {
    if (raw === null) return null;
    if (!raw || typeof raw !== 'object') throw new Error('队员槽格式无效。');
    const slot = raw as { actorId?: unknown; configuration?: { accountId?: unknown; characterId?: unknown; presetId?: unknown } };
    const actorId = idSchema.parse(slot.actorId);
    if (slot.configuration === undefined) return { actorId };
    const configuration = {
      accountId: idSchema.parse(slot.configuration?.accountId),
      characterId: idSchema.parse(slot.configuration?.characterId),
      presetId: slot.configuration?.presetId === '' ? '' : idSchema.parse(slot.configuration?.presetId),
    };
    return { actorId, configuration };
  });
  const placed = slots.filter(slot => slot !== null);
  const actors = project.candidate.actors;
  if (placed.length !== actors.length || new Set(placed.map(slot => slot.actorId)).size !== placed.length
    || placed.some((slot, index) => slot.actorId !== actors[index].id)) throw new Error('队员槽和队伍快照不一致。');
  return slots;
}

export function parseSavedTeam(input: unknown): SavedTeam {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('队伍格式无效。');
  const entry = input as Record<string, unknown>;
  if (typeof entry.id !== 'string' || !entry.id.trim() || entry.id.length > 200) throw new Error('队伍标识无效。');
  if (typeof entry.name !== 'string' || !entry.name.trim() || entry.name.length > teamNameLimit) throw new Error('队伍名称无效。');
  if (entry.accountId !== undefined && (typeof entry.accountId !== 'string' || !entry.accountId.trim() || entry.accountId.length > 160)) {
    throw new Error('队伍所属账号无效。');
  }
  const { favorite } = entry;
  if (favorite !== undefined && (typeof favorite !== 'number' || !Number.isInteger(favorite) || favorite < 0 || favorite > 3)) {
    throw new Error('队伍收藏等级无效。');
  }
  const project = projectSchema.parse(entry.project);
  const slots = readTeamSlots(entry.slots, project);
  return {
    id: entry.id,
    name: entry.name,
    project,
    ...(typeof entry.accountId === 'string' ? { accountId: entry.accountId } : {}),
    ...(favorite === undefined ? {} : { favorite }),
    ...(slots ? { slots } : {}),
  };
}

export function teamMemberName(member: TeamMember): string {
  return member.name ?? member.build?.character.identity.name ?? '队员';
}

export function teamMemberPortrait(member: TeamMember): string | undefined {
  return member.build?.character.derivedFrom?.id ?? member.build?.character.id;
}

/** Existing snapshots can open a source only when one configuration matches their recorded ownership and build. */
export function matchingTeamConfiguration(snapshot: Build | undefined, configurations: readonly AccountConfiguration[]) {
  const accountId = snapshot?.artifacts[0]?.inventory?.accountId;
  if (!snapshot || !accountId) return undefined;
  const cultivation = fileSignature({ ...snapshot, artifacts: [], sets: [] });
  const matches = configurations.filter(({ character, source }) => {
    const build = character.build;
    if (source.id !== accountId || !build || Object.keys(character.equipment).length !== snapshot.artifacts.length) return false;
    if (cultivation !== fileSignature({ ...build, artifacts: [], sets: [] })) return false;
    return snapshot.artifacts.every(piece => {
      const id = character.equipment[piece.slot];
      if (piece.inventory?.accountId !== accountId || piece.inventory.itemId !== id) return false;
      const item = source.artifacts.find(entry => entry.id === id);
      return item?.real && item.inventoryId !== null && !item.mona?.setIdentityPending
        && fileSignature(calculationArtifact(item.real, accountId)) === fileSignature(piece);
    });
  });
  if (matches.length !== 1) return undefined;
  const match = matches[0];
  return { accountId, characterId: match.character.id, presetId: match.presetId } satisfies TeamConfigurationRef;
}

export type TeamConflictScope = Project | readonly Project['candidate']['actors'][number][];

export async function prepareTeamMember(target: TeamConflictScope, account: LocalAccount, characterId: string, source = account) {
  const existingActors: readonly Project['candidate']['actors'][number][] = 'candidate' in target ? target.candidate.actors : target;
  if (source.id !== account.id) throw new Error('请选择当前账号的角色配置。');
  const character = source.characters.find(entry => entry.id === characterId);
  const build = character?.build;
  if (!character || !build) throw new Error('请先在角色库补全该角色的培养。');
  if (source === account && character.showcase && !Object.values(character.equipment).length && character.showcase.build.artifacts.length) {
    throw new Error('此角色只有展柜配装。请先在角色库匹配本地圣遗物。');
  }
  if (existingActors.length >= teamSize) throw new Error('队伍已有四位角色，请先移除需要替换的队员。');
  if (existingActors.some(actor => actor.build?.character.id === build.character.id)) {
    throw new Error('队伍已经有这位角色。');
  }
  const artifacts = Object.entries(character.equipment).map(([slot, itemId]) => {
    const item = source.artifacts.find(entry => entry.id === itemId);
    if (!item?.real || item.slot !== slot) throw new Error('所装备的圣遗物有未补全的词条，请先补全。');
    if (item.mona?.setIdentityPending) throw new Error('所装备的圣遗物有待核对的套装，请先核对。');
    const current = account.artifacts.find(entry => entry.id === itemId);
    const owned = item.inventoryId !== null && !!current?.real && current.inventoryId !== null
      && !current.mona?.setIdentityPending && artifactValueSignature(current) === artifactValueSignature(item);
    if (owned && existingActors.some(actor => actor.build?.artifacts.some(piece => piece.inventory?.itemId === item.id && piece.inventory.accountId === account.id))) {
      throw new Error('队伍已占用这件实物，请先调整试配装备。');
    }
    return calculationArtifact(item.real, owned ? account.id : undefined);
  });
  const { getArtifactSet } = await import('@leyline/game-data');
  const sets = await Promise.all([...new Set(artifacts.map(item => item.setId))].filter(id => id !== 'none')
    .map(id => build.sets.find(set => set.id === id) ?? getArtifactSet(id)));
  return { name: character.name, build: buildSchema.parse({ ...build, artifacts, sets }) };
}

export function teamArtifactEntries(build?: Pick<Build, 'artifacts' | 'sets'>, account?: LocalAccount) {
  return accountSlots.map(slot => {
    const real = build?.artifacts.find(artifact => artifact.slot === slot);
    if (!real) return { slot };
    const original = real.inventory?.accountId === account?.id
      ? account?.artifacts.find(artifact => artifact.id === real.inventory?.itemId)
      : undefined;
    const set = build?.sets.find(entry => entry.id === real.setId);
    const item: AccountArtifact = {
      id: real.id, name: original?.name ?? `${set?.name ?? '圣遗物'} ${accountSlotLabels[slot]}`,
      slot, attack: 0, real,
    };
    return { slot, item };
  });
}
