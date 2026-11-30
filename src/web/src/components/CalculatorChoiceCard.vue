<script setup lang="ts">
import { stripRichText } from '../domain/shared/rich-text';
import RichText from './RichText.vue';

defineProps<{ name: string; alias?: string; code?: string; source?: string; note?: string; value?: string }>();
</script>
<template>
  <span class="choice-card">
    <span class="identity">
      <span v-if="$slots.icon" class="portrait"><slot name="icon" /></span>
      <b v-if="code" class="code" :title="code">{{ code }}</b>
      <span v-if="source" class="source" :title="source">{{ source }}</span>
    </span>
    <span class="details">
      <span class="title" :title="alias && alias !== name ? alias + '（' + name + '）' : name"><strong>{{ alias || name }}</strong><span v-if="alias && alias !== name" class="official">（{{ name }}）</span></span>
      <span class="note" :title="note ? stripRichText(note) : undefined"><RichText v-if="note" :text="note" /><slot /></span>
      <span class="value" :title="value">{{ value }}</span>
    </span>
  </span>
</template>
<style scoped>
.choice-card { display:grid; grid-template-columns:4.4rem minmax(0,1fr); align-items:stretch; gap:12px; min-width:0; width:100%; height:100%; min-height:104px; line-height:1.4; text-align:left; overflow-wrap:anywhere; }
.identity,.details { display:grid; min-width:0; }
.identity { align-content:start; justify-items:center; text-align:center; gap:2px; }
.portrait { display:grid; place-items:center; width:50px; height:50px; border-radius:50%; overflow:hidden; background:var(--neutral-canvas); }
.code { max-width:100%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:var(--font-control); font-weight:700; line-height:1.25; color:var(--element-hydro-deep); }
.source { max-width:100%; font-size:var(--font-body); font-weight:500; line-height:1.25; color:var(--muted); display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:2; line-clamp:2; overflow:hidden; }
.details { align-content:stretch; grid-template-rows:auto minmax(1.35em,1fr) auto; gap:4px; }
.title { font-size:var(--font-control); line-height:1.3; display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:2; line-clamp:2; overflow:hidden; }
.title strong { font-size:var(--font-control); font-weight:700; }
.official { font-size:var(--font-body); font-weight:400; color:var(--muted); }
.note { min-height:1.35em; font-size:var(--font-body); line-height:1.35; color:var(--muted); font-weight:400; display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:2; line-clamp:2; overflow:hidden; }
.note :deep(strong) { font-size:inherit; font-weight:700; color:var(--ink); }
.value { font-size:var(--font-control); font-weight:700; line-height:1.3; font-variant-numeric:tabular-nums; display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:2; line-clamp:2; overflow:hidden; }
</style>
