<script setup lang="ts">
import { ref } from 'vue';
import { elementPalette, neutralPalette, contrastRatio } from '../../shared/styles/palette';
import '../../shared/styles/domain-settings.css';
const selected = ref<(typeof elementPalette)[number]>(elementPalette[0]);
</script>
<template>
  <section class="palette" aria-label="七元素配色验证">
    <p>配色草案 v1 · 体验验证中。原色用于图标与强调，浅色用于底面，深色用于文字与操作。以下为同一套设计变量，可选择一行预览。</p>
    <div class="palette-table"><div class="palette-labels"><span>元素</span><span>原色</span><span>浅色</span><span>深色</span><span>深字／浅底</span></div><button v-for="element in elementPalette" :key="element.id" class="palette-row" :class="{ selected:selected.id === element.id }" @click="selected = element"><strong>{{ element.name }}</strong><span v-for="shade in (['primary','light','deep'] as const)" :key="shade"><i :style="{ background:element[shade] }"></i><code>{{ element[shade] }}</code></span><b>{{ contrastRatio(element.deep,element.light).toFixed(2) }} : 1</b></button></div>
    <div class="palette-demo" :style="{ background:selected.light,color:selected.deep,borderColor:selected.primary }"><strong>{{ selected.name }}元素 · 界面示例</strong><p>浅色承载内容，深色保证可读。{{ contrastRatio(selected.deep,'#FFFFFF').toFixed(2) }} : 1（白字／深底）</p><button :style="{ background:selected.deep,color:'#FFFFFF',borderColor:selected.deep }">主要操作</button><button :style="{ background:'transparent',color:selected.deep,borderColor:selected.deep }">次要操作</button></div>
    <div class="neutral-swatches"><span v-for="(color,key) in neutralPalette" :key="key"><i :style="{ background:color }"></i><code>{{ color }}</code></span></div>
    <p>色彩同时配合文字、图标和选中边框表达状态；不会仅凭颜色区分操作。深字／浅底、白字／深底均以 4.5 : 1 为验收线。</p>
  </section>
</template>
