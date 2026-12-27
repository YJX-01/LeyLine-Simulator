<script setup lang="ts">
import { computed } from 'vue';
import type { CardTone } from '..';
import { parseRichText, stripRichText, type RichTextToken } from '../../../shared/lib/rich-text';
import '../../../shared/styles/domain-calculator.css';

const props = defineProps<{
  name: string;
  alias?: string;
  code?: string;
  codeTone?: CardTone;
  originTag?: string;
  originTone?: CardTone;
  portraitTone?: CardTone;
  portraitTitle?: string;
  source?: string;
  scopeTag?: string;
  scopeTone?: CardTone;
  metaTag?: string;
  note?: string;
  noteTone?: CardTone;
  value?: string;
  valueTone?: CardTone;
  muted?: boolean;
}>();

const fullTitle = computed(() =>
  props.alias && props.alias !== props.name ? `${props.alias}（${props.name}）` : props.name,
);
const noteTokens = computed(() => (props.note ? parseRichText(props.note) : []));
function tokenStyle(token: RichTextToken) {
  return token.color ? { color: token.color } : undefined;
}
const toneAttr = (tone?: CardTone) => (tone && tone !== 'neutral' ? tone : undefined);
</script>
<template>
  <span class="choice-card" :data-muted="muted ? 'true' : undefined">
    <span class="details">
      <span class="choice-head">
        <span v-if="$slots.icon" class="portrait" :data-tone="toneAttr(portraitTone)" :title="portraitTitle"><slot name="icon" /></span>
        <span class="choice-identity">
          <span class="title-row">
            <span class="title" :title="fullTitle">
              <strong>{{ alias || name }}</strong><span v-if="alias && alias !== name" class="official">（{{ name }}）</span>
            </span>
            <span v-if="code || scopeTag || $slots.trailing" class="badges">
              <b v-if="code" class="code" :data-tone="toneAttr(codeTone)" :title="code">{{ code }}</b>
              <span v-if="scopeTag" class="scope-tag" :data-tone="toneAttr(scopeTone)" :title="scopeTag">{{ scopeTag }}</span>
              <slot name="trailing" />
            </span>
          </span>
          <span v-if="source || originTag || metaTag" class="meta-row">
            <span v-if="source" class="source" :title="source">{{ source }}</span>
            <span v-if="originTag" class="origin-tag" :data-tone="toneAttr(originTone)" :title="originTag">{{ originTag }}</span>
            <span v-if="metaTag" class="meta-tag" :title="metaTag">{{ metaTag }}</span>
          </span>
        </span>
      </span>
      <span class="note" :data-tone="toneAttr(noteTone)" :title="note ? stripRichText(note) : undefined">
        <template v-for="(token, index) in noteTokens" :key="index">
          <strong v-if="token.bold && token.italic" class="rich-bold" :style="tokenStyle(token)"><em>{{ token.text }}</em></strong>
          <strong v-else-if="token.bold" class="rich-bold" :style="tokenStyle(token)">{{ token.text }}</strong>
          <em v-else-if="token.italic" class="rich-italic" :style="tokenStyle(token)">{{ token.text }}</em>
          <span v-else-if="token.color" :style="tokenStyle(token)">{{ token.text }}</span>
          <template v-else>{{ token.text }}</template>
        </template>
        <slot />
      </span>
      <span class="value" :data-tone="toneAttr(valueTone)" :class="{ empty: !value }" :title="value">{{ value }}</span>
    </span>
  </span>
</template>
