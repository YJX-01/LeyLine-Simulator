import { storageKeyFor } from '@leyline/schema/version';
import type { Page } from '@playwright/test';
import { organizeMonaWearNotes } from './mona-wear-notes';
/** Historical setup from the actual Mona wear notes; never supplies cultivation or weapons. */
export async function restoreRecordedNoteSetup(page:Page) {
  const vaultDbName = storageKeyFor('account-vault');
  const { activeAccountId, entry } = await page.evaluate(dbName => new Promise<{ activeAccountId: string; entry: any }>((resolve, reject) => {
    const req = indexedDB.open(dbName, 2);
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction(['meta', 'records'], 'readonly');
      const r1 = tx.objectStore('meta').get('registry');
      r1.onerror = () => { db.close(); reject(r1.error); };
      r1.onsuccess = () => {
        const activeAccountId = r1.result.activeAccountId;
        const r2 = tx.objectStore('records').get(activeAccountId);
        r2.onerror = () => { db.close(); reject(r2.error); };
        r2.onsuccess = () => { db.close(); resolve({ activeAccountId, entry: r2.result }); };
      };
    };
  }), vaultDbName);
  organizeMonaWearNotes(entry.record.account);
  await page.evaluate(({ dbName, activeAccountId, entry }) => new Promise<void>((resolve, reject) => {
    const req = indexedDB.open(dbName, 2);
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction(['records'], 'readwrite');
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error); };
      tx.objectStore('records').put(entry, activeAccountId);
    };
  }), { dbName: vaultDbName, activeAccountId, entry });
  await page.reload();
}
