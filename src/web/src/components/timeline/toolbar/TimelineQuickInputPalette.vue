<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { elements, type Project } from '@leyline/schema';
import {
  formatCursorInputValue,
  parseCursorInputValue,
  timeUnitLabel,
  type ActorActionPalette,
  type ActorStateVariableOption,
  type FocusLayerId,
  type PaletteActionChoice,
  type PaletteKeySlot,
  type PaletteSlotId,
  type TimelineQuickBuffOption,
  type TimelineQuickDamageOption,
  type TimelineShortcutActionId,
  type TimeUnit,
} from '../../../domain/timeline';
import { realElementLabel } from '../../../domain/shared/workbench-labels';
import { useLibraryPreferencesStore } from '../../../stores/library/library-preferences';

const props = withDefaults(defineProps<{
  project: Project;
  focusLayer: FocusLayerId;
  focusGlobalBuffs?: boolean;
  cursorMs: number;
  comboStep: number;
  timeUnit?: TimeUnit;
  fps?: number;
  actionPalette?: ActorActionPalette | null;
  quickDamages: readonly TimelineQuickDamageOption[];
  quickBuffs: readonly TimelineQuickBuffOption[];
  quickStates?: readonly ActorStateVariableOption[];
}>(), {
  timeUnit: 's',
  fps: 60,
});

const emit = defineEmits<{
  'select-action': [choice: PaletteActionChoice, options?: { holdDurationMs?: number }];
  'toggle-stance': [stanceId: string | null];
  'status-hint': [message: string];
  'record-damage-choice': [option: TimelineQuickDamageOption];
  'open-damage-picker': [];
  'record-buff-choice': [option: TimelineQuickBuffOption];
  'open-buff-picker': [];
  'open-monster-editor': [];
  'record-particle-pickup': [source: string, effect?: string];
  'record-energy': [energy: number];
  'record-state-choice': [option: ActorStateVariableOption];
  'open-state-picker': [];
}>();

const preferences = useLibraryPreferencesStore();
const energyReading = ref<number | ''>('');
const paletteRootRef = ref<HTMLElement>();

const pinnedSlotId = ref<PaletteSlotId | null>(null);
const hoverSlotId = ref<PaletteSlotId | null>(null);
const channelPrompt = ref<{
  slotId: PaletteSlotId;
  choice: PaletteActionChoice;
  rawValue: string | number;
} | null>(null);
const channelInputRef = ref<HTMLInputElement | HTMLInputElement[] | null>(null);

const quickSlotShortcutIds: readonly TimelineShortcutActionId[] = [
  'quickSlot1',
  'quickSlot2',
  'quickSlot3',
  'quickSlot4',
  'quickSlot5',
  'quickSlot6',
];

const unitSuffix = computed(() => timeUnitLabel(props.timeUnit));

const allSlots = computed<PaletteKeySlot[]>(() => {
  const pal = props.actionPalette;
  if (!pal) return [];
  return [...(pal.l4Entry ? [pal.l4Entry] : []), ...pal.l3Specials, ...pal.l2Core, ...pal.l1Utility];
});

type SlotGroup = {
  id: string;
  slots: PaletteKeySlot[];
  isCore: boolean;
  hasOverlays: boolean;
  sepAfter: boolean;
};

const actionSlotGroups = computed<SlotGroup[]>(() => {
  const pal = props.actionPalette;
  if (!pal) return [];
  const groups: SlotGroup[] = [];
  if (pal.l4Entry) {
    groups.push({ id: 'l4', slots: [pal.l4Entry], isCore: false, hasOverlays: true, sepAfter: true });
  }
  if (pal.l3Specials.length) {
    groups.push({ id: 'l3', slots: pal.l3Specials, isCore: false, hasOverlays: true, sepAfter: true });
  }
  groups.push({ id: 'l2', slots: pal.l2Core, isCore: true, hasOverlays: true, sepAfter: true });
  groups.push({ id: 'l1', slots: pal.l1Utility, isCore: false, hasOverlays: false, sepAfter: false });
  return groups;
});

const hasExtendedStance = computed(() => (props.actionPalette?.stances.length ?? 0) > 1);
const currentStanceOption = computed(() => {
  const pal = props.actionPalette;
  if (!pal || pal.stances.length <= 1) return null;
  if (!pal.activeStanceId) return pal.stances[0];
  return pal.stances.find(s => s.id === pal.activeStanceId) ?? pal.stances[0];
});
const isInExtendedStance = computed(() => Boolean(props.actionPalette?.activeStanceId));

watch(() => [props.actionPalette?.actorId, props.actionPalette?.activeStanceId, props.focusLayer], () => {
  closeOverlays();
});

function closeOverlays() {
  pinnedSlotId.value = null;
  hoverSlotId.value = null;
  channelPrompt.value = null;
}

function isMultiOptionSlot(slot: PaletteKeySlot): boolean {
  return slot.options.length > 1;
}

function isChannelSlot(slot: PaletteKeySlot): boolean {
  return slot.options.length === 1 && Boolean(slot.options[0]?.channel);
}

function hasSlotIndicator(slot: PaletteKeySlot): boolean {
  return isMultiOptionSlot(slot) || isChannelSlot(slot);
}

function isPopoverVisible(slot: PaletteKeySlot): boolean {
  if (!isMultiOptionSlot(slot)) return false;
  if (channelPrompt.value?.slotId === slot.slotId) return false;
  return pinnedSlotId.value === slot.slotId || hoverSlotId.value === slot.slotId;
}

function slotTooltip(slot: PaletteKeySlot): string {
  const key = slot.shortcutId ? preferences.shortcutKeycap(slot.shortcutId) : '';
  const parts = [slot.tip];
  if (key) parts.push(`快捷键 ${key}`);
  if (isMultiOptionSlot(slot)) {
    const hints = slot.options
      .map(opt => (opt.subKey ? `${opt.shortLabel} (${opt.subKey})` : opt.shortLabel))
      .join(' / ');
    parts.push(`子项：${hints}`);
  } else if (isChannelSlot(slot)) {
    parts.push('点击或按键输入持续时长（回车默认 1s）');
  }
  return parts.join('\n');
}

function openChannelPrompt(slotId: PaletteSlotId, choice: PaletteActionChoice) {
  const defaultMs = choice.channel?.defaultDurationMs ?? 1000;
  pinnedSlotId.value = null;
  hoverSlotId.value = null;
  channelPrompt.value = {
    slotId,
    choice,
    rawValue: formatCursorInputValue(defaultMs, props.timeUnit, props.fps),
  };
  void nextTick(() => {
    const el = Array.isArray(channelInputRef.value) ? channelInputRef.value[0] : channelInputRef.value;
    el?.focus();
    el?.select();
  });
}

function commitChoice(slotId: PaletteSlotId, choice: PaletteActionChoice) {
  if (choice.channel) {
    openChannelPrompt(slotId, choice);
    return;
  }
  closeOverlays();
  emit('select-action', choice);
}

function confirmChannelPrompt() {
  const prompt = channelPrompt.value;
  if (!prompt) return;
  const rawText = String(prompt.rawValue ?? '').trim();
  const parsedNum = Number(rawText);
  const defaultMs = prompt.choice.channel?.defaultDurationMs ?? 1000;
  const rawMs = rawText === '' || !Number.isFinite(parsedNum) || parsedNum <= 0
    ? defaultMs
    : parseCursorInputValue(parsedNum, props.timeUnit, props.fps);
  const minMs = prompt.choice.channel?.minDurationMs ?? 50;
  const maxMs = prompt.choice.channel?.maxDurationMs ?? 60000;
  const holdDurationMs = Math.max(minMs, Math.min(maxMs, Math.round(rawMs)));
  const choice = prompt.choice;
  closeOverlays();
  emit('select-action', choice, { holdDurationMs });
}

function handleSlotClick(slot: PaletteKeySlot) {
  if (isMultiOptionSlot(slot)) {
    channelPrompt.value = null;
    pinnedSlotId.value = pinnedSlotId.value === slot.slotId ? null : slot.slotId;
    return;
  }
  const sole = slot.options[0];
  if (sole) commitChoice(slot.slotId, sole);
}

function handleSlotMouseEnter(slot: PaletteKeySlot) {
  if (!isMultiOptionSlot(slot)) return;
  if (pinnedSlotId.value && pinnedSlotId.value !== slot.slotId) return;
  if (channelPrompt.value) return;
  hoverSlotId.value = slot.slotId;
}

function handleSlotMouseLeave(slot: PaletteKeySlot) {
  if (hoverSlotId.value === slot.slotId) hoverSlotId.value = null;
}

function handleCycleStance() {
  const pal = props.actionPalette;
  if (!pal || pal.stances.length <= 1) return;
  const activeKey = pal.activeStanceId ?? '__base__';
  const idx = pal.stances.findIndex(s => s.id === activeKey);
  const next = pal.stances[(idx + 1) % pal.stances.length];
  emit('toggle-stance', next.id === '__base__' ? null : next.id);
}

function triggerSlotByShortcut(slotId: PaletteSlotId): boolean {
  const slot = allSlots.value.find(item => item.slotId === slotId);
  if (!slot) {
    if (slotId === 'entry') emit('status-hint', '当前角色无特殊出场动作');
    else if (slotId === 'special-skill') emit('status-hint', '当前角色无特E动作');
    else if (slotId === 'special-burst') emit('status-hint', '当前角色无特Q动作');
    return true;
  }
  if (isMultiOptionSlot(slot)) {
    if (pinnedSlotId.value === slot.slotId) {
      const first = slot.options[0];
      if (first) commitChoice(slot.slotId, first);
      return true;
    }
    channelPrompt.value = null;
    pinnedSlotId.value = slot.slotId;
    return true;
  }
  const sole = slot.options[0];
  if (sole) commitChoice(slot.slotId, sole);
  return true;
}

function onWindowKeydown(event: KeyboardEvent) {
  if (channelPrompt.value) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeOverlays();
    }
    return;
  }
  if (!pinnedSlotId.value) return;
  const target = event.target as HTMLElement | null;
  if (target?.closest('input, textarea, select, dialog')) return;
  const slot = allSlots.value.find(item => item.slotId === pinnedSlotId.value);
  if (!slot) {
    pinnedSlotId.value = null;
    return;
  }
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    closeOverlays();
    return;
  }
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  const upper = event.key.toUpperCase();
  if (event.key === 'Enter') {
    const first = slot.options[0];
    if (first) {
      event.preventDefault();
      event.stopPropagation();
      commitChoice(slot.slotId, first);
    }
    return;
  }
  const matchedOption = slot.options.find(opt => opt.subKey?.toUpperCase() === upper);
  if (matchedOption) {
    event.preventDefault();
    event.stopPropagation();
    commitChoice(slot.slotId, matchedOption);
    return;
  }
  if (upper === 'K' || upper === 'L') {
    event.preventDefault();
    event.stopPropagation();
    return;
  }
  if (upper === '1' || upper === '2' || upper === '3') {
    const idx = Number(upper) - 1;
    const byIdx = slot.options[idx];
    if (byIdx) {
      event.preventDefault();
      event.stopPropagation();
      commitChoice(slot.slotId, byIdx);
    }
  }
}

function onDocPointerDown(event: PointerEvent) {
  if (!pinnedSlotId.value && !channelPrompt.value) return;
  const target = event.target as Node | null;
  if (target && paletteRootRef.value?.contains(target)) return;
  closeOverlays();
}

onMounted(() => {
  window.addEventListener('keydown', onWindowKeydown, true);
  document.addEventListener('pointerdown', onDocPointerDown, true);
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onWindowKeydown, true);
  document.removeEventListener('pointerdown', onDocPointerDown, true);
});

defineExpose({
  triggerSlotByShortcut,
  closeOverlays,
});

const monsterSummary = computed(() => {
  const enemy = props.project.enemy;
  if (!enemy) return null;
  const pct = (v: number) => `${Number((v * 100).toPrecision(10))}%`;
  const notable = elements
    .filter(el => Math.abs(enemy.resistances[el] - 0.1) > 1e-6)
    .map(el => `${realElementLabel(el)} ${pct(enemy.resistances[el])}`);
  return {
    level: enemy.level,
    defRed: Number((enemy.defenseReduction * 100).toPrecision(10)),
    defIgn: Number((enemy.defenseIgnore * 100).toPrecision(10)),
    notable,
  };
});

function slotKeycap(index: number, fallback?: string): string {
  const id = quickSlotShortcutIds[index];
  if (id) return preferences.shortcutKeycap(id);
  return fallback ?? '';
}

function damageOptionTooltip(option: TimelineQuickDamageOption, index: number): string {
  const key = slotKeycap(index, option.shortcutKey);
  const lines = [`${option.choice.icon.title} ${option.choice.name}`];
  if (key) lines.push(`快捷键 ${key}`);
  if (option.choice.scaling) lines.push(`倍率 ${option.choice.scaling}`);
  if (option.choice.note) lines.push(option.choice.note);
  return lines.join('\n');
}

function buffOptionTooltip(option: TimelineQuickBuffOption, index: number): string {
  const key = slotKeycap(index, option.shortcutKey);
  return `${option.label}${key ? `\n快捷键 ${key}` : ''}\n${option.display.summary}`;
}

function stateOptionTooltip(option: ActorStateVariableOption, index: number): string {
  const key = slotKeycap(index);
  const lines = [option.label];
  if (key) lines.push(`快捷键 ${key}`);
  if (option.defaultDurationMs) lines.push(`默认持续 ${(option.defaultDurationMs / 1000).toFixed(option.defaultDurationMs % 1000 === 0 ? 0 : 2)}s`);
  return lines.join('\n');
}

function submitEnergy() {
  if (energyReading.value === '' || !Number.isFinite(Number(energyReading.value)) || Number(energyReading.value) < 0) return;
  emit('record-energy', Number(energyReading.value));
  energyReading.value = '';
}

const quickLayerConfig = computed(() => {
  if (props.focusLayer === 'damage') {
    return {
      accent: 'anemo',
      emptyHint: '当前角色暂无可录伤害',
      missingTeamHint: '载入队伍后即可录入伤害',
      moreLabel: '更多伤害',
      moreTitle: '打开完整伤害选择器（支持搜索、武器/圣遗物触发与独立反应）',
      items: props.quickDamages.map((option, index) => ({
        key: `${option.choice.skillId}-${option.choice.ref.hitId}`,
        label: option.shortLabel,
        keycap: slotKeycap(index, option.shortcutKey),
        title: damageOptionTooltip(option, index),
        onClick: () => emit('record-damage-choice', option),
      })),
      onMore: () => emit('open-damage-picker'),
    };
  }
  if (props.focusLayer === 'buffs') {
    return {
      accent: 'electro',
      emptyHint: props.focusGlobalBuffs ? '当前队伍暂无可手动添加的全局增益' : '当前队伍暂无可手动触发的限时增益',
      missingTeamHint: '载入队伍后即可录入增益',
      moreLabel: '更多增益',
      moreTitle: '打开全部队伍增益选择器',
      items: props.quickBuffs.map((option, index) => ({
        key: option.key,
        label: option.label,
        keycap: slotKeycap(index, option.shortcutKey),
        title: buffOptionTooltip(option, index),
        onClick: () => emit('record-buff-choice', option),
      })),
      onMore: () => emit('open-buff-picker'),
    };
  }
  if (props.focusLayer !== 'action' && props.focusLayer !== 'monster' && props.focusLayer !== 'energy') {
    return {
      accent: 'anemo',
      emptyHint: '当前角色暂无特殊状态',
      missingTeamHint: '载入队伍后即可录入状态',
      moreLabel: '更多状态',
      moreTitle: '打开全部角色状态选择器',
      items: (props.quickStates ?? []).slice(0, 6).map((option, index) => ({
        key: option.key,
        label: option.label,
        keycap: slotKeycap(index),
        title: stateOptionTooltip(option, index),
        onClick: () => emit('record-state-choice', option),
      })),
      onMore: () => emit('open-state-picker'),
    };
  }
  return null;
});
</script>

<template>
  <div ref="paletteRootRef" class="deck-row deck-row-inputs">
    <div class="action-strip skill-palette" role="group" aria-label="当前图层快捷操作">
      <template v-if="focusLayer === 'action'">
        <template v-if="project.candidate.actors.length && actionPalette">
          <template v-for="group in actionSlotGroups" :key="group.id">
            <div
              v-for="slot in group.slots"
              :key="slot.slotId"
              class="slot-anchor"
              @mouseenter="group.hasOverlays ? handleSlotMouseEnter(slot) : undefined"
              @mouseleave="group.hasOverlays ? handleSlotMouseLeave(slot) : undefined"
            >
              <button
                type="button"
                :class="group.isCore
                  ? [
                    'ui-action key-cap',
                    {
                      soft: !slot.prime,
                      'has-combo-badge': slot.slotId === 'normal',
                      'is-stance': slot.isStanceModified,
                      'is-open': pinnedSlotId === slot.slotId || channelPrompt?.slotId === slot.slotId,
                    },
                  ]
                  : [
                    'act-secondary',
                    {
                      'is-stance': group.id !== 'l4' && slot.isStanceModified,
                      'is-open': group.hasOverlays && (
                        pinnedSlotId === slot.slotId
                        || (group.id === 'l3' && channelPrompt?.slotId === slot.slotId)
                      ),
                    },
                  ]"
                :data-size="group.isCore ? 'md' : undefined"
                :data-accent="group.isCore ? (slot.isStanceModified ? 'electro' : (slot.prime ? 'anemo' : 'hydro')) : undefined"
                :aria-haspopup="group.hasOverlays && isMultiOptionSlot(slot) ? 'menu' : undefined"
                :aria-expanded="group.hasOverlays && isMultiOptionSlot(slot) ? isPopoverVisible(slot) : undefined"
                :title="slotTooltip(slot)"
                @click="handleSlotClick(slot)"
              >
                <span
                  v-if="group.isCore && slot.slotId === 'normal'"
                  class="combo-corner-badge"
                  :class="{ 'is-stance': slot.isStanceModified }"
                  aria-hidden="true"
                >
                  {{ Math.max(1, Math.min(actionPalette.normalMaxSteps, comboStep)) }}
                </span>
                <span :class="group.isCore ? 'key-cap-label' : undefined">{{ slot.label }}</span>
                <kbd
                  v-if="slot.shortcutId && preferences.shortcutKeycap(slot.shortcutId)"
                  class="axis-kbd"
                  :class="{ 'on-solid': group.isCore && slot.prime }"
                  data-ui-badge="normal"
                >
                  {{ preferences.shortcutKeycap(slot.shortcutId) }}
                </kbd>
                <span v-if="group.hasOverlays && hasSlotIndicator(slot)" class="slot-caret" aria-hidden="true">▾</span>
              </button>
              <div v-if="group.hasOverlays && isPopoverVisible(slot)" class="slot-popover" role="menu">
                <button
                  v-for="opt in slot.options"
                  :key="opt.key"
                  type="button"
                  role="menuitem"
                  class="slot-pop-item"
                  @click="commitChoice(slot.slotId, opt)"
                >
                  <span>{{ opt.shortLabel }}</span>
                  <kbd v-if="opt.subKey" class="axis-kbd" data-ui-badge="normal">{{ opt.subKey }}</kbd>
                </button>
              </div>
              <form
                v-if="(group.id === 'l3' || group.isCore) && channelPrompt?.slotId === slot.slotId"
                class="slot-popover channel-popover"
                novalidate
                @submit.prevent="confirmChannelPrompt"
              >
                <label class="channel-label">
                  <span>时长</span>
                  <input
                    ref="channelInputRef"
                    v-model="channelPrompt.rawValue"
                    class="axis-compact-input channel-input"
                    type="number"
                    :min="timeUnit === 's' ? 0.05 : 1"
                    step="any"
                    :aria-label="`持续时长（${unitSuffix}）`"
                    @keydown.esc.stop.prevent="closeOverlays"
                  >
                  <span class="channel-unit">{{ unitSuffix }}</span>
                </label>
                <button type="submit" class="ui-action" data-size="sm" data-accent="anemo">确定</button>
              </form>
            </div>
            <span v-if="group.sepAfter" class="deck-sep" aria-hidden="true"></span>
          </template>
          <template v-if="hasExtendedStance && currentStanceOption">
            <span class="deck-sep" aria-hidden="true"></span>
            <button
              type="button"
              class="act-secondary stance-toggle-btn"
              :class="{ 'is-stance': isInExtendedStance }"
              :aria-pressed="isInExtendedStance"
              :title="`当前姿态：${currentStanceOption.label}（点击切换）`"
              @click="handleCycleStance"
            >
              <span>{{ currentStanceOption.label }}</span>
              <span class="stance-arrows" aria-hidden="true">⇄</span>
            </button>
          </template>
        </template>
        <span v-else class="strip-hint">载入队伍后即可快捷录入动作</span>
      </template>

      <template v-else-if="quickLayerConfig">
        <template v-if="project.candidate.actors.length">
          <button
            v-for="item in quickLayerConfig.items"
            :key="item.key"
            type="button"
            class="ui-action soft quick-choice-btn"
            data-size="md"
            :data-accent="quickLayerConfig.accent"
            :title="item.title"
            @click="item.onClick()"
          >
            <span class="choice-lbl">{{ item.label }}</span>
            <kbd v-if="item.keycap" class="axis-kbd" data-ui-badge="normal">{{ item.keycap }}</kbd>
          </button>
          <span v-if="!quickLayerConfig.items.length" class="strip-hint">{{ quickLayerConfig.emptyHint }}</span>
          <button
            type="button"
            class="ui-action"
            data-size="md"
            data-accent="hydro"
            :title="quickLayerConfig.moreTitle"
            @click="quickLayerConfig.onMore()"
          >
            {{ quickLayerConfig.moreLabel }}
          </button>
        </template>
        <span v-else class="strip-hint">{{ quickLayerConfig.missingTeamHint }}</span>
      </template>

      <template v-else-if="focusLayer === 'monster'">
        <template v-if="monsterSummary">
          <span class="monster-chip">Lv.{{ monsterSummary.level }}</span>
          <span class="monster-chip">减防 {{ monsterSummary.defRed }}%</span>
          <span class="monster-chip">无视 {{ monsterSummary.defIgn }}%</span>
          <span v-for="text in monsterSummary.notable.slice(0, 4)" :key="text" class="monster-chip res">{{ text }}</span>
          <span v-if="!monsterSummary.notable.length" class="strip-hint">全元素基础抗性 10%</span>
        </template>
        <span v-else class="strip-hint">目标未设置</span>
        <button
          type="button"
          class="ui-action"
          data-size="md"
          data-accent="pyro"
          title="调整怪物等级、减防、无视防御与各元素抗性"
          @click="emit('open-monster-editor')"
        >
          调整怪物抗性
        </button>
      </template>

      <template v-else-if="focusLayer === 'energy'">
        <input
          v-model.number="energyReading"
          class="axis-compact-input energy-input"
          type="number"
          min="0"
          step="any"
          aria-label="能量读数"
          placeholder="能量"
        >
        <button type="button" class="ui-action soft" data-size="md" :disabled="energyReading === ''" @click="submitEnergy">
          记录能量
        </button>
      </template>
    </div>
  </div>
</template>

<style scoped>
.deck-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px 6px;
  padding: 5px 10px;
  min-width: 0;
}

.deck-row-inputs {
  background: color-mix(in srgb, var(--surface-raised) 70%, var(--surface-subtle));
}

.action-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.deck-sep {
  width: 1px;
  height: 20px;
  background: var(--line);
  flex-shrink: 0;
}

.slot-anchor {
  position: relative;
  display: inline-flex;
  align-items: center;
}

button.ui-action.key-cap[data-size='md'] {
  position: relative;
  padding: 0 8px;
  gap: 5px;
  font-weight: 700;
}

button.ui-action.key-cap.has-combo-badge[data-size='md'] {
  padding-inline-start: 22px;
}

.combo-corner-badge {
  position: absolute;
  top: 3px;
  left: 4px;
  min-width: 13px;
  height: 13px;
  padding: 0 2px;
  border-radius: 3px;
  background: color-mix(in srgb, var(--element-hydro-primary) 22%, var(--surface-raised));
  color: var(--element-hydro-deep);
  font-size: var(--font-timeline-compact);
  font-weight: 700;
  line-height: 13px;
  text-align: center;
  font-variant-numeric: tabular-nums;
  pointer-events: none;
}

.combo-corner-badge.is-stance {
  background: color-mix(in srgb, var(--surface-raised) 86%, transparent);
  color: var(--element-electro-deep);
}

.slot-caret {
  font-size: var(--font-timeline-compact);
  line-height: 1;
  opacity: 0.75;
  margin-inline-start: -1px;
}

.act-secondary {
  --button-hover-border: var(--element-hydro-primary);
  height: var(--control-height-md);
  min-height: var(--control-height-md);
  padding: 0 8px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface-raised);
  color: var(--ink);
  font-size: var(--font-timeline-compact);
  font-weight: 700;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  cursor: pointer;
}

.act-secondary:hover {
  background: var(--element-hydro-light);
  color: var(--element-hydro-deep);
}

.act-secondary.is-stance,
.stance-toggle-btn.is-stance {
  border-color: var(--element-electro-primary);
  background: var(--element-electro-light);
  color: var(--element-electro-deep);
}

.act-secondary.is-open,
.key-cap.is-open {
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--element-hydro-primary) 35%, transparent);
}

.stance-toggle-btn {
  gap: 4px;
}

.stance-arrows {
  font-size: 11px;
  opacity: 0.8;
}

.slot-popover {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  z-index: 45;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface-raised);
  box-shadow: 0 8px 20px color-mix(in srgb, var(--ink) 14%, transparent);
  white-space: nowrap;
}

.slot-pop-item {
  height: var(--control-height-sm);
  min-height: var(--control-height-sm);
  padding: 0 8px;
  border: 1px solid var(--line);
  border-radius: calc(var(--control-radius) - 3px);
  background: var(--surface);
  color: var(--ink);
  font-size: var(--font-timeline-compact);
  font-weight: 700;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  cursor: pointer;
}

.slot-pop-item:hover {
  border-color: var(--element-anemo-primary);
  background: var(--element-anemo-light);
  color: var(--element-anemo-deep);
}

.channel-popover {
  padding: 5px 6px;
  gap: 6px;
}

.channel-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: var(--font-timeline-compact);
  font-weight: 700;
  color: var(--muted);
}

input.axis-compact-input.channel-input {
  width: 68px;
  min-width: 68px;
  flex: 0 0 68px;
  height: var(--control-height-sm);
  min-height: var(--control-height-sm);
  padding: 0 6px;
  text-align: center;
  font-variant-numeric: tabular-nums;
}

.channel-unit {
  color: var(--muted);
  font-weight: 700;
}

.quick-choice-btn {
  max-width: 186px;
  gap: 5px;
}

.choice-lbl {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.monster-chip {
  height: var(--control-height-md);
  padding: 0 9px;
  border: 1px solid var(--line);
  border-radius: 4px;
  background: var(--surface-raised);
  color: var(--ink);
  font-size: var(--font-timeline-compact);
  font-weight: 700;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  white-space: nowrap;
}

.monster-chip.res {
  border-color: var(--element-pyro-primary);
  background: var(--element-pyro-light);
  color: var(--element-pyro-deep);
}

input.energy-input {
  width: 82px;
}

.strip-hint {
  color: var(--muted);
  font-size: var(--font-timeline-compact);
  line-height: 1.2;
}

@media (max-width: 700px) {
  .deck-row {
    padding: 6px 8px;
  }
}
</style>
