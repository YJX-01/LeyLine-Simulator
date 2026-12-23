import { packDocument, unpackDocument } from '../../domain/shared/content-document';
import { formatJson } from '@leyline/schema';
import { computed, markRaw, ref, toRaw, watch } from 'vue';
import { preparePreferredConfiguration } from '../../domain/account/account-configurations';
import { characterLoadoutName } from '../../domain/account/character-loadout-name';
import { useCharacterLoadoutsStore } from '../library/character-loadouts';
import { useCalculatorSessionStore } from '../workspace/calculator-session';
import { defineStore } from 'pinia';
import { createAccount, parseAccount, type LocalAccount } from '../../domain/account/account';
import { downloadJson } from '../../domain/shared/download';
import { getDesktopBridge } from '../../platform/desktop';
import { createAccountVaultController } from './vault-controller';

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

const maximumBytes = 8 * 1024 * 1024;
export const useAccountStore = defineStore('local-account', () => {
  const account = ref<LocalAccount>(createAccount());
  const error = ref('');
  const notice = ref('');
  const busy = ref(false);
  const previous = ref<LocalAccount>();

  watch(account, value => markAccountDefinitionsRaw(toRaw(value)), { immediate: true, flush: 'sync' });
  const calculatorSession = useCalculatorSessionStore();
  watch(() => account.value.id, id => calculatorSession.setActiveAccountId(id), { immediate: true, flush: 'sync' });

  const revision = ref(0);
  const savedRevision = ref<number | null>(null);
  const dirty = computed(() => savedRevision.value === null || savedRevision.value !== revision.value);
  let persistedReplacement: LocalAccount | undefined;
  let suppressAccountWatch = false;

  function updateMetadata(patch: { name?: string; uid?: string }): void {
    if (patch.name !== undefined) {
      const trimmed = patch.name.trim();
      if (!trimmed || trimmed.length > 160) throw new Error('请输入 1 至 160 字的账号名称。');
    }
    if (patch.uid !== undefined) {
      const trimmed = patch.uid.trim();
      if (trimmed && !/^\d{9,10}$/.test(trimmed)) throw new Error('请输入 9 至 10 位数字 UID。');
    }
    const previousName = account.value.name;
    const previousUid = account.value.uid;
    suppressAccountWatch = true;
    try {
      if (patch.name !== undefined) account.value.name = patch.name.trim();
      if (patch.uid !== undefined) {
        const trimmed = patch.uid.trim();
        if (trimmed) account.value.uid = trimmed;
        else delete account.value.uid;
      }
    } finally {
      suppressAccountWatch = false;
    }
    if (previousName !== account.value.name || previousUid !== account.value.uid) revision.value++;
  }

  function loadAccountSnapshot(next: LocalAccount, options?: { savedSnapshot?: string | null; resetNotice?: boolean }): void {
    const validated = parseAccount(next);
    error.value = '';
    if (options?.resetNotice) notice.value = '';
    persistedReplacement = validated;
    try {
      account.value = validated;
      revision.value++;
    } finally {
      persistedReplacement = undefined;
    }
    savedRevision.value = options?.savedSnapshot == null ? null : revision.value;
  }

  function persistEdit(next: LocalAccount) {
    const raw = toRaw(next);
    persistedReplacement = raw;
    try { account.value = raw; }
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
    if (suppressAccountWatch || (value !== previousValue && toRaw(value) === persistedReplacement)) return;
    revision.value++;
  }, { deep: true, flush: 'sync' });

  function backup() {
    previous.value = parseAccount(toRaw(account.value));
  }

  function replaceAccount(next: LocalAccount, markSaved: boolean): void {
    const raw = toRaw(next);
    persistedReplacement = raw;
    try {
      account.value = raw;
      revision.value++;
    } finally {
      persistedReplacement = undefined;
    }
    savedRevision.value = markSaved ? revision.value : null;
    error.value = '';
  }

  function restorePrevious() {
    if (!previous.value) return;
    const next = toRaw(previous.value);
    backup();
    replaceAccount(next, false);
    notice.value = '已恢复替换前的账号资料，请保存文件备份。';
  }

  function create(name?: string) {
    backup();
    replaceAccount(createAccount(name), false);
    notice.value = '已新建独立账号；可恢复替换前资料。';
  }

  function importContent(content: string) {
    if (new TextEncoder().encode(content).byteLength > maximumBytes) throw new Error('账号文件超过 8 MiB，现有账号保持不变。');
    let input: unknown;
    try {
      input = unpackDocument('account', JSON.parse(content));
    } catch {
      throw new Error('账号文件无法识别，现有账号保持不变。');
    }
    const next = parseAccount(input);
    backup();
    replaceAccount(next, true);
    notice.value = '账号已打开，当前轴保持原有快照。';
  }

  async function save(): Promise<boolean> {
    if (busy.value) return false;
    busy.value = true;
    error.value = '';
    try {
      const savingRevision = revision.value;
      const next = parseAccount(toRaw(account.value));
      const portable = packDocument('account', next);
      const formatted = formatJson(portable);
      if (new TextEncoder().encode(formatted).byteLength > maximumBytes) throw new Error('账号文件超过 8 MiB。');
      const bridge = getDesktopBridge();
      if (bridge) {
        if (!await bridge.saveProject(formatted)) {
          notice.value = '已取消账号保存，当前编辑保留。';
          return false;
        }
      } else {
        downloadJson(portable, `${next.name}.account.json`);
      }
      savedRevision.value = savingRevision;
      notice.value = '账号文件已保存，轴项目未被修改。';
      return true;
    } catch {
      error.value = '账号保存失败，请检查角色、数值及装备归属；现有资料保持不变。';
      return false;
    } finally {
      busy.value = false;
    }
  }

  async function open(): Promise<boolean> {
    const bridge = getDesktopBridge();
    if (!bridge) return false;
    if (busy.value) return true;
    busy.value = true;
    error.value = '';
    try {
      const content = await bridge.openProject();
      if (content !== null) importContent(content);
    } catch {
      error.value = '账号打开失败，现有账号保持不变。';
    } finally {
      busy.value = false;
    }
    return true;
  }

  async function inputFile(file: File) {
    if (busy.value) return;
    error.value = '';
    try {
      if (file.size > maximumBytes) throw new Error('文件过大');
      importContent(await file.text());
    } catch {
      error.value = '账号文件无效或读取失败，现有账号保持不变。';
    }
  }

  const vault = createAccountVaultController({
    account,
    revision,
    loadAccountSnapshot,
    updateMetadata,
  });

  return {
    account, dirty, revision, error, notice, busy,
    create, save, open, importContent, inputFile, previous, restorePrevious,
    commitEdit, setPreferredConfiguration, loadAccountSnapshot, updateMetadata,
    ...vault,
  };
});
