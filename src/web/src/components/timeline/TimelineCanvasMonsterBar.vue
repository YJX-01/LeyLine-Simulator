<script setup lang="ts">
import type { FocusLayerId, TimelineOrientation } from '../../domain/timeline';
import type { MonsterLaneInfo } from '../../composables/use-timeline-canvas-viewport';
import GameIcon from '../ui/GameIcon.vue';

defineProps<{
  orientation: TimelineOrientation;
  focusLayer: FocusLayerId;
  monsterLaneInfo: MonsterLaneInfo;
}>();

const emit = defineEmits<{
  'focus-layer': [layer: FocusLayerId];
  'open-monster-editor': [];
}>();
</script>

<template>
  <div v-if="orientation === 'horizontal'" class="h-lane-row monster-row">
    <div
      class="h-sticky-head lane-head"
      :class="{ focused: focusLayer === 'monster' }"
      :title="`怪物状态层 (F6)\n点击聚焦并调整怪物等级与元素抗性`"
      @click="emit('focus-layer', 'monster')"
    >
      <span class="lane-head-lbl">
        <GameIcon kind="stats" id="defense" :size="15" />
        <span>怪物</span>
      </span>
    </div>
    <div
      class="h-lane monster-lane"
      @click="emit('open-monster-editor')"
    >
      <div class="monster-strip">
        <span class="m-pill level">Lv.{{ monsterLaneInfo.level }}</span>
        <span v-if="monsterLaneInfo.defRed" class="m-pill">减防 {{ monsterLaneInfo.defRed }}%</span>
        <span v-if="monsterLaneInfo.defIgn" class="m-pill">无视 {{ monsterLaneInfo.defIgn }}%</span>
        <span
          v-for="res in monsterLaneInfo.resistances"
          :key="res.element"
          class="m-pill res"
          :data-element="res.element === 'physical' ? 'geo' : res.element"
          :class="{ custom: Math.abs(res.pct - 10) > 1e-6 }"
        >
          {{ res.label }} {{ res.pct }}%
        </span>
        <button
          type="button"
          class="ui-action soft m-edit-btn"
          data-size="sm"
          data-accent="pyro"
          @click.stop="emit('open-monster-editor')"
        >
          调抗性
        </button>
      </div>
    </div>
  </div>

  <div v-else class="v-monster-bar" @click="emit('open-monster-editor')">
    <div class="v-monster-inner">
      <span class="lane-head-lbl">
        <GameIcon kind="stats" id="defense" :size="15" />
        <span>怪物</span>
      </span>
      <div class="monster-strip">
        <span class="m-pill level">Lv.{{ monsterLaneInfo.level }}</span>
        <span v-if="monsterLaneInfo.defRed" class="m-pill">减防 {{ monsterLaneInfo.defRed }}%</span>
        <span v-if="monsterLaneInfo.defIgn" class="m-pill">无视 {{ monsterLaneInfo.defIgn }}%</span>
        <span
          v-for="res in monsterLaneInfo.resistances"
          :key="res.element"
          class="m-pill res"
          :data-element="res.element === 'physical' ? 'geo' : res.element"
          :class="{ custom: Math.abs(res.pct - 10) > 1e-6 }"
        >
          {{ res.label }} {{ res.pct }}%
        </span>
        <button
          type="button"
          class="ui-action soft m-edit-btn"
          data-size="sm"
          data-accent="pyro"
          @click.stop="emit('open-monster-editor')"
        >
          调抗性
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.h-lane-row {
  display: flex;
  width: 100%;
  border-top: 1px solid color-mix(in srgb, var(--line) 60%, transparent);
}

.h-sticky-head {
  width: var(--head-w);
  flex: 0 0 var(--head-w);
  position: sticky;
  left: 0;
  z-index: 10;
  background: var(--surface);
  border-right: 1px solid color-mix(in srgb, var(--muted) 22%, var(--line));
  padding: 0 8px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  min-width: 0;
  box-shadow: 2px 0 6px color-mix(in srgb, var(--ink) 4%, transparent);
}

.lane-head {
  height: 36px;
  color: var(--muted);
  font-weight: 600;
  cursor: pointer;
}

.lane-head.focused {
  background: color-mix(in srgb, var(--element-hydro-light) 46%, var(--surface));
  color: var(--element-hydro-deep);
  font-weight: 700;
}

.lane-head-lbl {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.lane-head-lbl :deep(.stats) {
  color: inherit;
}

.h-lane {
  position: relative;
  flex: 1 0 var(--track-len);
  min-width: var(--track-len);
  height: 36px;
  background-image: repeating-linear-gradient(
    90deg,
    color-mix(in srgb, var(--line) 54%, transparent) 0 1px,
    transparent 1px var(--grid-step)
  );
  background-position: var(--track-lead) 0;
}

.monster-lane {
  display: flex;
  align-items: center;
  padding: 0 10px;
  cursor: pointer;
  background-color: color-mix(in srgb, var(--element-pyro-light) 26%, var(--surface));
}

.v-monster-bar {
  position: sticky;
  top: 0;
  left: 0;
  z-index: 12;
  height: 36px;
  border-bottom: 1px solid var(--line);
  background: color-mix(in srgb, var(--element-pyro-light) 26%, var(--surface));
  cursor: pointer;
}

.v-monster-inner {
  position: sticky;
  left: 0;
  width: fit-content;
  max-width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 10px;
}

.monster-strip {
  display: flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
}

.m-pill {
  padding: 2px 7px;
  border-radius: 4px;
  border: 1px solid var(--line);
  background: var(--surface-raised);
  color: var(--ink);
  font-size: var(--font-timeline-compact);
  font-weight: 700;
}

.m-pill.level {
  border-color: var(--element-pyro-primary);
  background: var(--element-pyro-light);
  color: var(--element-pyro-deep);
}

.m-pill.res {
  color: var(--muted);
  font-weight: 600;
}

.m-pill.res.custom {
  border-color: var(--el-primary);
  background: var(--el-light);
  color: var(--el-deep);
  font-weight: 700;
}

.m-edit-btn {
  margin-left: 4px;
}
</style>
