<script setup lang="ts">
import { computed } from 'vue';
import type { FocusLayerId, TimelineLayerId, TimelineShortcutActionId } from '../../../entities/project/timeline';
import { useTimelinePreferencesStore } from '../../../entities/project/stores/timeline-preferences';
import GameIcon from '../../../shared/game/GameIcon.vue';
import UiBadge from '../../../shared/ui/UiBadge.vue';

const props = defineProps<{
  focusLayer: FocusLayerId;
  visibleLayers: Record<TimelineLayerId, boolean>;
  showPermanentBuffs: boolean;
}>();

const emit = defineEmits<{
  'toggle-layer': [layer: TimelineLayerId];
  'add-marker': [];
  'toggle-permanent-buffs': [];
  'open-repeat': [];
  'open-snippets': [];
  'fit-scale': [];
  'open-settings': [];
}>();

const preferences = useTimelinePreferencesStore();

const layerDefs: { id: TimelineLayerId; actionId: TimelineShortcutActionId; label: string; statIcon: string; desc: string }[] = [
  { id: 'action', actionId: 'layerAction', label: '动作', statIcon: 'attack', desc: '角色出招、切人与取消动作' },
  { id: 'damage', actionId: 'layerDamage', label: '伤害', statIcon: 'critDamage', desc: '伤害命中时间点与快捷录入' },
  { id: 'buffs', actionId: 'layerBuffs', label: '增益', statIcon: 'attackPercent', desc: '角色与全局增益覆盖及主动触发记录' },
  { id: 'energy', actionId: 'layerEnergy', label: '充能', statIcon: 'energyRecharge', desc: '能量曲线、微粒拾取与能量读数' },
  { id: 'auras', actionId: 'layerAuras', label: '附着', statIcon: 'elementalMastery', desc: '目标元素附着观测轨' },
  { id: 'monster', actionId: 'layerMonster', label: '怪物', statIcon: 'defense', desc: '怪物等级、减防与各元素抗性' },
  { id: 'state', actionId: 'layerState', label: '状态', statIcon: 'cooldownReduction', desc: '角色专属形态、层数与手动设定' },
];

const markerKey = computed(() => preferences.shortcutKeycap('addMarker'));
const permanentKey = computed(() => preferences.shortcutKeycap('togglePermanentBuffs'));
const fitKey = computed(() => preferences.shortcutKeycap('fitScale'));
const shortcutsKey = computed(() => preferences.shortcutKeycap('openShortcuts'));

function layerTooltip(def: (typeof layerDefs)[number]): string {
  const on = props.visibleLayers[def.id];
  const key = preferences.shortcutKeycap(def.actionId);
  const keyText = key ? ` (${key})` : '';
  return `${def.label}层${keyText}：${on ? '已开启' : '已关闭'}\n${def.desc}`;
}
</script>

<template>
  <div class="deck-row deck-row-global">
    <div class="layer-chips" role="group" aria-label="轨道图层过滤">
      <button
        v-for="def in layerDefs"
        :key="def.id"
        type="button"
        class="layer-toggle"
        data-testid="timeline-layer-toggle"
        :data-active="visibleLayers[def.id] ? 'true' : 'false'"
        :class="{ active: visibleLayers[def.id], focused: def.id !== 'auras' && focusLayer === def.id && visibleLayers[def.id] }"
        :aria-label="`${def.label}层`"
        :aria-pressed="visibleLayers[def.id]"
        :title="layerTooltip(def)"
        @click="emit('toggle-layer', def.id)"
      >
        <GameIcon kind="stats" :id="def.statIcon" :size="15" />
        <span>{{ def.label }}</span>
        <UiBadge v-if="preferences.shortcutKeycap(def.actionId)" variant="kbd">
          {{ preferences.shortcutKeycap(def.actionId) }}
        </UiBadge>
      </button>
    </div>

    <div class="global-right">
      <div class="tools-group" role="group" aria-label="视图与辅助工具">
        <button
          type="button"
          class="axis-tool-btn compact-tool-btn"
          data-testid="timeline-tool-btn"
          :title="`在当前播放头添加或移除标记点${markerKey ? ` (${markerKey})` : ''}`"
          @click="emit('add-marker')"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4h11l4 5-4 5H5Z" /><path d="M5 4v17" /></svg>
          <span>标记</span>
          <UiBadge v-if="markerKey" variant="kbd">{{ markerKey }}</UiBadge>
        </button>

        <button
          type="button"
          class="axis-tool-btn compact-tool-btn"
          data-testid="timeline-tool-btn"
          :data-active="showPermanentBuffs ? 'true' : 'false'"
          :class="{ active: showPermanentBuffs }"
          :aria-pressed="showPermanentBuffs"
          aria-label="显示常驻增益"
          :title="showPermanentBuffs
            ? `常驻增益：已显示${permanentKey ? ` (${permanentKey})` : ''}\n在角色轨与全局增益轨中显示生效中的常驻效果`
            : `常驻增益：已隐藏${permanentKey ? ` (${permanentKey})` : ''}\n点击显示生效中的常驻机制增益与共鸣`"
          @click="emit('toggle-permanent-buffs')"
        >
          <GameIcon kind="stats" id="attackPercent" :size="14" />
          <span>常驻</span>
          <UiBadge v-if="permanentKey" variant="kbd">{{ permanentKey }}</UiBadge>
        </button>

        <button
          type="button"
          class="axis-tool-btn compact-tool-btn"
          data-testid="timeline-tool-btn"
          aria-label="重复轮次"
          title="重复当前选区或整轴的轮次"
          @click="emit('open-repeat')"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M17 2l4 4-4 4" />
            <path d="M3 11v-1a4 4 0 0 1 4-4h14" />
            <path d="M7 22l-4-4 4-4" />
            <path d="M21 13v1a4 4 0 0 1-4 4H3" />
          </svg>
          <span>重复轮次</span>
        </button>

        <button
          type="button"
          class="axis-tool-btn compact-tool-btn"
          data-testid="timeline-tool-btn"
          aria-label="轴片段"
          title="打开轴片段库，管理或插入可复用片段"
          @click="emit('open-snippets')"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
          </svg>
          <span>轴片段</span>
        </button>

        <button
          type="button"
          class="axis-tool-btn compact-tool-btn"
          data-testid="timeline-tool-btn"
          aria-label="全览"
          :title="`全览：适配全轴宽度${fitKey ? ` (${fitKey})` : ''}`"
          @click="emit('fit-scale')"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" /></svg>
          <span>全览</span>
          <UiBadge v-if="fitKey" variant="kbd">{{ fitKey }}</UiBadge>
        </button>

        <button
          type="button"
          class="axis-tool-btn compact-tool-btn settings-gear-btn"
          data-testid="timeline-tool-btn"
          aria-label="时间轴设置"
          :title="`时间轴设置（操作延迟与快捷键${shortcutsKey ? `，快捷键 ${shortcutsKey}` : ''}）`"
          @click="emit('open-settings')"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="12" cy="12" r="3.2" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
          </svg>
        </button>
      </div>
    </div>
  </div>
</template>
