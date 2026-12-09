import { APP_VERSION } from '@leyline/schema/version';
import { parseAccount } from './account';
import {
  accountNoteLimit,
  clearAccountRecord,
  cloneAccountRecord,
  emptyAccountExtras,
  formatByteSize,
  maxAccountBundleBytes,
  remapAccountRecordId,
  summarizeAccountRecord,
  type AccountBundlePayload,
  type AccountExtras,
  type AccountImportConflictMode,
  type AccountImportEntry,
  type AccountImportPreview,
  type AccountProfileMeta,
  type AccountSummaryCounts,
  type ClearAccountScope,
  type FullAccountRecord,
  type StoredCharacterLoadout,
} from './account-record';
import { previewAccountBundleImport } from './account-bundle-import';
import { packDocument } from '../shared/content-document';

export {
  accountNoteLimit,
  clearAccountRecord,
  cloneAccountRecord,
  emptyAccountExtras,
  formatByteSize,
  maxAccountBundleBytes,
  previewAccountBundleImport,
  remapAccountRecordId,
  summarizeAccountRecord,
  type AccountBundlePayload,
  type AccountExtras,
  type AccountImportConflictMode,
  type AccountImportEntry,
  type AccountImportPreview,
  type AccountProfileMeta,
  type AccountSummaryCounts,
  type ClearAccountScope,
  type FullAccountRecord,
  type StoredCharacterLoadout,
};

export function packAccountBundle(
  records: readonly FullAccountRecord[],
  scope: 'single' | 'all',
  activeAccountId?: string,
) {
  const payload: AccountBundlePayload = {
    schemaVersion: APP_VERSION,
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
