<script setup lang="ts">
import { computed } from 'vue';
import type { CardTone } from '..';
import { parseRichText, stripRichText, type RichTextToken } from '../../../shared/lib/rich-text';
import UiBadge from '../../../shared/ui/UiBadge.vue';
import type { UiCategory } from '../../../shared/ui/ui-types';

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
const toneCategoryMap: Record<Exclude<CardTone, 'neutral'>, UiCategory> = {
  anemo: 'cat-1',
  hydro: 'cat-2',
  pyro: 'cat-3',
  electro: 'cat-4',
  geo: 'cat-5',
  dendro: 'cat-6',
  cryo: 'cat-7',
};
const categoryAttr = (tone?: CardTone): UiCategory | undefined =>
  tone && tone !== 'neutral' ? toneCategoryMap[tone] : undefined;
</script>
<template>
  <span class="choice-card" :data-muted="muted ? 'true' : undefined">
    <span class="details">
      <span class="choice-head">
        <span v-if="$slots.icon" class="portrait" :data-category="categoryAttr(portraitTone)" :title="portraitTitle"><slot name="icon" /></span>
        <span class="choice-identity">
          <span class="title-row">
            <span class="title" :title="fullTitle">
              <strong>{{ alias || name }}</strong><span v-if="alias && alias !== name" class="official">（{{ name }}）</span>
            </span>
            <span v-if="code || scopeTag || $slots.trailing" class="badges">
              <UiBadge v-if="code" :category="categoryAttr(codeTone)" class="code" :title="code">{{ code }}</UiBadge>
              <UiBadge v-if="scopeTag" :category="categoryAttr(scopeTone)" class="scope-tag" :title="scopeTag">{{ scopeTag }}</UiBadge>
              <slot name="trailing" />
            </span>
          </span>
          <span v-if="source || originTag || metaTag" class="meta-row">
            <span v-if="source" class="source" :title="source">{{ source }}</span>
            <UiBadge v-if="originTag" :category="categoryAttr(originTone)" class="origin-tag" :title="originTag">{{ originTag }}</UiBadge>
            <span v-if="metaTag" class="meta-tag" :title="metaTag">{{ metaTag }}</span>
          </span>
        </span>
      </span>
      <span class="note" :data-category="categoryAttr(noteTone)" :title="note ? stripRichText(note) : undefined">
        <template v-for="(token, index) in noteTokens" :key="index">
          <strong v-if="token.bold && token.italic" class="rich-bold" :style="tokenStyle(token)"><em>{{ token.text }}</em></strong>
          <strong v-else-if="token.bold" class="rich-bold" :style="tokenStyle(token)">{{ token.text }}</strong>
          <em v-else-if="token.italic" class="rich-italic" :style="tokenStyle(token)">{{ token.text }}</em>
          <span v-else-if="token.color" :style="tokenStyle(token)">{{ token.text }}</span>
          <template v-else>{{ token.text }}</template>
        </template>
        <slot />
      </span>
      <span class="value" :data-category="categoryAttr(valueTone)" :class="{ empty: !value }" :title="value"><span class="value-text">{{ value }}</span></span>
    </span>
  </span>
</template>
