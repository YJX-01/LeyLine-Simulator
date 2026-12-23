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
      <span class="ui-truncate">{{ draftLabel }}</span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
    </button>
  </div>
</template>
