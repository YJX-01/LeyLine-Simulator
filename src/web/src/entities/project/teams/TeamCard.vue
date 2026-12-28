<script setup lang="ts">
import GameIcon from '../../../shared/game/GameIcon.vue';
import CardReplaceMark from '../../../shared/game/CardReplaceMark.vue';
import FavoriteMark from '../../account/library/FavoriteMark.vue';
import { teamMemberName, teamMemberPortrait, type TeamMember } from '../../account/model/team-members';

withDefaults(defineProps<{
  name: string;
  members: readonly TeamMember[];
  selected?: boolean;
  favorite?: number;
  action?: 'detail' | 'select' | 'replace';
  disabled?: boolean;
}>(), { action: 'detail' });
</script>

<template>
  <button
    type="button"
    class="team-row"
    data-testid="team-row"
    :data-card-action="action"
    :disabled="disabled"
    :class="{ selected }"
    :title="name"
    :style="{ '--member-count': members.length || 1 }"
    :aria-description="members.map(teamMemberName).join('、')"
  >
    <strong>{{ name }}</strong>
    <span class="team-row-members" :class="{ 'replace-portrait': action === 'replace' }">
      <GameIcon v-for="member in members" :key="member.id" kind="characters"
        :id="teamMemberPortrait(member)" :name="teamMemberName(member)" :title="teamMemberName(member)" :size="64"
        style="width:var(--team-portrait-size);height:var(--team-portrait-size)"
        :constellation="member.build?.constellation" :level="member.build?.level" />
      <CardReplaceMark v-if="action === 'replace' && !disabled" />
    </span>
    <span class="team-row-trailing">
      <span v-if="favorite" role="img" :aria-label="`${favorite}级收藏`" :title="`${favorite}级收藏`"><FavoriteMark :level="favorite" /></span>
      <svg viewBox="0 0 24 24" class="team-row-arrow" aria-hidden="true"><path d="m10 6 6 6-6 6" /></svg>
    </span>
  </button>
</template>
