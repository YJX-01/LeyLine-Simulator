<script setup lang="ts">
import type { TimelineOrientation } from '../../domain/timeline';
import GameIcon from '../ui/GameIcon.vue';

withDefaults(defineProps<{
  orientation: TimelineOrientation;
  tone: 'pyro' | 'anemo' | 'cryo';
  l1Icon: string;
  l1Label: string;
  l2Icon: string;
  l2Label: string;
  headTitle?: string;
  focused?: boolean;
  clickable?: boolean;
  laneStyle?: Record<string, string>;
  verticalWidthPx?: number;
  trackLengthPx?: number;
  rowClass?: string;
  headClass?: string;
  l1Class?: string;
  l2Class?: string;
  laneClass?: string;
  colClass?: string;
}>(), {
  headTitle: '',
  focused: false,
  clickable: false,
  verticalWidthPx: 96,
});

const emit = defineEmits<{
  'head-click': [];
  'lane-click': [];
  'lane-pointerdown': [event: PointerEvent, lane: HTMLElement];
  'lane-context': [event: MouseEvent, lane: HTMLElement];
}>();
</script>

<template>
  <div
    v-if="orientation === 'horizontal'"
    class="h-top-row"
    :class="rowClass"
    :data-tone="tone"
  >
    <div
      class="h-top-sticky"
      :class="[headClass, { focused, clickable }]"
      :style="laneStyle"
      :title="headTitle"
      @click="emit('head-click')"
    >
      <div class="h-top-l1" :class="l1Class">
        <GameIcon kind="stats" :id="l1Icon" :size="18" />
      </div>
      <div class="h-top-l2" :class="[l2Class, { focused }]" :style="laneStyle">
        <span class="top-head-lbl">
          <GameIcon kind="stats" :id="l2Icon" :size="13" />
          <span>{{ l2Label }}</span>
        </span>
      </div>
    </div>
    <div
      class="h-lane h-top-lane"
      :class="[laneClass, { focused, clickable }]"
      :style="laneStyle"
      @click="emit('lane-click')"
      @pointerdown="emit('lane-pointerdown', $event, $event.currentTarget as HTMLElement)"
      @contextmenu.prevent="emit('lane-context', $event, $event.currentTarget as HTMLElement)"
    >
      <slot />
    </div>
  </div>

  <div
    v-else
    class="v-top-col"
    :class="[colClass, { focused }]"
    :data-tone="tone"
    :style="{ width: `${verticalWidthPx}px` }"
  >
    <div
      class="v-top-sticky-head"
      :class="{ clickable }"
      :title="headTitle"
      @click="emit('head-click')"
    >
      <div class="v-top-l1" :class="l1Class">
        <GameIcon kind="stats" :id="l1Icon" :size="15" />
        <span>{{ l1Label }}</span>
      </div>
      <div class="v-top-l2-row">
        <div class="v-top-l2" :class="[l2Class, { focused }]">
          <span class="top-head-lbl">
            <GameIcon kind="stats" :id="l2Icon" :size="12" />
            <span>{{ l2Label }}</span>
          </span>
        </div>
      </div>
    </div>
    <div
      class="v-lane-body v-top-body"
      :class="[laneClass, { focused, clickable }]"
      :style="trackLengthPx ? { height: `${trackLengthPx}px` } : undefined"
      @click="emit('lane-click')"
      @pointerdown="emit('lane-pointerdown', $event, $event.currentTarget as HTMLElement)"
      @contextmenu.prevent="emit('lane-context', $event, $event.currentTarget as HTMLElement)"
    >
      <slot />
    </div>
  </div>
</template>

<style scoped>
[data-tone='pyro'] {
  --top-primary: var(--element-pyro-primary);
  --top-light: var(--element-pyro-light);
  --top-deep: var(--element-pyro-deep);
}

[data-tone='anemo'] {
  --top-primary: var(--element-anemo-primary);
  --top-light: var(--element-anemo-light);
  --top-deep: var(--element-anemo-deep);
}

[data-tone='cryo'] {
  --top-primary: var(--element-cryo-primary);
  --top-light: var(--element-cryo-light);
  --top-deep: var(--element-cryo-deep);
}

.clickable {
  cursor: pointer;
}

.h-top-row {
  display: flex;
  width: 100%;
  border-bottom: 1px solid var(--line);
}

.h-top-sticky {
  width: var(--head-w);
  flex: 0 0 var(--head-w);
  position: sticky;
  left: 0;
  z-index: 10;
  background: var(--surface);
  border-right: 1px solid color-mix(in srgb, var(--muted) 24%, var(--line));
  display: flex;
  align-items: stretch;
  min-width: 0;
  box-shadow: 2px 0 6px color-mix(in srgb, var(--ink) 5%, transparent);
}

.h-top-l1 {
  width: var(--head-l1-w);
  flex: 0 0 var(--head-l1-w);
  display: flex;
  align-items: center;
  justify-content: center;
  border-left: 3px solid var(--top-primary);
  border-right: 1px solid color-mix(in srgb, var(--top-primary) 26%, var(--line));
  background: var(--top-light);
  color: var(--top-deep);
}

.h-top-l1 :deep(.stats),
.v-top-l1 :deep(.stats),
.top-head-lbl :deep(.stats) {
  color: inherit;
}

.h-top-l2 {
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

.h-top-l2.focused {
  background: color-mix(in srgb, var(--element-hydro-light) 44%, var(--surface));
  box-shadow:
    inset 0 2px 0 var(--element-hydro-primary),
    inset 0 -2px 0 var(--element-hydro-primary);
  color: var(--element-hydro-deep);
  font-weight: 700;
}

.top-head-lbl {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  min-width: 0;
  white-space: nowrap;
}

.h-top-lane {
  position: relative;
  flex: 1 0 var(--track-len);
  min-width: var(--track-len);
  height: 46px;
  background-color: color-mix(in srgb, var(--top-light) 18%, var(--surface-raised));
}

.h-top-lane.focused {
  background-color: color-mix(in srgb, var(--element-hydro-light) 36%, var(--surface-raised));
  box-shadow:
    inset 0 2px 0 var(--element-hydro-primary),
    inset 0 -2px 0 var(--element-hydro-primary);
}

.v-top-col {
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  border-right: 1px solid var(--line);
  background: color-mix(in srgb, var(--top-light) 18%, var(--surface-raised));
}

.v-top-sticky-head {
  position: sticky;
  top: 0;
  z-index: 10;
  display: flex;
  flex-direction: column;
  background: var(--surface);
  box-shadow: 0 2px 6px color-mix(in srgb, var(--ink) 5%, transparent);
}

.v-top-l1 {
  height: 30px;
  width: 100%;
  padding: 0 8px;
  border-top: 3px solid var(--top-primary);
  border-bottom: 1px solid color-mix(in srgb, var(--top-primary) 26%, var(--line));
  background: var(--top-light);
  color: var(--top-deep);
  font-size: var(--font-timeline-compact);
  font-weight: 700;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
}

.v-top-l2-row {
  display: flex;
  height: 26px;
  border-bottom: 1px solid color-mix(in srgb, var(--muted) 28%, var(--line));
  background: var(--surface);
}

.v-top-l2 {
  width: 100%;
  height: 100%;
  padding: 0 4px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--muted);
  font-weight: 600;
}

.v-top-l2.focused {
  background: color-mix(in srgb, var(--element-hydro-light) 44%, var(--surface));
  box-shadow:
    inset 2px 0 0 var(--element-hydro-primary),
    inset -2px 0 0 var(--element-hydro-primary);
  color: var(--element-hydro-deep);
  font-weight: 700;
}

.v-top-body {
  position: relative;
  flex: 1 0 auto;
  background-color: color-mix(in srgb, var(--top-light) 18%, var(--surface-raised));
}

.v-top-body.focused {
  background-color: color-mix(in srgb, var(--element-hydro-light) 36%, var(--surface-raised));
  box-shadow:
    inset 2px 0 0 var(--element-hydro-primary),
    inset -2px 0 0 var(--element-hydro-primary);
}
</style>
