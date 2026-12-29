import { pruneObsoleteProjectFacts } from '@leyline/engine';
import {
  damageCalculatorSchema,
  projectSchema,
  timelineSnippetSchema,
  type DamageCalculatorDocument,
  type Project,
  type StatKey,
  type TimelineSnippet,
} from '@leyline/schema';
import { parseAccount, type LocalAccount } from './account';
import {
  accountNoteLimit,
  clearAccountRecord,
  cloneAccountRecord,
  emptyAccountExtras,
  formatByteSize,
  maxAccountBundleBytes,
  summarizeAccountRecord,
  type AccountBundlePayload,
  type AccountExtras,
  type AccountImportConflictMode,
  type AccountImportEntry,
  type AccountImportPreview,
  type AccountProfileMeta,
  type AccountSummaryCounts,
  type AccountWorkDrafts,
  type ClearAccountScope,
  type FullAccountRecord,
  type StoredCharacterLoadout,
  type StoredDamageEntry,
  type StoredTimelineEntry,
} from './account-record';
import { normalizeEffectiveStats, type ArtifactCombination } from './artifact-combinations';
import { effectiveStatOptions } from './loadouts';
import { readRollBasis } from './artifacts';
import { parseSavedTeam, type SavedTeam } from './team-members';
import { packDocument, unpackDocument } from '../../../shared/lib/content-document';

export {
  accountNoteLimit,
  clearAccountRecord,
  cloneAccountRecord,
  emptyAccountExtras,
  formatByteSize,
  maxAccountBundleBytes,
  summarizeAccountRecord,
  type AccountBundlePayload,
  type AccountExtras,
  type AccountImportConflictMode,
  type AccountImportEntry,
  type AccountImportPreview,
  type AccountProfileMeta,
  type AccountSummaryCounts,
  type AccountWorkDrafts,
  type ClearAccountScope,
  type FullAccountRecord,
  type StoredCharacterLoadout,
  type StoredDamageEntry,
  type StoredTimelineEntry,
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

function parseImportedMeta(rawMeta: unknown, account: LocalAccount, index: number): AccountProfileMeta {
  const now = new Date().toISOString();
  if (!isPlainObject(rawMeta)) {
    return {
      id: account.id,
      name: account.name,
      ...(account.uid ? { uid: account.uid } : {}),
      order: index,
      createdAt: now,
      updatedAt: now,
    };
  }
  if (rawMeta.id !== undefined && rawMeta.id !== account.id) throw new Error('账号索引标识与账号主体不一致。');
  const note = typeof rawMeta.note === 'string' && rawMeta.note.trim()
    ? rawMeta.note.trim().slice(0, accountNoteLimit) : undefined;
  const order = typeof rawMeta.order === 'number' && Number.isInteger(rawMeta.order) && rawMeta.order >= 0
    ? rawMeta.order : index;
  const createdAt = typeof rawMeta.createdAt === 'string' && Number.isFinite(Date.parse(rawMeta.createdAt))
    ? rawMeta.createdAt : now;
  const updatedAt = typeof rawMeta.updatedAt === 'string' && Number.isFinite(Date.parse(rawMeta.updatedAt))
    ? rawMeta.updatedAt : now;
  const lastExportedAt = typeof rawMeta.lastExportedAt === 'string' && Number.isFinite(Date.parse(rawMeta.lastExportedAt))
    ? rawMeta.lastExportedAt : undefined;
  return {
    id: account.id,
    name: account.name,
    ...(account.uid ? { uid: account.uid } : {}),
    ...(note ? { note } : {}),
    ...(rawMeta.pinned === true ? { pinned: true } : {}),
    order,
    createdAt,
    updatedAt,
    ...(lastExportedAt ? { lastExportedAt } : {}),
  };
}

function parseOptionalNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export function parseValidatedProject(raw: unknown): Project {
  if (isPlainObject(raw) && isPlainObject(raw.candidate) && Array.isArray(raw.candidate.actors) && Array.isArray(raw.timeline)) {
    pruneObsoleteProjectFacts(raw as unknown as Project);
  }
  return projectSchema.parse(raw);
}

export function parseValidatedDamageDocument(raw: unknown): DamageCalculatorDocument {
  if (isPlainObject(raw) && isPlainObject(raw.project)) {
    const doc = raw as unknown as Partial<DamageCalculatorDocument>;
    if (Array.isArray(doc.project?.candidate?.actors) && Array.isArray(doc.project.timeline)) {
      pruneObsoleteProjectFacts(doc.project);
    }
    if (Array.isArray(doc.baseline?.candidate?.actors) && Array.isArray(doc.baseline.timeline)) {
      pruneObsoleteProjectFacts(doc.baseline);
    }
  }
  return damageCalculatorSchema.parse(raw);
}

function parseImportedExtras(rawExtras: unknown, accountId: string): AccountExtras {
  if (!isPlainObject(rawExtras)) return emptyAccountExtras();

  const loadouts: StoredCharacterLoadout[] = [];
  if (rawExtras.loadouts !== undefined) {
    if (!Array.isArray(rawExtras.loadouts) || rawExtras.loadouts.length > 500) throw new Error('备选配置列表无效。');
    const seen = new Set<string>();
    for (const entry of rawExtras.loadouts) {
      if (!isPlainObject(entry) || typeof entry.id !== 'string' || !entry.id.trim() || seen.has(entry.id)
        || typeof entry.name !== 'string' || !entry.name.trim() || entry.name.length > 160
        || typeof entry.characterId !== 'string') throw new Error('备选配置条目无效。');
      seen.add(entry.id);
      const snapshot = parseAccount(entry.snapshot);
      if (snapshot.characters.length !== 1 || snapshot.id !== accountId || snapshot.characters[0].id !== entry.characterId) {
        throw new Error('备选配置快照与账号不匹配。');
      }
      loadouts.push({ id: entry.id, name: entry.name.trim(), accountId, characterId: entry.characterId, snapshot });
    }
  }

  const combinations: ArtifactCombination[] = [];
  if (rawExtras.combinations !== undefined) {
    if (!Array.isArray(rawExtras.combinations) || rawExtras.combinations.length > 1000) throw new Error('圣遗物组合列表无效。');
    const seen = new Set<string>();
    for (const entry of rawExtras.combinations) {
      if (!isPlainObject(entry) || typeof entry.id !== 'string' || !entry.id || entry.id.length > 200 || seen.has(entry.id)
        || typeof entry.referenceName !== 'string' || entry.referenceName.length > 200
        || !Array.isArray(entry.items) || !entry.items.length || entry.items.length > 5
        || !Array.isArray(entry.stats) || !entry.stats.length
        || !entry.stats.every((stat): stat is StatKey => effectiveStatOptions.includes(stat as StatKey))) {
        throw new Error('圣遗物组合条目无效。');
      }
      if (entry.nameMode !== undefined && entry.nameMode !== 'auto' && entry.nameMode !== 'custom') throw new Error('圣遗物组合名称模式无效。');
      if (entry.favorite !== undefined && (typeof entry.favorite !== 'number' || !Number.isInteger(entry.favorite) || entry.favorite < 0 || entry.favorite > 3)) {
        throw new Error('圣遗物组合收藏无效。');
      }
      if (entry.name !== undefined && (typeof entry.name !== 'string' || !entry.name.trim() || entry.name.length > 160)) {
        throw new Error('圣遗物组合名称无效。');
      }
      seen.add(entry.id);
      const parsed = parseAccount({ kind: 'account', id: accountId, name: '组合', characters: [], artifacts: entry.items });
      if (new Set(parsed.artifacts.map(item => item.slot)).size !== parsed.artifacts.length) throw new Error('组合部位重复。');
      combinations.push({
        id: entry.id,
        accountId,
        items: parsed.artifacts,
        stats: normalizeEffectiveStats(entry.stats as StatKey[]),
        referenceName: entry.referenceName,
        ...(entry.nameMode !== undefined ? { nameMode: entry.nameMode } : {}),
        basis: readRollBasis(entry.basis),
        ...(entry.name !== undefined ? { name: entry.name.trim() } : {}),
        ...(entry.favorite !== undefined ? { favorite: entry.favorite } : {}),
      });
    }
  }

  const teams: SavedTeam[] = [];
  if (rawExtras.teams !== undefined) {
    if (!Array.isArray(rawExtras.teams) || rawExtras.teams.length > 500) throw new Error('队伍列表无效。');
    const seen = new Set<string>();
    for (const entry of rawExtras.teams) {
      const team = parseSavedTeam(entry);
      if (seen.has(team.id)) throw new Error('队伍标识重复。');
      seen.add(team.id);
      teams.push({ ...team, accountId });
    }
  }

  const characterFavorites: Record<string, number> = {};
  if (isPlainObject(rawExtras.characterFavorites)) {
    for (const [key, level] of Object.entries(rawExtras.characterFavorites)) {
      if (typeof level === 'number' && Number.isInteger(level) && level >= 0 && level <= 3) {
        characterFavorites[key] = level;
      }
    }
  }

  const artifactFavorites: Record<string, number> = {};
  if (isPlainObject(rawExtras.artifactFavorites)) {
    for (const [key, level] of Object.entries(rawExtras.artifactFavorites)) {
      if (typeof level === 'number' && Number.isInteger(level) && level >= 1 && level <= 3) {
        artifactFavorites[key] = level;
      }
    }
  }

  const effectiveStats: Record<string, StatKey[]> = {};
  if (isPlainObject(rawExtras.effectiveStats)) {
    for (const [key, stats] of Object.entries(rawExtras.effectiveStats)) {
      if (Array.isArray(stats) && stats.every((stat): stat is StatKey => effectiveStatOptions.includes(stat as StatKey))) {
        effectiveStats[key] = [...new Set(stats)];
      }
    }
  }

  let savedTimelines: StoredTimelineEntry[] | undefined;
  if (rawExtras.savedTimelines !== undefined) {
    if (!Array.isArray(rawExtras.savedTimelines) || rawExtras.savedTimelines.length > 500) {
      throw new Error('时间轴列表无效。');
    }
    const seen = new Set<string>();
    savedTimelines = [];
    for (const entry of rawExtras.savedTimelines) {
      if (
        !isPlainObject(entry)
        || typeof entry.id !== 'string' || !entry.id.trim() || entry.id.length > 200 || seen.has(entry.id)
        || typeof entry.name !== 'string' || !entry.name.trim() || entry.name.length > 160
        || typeof entry.savedAt !== 'number' || !Number.isFinite(entry.savedAt)
      ) {
        throw new Error('时间轴条目无效。');
      }
      seen.add(entry.id);
      const team = typeof entry.team === 'string' && entry.team.trim() ? entry.team.trim().slice(0, 160) : undefined;
      const durationMs = parseOptionalNumber(entry.durationMs);
      const totalDamage = parseOptionalNumber(entry.totalDamage);
      savedTimelines.push({
        id: entry.id.trim(),
        name: entry.name.trim(),
        ...(team ? { team } : {}),
        savedAt: entry.savedAt,
        ...(durationMs !== undefined ? { durationMs } : {}),
        ...(totalDamage !== undefined ? { totalDamage } : {}),
        project: parseValidatedProject(entry.project),
      });
    }
  }

  let savedTimelineSnippets: TimelineSnippet[] | undefined;
  if (rawExtras.savedTimelineSnippets !== undefined) {
    if (!Array.isArray(rawExtras.savedTimelineSnippets) || rawExtras.savedTimelineSnippets.length > 500) {
      throw new Error('轴片段列表无效。');
    }
    const seen = new Set<string>();
    savedTimelineSnippets = [];
    for (const entry of rawExtras.savedTimelineSnippets) {
      if (!isPlainObject(entry)) {
        throw new Error('轴片段条目无效。');
      }
      const snippet = timelineSnippetSchema.parse({ ...entry, accountId });
      if (seen.has(snippet.id)) {
        throw new Error('轴片段标识重复。');
      }
      seen.add(snippet.id);
      savedTimelineSnippets.push(snippet);
    }
  }

  let savedDamages: StoredDamageEntry[] | undefined;
  if (rawExtras.savedDamages !== undefined) {
    if (!Array.isArray(rawExtras.savedDamages) || rawExtras.savedDamages.length > 500) {
      throw new Error('伤害列表无效。');
    }
    const seen = new Set<string>();
    savedDamages = [];
    for (const entry of rawExtras.savedDamages) {
      if (
        !isPlainObject(entry)
        || typeof entry.id !== 'string' || !entry.id.trim() || entry.id.length > 200 || seen.has(entry.id)
        || typeof entry.name !== 'string' || !entry.name.trim() || entry.name.length > 200
        || typeof entry.savedAt !== 'number' || !Number.isFinite(entry.savedAt)
      ) {
        throw new Error('伤害条目无效。');
      }
      seen.add(entry.id);
      const team = typeof entry.team === 'string' && entry.team.trim() ? entry.team.trim().slice(0, 160) : undefined;
      const value = parseOptionalNumber(entry.value);
      const criticalValue = parseOptionalNumber(entry.criticalValue);
      const expectedValue = parseOptionalNumber(entry.expectedValue);
      savedDamages.push({
        id: entry.id.trim(),
        name: entry.name.trim(),
        ...(team ? { team } : {}),
        savedAt: entry.savedAt,
        ...(value !== undefined ? { value } : {}),
        ...(criticalValue !== undefined ? { criticalValue } : {}),
        ...(expectedValue !== undefined ? { expectedValue } : {}),
        document: parseValidatedDamageDocument(entry.document),
      });
    }
  }

  let drafts: AccountWorkDrafts | undefined;
  if (rawExtras.drafts !== undefined) {
    if (!isPlainObject(rawExtras.drafts)) throw new Error('暂存草稿格式无效。');
    const parsedDrafts: AccountWorkDrafts = {};
    if (rawExtras.drafts.timeline !== undefined) {
      if (!isPlainObject(rawExtras.drafts.timeline)) throw new Error('时间轴暂存草稿无效。');
      const savedTimelineId = typeof rawExtras.drafts.timeline.savedTimelineId === 'string'
        && rawExtras.drafts.timeline.savedTimelineId.trim()
        ? rawExtras.drafts.timeline.savedTimelineId.trim()
        : undefined;
      parsedDrafts.timeline = {
        project: parseValidatedProject(rawExtras.drafts.timeline.project),
        ...(savedTimelineId ? { savedTimelineId } : {}),
        ...(typeof rawExtras.drafts.timeline.saved === 'boolean' ? { saved: rawExtras.drafts.timeline.saved } : {}),
      };
    }
    if (rawExtras.drafts.calculator !== undefined) {
      if (!isPlainObject(rawExtras.drafts.calculator)) throw new Error('伤害计算暂存草稿无效。');
      const savedDamageId = typeof rawExtras.drafts.calculator.savedDamageId === 'string'
        && rawExtras.drafts.calculator.savedDamageId.trim()
        ? rawExtras.drafts.calculator.savedDamageId.trim()
        : undefined;
      parsedDrafts.calculator = {
        document: parseValidatedDamageDocument(rawExtras.drafts.calculator.document),
        ...(savedDamageId ? { savedDamageId } : {}),
        ...(typeof rawExtras.drafts.calculator.saved === 'boolean' ? { saved: rawExtras.drafts.calculator.saved } : {}),
      };
    }
    if (parsedDrafts.timeline || parsedDrafts.calculator) drafts = parsedDrafts;
  }

  return {
    loadouts,
    combinations,
    teams,
    characterFavorites,
    artifactFavorites,
    effectiveStats,
    ...(savedTimelines ? { savedTimelines } : {}),
    ...(savedTimelineSnippets ? { savedTimelineSnippets } : {}),
    ...(savedDamages ? { savedDamages } : {}),
    ...(drafts ? { drafts } : {}),
  };
}

export function previewAccountBundleImport(
  rawText: string,
  existingProfiles: readonly Pick<AccountProfileMeta, 'id' | 'name'>[],
): AccountImportPreview {
  if (new TextEncoder().encode(rawText).byteLength > maxAccountBundleBytes) {
    throw new Error('导入文件超过 32 MiB 上限，现有账号保持不变。');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('文件不是有效的 JSON，现有账号保持不变。');
  }
  if (!isPlainObject(parsed)) throw new Error('账号文件格式无效，现有账号保持不变。');

  const existingById = new Map(existingProfiles.map(profile => [profile.id, profile.name]));

  if (parsed.kind === 'account') {
    const account = parseAccount(unpackDocument('account', parsed));
    const now = new Date().toISOString();
    const record: FullAccountRecord = {
      meta: {
        id: account.id,
        name: account.name,
        ...(account.uid ? { uid: account.uid } : {}),
        order: 0,
        createdAt: now,
        updatedAt: now,
      },
      account,
      extras: emptyAccountExtras(),
    };
    const conflictName = existingById.get(account.id);
    return {
      sourceKind: 'account',
      scope: 'single',
      entries: [{
        record,
        summary: summarizeAccountRecord(record),
        ...(conflictName !== undefined ? { conflictWith: { id: account.id, name: conflictName } } : {}),
      }],
    };
  }

  if (parsed.kind !== 'account-bundle') {
    throw new Error('不支持的文件类型，请选择账号文件或全账号备份文件。');
  }

  const unpacked = unpackDocument('account-bundle', parsed);
  if (!isPlainObject(unpacked) || unpacked.kind !== 'account-bundle'
    || (unpacked.scope !== 'single' && unpacked.scope !== 'all')
    || !Array.isArray(unpacked.accounts) || unpacked.accounts.length === 0 || unpacked.accounts.length > 200) {
    throw new Error('全账号备份文件格式或版本不受支持，现有账号保持不变。');
  }

  const seenAccountIds = new Set<string>();
  const entries: AccountImportEntry[] = unpacked.accounts.map((item, index) => {
    if (!isPlainObject(item)) throw new Error('备份中的账号记录格式无效。');
    const account = parseAccount(item.account);
    if (seenAccountIds.has(account.id)) throw new Error('备份文件中包含重复的账号标识。');
    seenAccountIds.add(account.id);
    const record: FullAccountRecord = {
      meta: parseImportedMeta(item.meta, account, index),
      account,
      extras: parseImportedExtras(item.extras, account.id),
    };
    const conflictName = existingById.get(account.id);
    return {
      record,
      summary: summarizeAccountRecord(record),
      ...(conflictName !== undefined ? { conflictWith: { id: account.id, name: conflictName } } : {}),
    };
  });

  const activeAccountId = typeof unpacked.activeAccountId === 'string' && seenAccountIds.has(unpacked.activeAccountId)
    ? unpacked.activeAccountId : undefined;

  return {
    sourceKind: 'account-bundle',
    scope: unpacked.scope,
    ...(activeAccountId ? { activeAccountId } : {}),
    entries,
  };
}

export function packAccountBundle(
  records: readonly FullAccountRecord[],
  scope: 'single' | 'all',
  activeAccountId?: string,
) {
  const payload: AccountBundlePayload = {
    kind: 'account-bundle',
    scope,
    exportedAt: new Date().toISOString(),
    ...(activeAccountId ? { activeAccountId } : {}),
    accounts: records.map(record => ({
      meta: { ...record.meta },
      account: parseAccount(record.account),
      extras: record.extras,
    })),
  };
  return packDocument('account-bundle', payload);
}
