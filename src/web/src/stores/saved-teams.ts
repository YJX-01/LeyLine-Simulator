import { storageKeyFor } from '@leyline/schema/version';
import { packDocument, unpackDocument } from '../domain/shared/content-document';
import { defineStore } from 'pinia';
import { ref } from 'vue';
import { projectSchema, type Project } from '@leyline/schema';
import { parseSavedTeam, readTeamSlots, teamNameLimit, type SavedTeam, type TeamSlot } from '../domain/account/team-members';
import { removeInvalidStorageKey } from '../platform/local-cache-cleanup';

export { teamNameLimit, type SavedTeam };
const key = storageKeyFor('saved-teams');

function inferTeamAccountId(roster?: readonly (TeamSlot | null)[], project?: Project): string | undefined {
  for (const slot of roster ?? []) {
    if (slot?.configuration?.accountId) return slot.configuration.accountId;
  }
  for (const actor of project?.candidate.actors ?? []) {
    if (actor.accountSnapshot?.accountId) return actor.accountSnapshot.accountId;
    const owned = actor.build?.artifacts.find(piece => piece.inventory?.accountId)?.inventory?.accountId;
    if (owned) return owned;
  }
  return undefined;
}

export const useSavedTeamsStore = defineStore('saved-teams', () => {
  const teams = ref<SavedTeam[]>([]);
  const error = ref('');
  const activeAccountId = ref('');
  let stored: string | null = null;
  let mirrorSynchronized = true;
  try {
    stored = typeof localStorage === 'undefined' ? null : localStorage.getItem(key);
    if (stored) {
      const input: unknown = unpackDocument('saved-teams', JSON.parse(stored));
      if (!Array.isArray(input) || input.length > 100) throw new Error();
      teams.value = input.map(parseSavedTeam);
    }
  } catch {
    removeInvalidStorageKey(key);
    stored = null;
    teams.value = [];
  }
  function writeMirror(next: SavedTeam[], checkWindowConflict = false) {
    const content = JSON.stringify(packDocument('saved-teams', next));
    if (typeof localStorage === 'undefined') {
      stored = content;
      return;
    }
    if (checkWindowConflict && mirrorSynchronized && localStorage.getItem(key) !== stored) {
      throw new Error('队伍库已在其他窗口更新，请重新打开应用。');
    }
    try {
      localStorage.setItem(key, content);
      stored = content;
      mirrorSynchronized = true;
    } catch {
      try { localStorage.removeItem(key); } catch { /* Keep IndexedDB authoritative when mirror quota is full. */ }
      stored = null;
      mirrorSynchronized = false;
    }
  }
  function persist(next: SavedTeam[]) {
    if (error.value) throw new Error(error.value);
    writeMirror(next, true);
    teams.value = next;
  }
  function setActiveAccountId(id: string) {
    activeAccountId.value = id;
  }
  function teamsForAccount(accountId: string) {
    return teams.value.filter(team =>
      team.accountId === accountId || (!team.accountId && (!activeAccountId.value || activeAccountId.value === accountId)));
  }
  function assignMissingAccountIds(defaultAccountId: string, knownAccountIds?: ReadonlySet<string>) {
    let changed = false;
    const next = teams.value.map(team => {
      if (team.accountId) return team;
      changed = true;
      const inferred = inferTeamAccountId(team.slots, team.project);
      const owner = inferred && (!knownAccountIds || knownAccountIds.has(inferred)) ? inferred : defaultAccountId;
      return { ...team, accountId: owner };
    });
    if (changed && !error.value) {
      persist(next);
    } else if (changed) {
      teams.value = next;
    }
    return next;
  }
  function loadSnapshot(next: SavedTeam[]) {
    error.value = '';
    teams.value = next;
    writeMirror(next, false);
  }
  function teamIndex(team: SavedTeam) {
    const index = teams.value.indexOf(team);
    if (index === -1) throw new Error('队伍已更新，请重新打开详情。');
    return index;
  }
  function writeTeam(team: SavedTeam, original?: SavedTeam): SavedTeam {
    if (!original && teams.value.length >= 100) throw new Error('已达到 100 支队伍上限，请先整理已保存的队伍。');
    const index = original ? teamIndex(original) : teams.value.length;
    const next = [...teams.value];
    next[index] = team;
    persist(next);
    return teams.value[index];
  }
  function save(name: string, project: Project, original?: SavedTeam, roster?: readonly (TeamSlot | null)[], accountId?: string): SavedTeam {
    if (!name.trim() || name.length > teamNameLimit) throw new Error(`请输入不超过 ${teamNameLimit} 字的队伍名称。`);
    if (!project.candidate.actors.length) throw new Error('请先从账号选择队员。');
    const snapshot = projectSchema.parse(project);
    snapshot.timeline = [];
    snapshot.objective = {};
    const slots = readTeamSlots(roster ?? original?.slots, snapshot);
    const ownerAccountId = accountId ?? original?.accountId ?? inferTeamAccountId(slots, snapshot) ?? (activeAccountId.value || undefined);
    return writeTeam({
      ...original,
      id: original?.id ?? crypto.randomUUID(),
      ...(ownerAccountId ? { accountId: ownerAccountId } : {}),
      name: name.trim(),
      project: snapshot,
      ...(slots ? { slots } : {}),
    }, original);
  }
  function setFavorite(team: SavedTeam, favorite: number): SavedTeam {
    if (!Number.isInteger(favorite) || favorite < 0 || favorite > 3) throw new Error('收藏等级无效。');
    return writeTeam({ ...team, favorite }, team);
  }
  function remove(team: SavedTeam) {
    const index = teamIndex(team);
    persist(teams.value.filter((_, current) => current !== index));
  }
  return { teams, error, setActiveAccountId, teamsForAccount, assignMissingAccountIds, loadSnapshot, save, setFavorite, remove };
});
