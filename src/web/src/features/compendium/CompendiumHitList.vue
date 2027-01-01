<script setup lang="ts">
import UiBadge from '../../shared/ui/UiBadge.vue';
import UiRichText from '../../shared/ui/UiRichText.vue';
import { asCompendiumElement, type CompendiumHitItem } from './compendium-model';

defineProps<{
  hits: readonly CompendiumHitItem[];
}>();
</script>

<template>
  <ul class="compendium-hit-list">
    <li v-for="hit in hits" :key="hit.hitId" class="compendium-hit-item">
      <div class="compendium-hit-head">
        <strong>{{ hit.alias || hit.label }}</strong>
        <span v-if="hit.alias && hit.alias !== hit.label" class="compendium-hit-official">（{{ hit.label }}）</span>
        <UiBadge v-if="hit.code" tone="neutral" variant="outline" size="sm">{{ hit.code }}</UiBadge>
        <UiBadge
          :element="asCompendiumElement(hit.element)"
          :tone="asCompendiumElement(hit.element) ? undefined : 'neutral'"
          variant="soft"
          size="sm"
        >{{ hit.elementLabel }}</UiBadge>
        <span v-if="hit.scaling" class="compendium-hit-scaling ui-tabular">{{ hit.scaling }}</span>
      </div>
      <UiRichText v-if="hit.note" :text="hit.note" class-name="compendium-rich-text" />
    </li>
  </ul>
</template>
