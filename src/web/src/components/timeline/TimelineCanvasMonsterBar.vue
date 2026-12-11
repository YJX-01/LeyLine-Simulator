<script setup lang="ts">
import type { FocusLayerId, TimelineOrientation } from '../../domain/timeline';
import type { MonsterLaneInfo } from '../../composables/use-timeline-canvas-viewport';
import GameIcon from '../ui/GameIcon.vue';

defineProps<{
  orientation: TimelineOrientation;
  focusLayer: FocusLayerId;
  monsterLaneInfo: MonsterLaneInfo;
  trackLengthPx?: number;
}>();

const emit = defineEmits<{
  'focus-layer': [layer: FocusLayerId];
  'open-monster-editor': [];
}>();
</script>

<template>
  <div v-if="orientation === 'horizontal'" class="h-lane-row monster-row">
    <div
      class="h-sticky-head monster-sticky"
      :class="{ focused: focusLayer === 'monster' }"
      title="怪物状态层，点击聚焦并调整怪物等级与元素抗性"
      @click="emit('focus-layer', 'monster')"
    >
      <div class="h-row-l1 monster-l1">
        <GameIcon kind="stats" id="defense" :size="18" />
      </div>
      <div class="h-row-l2 monster-l2" :class="{ focused: focusLayer === 'monster' }">
        <span class="lane-head-lbl">
          <GameIcon kind="stats" id="defense" :size="13" />
          <span>怪物</span>
        </span>
      </div>
    </div>
    <div
      class="h-lane monster-lane"
      :class="{ focused: focusLayer === 'monster' }"
      @click="emit('focus-layer', 'monster'); emit('open-monster-editor')"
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

  <div v-else class="v-monster-col" :class="{ focused: focusLayer === 'monster' }">
    <div class="v-monster-sticky-head" @click="emit('focus-layer', 'monster')">
      <div class="v-monster-l1">
        <GameIcon kind="stats" id="defense" :size="15" />
        <span>怪物</span>
      </div>
      <div class="v-monster-l2-row">
        <div class="v-monster-l2" :class="{ focused: focusLayer === 'monster' }">
          <span class="lane-head-lbl">
            <GameIcon kind="stats" id="defense" :size="12" />
            <span>状态</span>
          </span>
        </div>
      </div>
    </div>
    <div
      class="v-monster-body"
      :class="{ focused: focusLayer === 'monster' }"
      :style="trackLengthPx ? { height: `${trackLengthPx}px` } : undefined"
      @click="emit('focus-layer', 'monster'); emit('open-monster-editor')"
    >
      <div class="v-monster-card">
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
          class="ui-action soft m-edit-btn v-m-edit-btn"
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
  position: relative;
  z-index: 2;
  display: flex;
  width: 100%;
  border-bottom: 1px solid var(--line);
}

.h-sticky-head {
  width: var(--head-w);
  flex: 0 0 var(--head-w);
  position: sticky;
  left: 0;
  z-index: 10;
  background: var(--surface);
  border-right: 1px solid color-mix(in srgb, var(--muted) 24%, var(--line));
  padding: 0;
  display: flex;
  align-items: stretch;
  min-width: 0;
  box-shadow: 2px 0 6px color-mix(in srgb, var(--ink) 5%, transparent);
  cursor: pointer;
}

.h-row-l1 {
  width: var(--head-l1-w);
  flex: 0 0 var(--head-l1-w);
  display: flex;
  align-items: center;
  justify-content: center;
  border-left: 3px solid var(--element-pyro-primary);
  border-right: 1px solid color-mix(in srgb, var(--element-pyro-primary) 26%, var(--line));
  background: var(--element-pyro-light);
  color: var(--element-pyro-deep);
}

.h-row-l1 :deep(.stats) {
  color: inherit;
}

.h-row-l2 {
  width: var(--head-l2-w);
  flex: 0 0 var(--head-l2-w);
  height: 46px;
  padding: 0 4px 0 6px;
  display: flex;
  align-items: center;
  color: var(--muted);
  font-weight: 600;
  background: var(--surface);
}

.h-row-l2.focused {
  background: color-mix(in srgb, var(--element-hydro-light) 44%, var(--surface));
  box-shadow:
    inset 0 2px 0 var(--element-hydro-primary),
    inset 0 -2px 0 var(--element-hydro-primary);
  border-radius: 0;
  color: var(--element-hydro-deep);
  font-weight: 700;
}

.lane-head-lbl {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  min-width: 0;
  white-space: nowrap;
}

.lane-head-lbl :deep(.stats) {
  color: inherit;
}

.h-lane {
  position: relative;
  flex: 1 0 var(--track-len);
  min-width: var(--track-len);
  height: 46px;
}

.monster-lane {
  display: flex;
  align-items: center;
  padding: 0 10px;
  cursor: pointer;
  background-color: color-mix(in srgb, var(--element-pyro-light) 22%, var(--surface-raised));
}

.monster-lane.focused {
  background-color: color-mix(in srgb, var(--element-hydro-light) 36%, var(--surface-raised));
  box-shadow:
    inset 0 2px 0 var(--element-hydro-primary),
    inset 0 -2px 0 var(--element-hydro-primary);
  border-radius: 0;
}

.v-monster-col {
  width: 96px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  border-right: 1px solid var(--line);
  background: color-mix(in srgb, var(--element-pyro-light) 22%, var(--surface-raised));
  position: relative;
  z-index: 2;
}

.v-monster-sticky-head {
  position: sticky;
  top: 0;
  z-index: 10;
  display: flex;
  flex-direction: column;
  background: var(--surface);
  box-shadow: 0 2px 6px color-mix(in srgb, var(--ink) 5%, transparent);
  cursor: pointer;
}

.v-monster-l1 {
  height: 30px;
  width: 100%;
  padding: 0 8px;
  border-top: 3px solid var(--element-pyro-primary);
  border-bottom: 1px solid color-mix(in srgb, var(--element-pyro-primary) 26%, var(--line));
  background: var(--element-pyro-light);
  color: var(--element-pyro-deep);
  font-size: var(--font-timeline-compact);
  font-weight: 700;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
}

.v-monster-l1 :deep(.stats) {
  color: inherit;
}

.v-monster-l2-row {
  display: flex;
  height: 26px;
  border-bottom: 1px solid color-mix(in srgb, var(--muted) 28%, var(--line));
  background: var(--surface);
}

.v-monster-l2 {
  width: 100%;
  height: 100%;
  padding: 0 4px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--muted);
  font-weight: 600;
}

.v-monster-l2.focused {
  background: color-mix(in srgb, var(--element-hydro-light) 44%, var(--surface));
  box-shadow:
    inset 2px 0 0 var(--element-hydro-primary),
    inset -2px 0 0 var(--element-hydro-primary);
  border-radius: 0;
  color: var(--element-hydro-deep);
  font-weight: 700;
}

.v-monster-body {
  position: relative;
  flex: 1 0 auto;
  cursor: pointer;
  background-color: color-mix(in srgb, var(--element-pyro-light) 22%, var(--surface-raised));
}

.v-monster-body.focused {
  background-color: color-mix(in srgb, var(--element-hydro-light) 36%, var(--surface-raised));
  box-shadow:
    inset 2px 0 0 var(--element-hydro-primary),
    inset -2px 0 0 var(--element-hydro-primary);
  border-radius: 0;
}

.v-monster-card {
  position: sticky;
  top: 62px;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 4px;
  padding: 8px 6px;
}

.v-monster-card .m-pill {
  text-align: center;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.v-m-edit-btn {
  margin-left: 0;
  margin-top: 2px;
  width: 100%;
}

.monster-strip {
  display: flex;
  align-items: center;
  gap: 5px;
  white-space: nowrap;
}

.m-pill {
  padding: 1px 6px;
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
