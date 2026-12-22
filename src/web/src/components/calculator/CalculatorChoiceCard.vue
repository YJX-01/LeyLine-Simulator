<script setup lang="ts">
import { computed } from 'vue';
import type { CardTone } from '../../domain/calculator';
import { stripRichText } from '../../domain/shared/rich-text';
import RichText from '../ui/RichText.vue';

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
      <span class="note" :data-tone="toneAttr(noteTone)" :title="note ? stripRichText(note) : undefined"><RichText v-if="note" :text="note" /><slot /></span>
      <span class="value" :data-tone="toneAttr(valueTone)" :class="{ empty: !value }" :title="value">{{ value }}</span>
    </span>
  </span>
</template>
<style scoped>
[data-tone="anemo"] {
  --tone-light: var(--element-anemo-light);
  --tone-primary: var(--element-anemo-primary);
  --tone-deep: var(--element-anemo-deep);
}
[data-tone="geo"] {
  --tone-light: var(--element-geo-light);
  --tone-primary: var(--element-geo-primary);
  --tone-deep: var(--element-geo-deep);
}
[data-tone="electro"] {
  --tone-light: var(--element-electro-light);
  --tone-primary: var(--element-electro-primary);
  --tone-deep: var(--element-electro-deep);
}
[data-tone="dendro"] {
  --tone-light: var(--element-dendro-light);
  --tone-primary: var(--element-dendro-primary);
  --tone-deep: var(--element-dendro-deep);
}
[data-tone="hydro"] {
  --tone-light: var(--element-hydro-light);
  --tone-primary: var(--element-hydro-primary);
  --tone-deep: var(--element-hydro-deep);
}
[data-tone="pyro"] {
  --tone-light: var(--element-pyro-light);
  --tone-primary: var(--element-pyro-primary);
  --tone-deep: var(--element-pyro-deep);
}
[data-tone="cryo"] {
  --tone-light: var(--element-cryo-light);
  --tone-primary: var(--element-cryo-primary);
  --tone-deep: var(--element-cryo-deep);
}
.choice-card {
  display: grid;
  min-width: 0;
  width: 100%;
  height: 100%;
  min-height: 108px;
  line-height: 1.4;
  text-align: left;
  overflow-wrap: anywhere;
}
.details {
  display: grid;
  grid-template-rows: auto minmax(1.35em, 1fr) auto;
  align-content: stretch;
  gap: 6px;
  min-width: 0;
}
.choice-head {
  display: grid;
  grid-template-columns: 44px minmax(0, 1fr);
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.portrait {
  display: grid;
  place-items: center;
  place-content: center;
  width: 44px;
  height: 44px;
  border-radius: 50%;
  overflow: hidden;
  background: var(--neutral-canvas);
  border: 1px solid color-mix(in srgb, var(--line) 75%, transparent);
}
.portrait[data-tone] {
  background: color-mix(in srgb, var(--tone-light) 70%, var(--neutral-canvas));
  border-color: color-mix(in srgb, var(--tone-primary) 55%, var(--line));
}
.portrait :deep(.game-icon) {
  background: transparent;
  border-radius: 50%;
}
.choice-identity {
  display: grid;
  gap: 2px;
  min-width: 0;
}
.title-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}
.title {
  flex: 1 1 auto;
  min-width: 0;
  font-size: var(--font-control);
  line-height: 1.3;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 1;
  line-clamp: 1;
  overflow: hidden;
}
.title strong {
  font-size: var(--font-control);
  font-weight: 700;
  color: var(--ink);
}
.choice-card[data-muted="true"] .portrait {
  filter: grayscale(0.85);
  opacity: 0.68;
}
.choice-card[data-muted="true"] .title strong {
  color: color-mix(in srgb, var(--ink) 65%, var(--muted));
}
.official {
  font-size: var(--font-body);
  font-weight: 400;
  color: var(--muted);
}
.badges {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.code,
.scope-tag {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  max-width: 7.5rem;
  min-height: 22px;
  padding: 0 7px;
  border-radius: var(--control-radius);
  font-size: var(--font-body);
  font-weight: 700;
  line-height: 1.25;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.code {
  background: var(--neutral-canvas);
  color: var(--ink);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--line) 85%, transparent);
}
.code[data-tone] {
  background: var(--tone-light);
  color: var(--tone-deep);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--tone-primary) 35%, transparent);
}
.scope-tag {
  background: var(--neutral-canvas);
  color: var(--muted);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--line) 75%, transparent);
}
.scope-tag[data-tone] {
  background: var(--tone-light);
  color: var(--tone-deep);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--tone-primary) 35%, transparent);
}
.meta-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  font-size: var(--font-body);
  line-height: 1.3;
  color: var(--muted);
}
.source {
  flex: 0 1 auto;
  min-width: 0;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.origin-tag {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  max-width: 7.5rem;
  min-height: 20px;
  padding: 0 6px;
  border-radius: 6px;
  background: var(--neutral-canvas);
  color: var(--muted);
  border: 1px solid color-mix(in srgb, var(--line) 80%, transparent);
  font-size: var(--font-body);
  font-weight: 600;
  line-height: 1.2;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.origin-tag[data-tone] {
  background: var(--tone-light);
  color: var(--tone-deep);
  border-color: color-mix(in srgb, var(--tone-primary) 38%, transparent);
}
.meta-tag {
  flex: 0 1 auto;
  min-width: 0;
  color: var(--muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.note {
  min-height: 1.35em;
  font-size: var(--font-body);
  line-height: 1.38;
  color: var(--muted);
  font-weight: 400;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  overflow: hidden;
}
.note :deep(strong) {
  font-size: inherit;
  font-weight: 700;
  color: var(--ink);
}
.note[data-tone] :deep(strong) {
  color: var(--tone-deep);
}
.choice-card[data-muted="true"] .note :deep(strong) {
  color: color-mix(in srgb, var(--ink) 62%, var(--muted));
}
.value {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  overflow: hidden;
  padding: 4px 8px;
  border-radius: var(--control-radius);
  background: var(--neutral-canvas);
  color: var(--ink);
  font-size: var(--font-body);
  font-weight: 700;
  line-height: 1.35;
  font-variant-numeric: tabular-nums;
}
.value[data-tone] {
  background: color-mix(in srgb, var(--tone-light) 78%, var(--neutral-canvas));
  color: var(--tone-deep);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--tone-primary) 30%, transparent);
}
.choice-card[data-muted="true"] .value:not(.empty) {
  color: color-mix(in srgb, var(--ink) 62%, var(--muted));
  background: color-mix(in srgb, var(--surface-raised) 68%, var(--neutral-canvas));
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--muted) 42%, var(--line));
}
.value.empty {
  background: transparent;
  padding: 0;
}
</style>
