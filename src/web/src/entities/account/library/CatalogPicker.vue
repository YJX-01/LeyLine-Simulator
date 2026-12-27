<script setup lang="ts">
import { ref } from 'vue';
import '../../../shared/styles/domain-library.css';
import GameIcon from '../../../shared/ui/GameIcon.vue';
import CloseButton from '../../../shared/ui/CloseButton.vue';
import WorkbenchDialog from '../../../shared/ui/WorkbenchDialog.vue';
import CatalogBrowser from './CatalogBrowser.vue';

const props = defineProps<{
  label: string;
  modelValue: string;
  options: { id: string; name: string; element?: string; rarity?: number }[];
  invalid?: boolean;
  disabled?: boolean;
  inline?: boolean;
  hideTrigger?: boolean;
  imageKind?: 'characters' | 'weapons' | 'artifacts';
}>();
const emit = defineEmits<{ 'update:modelValue': [value: string] }>();
const open = ref(false);
const trigger = ref<HTMLButtonElement>();

function focusTrigger() {
  trigger.value?.focus({ preventScroll: true });
}

function show() {
  if (!props.disabled) open.value = true;
}

function select(id: string) {
  emit('update:modelValue', id);
  open.value = false;
}

defineExpose({ show, focusTrigger });
</script>

<template>
  <div class="catalog-picker" :class="{ triggerless: hideTrigger }">
    <span v-if="!hideTrigger">{{ label }}</span>
    <slot v-if="!hideTrigger" name="trigger" :choose="show">
      <button
        ref="trigger"
        type="button"
        class="picker-trigger ui-control catalog-trigger"
        data-testid="catalog-trigger"
        :aria-invalid="invalid || undefined"
        :disabled="disabled"
        :aria-label="`选择${label}`"
        @click="show"
      >
        <GameIcon
          v-if="imageKind && modelValue"
          :kind="imageKind"
          :id="modelValue"
          :size="28"
          :replaceable="!disabled"
          :rarity="options.find(entry => entry.id === modelValue)?.rarity"
        />
        <span class="ui-truncate" :title="options.find(entry => entry.id === modelValue)?.name">
          {{ options.find(entry => entry.id === modelValue)?.name ?? '点击选择' }}
        </span>
        <svg class="picker-arrow" viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4" /></svg>
      </button>
    </slot>
    <component
      :is="inline ? 'section' : WorkbenchDialog"
      v-if="open"
      center-title
      :title="inline ? undefined : imageKind === 'weapons' ? '选择武器' : `选择${label}`"
      class="catalog-choice"
      @close="open = false"
    >
      <template v-if="!inline && imageKind === 'weapons' && modelValue" #header-leading>
        <button type="button" class="ui-action soft" data-accent="pyro" data-size="md" data-width="short" @click="select('')">
          卸下
        </button>
      </template>
      <CloseButton v-if="inline" class="catalog-back" :label="`收起${label}选择`" @click="open = false" />
      <CatalogBrowser
        :options="options"
        :kind="imageKind ?? 'characters'"
        :label="label"
        :selected-id="modelValue"
        :image-size="imageKind === 'weapons' ? 96 : 64"
        item-label-prefix=""
        @select="select"
      />
    </component>
  </div>
</template>
