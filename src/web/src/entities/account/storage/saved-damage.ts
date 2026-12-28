import { damageCalculatorSchema, type DamageCalculatorDocument } from '@leyline/schema';
import { syncCalculatorDocumentBuiltins } from '../../combat/project/hydration';
import { parseValidatedDamageDocument } from '../model/account-bundle';
import type { AccountWorkDrafts, StoredDamageEntry } from '../model/account-record';
import { packDocument, readWorkbenchDocument } from '../../../shared/lib/content-document';
import { deleteCalculatorDraft, getCalculatorDraft, setCalculatorDraft } from './account-vault';
import { createIndexedSnapshotStore } from './indexed-snapshot-store';

export interface SavedDamageSummary {
  id: string;
  accountId?: string;
  name: string;
  team?: string;
  savedAt: number;
  value?: number;
  criticalValue?: number;
  expectedValue?: number;
}

const store = createIndexedSnapshotStore<SavedDamageSummary>('saved-damage', '伤害列表未能保存。');

/** Reset in-memory saved-damage storage in headless Node/Vitest runs without IndexedDB. */
export function resetMemorySavedDamageForTests(): void {
  store.resetMemory();
}

function inferDocumentAccountId(packed: unknown): string | undefined {
  try {
    const document = readWorkbenchDocument('damage-calculator', packed, data => damageCalculatorSchema.parse(data));
    for (const actor of document.project.candidate.actors) {
      if (actor.accountSnapshot?.accountId) return actor.accountSnapshot.accountId;
      const pieceAccount = actor.build?.artifacts.find(piece => piece.inventory?.accountId)?.inventory?.accountId;
      if (pieceAccount) return pieceAccount;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

async function loadAllSummariesWithBackfill(): Promise<SavedDamageSummary[]> {
  const rows = await store.listAll();
  const missing = rows.filter(row => !row.accountId);
  if (missing.length) {
    const docs = await store.getDocuments(missing.map(row => row.id));
    const updates: SavedDamageSummary[] = [];
    missing.forEach((row, index) => {
      const inferred = inferDocumentAccountId(docs[index]);
      if (!inferred) return;
      row.accountId = inferred;
      updates.push(row);
    });
    if (updates.length) await store.putSummaries(updates);
  }
  return rows;
}

export function packCalculatorDraftContent(options: {
  document: DamageCalculatorDocument;
  savedDamageId?: string | null;
  saved?: boolean;
}): string {
  return JSON.stringify({
    kind: 'calculator-draft',
    saved: Boolean(options.saved),
    ...(options.savedDamageId ? { savedDamageId: options.savedDamageId } : {}),
    document: packDocument('damage-calculator', damageCalculatorSchema.parse(options.document)),
  });
}

export function parseCalculatorDraftContent(content: string): {
  document: DamageCalculatorDocument;
  savedDamageId: string | null;
  saved: boolean;
} {
  const parsed = JSON.parse(content) as {
    kind?: unknown;
    saved?: unknown;
    savedDamageId?: unknown;
    document?: unknown;
  };
  if (!parsed || typeof parsed !== 'object' || parsed.kind !== 'calculator-draft') {
    throw new Error('伤害计算暂存草稿格式无效。');
  }
  const document = readWorkbenchDocument('damage-calculator', parsed.document, parseValidatedDamageDocument);
  const savedDamageId = typeof parsed.savedDamageId === 'string' && parsed.savedDamageId.trim()
    ? parsed.savedDamageId.trim()
    : null;
  return { document, savedDamageId, saved: parsed.saved === true };
}

export async function listSavedDamage(accountId?: string): Promise<SavedDamageSummary[]> {
  const rows = await loadAllSummariesWithBackfill();
  const visible = accountId ? rows.filter(row => row.accountId === accountId || !row.accountId) : rows;
  return visible.sort((a, b) => b.savedAt - a.savedAt);
}

export async function saveDamageSnapshot(
  info: Omit<SavedDamageSummary, 'id' | 'savedAt'>,
  document: DamageCalculatorDocument,
): Promise<string> {
  const summary: SavedDamageSummary = { ...info, id: crypto.randomUUID(), savedAt: Date.now() };
  await store.putEntry(summary, packDocument('damage-calculator', document));
  return summary.id;
}

export async function loadSavedDamage(id: string): Promise<DamageCalculatorDocument> {
  const packed = await store.getDocument(id);
  if (packed === undefined) throw new Error('这条伤害已被删除，请重新打开列表。');
  let parsed: DamageCalculatorDocument;
  try {
    parsed = readWorkbenchDocument('damage-calculator', packed, parseValidatedDamageDocument);
  } catch {
    await deleteSavedDamage(id).catch(() => {});
    throw new Error('这条已保存的伤害缓存已失效，已自动清理。');
  }
  return (await syncCalculatorDocumentBuiltins(parsed)).document;
}

export async function deleteSavedDamage(id: string): Promise<void> {
  await store.deleteIds([id]);
}

export async function deleteSavedDamageByAccount(accountId: string): Promise<void> {
  const rows = await loadAllSummariesWithBackfill();
  await store.deleteIds(rows.filter(row => row.accountId === accountId).map(row => row.id));
}

export async function clearAllSavedDamages(): Promise<void> {
  await store.clear();
}

export async function exportAccountDamages(
  accountId: string,
  includeDraft = true,
): Promise<{ saved: StoredDamageEntry[]; draft?: AccountWorkDrafts['calculator'] }> {
  const rows = await loadAllSummariesWithBackfill();
  const summaries = rows.filter(row => row.accountId === accountId).sort((a, b) => b.savedAt - a.savedAt);
  const docs = await store.getDocuments(summaries.map(row => row.id));
  const saved: StoredDamageEntry[] = [];
  summaries.forEach((row, index) => {
    const packed = docs[index];
    if (packed === undefined) return;
    try {
      const document = readWorkbenchDocument('damage-calculator', packed, parseValidatedDamageDocument);
      saved.push({
        id: row.id,
        name: row.name,
        ...(row.team ? { team: row.team } : {}),
        savedAt: row.savedAt,
        ...(row.value !== undefined ? { value: row.value } : {}),
        ...(row.criticalValue !== undefined ? { criticalValue: row.criticalValue } : {}),
        ...(row.expectedValue !== undefined ? { expectedValue: row.expectedValue } : {}),
        document,
      });
    } catch {
      /* Skip corrupted cache entry during export. */
    }
  });
  let draft: AccountWorkDrafts['calculator'];
  if (includeDraft) {
    const raw = getCalculatorDraft(accountId);
    if (raw) {
      try {
        const parsed = parseCalculatorDraftContent(raw);
        draft = {
          document: parsed.document,
          ...(parsed.savedDamageId ? { savedDamageId: parsed.savedDamageId } : {}),
          saved: parsed.saved,
        };
      } catch {
        /* Ignore unreadable calculator draft cache during export. */
      }
    }
  }
  return { saved, draft };
}

export async function restoreAccountDamages(
  accountId: string,
  entries: readonly StoredDamageEntry[],
  draft?: AccountWorkDrafts['calculator'],
): Promise<void> {
  await deleteSavedDamageByAccount(accountId);
  const existing = await store.listAll();
  const occupiedIds = new Set(existing.filter(row => row.accountId !== accountId).map(row => row.id));
  const idMap = new Map<string, string>();
  await store.putBatch(entries.map(entry => {
    let id = entry.id;
    while (occupiedIds.has(id)) id = crypto.randomUUID();
    occupiedIds.add(id);
    if (id !== entry.id) idMap.set(entry.id, id);
    return {
      summary: {
        id,
        accountId,
        name: entry.name,
        ...(entry.team ? { team: entry.team } : {}),
        savedAt: entry.savedAt,
        ...(entry.value !== undefined ? { value: entry.value } : {}),
        ...(entry.criticalValue !== undefined ? { criticalValue: entry.criticalValue } : {}),
        ...(entry.expectedValue !== undefined ? { expectedValue: entry.expectedValue } : {}),
      },
      packed: packDocument('damage-calculator', damageCalculatorSchema.parse(entry.document)),
    };
  }));
  if (draft) {
    const mappedDamageId = draft.savedDamageId ? (idMap.get(draft.savedDamageId) ?? draft.savedDamageId) : null;
    setCalculatorDraft(accountId, packCalculatorDraftContent({
      document: draft.document,
      savedDamageId: mappedDamageId,
      saved: draft.saved ?? false,
    }));
  } else {
    deleteCalculatorDraft(accountId);
  }
}
