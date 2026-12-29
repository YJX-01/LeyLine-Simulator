<script setup lang="ts">
import { computed, ref, shallowRef, useId, watch } from 'vue';
import type { Project, TimelineSnippet } from '@leyline/schema';
import {
  deleteTimelineSnippet,
  listTimelineSnippets,
  loadTimelineSnippet,
  renameTimelineSnippet,
  saveTimelineSnippet,
  type TimelineSnippetSummary,
} from '../../../entities/account/storage/saved-timeline-snippets';
import { formatTimelineTime, type TimeUnit } from '../../../entities/project/timeline';
import { buildTimelineSnippetFromSelection } from '../domain';
import OverlayDialog from '../../../shared/overlays/OverlayDialog.vue';
import UiBadge from '../../../shared/ui/UiBadge.vue';
import UiBanner from '../../../shared/ui/UiBanner.vue';
import UiButton from '../../../shared/ui/UiButton.vue';
import UiCancelButton from '../../../shared/ui/UiCancelButton.vue';
import UiCard from '../../../shared/ui/UiCard.vue';
import UiField from '../../../shared/ui/UiField.vue';
import ChoiceGroup from '../../../shared/workbench/ChoiceGroup.vue';

type SnippetFilter = 'team' | 'actor' | 'all';

const props = withDefaults(defineProps<{
  open: boolean;
  mode: 'save' | 'library';
  accountId: string;
  project: Project;
  targetTimeMs: number;
  defaultSaveName?: string;
  sourceIds?: readonly string[];
  activeActorId?: string;
  timeUnit?: TimeUnit;
  fps?: number;
}>(), {
  defaultSaveName: '',
  sourceIds: () => [],
  activeActorId: '',
  timeUnit: 's',
  fps: 60,
});

const emit = defineEmits<{
  close: [];
  saved: [summary: TimelineSnippetSummary];
  insert: [payload: { snippet: TimelineSnippet; targetTimeMs: number }];
}>();

const saveNameInputId = useId();
const searchInputId = useId();

const saveName = ref('');
const saving = ref(false);
const errorMessage = ref('');

const loading = ref(false);
const busyId = ref('');
const snippets = shallowRef<TimelineSnippetSummary[]>([]);
const filterMode = ref<SnippetFilter>('all');
const searchQuery = ref('');
const renamingId = ref('');
const renameDraft = ref('');
let loadToken = 0;

const trimmedSaveName = computed(() => saveName.value.trim().slice(0, 60));

const savePreview = computed<TimelineSnippet | null>(() => {
  if (!props.open || props.mode !== 'save') return null;
  const ids = new Set(props.sourceIds);
  try {
    return buildTimelineSnippetFromSelection(props.project, ids, {
      id: 'preview-snippet',
      accountId: props.accountId || 'preview-account',
      name: trimmedSaveName.value || '未命名片段',
    });
  } catch {
    return null;
  }
});

const canSave = computed(() =>
  Boolean(props.accountId) && Boolean(trimmedSaveName.value) && Boolean(savePreview.value) && !saving.value,
);

const teamCharacterIds = computed(() =>
  new Set(
    props.project.candidate.actors
      .map(actor => actor.build?.character.id)
      .filter((id): id is string => Boolean(id)),
  ),
);

const activeCharacterId = computed(() => {
  const actor = props.project.candidate.actors.find(entry => entry.id === props.activeActorId);
  return actor?.build?.character.id ?? '';
});

function matchesCurrentTeam(summary: TimelineSnippetSummary): boolean {
  if (!teamCharacterIds.value.size || !summary.characterIds.length) return false;
  return summary.characterIds.every(characterId => teamCharacterIds.value.has(characterId));
}

function matchesActiveActor(summary: TimelineSnippetSummary): boolean {
  if (!activeCharacterId.value) return false;
  return summary.characterIds.includes(activeCharacterId.value);
}

const teamMatchCount = computed(() => snippets.value.filter(matchesCurrentTeam).length);
const actorMatchCount = computed(() => snippets.value.filter(matchesActiveActor).length);

const filterOptions = computed(() => [
  { value: 'team', label: `当前队伍匹配 (${teamMatchCount.value})` },
  { value: 'actor', label: `当前角色 (${actorMatchCount.value})` },
  { value: 'all', label: `全部片段 (${snippets.value.length})` },
]);

const filteredSnippets = computed(() => {
  const term = searchQuery.value.trim().toLowerCase();
  return snippets.value.filter(summary => {
    if (filterMode.value === 'team' && !matchesCurrentTeam(summary)) return false;
    if (filterMode.value === 'actor' && !matchesActiveActor(summary)) return false;
    if (term && !summary.name.toLowerCase().includes(term)) return false;
    return true;
  });
});

function formatDuration(ms: number): string {
  return formatTimelineTime(ms, props.timeUnit, props.fps);
}

async function refreshSnippets(selectDefaultFilter: boolean) {
  const token = ++loadToken;
  loading.value = true;
  errorMessage.value = '';
  try {
    const loaded = await listTimelineSnippets(props.accountId);
    if (token !== loadToken) return;
    snippets.value = loaded;
    if (selectDefaultFilter) {
      filterMode.value = loaded.some(matchesCurrentTeam) ? 'team' : 'all';
    }
  } catch (cause) {
    if (token !== loadToken) return;
    errorMessage.value = cause instanceof Error ? cause.message : '无法读取轴片段库。';
  } finally {
    if (token === loadToken) loading.value = false;
  }
}

watch(
  () => [props.open, props.mode, props.accountId, props.defaultSaveName] as const,
  ([open, mode, _accountId, defaultSaveName]) => {
    if (!open) return;
    errorMessage.value = '';
    renamingId.value = '';
    renameDraft.value = '';
    busyId.value = '';
    if (mode === 'save') {
      saveName.value = defaultSaveName.trim().slice(0, 60);
    } else {
      searchQuery.value = '';
      void refreshSnippets(true);
    }
  },
  { immediate: true },
);

async function handleSave() {
  if (!canSave.value) return;
  saving.value = true;
  errorMessage.value = '';
  try {
    const snippet = buildTimelineSnippetFromSelection(props.project, new Set(props.sourceIds), {
      id: crypto.randomUUID(),
      accountId: props.accountId,
      name: trimmedSaveName.value,
      createdAt: Date.now(),
    });
    if (!snippet) {
      errorMessage.value = '没有可保存的时间轴记录。';
      return;
    }
    const summary = await saveTimelineSnippet(snippet);
    emit('saved', summary);
    emit('close');
  } catch (cause) {
    errorMessage.value = cause instanceof Error ? cause.message : '保存轴片段失败。';
  } finally {
    saving.value = false;
  }
}

function startRename(summary: TimelineSnippetSummary) {
  renamingId.value = summary.id;
  renameDraft.value = summary.name;
  errorMessage.value = '';
}

function cancelRename() {
  renamingId.value = '';
  renameDraft.value = '';
}

async function commitRename(summary: TimelineSnippetSummary) {
  const nextName = renameDraft.value.trim().slice(0, 60);
  if (!nextName) {
    errorMessage.value = '片段名称不能为空。';
    return;
  }
  if (nextName === summary.name) {
    cancelRename();
    return;
  }
  busyId.value = summary.id;
  errorMessage.value = '';
  try {
    const updated = await renameTimelineSnippet(summary.id, nextName);
    snippets.value = snippets.value.map(entry => (entry.id === updated.id ? updated : entry));
    cancelRename();
  } catch (cause) {
    errorMessage.value = cause instanceof Error ? cause.message : '重命名轴片段失败。';
  } finally {
    busyId.value = '';
  }
}

async function handleInsert(summary: TimelineSnippetSummary) {
  busyId.value = summary.id;
  errorMessage.value = '';
  try {
    const snippet = await loadTimelineSnippet(summary.id);
    emit('insert', { snippet, targetTimeMs: props.targetTimeMs });
  } catch (cause) {
    errorMessage.value = cause instanceof Error ? cause.message : '读取轴片段失败。';
  } finally {
    busyId.value = '';
  }
}

async function handleDelete(summary: TimelineSnippetSummary) {
  busyId.value = summary.id;
  errorMessage.value = '';
  try {
    await deleteTimelineSnippet(summary.id);
    if (renamingId.value === summary.id) cancelRename();
    await refreshSnippets(false);
  } catch (cause) {
    errorMessage.value = cause instanceof Error ? cause.message : '删除轴片段失败。';
  } finally {
    busyId.value = '';
  }
}
</script>

<template>
  <OverlayDialog
    v-if="open"
    :compact="mode === 'save'"
    :title="mode === 'save' ? '保存轴片段' : '轴片段库'"
    sticky-footer
    @close="emit('close')"
  >
    <div v-if="mode === 'save'" class="ui-stack" data-gap="lg">
      <UiField
        label="片段名称"
        :for-id="saveNameInputId"
        hint="仅保存相对时间记录、增益、状态与目标标记，不含角色配装。"
      >
        <input
          :id="saveNameInputId"
          v-model="saveName"
          type="text"
          maxlength="60"
          autocomplete="off"
          placeholder="例如：万叶双扩爆发轮次"
          aria-label="片段名称"
          @keydown.enter.prevent="handleSave"
        >
      </UiField>

      <div v-if="savePreview" class="ui-cluster" data-gap="sm">
        <UiBadge tone="info">时长 {{ formatDuration(savePreview.durationMs) }}</UiBadge>
        <UiBadge tone="neutral">{{ savePreview.actors.length }} 位角色</UiBadge>
        <UiBadge tone="neutral">{{ savePreview.records.length }} 条记录</UiBadge>
        <UiBadge v-if="savePreview.buffs?.length" tone="primary">{{ savePreview.buffs.length }} 条增益</UiBadge>
        <UiBadge v-if="savePreview.stateOverrides?.length" tone="special">{{ savePreview.stateOverrides.length }} 条状态</UiBadge>
      </div>
      <UiBanner v-else variant="empty" as="p">
        当前没有可保存的记录。
      </UiBanner>

      <UiBanner v-if="errorMessage" tone="danger" variant="status" as="p">
        {{ errorMessage }}
      </UiBanner>
    </div>

    <div v-else class="ui-stack" data-gap="lg">
      <div class="ui-split">
        <ChoiceGroup
          joined
          small
          tone="info"
          label="筛选轴片段"
          :model-value="filterMode"
          :options="filterOptions"
          @update:model-value="filterMode = $event as SnippetFilter"
        />
        <input
          :id="searchInputId"
          v-model="searchQuery"
          class="ui-control"
          type="search"
          autocomplete="off"
          placeholder="搜索片段名称…"
          aria-label="搜索轴片段"
        >
      </div>

      <UiBanner v-if="errorMessage" tone="danger" variant="status" as="p">
        {{ errorMessage }}
      </UiBanner>

      <p v-if="loading" role="status">正在读取轴片段…</p>
      <UiBanner v-else-if="!snippets.length" variant="empty" as="p">
        还没有保存的轴片段。选中记录、增益或状态条后，右键选择「存为轴片段」即可收藏。
      </UiBanner>
      <UiBanner v-else-if="!filteredSnippets.length" variant="empty" as="p">
        没有匹配的轴片段。
      </UiBanner>
      <ul v-else class="ui-plain-list ui-stack">
        <UiCard
          v-for="summary in filteredSnippets"
          :key="summary.id"
          as="li"
          surface="raised"
          padding="md"
        >
          <div class="ui-stack" data-gap="sm">
            <div class="ui-split">
              <div v-if="renamingId === summary.id" class="ui-cluster" data-gap="sm">
                <input
                  v-model="renameDraft"
                  class="ui-control"
                  type="text"
                  maxlength="60"
                  autocomplete="off"
                  :aria-label="`重命名 ${summary.name}`"
                  @keydown.enter.prevent="commitRename(summary)"
                  @keydown.esc.stop.prevent="cancelRename"
                >
                <UiButton size="sm" tone="primary" :disabled="busyId === summary.id" @click="commitRename(summary)">
                  保存
                </UiButton>
                <UiButton size="sm" variant="soft" :disabled="busyId === summary.id" @click="cancelRename">
                  取消
                </UiButton>
              </div>
              <div v-else class="ui-cluster" data-gap="sm">
                <strong>{{ summary.name }}</strong>
                <UiButton
                  size="sm"
                  variant="ghost"
                  :disabled="busyId === summary.id"
                  :aria-label="`重命名 ${summary.name}`"
                  @click="startRename(summary)"
                >
                  重命名
                </UiButton>
              </div>

              <div class="ui-cluster" data-gap="sm">
                <UiButton
                  size="sm"
                  tone="primary"
                  :disabled="busyId === summary.id"
                  @click="handleInsert(summary)"
                >
                  插入到播放头
                </UiButton>
                <UiButton
                  size="sm"
                  variant="soft"
                  tone="danger"
                  :disabled="busyId === summary.id"
                  :aria-label="`删除 ${summary.name}`"
                  @click="handleDelete(summary)"
                >
                  删除
                </UiButton>
              </div>
            </div>

            <div class="ui-cluster" data-gap="sm">
              <UiBadge tone="info">{{ formatDuration(summary.durationMs) }}</UiBadge>
              <UiBadge tone="neutral">{{ summary.actorCount }} 位角色</UiBadge>
              <UiBadge tone="neutral">{{ summary.recordCount }} 条记录</UiBadge>
              <UiBadge v-if="summary.buffCount" tone="primary">{{ summary.buffCount }} 条增益</UiBadge>
              <UiBadge v-if="summary.stateCount" tone="special">{{ summary.stateCount }} 条状态</UiBadge>
            </div>
          </div>
        </UiCard>
      </ul>
    </div>

    <template #footer>
      <div v-if="mode === 'save'" class="confirmation-actions">
        <UiCancelButton size="md" :disabled="saving" @click="emit('close')" />
        <UiButton size="md" tone="primary" :disabled="!canSave" @click="handleSave">
          保存片段
        </UiButton>
      </div>
      <div v-else class="ui-split">
        <span>插入时刻：{{ formatDuration(targetTimeMs) }}</span>
        <UiButton variant="soft" size="md" @click="emit('close')">关闭</UiButton>
      </div>
    </template>
  </OverlayDialog>
</template>
