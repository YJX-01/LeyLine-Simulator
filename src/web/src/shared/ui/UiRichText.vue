<script setup lang="ts">
/**
 * Safe declarative rich-text renderer backed by `parseRichText`.
 * Supports block (`p`), inline (`span`), or wrapper-less (`fragment`) rendering so callers
 * can drop formatted tokens directly inside existing containers without extra DOM nodes.
 */
import { computed } from 'vue';
import { parseRichText, type RichTextToken } from '../lib/rich-text';

const props = withDefaults(defineProps<{
  text: string;
  as?: 'p' | 'span' | 'fragment';
  className?: string;
}>(), {
  as: 'p',
});

const tokens = computed(() => parseRichText(props.text));

function tokenStyle(token: RichTextToken) {
  return token.color ? { color: token.color } : undefined;
}
</script>

<template>
  <template v-if="as === 'fragment'">
    <template v-for="(token, index) in tokens" :key="index">
      <strong v-if="token.bold && token.italic" class="rich-bold" :style="tokenStyle(token)"><em>{{ token.text }}</em></strong>
      <strong v-else-if="token.bold" class="rich-bold" :style="tokenStyle(token)">{{ token.text }}</strong>
      <em v-else-if="token.italic" class="rich-italic" :style="tokenStyle(token)">{{ token.text }}</em>
      <span v-else-if="token.color" :style="tokenStyle(token)">{{ token.text }}</span>
      <template v-else>{{ token.text }}</template>
    </template>
  </template>
  <component :is="as" v-else :class="className">
    <template v-for="(token, index) in tokens" :key="index">
      <strong v-if="token.bold && token.italic" class="rich-bold" :style="tokenStyle(token)"><em>{{ token.text }}</em></strong>
      <strong v-else-if="token.bold" class="rich-bold" :style="tokenStyle(token)">{{ token.text }}</strong>
      <em v-else-if="token.italic" class="rich-italic" :style="tokenStyle(token)">{{ token.text }}</em>
      <span v-else-if="token.color" :style="tokenStyle(token)">{{ token.text }}</span>
      <template v-else>{{ token.text }}</template>
    </template>
  </component>
</template>
