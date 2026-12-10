import { storageKeyFor } from '@leyline/schema/version';
import { packDocument, unpackDocument } from '../domain/shared/content-document';
import { formatJson } from '@leyline/schema';
import { computed, markRaw, ref, toRaw, watch } from 'vue';
import { preparePreferredConfiguration } from '../domain/account/account-configurations';
import { characterLoadoutName } from '../domain/account/character-loadout-name';
import { useCharacterLoadoutsStore } from './character-loadouts';
import { useCalculatorSessionStore } from './calculator-session';
import { defineStore } from 'pinia';
import { createAccount, parseAccount, type LocalAccount } from '../domain/account/account';
import { downloadJson } from '../domain/shared/download';
import { getDesktopBridge } from '../platform/desktop';

// These revisioned definitions and data tables are replaced as a whole when equipment changes.
// Cultivation, equipped slots and inventory items remain reactive.
export function markAccountDefinitionsRaw(account: LocalAccount) {
  for (const character of account.characters) {
    for (const build of [character.build, character.showcase?.build]) {
      if (!build) continue;
      markRaw(build.character);
      if (build.weapon) markRaw(build.weapon);
      for (const set of build.sets) markRaw(set);
      markRaw(build.artifactMain);
    }
  }
  return account;
}

const storageKey = storageKeyFor('account');
const maximumBytes = 8 * 1024 * 1024;
export const useAccountStore = defineStore('local-account', () => {
  const account = ref<LocalAccount>(createAccount());
  const saved = ref<string | null>(null);
  const error = ref('');
  const notice = ref('');
  const busy = ref(false);
  // Navigation context is session UI state, not part of the account file.
  const selectedCharacterId = ref('');
  const characterQuery = ref('');
  const characterElement = ref<string[]>([]);
  const characterWeapon = ref<string[]>([]);
  const characterRarity = ref<string[]>([]);
  const characterFavoriteFilter = ref<string[]>([]);
  const characterSort = ref('release');
  const characterSortDirection=ref<'asc'|'desc'>('desc');
  const inventoryQuery = ref('');
  const inventorySlot = ref<string[]>([]);
  const inventoryStat = ref<string[]>([]);
  const inventoryOwner = ref<string[]>([]);
  const inventoryFavoriteFilter=ref<string[]>([]);
  const inventoryPage = ref(1);
  const inventoryPageSize = ref(30);
  const inventorySet = ref<string[]>([]);
  const inventorySubstat = ref<string[]>([]);
  const inventorySubMatch = ref('all');
  const inventoryLevel = ref<string[]>([]);
  const inventorySort = ref('release');
  const inventorySortDirection=ref<'asc'|'desc'>('desc');
  const inventoryDensity = ref<'relaxed' | 'compact'>('compact');
  try { if (localStorage.getItem(storageKeyFor('inventory-density')) === 'relaxed') inventoryDensity.value = 'relaxed'; } catch { /* Keep the usable default when preferences cannot be read. */ }
  watch(inventoryDensity, value => { try { localStorage.setItem(storageKeyFor('inventory-density'), value); } catch { /* Display preferences never block editing. */ } });
  watch(() => account.value.id, () => {
    characterFavoriteFilter.value=[]; selectedCharacterId.value=''; characterQuery.value=''; characterElement.value=[]; characterWeapon.value=[]; characterRarity.value=[]; characterSort.value='release';characterSortDirection.value='desc';
    inventoryFavoriteFilter.value=[];inventoryQuery.value=''; inventorySlot.value=[]; inventoryStat.value=[]; inventoryOwner.value=[]; inventoryPage.value=1;inventoryPageSize.value=30; inventorySet.value=[]; inventorySubstat.value=[];inventorySubMatch.value='all'; inventoryLevel.value=[]; inventorySort.value='release';inventorySortDirection.value='desc';
  });
  const previous = ref<LocalAccount>();
  try {
    const content = typeof localStorage === 'undefined' ? null : localStorage.getItem(`${storageKey}-previous`);
    if (content) previous.value = parseAccount(unpackDocument('account', JSON.parse(content)));
  } catch { /* Current account remains available even if an older backup cannot be read. */ }
  let unreadableDraft: string | undefined;
  try {
    const content = typeof localStorage === 'undefined' ? null : localStorage.getItem(storageKey);
    if (content) {
      unreadableDraft = content;
      account.value = parseAccount(unpackDocument('account', JSON.parse(content)));
      unreadableDraft = undefined;
      notice.value = '已恢复上次本地账号草稿，请另存文件备份。';
    }
  } catch { error.value = '本地账号草稿无法读取，未覆盖原始草稿。'; }
  watch(account, value => markAccountDefinitionsRaw(toRaw(value)), { immediate: true, flush: 'sync' });
  const calculatorSession = useCalculatorSessionStore();
  watch(() => account.value.id, id => calculatorSession.setActiveAccountId(id), { immediate: true, flush: 'sync' });
  const dirty = computed(() => saved.value !== JSON.stringify(account.value));
  const revision = ref(0);
  let persistedReplacement: LocalAccount | undefined;
  let suppressMirrorWatch = false;
  let vaultManaged = false;
  function setVaultManaged(managed: boolean) { vaultManaged = managed; }
  function hasUnreadableDraft() { return unreadableDraft !== undefined; }
  function persistMirrorText(text: string): string | null {
    if (typeof localStorage === 'undefined') return text;
    try {
      localStorage.setItem(storageKey, text);
      return text;
    } catch (cause) {
      if (!vaultManaged) throw cause;
      try { localStorage.removeItem(storageKey); } catch { /* Keep IndexedDB authoritative when localStorage quota is full. */ }
      return null;
    }
  }
  function writeMirror(next: LocalAccount): string | null {
    return persistMirrorText(JSON.stringify(packDocument('account', next)));
  }
  function updateMetadata(patch: { name?: string; uid?: string }): string | null {
    if (patch.name !== undefined) {
      const trimmed = patch.name.trim();
      if (!trimmed || trimmed.length > 160) throw new Error('请输入 1 至 160 字的账号名称。');
    }
    if (patch.uid !== undefined) {
      const trimmed = patch.uid.trim();
      if (trimmed && !/^\d{9,10}$/.test(trimmed)) throw new Error('请输入 9 至 10 位数字 UID。');
    }
    suppressMirrorWatch = true;
    try {
      if (patch.name !== undefined) account.value.name = patch.name.trim();
      if (patch.uid !== undefined) {
        const trimmed = patch.uid.trim();
        if (trimmed) account.value.uid = trimmed;
        else delete account.value.uid;
      }
    } finally {
      suppressMirrorWatch = false;
    }
    if (typeof localStorage !== 'undefined') {
      try {
        const raw = localStorage.getItem(storageKey);
        if (raw) {
          const parsed = JSON.parse(raw) as { kind?: unknown; document?: { id?: unknown; name?: unknown; uid?: unknown } };
          if (parsed?.kind === 'account' && parsed.document?.id === account.value.id) {
            parsed.document.name = account.value.name;
            if (account.value.uid) parsed.document.uid = account.value.uid;
            else delete parsed.document.uid;
            return persistMirrorText(JSON.stringify(parsed));
          }
        }
      } catch { /* Fall back to full mirror write if existing mirror cannot be patched. */ }
    }
    return writeMirror(toRaw(account.value));
  }
  function loadAccountSnapshot(next: LocalAccount, options?: { savedSnapshot?: string | null; resetNotice?: boolean }): string | null {
    const validated = parseAccount(next);
    unreadableDraft = undefined;
    error.value = '';
    if (options?.resetNotice) notice.value = '';
    saved.value = options?.savedSnapshot === undefined ? null : options.savedSnapshot;
    const mirror = writeMirror(validated);
    persistedReplacement = validated;
    try { account.value = validated; }
    finally { persistedReplacement = undefined; }
    return mirror;
  }
  function persistEdit(next: LocalAccount) {
    if (unreadableDraft !== undefined) throw new Error('本地账号草稿无法读取，未覆盖原始草稿。');
    try { writeMirror(next); }
    catch { throw new Error('本地保存失败，请检查存储空间；原配置保持不变，当前草稿仍保留。'); }
    // The synchronous autosave still handles subsequent in-place edits.
    persistedReplacement = next;
    try { account.value = next; }
    finally { persistedReplacement = undefined; }
    revision.value++;
  }
  function commitEdit(input: LocalAccount) {
    persistEdit(parseAccount(input));
  }
  function setPreferredConfiguration(characterId: string, presetId: string, sets: readonly { id: string; name: string }[]) {
    const source = toRaw(account.value);
    const loadouts = useCharacterLoadoutsStore();
    const selected = loadouts.loadouts.find(item => item.id === presetId && item.accountId === source.id && item.characterId === characterId);
    if (!selected) throw new Error('备选配置已变化，请重新选择。');
    const { next, current } = preparePreferredConfiguration(source, {
      id: selected.id, presetId, character: selected.snapshot.characters[0], source: selected.snapshot,
    });
    const stats = loadouts.effectiveStats(source.id, current.id, current.name);
    const name = characterLoadoutName(current, source, stats, sets);
    loadouts.adoptPreferred(source, current, name, presetId, () => persistEdit(next));
  }
  watch(account, (value, previousValue) => {
    if (suppressMirrorWatch || unreadableDraft !== undefined || (value !== previousValue && toRaw(value) === persistedReplacement)) return;
    try { writeMirror(parseAccount(value)); revision.value++; }
    catch { error.value = '账号草稿未能自动保存，请检查输入并另存文件。'; }
  }, { deep: true, flush: 'sync' });
  function backup() {
    if (unreadableDraft !== undefined) {
      localStorage.setItem(`${storageKey}-previous`, unreadableDraft);
      previous.value = undefined;
      return;
    }
    const snapshot = parseAccount(account.value);
    if (typeof localStorage !== 'undefined' && typeof localStorage.setItem === 'function') localStorage.setItem(`${storageKey}-previous`, JSON.stringify(packDocument('account', snapshot)));
    previous.value = snapshot;
  }
  function restorePrevious() {
    if (!previous.value) return;
    const next = previous.value;
    try { backup(); unreadableDraft = undefined; account.value = next; saved.value = null; notice.value = '已恢复替换前的账号资料，请保存文件备份。'; error.value = ''; }
    catch { error.value = '无法保留当前账号备份，未执行恢复。请先保存文件。'; }
  }
  function create(name?: string) {
    try { backup(); unreadableDraft = undefined; account.value = createAccount(name); saved.value = null; error.value = ''; notice.value = '已新建独立账号；可恢复替换前资料。'; }
    catch { error.value = '无法保留当前账号备份，未新建账号。请先保存文件。'; }
  }
  function importContent(content: string) {
    if (new TextEncoder().encode(content).byteLength > maximumBytes) throw new Error('账号文件超过 8 MiB，现有账号保持不变。');
    let input: unknown;
    try { input = unpackDocument('account', JSON.parse(content)); } catch { throw new Error('账号文件无法识别，现有账号保持不变。'); }
    const next = parseAccount(input);
    backup();unreadableDraft=undefined;account.value=next;saved.value=JSON.stringify(next);error.value='';notice.value='账号已打开，当前轴保持原有快照。';
  }
  async function save(): Promise<boolean> {
    if (busy.value) return false;
    busy.value = true; error.value = '';
    try {
      const next = parseAccount(account.value);
      const snapshot = JSON.stringify(next);
      const portable = packDocument('account', next);
      if (new TextEncoder().encode(formatJson(portable)).byteLength > maximumBytes) throw new Error('账号文件超过 8 MiB。');
      const bridge = getDesktopBridge();
      if (bridge) { if (!await bridge.saveProject(formatJson(portable))) { notice.value = '已取消账号保存，当前编辑保留。'; return false; } }
      else downloadJson(portable, `${next.name}.account.json`);
      saved.value = snapshot; notice.value = '账号文件已保存，轴项目未被修改。'; return true;
    } catch { error.value = '账号保存失败，请检查角色、数值及装备归属；现有资料保持不变。'; return false; }
    finally { busy.value = false; }
  }
  async function open(): Promise<boolean> {
    const bridge = getDesktopBridge();
    if (!bridge) return false;
    if (busy.value) return true;
    busy.value = true; error.value = '';
    try { const content = await bridge.openProject(); if (content !== null) importContent(content); }
    catch { error.value = '账号打开失败，现有账号保持不变。'; }
    finally { busy.value = false; }
    return true;
  }
  async function inputFile(file: File) {
    if (busy.value) return;
    error.value = '';
    try { if (file.size > maximumBytes) throw new Error('文件过大'); importContent(await file.text()); }
    catch { error.value = '账号文件无效或读取失败，现有账号保持不变。'; }
  }
  return { account, dirty, revision, error, notice, busy, create, save, open, importContent, inputFile, previous, restorePrevious, commitEdit, setPreferredConfiguration, setVaultManaged, hasUnreadableDraft, loadAccountSnapshot, updateMetadata, writeMirror,
    selectedCharacterId, characterQuery, characterElement, characterWeapon, characterRarity, characterFavoriteFilter, characterSort, characterSortDirection, inventoryQuery, inventorySlot, inventoryStat, inventoryOwner, inventoryFavoriteFilter, inventoryPage, inventoryPageSize, inventorySet, inventorySubstat, inventorySubMatch, inventoryLevel, inventorySort, inventorySortDirection, inventoryDensity };
});
