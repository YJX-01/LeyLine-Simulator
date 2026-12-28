<script setup lang="ts">
import { computed, onMounted, ref, watch, useId } from 'vue';
import {artifactItemSchema,artifactMaxLevel,type ArtifactItem,type Build,type StatKey} from '@leyline/schema';
import {
  accountSlots,
  accountSlotLabels,
  type AccountArtifact,
  type LocalAccount,
  accountMainStats,
  accountSubstats,
  validateAccountArtifact,
  applyAccountArtifact,
  artifactMainValue,
  formatExactStatValue,
  formatGameStat,
} from '../model/account';
import {ratioStat} from '../../../shared/lib/workbench-labels';
import { loadAccountGameData } from '../../../shared/lib/catalog-release';
import {useAccountStore} from '../stores/account';
import {useErrorToast} from '../../../shared/overlays/use-error-toast';
import { unwrapReactivePlain } from '../../../shared/lib/clone-reactive';
import CatalogPicker from '../library/CatalogPicker.vue';
import ArtifactSummary from './ArtifactSummary.vue';
import UiCancelButton from '../../../shared/ui/UiCancelButton.vue';
import UiNumberStepper from '../../../shared/ui/UiNumberStepper.vue';
import StatPicker from './StatPicker.vue';
import SingleSelectPicker from '../../../shared/workbench/SingleSelectPicker.vue';
import UiButton from '../../../shared/ui/UiButton.vue';
import UiField from '../../../shared/ui/UiField.vue';
import { maxSingleSubstatRolls } from '@leyline/engine';
import {
  cycleUpgradeHistory,
  formatSubstatExactTooltip,
  legalUpgradeHistories,
  persistArtifactRolls,
  preferredUpgradeCounts,
  reconstructArtifactDistributions,
  snapSubstatValue,
} from '../model/artifacts';
const props=defineProps<{item?:AccountArtifact;inline?:boolean;targetAccount?:LocalAccount;details?:boolean}>();
const emit=defineEmits<{close:[];dirtyChange:[dirty:boolean]}>(),store=useAccountStore(),levelInputId=useId(),aliasInputId=useId(),originalAccount=props.targetAccount ?? store.account;
const draft=ref<AccountArtifact>(props.item?unwrapReactivePlain(props.item):{id:crypto.randomUUID(),name:'',slot:'flower',attack:0,real:{id:'',setId:'',slot:'flower',rarity:5,level:20,mainStat:'hp',substats:[]}});
if(!draft.value.real)draft.value.real={id:draft.value.id,setId:'',slot:draft.value.slot,rarity:5,level:20,mainStat:accountMainStats[draft.value.slot][0],substats:[]};
type Sub=ArtifactItem['substats'][number];
const subSlots=ref<(Sub|undefined)[]>(Array.from({length:4},(_,index)=>draft.value.real!.substats[index]));
const setPicker=ref<InstanceType<typeof CatalogPicker>>(),setInvalid=ref(false);
watch(()=>draft.value.real?.setId,value=>{if(value)setInvalid.value=false;});
const baseline=ref(JSON.stringify(draft.value)),sets=ref<{id:string;name:string;rarity:number;rarities:number[];slots:ArtifactItem['slot'][]}[]>([]),main=ref<Build['artifactMain']>(),error=ref(''),preview=ref(false);
useErrorToast(error);
const availableSets=computed(()=>sets.value.filter(set=>set.rarities.some(rarity=>rarity===4||rarity===5)));
const slotOptions=computed(()=>(sets.value.find(set=>set.id===draft.value.real?.setId)?.slots ?? accountSlots).map(slot=>({id:slot,name:accountSlotLabels[slot]})));
const rarityOptions=computed(()=>(sets.value.find(set=>set.id===draft.value.real?.setId)?.rarities ?? [4,5]).filter(rarity=>rarity===4||rarity===5).map(rarity=>({id:String(rarity),name:rarity===4?'四星':'五星'})));
watch(
  () => draft.value.real!.setId,
  () => {
    if (props.item) return;
    if (!slotOptions.value.some(option => option.id === draft.value.slot)) {
      draft.value.slot = slotOptions.value[0].id;
      changeSlot();
    }
    if (!rarityOptions.value.some(option => Number(option.id) === draft.value.real!.rarity)) {
      changeRarity(rarityOptions.value.at(-1)?.id ?? '5');
    }
  },
);
watch(() => JSON.stringify(draft.value), value => emit('dirtyChange', value !== baseline.value));
const available = computed(() => accountMainStats[draft.value.slot]);
const counts = computed(() => preferredUpgradeCounts(draft.value.real!));
const histories = computed(() => legalUpgradeHistories(draft.value.real!));
const distributions = computed(() => (draft.value.real ? reconstructArtifactDistributions(draft.value.real) : []));
const mainTitle = computed(() =>
  draft.value.real
    ? `精确值 ${formatExactStatValue(draft.value.real.mainStat, artifactMainValue(draft.value, main.value))}（随等级计算）`
    : '随强化等级自动计算',
);

function substatTitle(index: number) {
  const sub = subSlots.value[index];
  if (!sub || !draft.value.real || !Number.isFinite(sub.value)) return undefined;
  return formatSubstatExactTooltip(
    sub.stat,
    sub.value,
    draft.value.real.rarity,
    distributions.value[subIndex(index)],
  );
}

function syncSubs() {
  draft.value.real!.substats = subSlots.value.filter((sub): sub is Sub => !!sub);
}

let resetting = false;
const editedSubSlots = new Set<number>();

function formatSubInput(sub: Sub | undefined) {
  if (!sub || !Number.isFinite(sub.value)) return '';
  return String(Number((sub.value * (ratioStat(sub.stat) ? 100 : 1)).toPrecision(12)));
}

const subTexts = ref<string[]>(subSlots.value.map(formatSubInput));

function clearHistory() {
  for (const sub of subSlots.value) {
    if (sub) {
      delete sub.rolls;
      delete sub.tiers;
    }
  }
  delete draft.value.rollSource;
  syncSubs();
}

function changeRarity(value: string) {
  draft.value.real!.rarity = Number(value) === 4 ? 4 : 5;
  draft.value.real!.level = Math.min(draft.value.real!.level, artifactMaxLevel(draft.value.real!.rarity));
  clearHistory();
}

watch(
  [() => draft.value.real!.level, () => draft.value.real!.mainStat],
  () => {
    if (!resetting) clearHistory();
  },
  { flush: 'sync' },
);

function selectSub(index: number, stat?: StatKey) {
  editedSubSlots.delete(index);
  subSlots.value[index] = stat ? { stat, value: NaN } : undefined;
  subTexts.value[index] = '';
  clearHistory();
}

function value(index: number, event: Event) {
  const sub = subSlots.value[index];
  if (!sub) return;
  editedSubSlots.add(index);
  const input = event.target as HTMLInputElement;
  if (!input.validity?.badInput) subTexts.value[index] = input.value;
  sub.value = input.value.trim() ? Number(input.value) / (ratioStat(sub.stat) ? 100 : 1) : NaN;
  clearHistory();
}

function snapSub(index: number, input?: HTMLInputElement | null) {
  if (!editedSubSlots.has(index)) return;
  editedSubSlots.delete(index);
  const sub = subSlots.value[index];
  if (!sub || !draft.value.real) return;
  const result = snapSubstatValue(
    sub.stat,
    sub.value,
    draft.value.real.rarity,
    maxSingleSubstatRolls(draft.value.real.rarity, draft.value.real.level),
  );
  if (result?.snapped) {
    sub.value = result.value;
    subTexts.value[index] = formatSubInput(sub);
    clearHistory();
    subSlots.value = [...subSlots.value];
    if (input) input.value = subTexts.value[index];
  } else if (Number.isFinite(sub.value)) {
    subTexts.value[index] = formatSubInput(sub);
    if (input) input.value = subTexts.value[index];
  }
}

function subIndex(index: number) {
  return subSlots.value.slice(0, index).filter(Boolean).length;
}

function count(index: number) {
  return subSlots.value[index] ? counts.value[subIndex(index)]?.min : undefined;
}

function choices(index: number) {
  if (!subSlots.value[index]) return [];
  return [...new Set(histories.value.map(row => row[subIndex(index)]))].sort((a, b) => a - b);
}

function countTitle(index: number) {
  const legal = choices(index);
  if (!legal.length) return '当前数值没有合法强化组合';
  return `合法强化次数：${legal.join('、')}；${legal.length > 1 ? '点击切换' : '当前值唯一'}`;
}

function cycle(index: number) {
  if (cycleUpgradeHistory(draft.value.real!, subIndex(index))) {
    draft.value.rollSource = 'manual';
    subSlots.value = Array.from({ length: 4 }, (_, slot) => subSlots.value[slot]);
  }
}

function reset() {
  resetting = true;
  editedSubSlots.clear();
  if (props.item) draft.value = unwrapReactivePlain(props.item);
  subSlots.value = Array.from({ length: 4 }, (_, index) => draft.value.real!.substats[index]);
  subTexts.value = subSlots.value.map(formatSubInput);
  baseline.value = JSON.stringify(draft.value);
  preview.value = false;
  error.value = '';
  resetting = false;
  emit('dirtyChange', false);
}

function changeSlot() {
  draft.value.real!.slot = draft.value.slot;
  draft.value.real!.mainStat = available.value[0];
  clearHistory();
}

onMounted(async () => {
  try {
    const data = await loadAccountGameData();
    sets.value = data.catalog.sets;
    main.value = data.main;
  } catch {
    error.value = '套装目录加载失败，请重新打开。';
  }
});

function prepare(): AccountArtifact | undefined {
  try {
    for (const index of [...editedSubSlots]) snapSub(index);
    syncSubs();
    if (!draft.value.real?.setId) {
      setInvalid.value = true;
      error.value = '';
      setPicker.value?.focusTrigger();
      return undefined;
    }
    if (!props.item) {
      const set = sets.value.find(item => item.id === draft.value.real!.setId);
      if (!set) throw new Error('套装目录尚未加载，请重新选择套装。');
      draft.value.name = `${set.name} · ${accountSlotLabels[draft.value.slot]}`;
    }
    if (
      props.item
      && (draft.value.name !== props.item.name
        || draft.value.slot !== props.item.slot
        || draft.value.real.setId !== props.item.real?.setId
        || draft.value.real.rarity !== props.item.real?.rarity)
    ) {
      throw new Error('名称、部位、套装和星级属于实物身份，只能通过新建选择。');
    }
    const set = sets.value.find(entry => entry.id === draft.value.real!.setId);
    const invalidForSet = set
      ? !set.rarities.includes(draft.value.real.rarity) || !set.slots.includes(draft.value.slot)
      : !props.item?.mona?.setIdentityPending;
    if (invalidForSet) throw new Error('所选套装不接受此星级或部位。');
    const alias = draft.value.alias?.trim();
    if (alias) draft.value.alias = alias;
    else delete draft.value.alias;
    draft.value.real.id = draft.value.id;
    validateAccountArtifact(draft.value.real);
    draft.value.real = artifactItemSchema.parse(draft.value.real);
    persistArtifactRolls(draft.value);
    subSlots.value = Array.from({ length: 4 }, (_, index) => draft.value.real!.substats[index]);
    subTexts.value = subSlots.value.map(formatSubInput);
    error.value = '';
    return unwrapReactivePlain(draft.value);
  } catch (cause) {
    error.value = cause instanceof Error && cause.name !== 'ZodError'
      ? cause.message
      : '请核对强化等级与词条数值。';
    return undefined;
  }
}

function check() {
  if (prepare()) preview.value = true;
}

function apply() {
  try {
    if (!props.targetAccount && store.account !== originalAccount) {
      throw new Error('账号已切换，请重新打开。');
    }
    applyAccountArtifact(props.targetAccount ?? store.account, draft.value, props.item?.id);
    emit('close');
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '未入库，请重试。';
  }
}
defineExpose({prepare,reset});
</script>
<template>
  <div class="artifact-form" :class="{ details: details || !item }">
    <template v-if="!preview && draft.real">
      <div v-if="!item" class="artifact-identity-fields">
        <CatalogPicker
          ref="setPicker"
          :invalid="setInvalid"
          label="套装"
          image-kind="artifacts"
          v-model="draft.real.setId"
          :options="availableSets"
        />
        <UiField label="部位">
          <SingleSelectPicker
            :model-value="draft.slot"
            label="部位"
            image-kind="artifactSlots"
            :options="slotOptions"
            @update:model-value="draft.slot = $event as typeof draft.slot; changeSlot()"
          />
        </UiField>
        <UiField label="星级">
          <SingleSelectPicker
            :model-value="String(draft.real.rarity)"
            label="星级"
            :options="rarityOptions"
            @update:model-value="changeRarity"
          />
        </UiField>
      </div>
      <p v-if="item?.mona?.setIdentityPending">套装身份尚待核对，原始资料保留。</p>
      <UiField label="强化等级" :for-id="levelInputId">
        <UiNumberStepper
          :input-id="levelInputId"
          v-model="draft.real.level"
          label="强化等级"
          :minimum="0"
          :maximum="artifactMaxLevel(draft.real.rarity)"
        />
      </UiField>
      <UiField class="main-field" label="主词条">
        <div class="main-editor">
          <StatPicker v-model="draft.real.mainStat" :options="available" label="主词条" />
          <output class="main-stat-value ui-control" aria-label="主词条数值" :title="mainTitle">
            {{ formatGameStat(draft.real.mainStat, artifactMainValue(draft, main), false) }}
          </output>
        </div>
      </UiField>
      <div class="substats-editor" role="group" aria-label="四个副词条槽">
        <div v-for="(sub, index) in subSlots" :key="index" class="sub-row">
          <StatPicker
            :model-value="sub?.stat"
            :label="`副词条 ${index + 1}`"
            allow-empty
            :options="accountSubstats.filter(stat =>
              stat !== draft.real?.mainStat && (stat === sub?.stat || !subSlots.some(other => other?.stat === stat)),
            )"
            @update:model-value="selectSub(index, $event)"
            @clear="selectSub(index)"
          />
          <UiButton
            variant="outline"
            size="md"
            class="roll-count"
            :aria-label="`调整副词条 ${index + 1} 强化次数`"
            :title="countTitle(index)"
            :disabled="!sub || choices(index).length < 2"
            @click="cycle(index)"
          >
            {{ count(index) ?? (sub ? '?' : '—') }}
          </UiButton>
          <span class="stat-value ui-control" :title="substatTitle(index)">
            <input
              type="number"
              step="any"
              min="0"
              autocomplete="off"
              :disabled="!sub"
              :aria-label="`副词条 ${index + 1} 数值`"
              :value="subTexts[index]"
              @input="value(index, $event)"
              @blur="snapSub(index, $event.target as HTMLInputElement)"
              @keydown.enter="snapSub(index, $event.target as HTMLInputElement)"
            >
            <b class="stat-unit" aria-hidden="true">{{ sub && ratioStat(sub.stat) ? '%' : '' }}</b>
          </span>
        </div>
      </div>
      <UiField class="artifact-alias" label="别名" :for-id="aliasInputId">
        <input
          :id="aliasInputId"
          class="ui-control"
          v-model="draft.alias"
          aria-label="圣遗物别名"
          placeholder="可选，不改变原名称…"
          maxlength="160"
          autocomplete="off"
        >
      </UiField>
      <div v-if="!details" class="ui-cluster artifact-form-actions" data-justify="end">
        <UiCancelButton @click="emit('close')" />
        <UiButton tone="primary" @click="check">预览词条</UiButton>
      </div>
    </template>
    <template v-else-if="preview">
      <ArtifactSummary class="artifact-preview" :account="props.targetAccount" :item="draft" />
      <div class="ui-cluster artifact-form-actions" data-justify="end">
        <UiCancelButton @click="emit('close')" />
        <UiButton tone="primary" variant="soft" @click="preview = false">返回修改</UiButton>
        <UiButton tone="primary" @click="apply">{{ item ? '应用修改' : '确认入库' }}</UiButton>
      </div>
    </template>
  </div>
</template>
