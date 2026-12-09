<script setup lang="ts">
import { computed } from 'vue';
import { parseRichText, type RichTextToken } from '../../domain/shared/rich-text';

const props = defineProps<{ text: string }>();
const tokens = computed(() => parseRichText(props.text));
function tokenStyle(token: RichTextToken) {
  return token.color ? { color: token.color } : undefined;
}
</script>
<template>
  <template v-for="(token, index) in tokens" :key="index">
    <strong v-if="token.bold && token.italic" class="rich-bold" :style="tokenStyle(token)"><em>{{ token.text }}</em></strong>
    <strong v-else-if="token.bold" class="rich-bold" :style="tokenStyle(token)">{{ token.text }}</strong>
    <em v-else-if="token.italic" class="rich-italic" :style="tokenStyle(token)">{{ token.text }}</em>
    <span v-else-if="token.color" :style="tokenStyle(token)">{{ token.text }}</span>
    <template v-else>{{ token.text }}</template>
  </template>
</template>
<style scoped>
.rich-bold { font-weight: 700; color: var(--ink); }
.rich-italic { font-style: italic; }
</style>
