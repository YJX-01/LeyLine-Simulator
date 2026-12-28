<script setup lang="ts">
import { computed, ref } from 'vue';
import { useContextMenu } from '../../../shared/overlays/use-context-menu';
import ContextMenu from '../../../shared/overlays/ContextMenu.vue';
import UiStatusBadge from '../../../shared/ui/UiStatusBadge.vue';
import UiBadge from '../../../shared/ui/UiBadge.vue';
import UiButton from '../../../shared/ui/UiButton.vue';
import OverlayDialog from '../../../shared/overlays/OverlayDialog.vue';
import LibraryEmptyState from '../../../shared/workbench/LibraryEmptyState.vue';
import LibraryToolbar from '../../../shared/workbench/LibraryToolbar.vue';
import { formatByteSize, type AccountSummaryCounts } from '../../../entities/account/model/account-bundle';
import type { VaultProfileIndex } from '../../../entities/account/storage/account-vault';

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
const cardMenu = useContextMenu<string>({ restoreFocus: false, keyboardOffset: 16 });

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
  cardMenu.openAtEvent(event, accountId);
}

const cardMenuOptions = computed(() => {
  const id = cardMenu.menu.value?.target;
  if (!id) return [];
  const profile = props.profiles.find(entry => entry.meta.id === id);
  const pinned = Boolean(profile?.meta.pinned);
  return [
    { id: 'pin', label: pinned ? '取消置顶' : '置顶账号', tone: 'primary' as const },
    { id: 'up', label: '上移', disabled: !canMove(id, 'up') },
    { id: 'down', label: '下移', disabled: !canMove(id, 'down') },
    { id: 'clone', label: '复制此账号' },
    { id: 'export', label: '导出此账号' },
    { id: 'delete', label: '删除此账号', danger: true, disabled: props.profiles.length <= 1 },
  ];
});

function handleCardMenuSelect(action: string) {
  const targetId = cardMenu.consume();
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
  <OverlayDialog title="账号列表" @close="emit('close')">
    <template #header-leading>
      <UiButton tone="primary" size="md" :disabled="busy" @click="emit('create')">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>新建账号
      </UiButton>
    </template>
    <div class="account-picker-dialog ui-stack" data-gap="xl">
      <LibraryToolbar v-model="accountSearch" label="搜索账号" placeholder="搜索账号名、UID 或备注…" search-only>
        <template #actions>
          <UiBadge tone="neutral">{{ profiles.length }} 个账号</UiBadge>
          <UiBadge tone="neutral">{{ formatByteSize(totalBytes) }}</UiBadge>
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
          <div class="ui-split account-card-top" data-gap="md">
            <div class="ui-cluster account-card-title" data-gap="sm">
              <strong class="ui-truncate" :title="profile.meta.name">{{ profile.meta.name }}</strong>
              <UiStatusBadge v-if="profile.meta.id === currentAccountId" label="当前" state="complete" description="当前正在使用的账号" accessible-name="当前使用账号" />
              <UiStatusBadge v-if="profile.meta.pinned" label="置顶" state="pending" description="已置顶显示" accessible-name="已置顶" />
            </div>
            <UiButton
              tone="primary"
              variant="soft"
              size="md"
              class="card-menu-trigger"
              :aria-label="`管理账号 ${profile.meta.name}`"
              @click.stop="openCardMenu($event, profile.meta.id)"
            >操作</UiButton>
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
  </OverlayDialog>

  <ContextMenu
    v-if="cardMenu.menu.value"
    :x="cardMenu.menu.value.x"
    :y="cardMenu.menu.value.y"
    label="账号操作"
    :options="cardMenuOptions"
    @close="cardMenu.closeMenu()"
    @select="handleCardMenuSelect"
  />
</template>
