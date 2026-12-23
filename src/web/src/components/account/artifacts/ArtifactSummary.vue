<script lang="ts">
import type { Build } from '@leyline/schema';
import { loadAccountGameData } from '../../../domain/account/account-presentation';

type ArtifactRollsModule = typeof import('../../../domain/account/artifact-rolls');

let cachedMain: Build['artifactMain'] | undefined;
let mainPromise: Promise<Build['artifactMain'] | undefined> | undefined;
let cachedRolls: ArtifactRollsModule | undefined;
let rollsPromise: Promise<ArtifactRollsModule | undefined> | undefined;

function ensureArtifactMain(): Promise<Build['artifactMain'] | undefined> {
  if (cachedMain) return Promise.resolve(cachedMain);
  mainPromise ??= loadAccountGameData()
    .then(data => {
      cachedMain = data.main;
      return data.main;
    })
    .catch(() => {
      mainPromise = undefined;
      return undefined;
    });
  return mainPromise;
}

function ensureArtifactRolls(): Promise<ArtifactRollsModule | undefined> {
  if (cachedRolls) return Promise.resolve(cachedRolls);
  rollsPromise ??= import('../../../domain/account/artifact-rolls')
    .then(module => {
      cachedRolls = module;
      return module;
    })
    .catch(() => {
      rollsPromise = undefined;
      return undefined;
    });
  return rollsPromise;
}
</script>

<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, watch } from 'vue';
import type { StatKey } from '@leyline/schema';
import GameIcon from '../../ui/GameIcon.vue';
import StatLabel from '../../ui/StatLabel.vue';
import ArtifactPortrait from './ArtifactPortrait.vue';
import { useArtifactCombinationsStore } from '../../../stores/library/artifact-combinations';
import { useAccountStore } from '../../../stores/account/account';
import { accountSlotLabels, type AccountArtifact, type LocalAccount } from '../../../domain/account/account';
import {
  artifactMainValue,
  formatExactStatValue,
  formatGameStat,
} from '../../../domain/account/account-presentation';

const props = defineProps<{
  item: AccountArtifact;
  account?: LocalAccount;
  variant?: 'relaxed' | 'compact';
  effectiveStats?: readonly StatKey[];
  wearers?: { name: string; id?: string; label?: string }[];
  mainTable?: Build['artifactMain'];
  favorite?: number;
  hideWearers?: boolean;
}>();

const store = useAccountStore();
const favorites = useArtifactCombinationsStore();

const density = computed(() => props.variant ?? 'compact');
const effective = computed(() => props.effectiveStats ?? []);
const favorite = computed(() =>
  props.favorite !== undefined
    ? props.favorite
    : favorites.artifactFavoriteLevel((props.account ?? store.account).id, props.item.id),
);
const wearers = computed(() => {
  if (props.hideWearers) return [];
  if (props.wearers) return props.wearers;
  const local = (props.account ?? store.account).characters
    .filter(character => Object.values(character.equipment).includes(props.item.id))
    .map(character => ({
      name: character.name,
      id: character.build?.character.id,
      label: '本地装备',
    }));
  if (local.length) return local;
  return props.item.mona?.equippedBy
    ? [{ name: props.item.mona.equippedBy, id: undefined, label: '原始穿戴备注' }]
    : [];
});

const loadedMain = shallowRef<Build['artifactMain'] | undefined>(cachedMain);
const rolls = shallowRef<ArtifactRollsModule | undefined>(cachedRolls);
const tooltipActive = ref(false);

const effectiveMain = computed(() => props.mainTable ?? loadedMain.value);
const counts = computed(() =>
  density.value === 'relaxed' && props.item.real && rolls.value
    ? rolls.value.preferredUpgradeCounts(props.item.real)
    : [],
);
const distributions = computed(() =>
  (density.value === 'relaxed' || tooltipActive.value) && props.item.real && rolls.value
    ? rolls.value.reconstructArtifactDistributions(props.item.real)
    : [],
);

function rollTitle(index: number) {
  const count = counts.value[index];
  if (!count) return '无合法强化组合';
  const source = props.item.rollSource === 'manual'
    ? '手动选择'
    : props.item.rollSource === 'inferred'
      ? '已保存推定'
      : count.recorded
        ? '展柜记录'
        : '合法推定';
  return `强化+${count.min}次（${source}）`;
}

const summaryTitle = computed(() => {
  const base = (props.item.alias ?? props.item.name).trim().replace(/\s*·\s*/g, ' ');
  const slotLabel = accountSlotLabels[props.item.slot];
  if (!base) return slotLabel;
  return base.includes(slotLabel) ? base : `${base} ${slotLabel}`;
});

const mainTitle = computed(() =>
  props.item.real
    ? `精确值 ${formatExactStatValue(props.item.real.mainStat, artifactMainValue(props.item, effectiveMain.value))}`
    : `旧版攻击增量 ${Math.round(props.item.attack)}`,
);

function substatTitle(index: number) {
  const sub = props.item.real?.substats[index];
  if (!sub || !props.item.real) return undefined;
  return rolls.value?.formatSubstatExactTooltip(
    sub.stat,
    sub.value,
    props.item.real.rarity,
    distributions.value[index],
  ) ?? `保存值 ${formatExactStatValue(sub.stat, sub.value)}`;
}

function loadRelaxedAssets() {
  if (!props.mainTable && !loadedMain.value) {
    void ensureArtifactMain().then(value => {
      if (value) loadedMain.value = value;
    });
  }
  if (!rolls.value) {
    void ensureArtifactRolls().then(module => {
      if (module) rolls.value = module;
    });
  }
}

function activateTooltip() {
  if (tooltipActive.value) return;
  tooltipActive.value = true;
  if (!rolls.value && props.item.real) {
    void ensureArtifactRolls().then(module => {
      if (module) rolls.value = module;
    });
  }
}

onMounted(() => {
  if (density.value === 'relaxed') loadRelaxedAssets();
});

watch(density, next => {
  if (next === 'relaxed') loadRelaxedAssets();
});
</script>

<template>
  <div
    class="artifact-summary"
    :class="density"
    :title="summaryTitle"
    @pointerenter="activateTooltip"
    @focusin="activateTooltip"
  >
    <div class="artifact-visual">
      <ArtifactPortrait
        :item="item"
        :size="density === 'compact' ? 64 : undefined"
        main
        :favorite="favorite"
        :transparent-badges="density === 'compact'"
      >
        <div
          v-if="density === 'relaxed' && wearers.length && item.inventoryId !== null"
          class="artifact-wearers"
          :aria-label="wearers.map(entry => `${entry.label ?? '装备'}：${entry.name}`).join('；')"
        >
          <span
            v-for="entry in wearers.slice(0, 2)"
            :key="entry.name"
            :title="`${entry.label ?? '装备'}：${entry.name}`"
          >
            <GameIcon kind="characters" :id="entry.id" :name="entry.name" :size="20" />
          </span>
          <span
            v-if="wearers.length > 2"
            class="wearer-more"
            :title="wearers.slice(2).map(entry => entry.name).join('、')"
          >…</span>
        </div>
      </ArtifactPortrait>
      <slot name="portrait-action" />
    </div>

    <div v-if="density === 'relaxed'" class="artifact-values">
      <p class="summary-main">
        <StatLabel v-if="item.real" :stat="item.real.mainStat" short />
        <span v-else>旧版攻击增量</span>
        <b :title="mainTitle">
          {{ item.real ? formatGameStat(item.real.mainStat, artifactMainValue(item, effectiveMain), false) : Math.round(item.attack) }}
        </b>
      </p>
      <dl v-if="item.real">
        <template v-for="(sub, index) in item.real.substats" :key="sub.stat">
          <dt :class="{ 'effective-substat': effective.includes(sub.stat) }">
            <span class="roll-slot">
              <span
                v-if="counts[index] && counts[index]!.min > 0"
                class="roll-count"
                :title="rollTitle(index)"
                :aria-label="rollTitle(index)"
              >{{ counts[index]!.min }}</span>
              <span
                v-else-if="rolls && !counts[index]"
                class="roll-unknown"
                :title="rollTitle(index)"
              >?</span>
            </span>
            <StatLabel :stat="sub.stat" />
          </dt>
          <dd
            :class="{ 'effective-substat': effective.includes(sub.stat) }"
            :title="substatTitle(index)"
          >{{ formatGameStat(sub.stat, sub.value) }}</dd>
        </template>
      </dl>
    </div>

    <div v-else-if="item.real" class="compact-substats">
      <span
        v-for="(sub, index) in item.real.substats"
        :key="sub.stat"
        class="compact-entry"
        :class="{ 'effective-substat': effective.includes(sub.stat) }"
      >
        <StatLabel :stat="sub.stat" />
        <span aria-hidden="true">+</span>
        <b :title="substatTitle(index)">{{ formatGameStat(sub.stat, sub.value) }}</b>
      </span>
    </div>

    <span v-else class="pending">旧资料待补全</span>
    <p v-if="item.mona?.setIdentityPending" class="pending">套装身份待核对，暂不可用于计算。</p>
    <div v-if="$slots.footer" class="artifact-summary-footer">
      <slot name="footer" />
    </div>
  </div>
</template>
