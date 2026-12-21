import { storageKeyFor } from '@leyline/schema/version';
import type { Page } from '@playwright/test';
import { organizeMonaWearNotes } from './mona-wear-notes';
/** Historical setup from the actual Mona wear notes; never supplies cultivation or weapons. */
export async function restoreRecordedNoteSetup(page:Page) {
  const accountKey=storageKeyFor('account');
  const file=await page.evaluate(key=>JSON.parse(localStorage.getItem(key)!),accountKey);
  organizeMonaWearNotes(file.document);
  await page.evaluate(({key,content})=>localStorage.setItem(key,content),{key:accountKey,content:JSON.stringify(file)});
  await page.reload();
}
