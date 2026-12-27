<script setup lang="ts">
import { computed } from 'vue';
import '../../../shared/styles/domain-account.css';
import type { Build, StatKey } from '@leyline/schema';
import type { AccountArtifact, AccountSlot } from '../model/account';
import type { EffectiveRollBasis } from '../model/artifacts';
import ArtifactSetSummary from '../artifacts/ArtifactSetSummary.vue';
import CardReplaceMark from '../../../shared/ui/CardReplaceMark.vue';
import EffectiveRollSummary from '../artifacts/EffectiveRollSummary.vue';
import EquipmentStrip from '../artifacts/EquipmentStrip.vue';
import GameIcon from '../../../shared/ui/GameIcon.vue';
import FavoriteMark from '../library/FavoriteMark.vue';
import WeaponPlaceholder from '../../../shared/ui/WeaponPlaceholder.vue';

const props = withDefaults(defineProps<{
  characterName: string;
  configurationName?: string;
  truncateName?: boolean;
  build?: Build;
  entries: { slot: AccountSlot; item?: AccountArtifact }[];
  basis: EffectiveRollBasis;
  effectiveStats?: readonly StatKey[];
  preferred?: boolean;
  favorite?: number;
  current?: boolean;
  openLabel?: string;
  action?: 'detail' | 'select';
  replaceLabel?: string;
  compact?: boolean;
}>(), { effectiveStats: () => [], preferred: undefined, compact: true, action: 'detail' });
const emit = defineEmits<{ open: []; replace: []; openKeydown: [event: KeyboardEvent] }>();
const items = computed(() => props.entries.flatMap(entry => entry.item ? [entry.item] : []));
</script>

<template>
  <article class="configuration-row" data-testid="configuration-row" :data-card-action="openLabel ? action : undefined" :data-current="current || undefined" :class="{ compact }">
    <div class="configuration-top">
      <div class="configuration-heading">
        <h3 class="configuration-title" :class="{ truncated: truncateName }">
          <span>{{ characterName }}</span>
          <span v-if="preferred !== undefined" class="configuration-kind" :class="preferred ? 'preferred' : 'alternate'">
            {{ preferred ? '首选' : '备选' }}
          </span>
          <span v-if="configurationName" class="configuration-name">{{ configurationName }}</span>
        </h3>
        <template v-if="!compact">
          <span v-if="build" class="configuration-cultivation">
            <span>{{ build.level }}级</span><span>{{ build.constellation }}命</span>
            <span>天赋 {{ build.talents.normal }}/{{ build.talents.skill }}/{{ build.talents.burst }}</span>
            <template v-if="build.weapon"><span>武器 {{ build.weaponLevel }}级</span><span>精炼{{ build.refinement }}</span></template><span v-else>未配武器</span>
          </span>
          <span v-else class="configuration-cultivation">培养资料缺失，未配置武器</span>
        </template>
      </div>
      <span v-if="favorite" class="configuration-favorite" role="img" :aria-label="`${favorite}级收藏`" :title="`${favorite}级收藏`"><FavoriteMark :level="favorite" /></span>
      <slot name="actions" />
    </div>
    <div class="configuration-body">
      <component v-if="compact" :is="replaceLabel ? 'button' : 'div'" class="configuration-portraits"
        :class="{ 'replace-portrait': replaceLabel }" :type="replaceLabel ? 'button' : undefined"
        :aria-label="replaceLabel" :title="replaceLabel" :aria-haspopup="replaceLabel ? 'dialog' : undefined"
        @click="replaceLabel && emit('replace')" @keydown="replaceLabel && emit('openKeydown', $event)">
        <GameIcon kind="characters" :id="build?.character.derivedFrom?.id ?? build?.character.id" :name="characterName" :size="48"
          :level="build?.level" :constellation="build?.constellation" />
        <GameIcon v-if="build?.weapon" kind="weapons" :id="build.weapon.id" :name="build.weapon.name" :size="48"
          :level="build.weaponLevel" :refinement="build.refinement" />
        <WeaponPlaceholder v-else :size="48" />
        <ArtifactSetSummary :artifacts="items" :size="48" />
        <CardReplaceMark v-if="replaceLabel" />
      </component>
      <EquipmentStrip v-else :effective-stats="effectiveStats" :entries="entries">
        <template #leading>
          <GameIcon kind="characters" :id="build?.character.derivedFrom?.id ?? build?.character.id" :name="characterName" :size="64"
            :level="build?.level" :constellation="build?.constellation" />
          <GameIcon v-if="build?.weapon" kind="weapons" :id="build.weapon.id" :name="build.weapon.name" :size="64"
            :level="build.weaponLevel" :refinement="build.refinement" />
          <WeaponPlaceholder v-else :size="64" />
        </template>
      </EquipmentStrip>
      <EffectiveRollSummary inline :stacked="compact" :basis="basis" :items="items" :selected-stats="effectiveStats" />
    </div>
    <button v-if="openLabel" type="button" class="configuration-open card-detail-target" :aria-label="openLabel" :title="truncateName ? configurationName : undefined" :aria-current="current || undefined" :aria-disabled="current || undefined"
      @click="!current && emit('open')" @keydown="emit('openKeydown', $event)"></button>
  </article>
</template>
