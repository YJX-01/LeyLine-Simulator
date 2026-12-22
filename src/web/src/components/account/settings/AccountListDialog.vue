<script setup lang="ts">
import { computed, ref } from 'vue';
import ContextMenu from '../../ui/ContextMenu.vue';
import StatusBadge from '../../ui/StatusBadge.vue';
import WorkbenchDialog from '../../ui/WorkbenchDialog.vue';
import LibraryEmptyState from '../../library/LibraryEmptyState.vue';
import LibraryToolbar from '../../library/LibraryToolbar.vue';
import { formatByteSize, type AccountSummaryCounts } from '../../../domain/account/account-bundle';
import type { VaultProfileIndex } from '../../../platform/account-vault';

const props = defineProps<{
  profiles: readonly VaultProfileIndex[];
  currentAccountId: string;
  currentSummary: AccountSummaryCounts;
  totalBytes: number;
  busy: boolean;
}>();

const emit = defineEmits<{
  close: [];
  create: [];
  switch: [accountId: string];
  pin: [accountId: string, pinned: boolean];
  move: [accountId: string, direction: 'up' | 'down'];
  clone: [accountId: string];
  export: [accountId: string];
  delete: [accountId: string];
}>();

const accountSearch = ref('');
const cardMenu = ref<{ id: string; x: number; y: number }>();

const filteredProfiles = computed(() => {
  const term = accountSearch.value.trim().toLowerCase();
  if (!term) return props.profiles;
  return props.profiles.filter(profile =>
    profile.meta.name.toLowerCase().includes(term)
    || (profile.meta.uid ?? '').includes(term)
    || (profile.meta.note ?? '').toLowerCase().includes(term));
});

function canMove(accountId: string, direction: 'up' | 'down'): boolean {
  const target = props.profiles.find(entry => entry.meta.id === accountId);
  if (!target) return false;
  const group = props.profiles.filter(entry => Boolean(entry.meta.pinned) === Boolean(target.meta.pinned));
  const index = group.findIndex(entry => entry.meta.id === accountId);
  return direction === 'up' ? index > 0 : index >= 0 && index < group.length - 1;
}

function openCardMenu(event: MouseEvent, accountId: string) {
  event.preventDefault();
  const trigger = event.currentTarget as HTMLElement;
  trigger.focus({ preventScroll: true });
  const bounds = trigger.getBoundingClientRect();
  cardMenu.value = {
    id: accountId,
    x: event.clientX || bounds.left + 16,
    y: event.clientY || bounds.bottom + 4,
  };
}

const cardMenuOptions = computed(() => {
  const id = cardMenu.value?.id;
  if (!id) return [];
  const profile = props.profiles.find(entry => entry.meta.id === id);
  const pinned = Boolean(profile?.meta.pinned);
  return [
    { id: 'pin', label: pinned ? '取消置顶' : '置顶账号', accent: 'anemo' as const },
    { id: 'up', label: '上移', disabled: !canMove(id, 'up') },
    { id: 'down', label: '下移', disabled: !canMove(id, 'down') },
    { id: 'clone', label: '复制此账号' },
    { id: 'export', label: '导出此账号' },
    { id: 'delete', label: '删除此账号', danger: true, disabled: props.profiles.length <= 1 },
  ];
});

function handleCardMenuSelect(action: string) {
  const targetId = cardMenu.value?.id;
  cardMenu.value = undefined;
  if (!targetId) return;
  const profile = props.profiles.find(entry => entry.meta.id === targetId);
  if (!profile) return;
  if (action === 'pin') emit('pin', targetId, !profile.meta.pinned);
  else if (action === 'up') emit('move', targetId, 'up');
  else if (action === 'down') emit('move', targetId, 'down');
  else if (action === 'clone') emit('clone', targetId);
  else if (action === 'export') emit('export', targetId);
  else if (action === 'delete') emit('delete', targetId);
}
</script>

<template>
  <WorkbenchDialog title="账号列表" @close="emit('close')">
    <template #header-leading>
      <button type="button" class="ui-action" data-size="md" data-accent="anemo" :disabled="busy" @click="emit('create')">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>新建账号
      </button>
    </template>
    <div class="account-picker-dialog">
      <LibraryToolbar v-model="accountSearch" label="搜索账号" placeholder="搜索账号名、UID 或备注…" search-only>
        <template #actions>
          <span class="meta-chip">{{ profiles.length }} 个账号</span>
          <span class="meta-chip">{{ formatByteSize(totalBytes) }}</span>
        </template>
      </LibraryToolbar>
      <div v-if="filteredProfiles.length" class="account-cards">
        <article
          v-for="profile in filteredProfiles"
          :key="profile.meta.id"
          class="account-card"
          data-card-action="detail"
          :data-current="profile.meta.id === currentAccountId"
          :data-account-id="profile.meta.id"
          @contextmenu="openCardMenu($event, profile.meta.id)"
        >
          <button
            type="button"
            class="card-detail-target"
            :aria-label="`切换账号 ${profile.meta.name}`"
            :aria-current="profile.meta.id === currentAccountId ? 'true' : undefined"
            @click="emit('switch', profile.meta.id)"
          />
          <div class="account-card-top">
            <div class="account-card-title">
              <strong :title="profile.meta.name">{{ profile.meta.name }}</strong>
              <StatusBadge v-if="profile.meta.id === currentAccountId" label="当前" state="complete" description="当前正在使用的账号" accessible-name="当前使用账号" />
              <StatusBadge v-if="profile.meta.pinned" label="置顶" state="pending" description="已置顶显示" accessible-name="已置顶" />
            </div>
            <button
              type="button"
              class="ui-action soft card-menu-trigger"
              data-size="md"
              data-accent="anemo"
              :aria-label="`管理账号 ${profile.meta.name}`"
              @click.stop="openCardMenu($event, profile.meta.id)"
            >操作</button>
          </div>
          <div class="account-card-meta">
            <span>{{ profile.meta.uid ? `UID ${profile.meta.uid}` : '未绑定 UID' }}</span>
            <span>{{ formatByteSize(profile.byteSize) }}</span>
          </div>
          <p v-if="profile.meta.note" class="account-card-note">{{ profile.meta.note }}</p>
          <dl class="account-card-stats">
            <div><dt>角色</dt><dd>{{ (profile.meta.id === currentAccountId ? currentSummary : profile.summary).characters }}</dd></div>
            <div><dt>配置</dt><dd>{{ (profile.meta.id === currentAccountId ? currentSummary : profile.summary).configurations }}</dd></div>
            <div><dt>圣遗物</dt><dd>{{ (profile.meta.id === currentAccountId ? currentSummary : profile.summary).artifacts }}</dd></div>
            <div><dt>队伍</dt><dd>{{ (profile.meta.id === currentAccountId ? currentSummary : profile.summary).teams }}</dd></div>
          </dl>
        </article>
      </div>
      <LibraryEmptyState v-else title="没有匹配的账号" action="清除搜索" @action="accountSearch = ''" />
    </div>
  </WorkbenchDialog>

  <ContextMenu v-if="cardMenu" :x="cardMenu.x" :y="cardMenu.y" label="账号操作" :options="cardMenuOptions" @close="cardMenu = undefined" @select="handleCardMenuSelect" />
</template>

<style scoped>
.meta-chip {
  display: inline-flex;
  align-items: center;
  height: 24px;
  padding: 0 8px;
  border-radius: var(--control-radius);
  background: var(--neutral-canvas);
  border: 1px solid var(--line);
  color: var(--muted);
  font-size: var(--font-body);
  font-weight: 600;
  white-space: nowrap;
}
.account-picker-dialog { display:grid; gap:14px; }
.account-cards {
  display: grid;
  grid-template-columns: repeat(auto-fill,minmax(min(100%,260px),1fr));
  gap: 12px;
  min-width: 0;
}
.account-card {
  position: relative;
  display: grid;
  align-content: start;
  gap: 10px;
  padding: 14px;
  background: var(--surface);
  min-width: 0;
}
.account-card:has(> .card-detail-target:focus-visible) { outline:2px solid var(--focus); outline-offset:2px; }
.account-card[data-current=true] { background:var(--element-anemo-light); }
.account-card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}
.account-card-title {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}
.account-card-title strong {
  font-size: var(--font-control);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 152px;
}
.card-menu-trigger {
  position: relative;
  z-index: 2;
  flex-shrink: 0;
}
.account-card-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  color: var(--muted);
  font-size: var(--font-body);
}
.account-card-note {
  color: var(--element-geo-deep);
  background: var(--element-geo-light);
  border-radius: var(--control-radius);
  padding: 4px 8px;
  font-size: var(--font-body);
  overflow-wrap: anywhere;
}
.account-card-stats {
  display: grid;
  grid-template-columns: repeat(4,minmax(0,1fr));
  gap: 6px;
  margin: 0;
  padding-top: 8px;
  border-top: 1px solid var(--line);
}
.account-card-stats > div {
  display: grid;
  gap: 2px;
  min-width: 0;
}
.account-card-stats dt { color:var(--muted); font-size:var(--font-body); }
.account-card-stats dd {
  margin: 0;
  font-size: var(--font-control);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
</style>
