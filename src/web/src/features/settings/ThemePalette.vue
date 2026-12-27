<script setup lang="ts">
import { ref } from 'vue';
import UiButton from '../../shared/ui/UiButton.vue';
import { elementPalette, neutralPalette, contrastRatio } from '../../shared/styles/palette';

const selected = ref<(typeof elementPalette)[number]>(elementPalette[0]);
const shades = ['primary', 'light', 'deep'] as const;
</script>

<template>
  <section class="palette ui-stack" data-gap="xl" aria-label="七元素配色验证">
    <p>配色草案 v1 · 体验验证中。原色用于图标与强调，浅色用于底面，深色用于文字与操作。以下为同一套设计变量，可选择一行预览。</p>
    <div class="palette-table">
      <div class="palette-labels">
        <span>元素</span>
        <span>原色</span>
        <span>浅色</span>
        <span>深色</span>
        <span>深字／浅底</span>
      </div>
      <button
        v-for="element in elementPalette"
        :key="element.id"
        type="button"
        class="palette-row"
        :class="{ selected: selected.id === element.id }"
        :aria-pressed="selected.id === element.id"
        @click="selected = element"
      >
        <strong>{{ element.name }}</strong>
        <span v-for="shade in shades" :key="shade">
          <i aria-hidden="true" :style="{ background: element[shade] }" />
          <code>{{ element[shade] }}</code>
        </span>
        <b class="ui-tabular">{{ contrastRatio(element.deep, element.light).toFixed(2) }} : 1</b>
      </button>
    </div>
    <div
      class="palette-demo ui-stack"
      data-gap="md"
      :style="{
        background: selected.light,
        color: selected.deep,
        borderColor: selected.primary,
      }"
    >
      <strong>{{ selected.name }}元素 · 界面示例</strong>
      <p>浅色承载内容，深色保证可读。{{ contrastRatio(selected.deep, neutralPalette.raised).toFixed(2) }} : 1（白字／深底）</p>
      <div class="ui-cluster" data-gap="md">
        <UiButton
          tone="neutral"
          variant="solid"
          :style="{
            background: selected.deep,
            color: neutralPalette.raised,
            borderColor: selected.deep,
          }"
        >
          主要操作
        </UiButton>
        <UiButton
          tone="neutral"
          variant="outline"
          :style="{
            background: 'transparent',
            color: selected.deep,
            borderColor: selected.deep,
          }"
        >
          次要操作
        </UiButton>
      </div>
    </div>
    <div class="neutral-swatches ui-cluster" data-gap="xl">
      <span v-for="(color, key) in neutralPalette" :key="key">
        <i aria-hidden="true" :style="{ background: color }" />
        <code>{{ color }}</code>
      </span>
    </div>
    <p>色彩同时配合文字、图标和选中边框表达状态；不会仅凭颜色区分操作。深字／浅底、白字／深底均以 4.5 : 1 为验收线。</p>
  </section>
</template>
