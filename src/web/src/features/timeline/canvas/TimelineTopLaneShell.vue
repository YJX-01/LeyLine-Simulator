<script setup lang="ts">
import type { TimelineOrientation } from '../../../entities/project/timeline';
import type { UiCategory, UiTone } from '../../../shared/ui/ui-types';
import GameIcon from '../../../shared/game/GameIcon.vue';

withDefaults(defineProps<{
  orientation: TimelineOrientation;
  tone?: UiTone;
  category?: UiCategory;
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
    :data-category="category"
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
    :data-category="category"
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
