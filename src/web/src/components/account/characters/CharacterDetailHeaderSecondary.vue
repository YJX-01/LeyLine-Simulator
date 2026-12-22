<script setup lang="ts">
import CharacterFavorite from './CharacterFavorite.vue';
import PreferredConfigurationButton from './PreferredConfigurationButton.vue';

defineProps<{
  accountId: string;
  characterId: string;
  characterName: string;
  presetId?: string;
  canPrefer: boolean;
  draftLabel: string;
}>();

const emit = defineEmits<{
  prefer: [];
  'preferred-menu': [event: MouseEvent | KeyboardEvent];
  'open-picker': [];
}>();
</script>

<template>
  <div class="configuration-actions">
    <CharacterFavorite
      :account-id="accountId"
      :character-id="characterId"
      :name="characterName"
      :preset-id="presetId"
    />
    <PreferredConfigurationButton
      v-if="canPrefer"
      :name="characterName"
      @click="emit('prefer')"
      @keydown="emit('preferred-menu', $event)"
      @contextmenu="emit('preferred-menu', $event)"
    />
    <button
      type="button"
      class="configuration-title-button"
      :aria-label="`选择${characterName}配置`"
      :aria-description="draftLabel"
      :title="draftLabel"
      aria-haspopup="dialog"
      @contextmenu="emit('preferred-menu', $event)"
      @keydown="emit('preferred-menu', $event)"
      @click="emit('open-picker')"
    >
      <span>{{ draftLabel }}</span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
    </button>
  </div>
</template>

<style scoped>
.configuration-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  min-width: 0;
  max-width: 100%;
}
.configuration-actions .character-favorite { flex:none; }
.configuration-title-button > span {
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.configuration-actions :deep(.preferred-pin) { width:var(--control-height-sm); }
.configuration-title-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-width: 0;
  max-width: 240px;
  height: var(--control-height-md);
  padding: 0 8px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface-raised);
  color: var(--ink);
  --button-hover-border: var(--element-hydro-primary);
  font-size: var(--font-control);
  font-weight: 700;
}
.configuration-title-button svg {
  flex: none;
  width: 16px;
  height: 16px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
}
</style>
