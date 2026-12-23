<script setup lang="ts">
import { defineAsyncComponent, ref } from 'vue';
import WorkspacePageLayout from '../../components/layout/WorkspacePageLayout.vue';
import WorkbenchDialog from '../../components/ui/WorkbenchDialog.vue';
import '../../styles/domain-settings.css';

const AxisAutosaveSettings = defineAsyncComponent(() => import('../../components/timeline/toolbar/AxisAutosaveSettings.vue'));
const TimelineShortcutSettings = defineAsyncComponent(() => import('../../components/timeline/toolbar/TimelineShortcutSettings.vue'));
const LibraryPageSettings = defineAsyncComponent(() => import('../../components/library/LibraryPageSettings.vue'));
const ThirdPartyCredits = defineAsyncComponent(() => import('../../components/settings/ThirdPartyCredits.vue'));
const ThemePalette = defineAsyncComponent(() => import('../../components/settings/ThemePalette.vue'));

const geoEmblem = `${import.meta.env.BASE_URL}assets/game/elements/geo.webp`;
const creditsOpen = ref(false);
</script>

<template>
  <WorkspacePageLayout variant="settings" class="settings-page" label="设置">
    <LibraryPageSettings />
    <AxisAutosaveSettings />
    <TimelineShortcutSettings />
    <details class="theme-settings">
      <summary>界面配色（七元素三阶）</summary>
      <ThemePalette />
    </details>
    <details class="settings-about">
      <summary>关于与支持范围</summary>
      <img :src="geoEmblem" alt="" width="40" height="40" class="library-emblem">
      <span class="section-eyebrow">地脉工作台</span>
      <h2>支持范围</h2>
      <div class="settings-grid">
        <div>
          <h3>当前支持</h3>
          <p>普通伤害、候选配装重求值、明确/未知条件、区间效果、记录编辑与目标选择、账号管理、空轴创作、撤销重做、恢复、后台计算及文件保存重开；首批真实角色配装验算、莫娜圣遗物导入与 Enka UID 公开展柜预览导入；属性转换、来源修订、属性捕获、历史累计与计数。</p>
        </div>
        <div>
          <h3>后续能力</h3>
          <p>米游社／HoYoLAB 全账号导入、视频、概率和配装搜索。</p>
        </div>
      </div>
      <button type="button" class="ui-action soft" data-accent="anemo" @click="creditsOpen = true">开源许可与鸣谢</button>
      <p>原神游戏内容 © miHoYo / HoYoverse。</p>
    </details>

    <WorkbenchDialog v-if="creditsOpen" title="开源许可与鸣谢" @close="creditsOpen = false">
      <ThirdPartyCredits />
    </WorkbenchDialog>
  </WorkspacePageLayout>
</template>
