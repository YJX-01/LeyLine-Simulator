<script setup lang="ts">
import { computed, ref } from 'vue';
import { elements, type Project } from '@leyline/schema';
import {
  type ActorStateVariableOption,
  type FocusLayerId,
  type QuickActionKind,
  type TimelineQuickBuffOption,
  type TimelineQuickDamageOption,
  type TimelineShortcutActionId,
} from '../../domain/timeline';
import { realElementLabel } from '../../domain/shared/workbench-labels';
import { useLibraryPreferencesStore } from '../../stores/library-preferences';
import CornerBadge from '../ui/CornerBadge.vue';

const props = defineProps<{
  project: Project;
  focusLayer: FocusLayerId;
  focusGlobalBuffs?: boolean;
  cursorMs: number;
  comboStep: number;
  quickDamages: readonly TimelineQuickDamageOption[];
  quickBuffs: readonly TimelineQuickBuffOption[];
  quickStates?: readonly ActorStateVariableOption[];
  timingMode?: 'optimal' | 'practical';
}>();

const emit = defineEmits<{
  'quick-action': [kind: QuickActionKind];
  'expand-actions': [];
  'open-timing': [];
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

const quickSlotShortcutIds: readonly TimelineShortcutActionId[] = [
  'quickSlot1',
  'quickSlot2',
  'quickSlot3',
  'quickSlot4',
  'quickSlot5',
  'quickSlot6',
];

const coreActions = computed<{
  kind: QuickActionKind;
  actionId: TimelineShortcutActionId;
  label: string;
  tip: string;
  prime?: boolean;
}[]>(() => [
  { kind: 'normal', actionId: 'actionNormal', label: '普攻', tip: `普攻 A${props.comboStep}（连按自动递进连段）` },
  { kind: 'charged', actionId: 'actionCharged', label: '重击', tip: '重击（重置普攻连段）' },
  { kind: 'skill', actionId: 'actionSkill', label: '战技', tip: '元素战技', prime: true },
  { kind: 'burst', actionId: 'actionBurst', label: '爆发', tip: '元素爆发', prime: true },
]);

const secondaryActions: {
  kind: QuickActionKind;
  actionId: TimelineShortcutActionId;
  sr: string;
  short: string;
  tip: string;
}[] = [
  { kind: 'switch', actionId: 'actionSwitch', sr: '切人', short: '切人', tip: '显式插入切人' },
  { kind: 'dash', actionId: 'actionDash', sr: '闪避', short: '闪避', tip: '闪避取消' },
  { kind: 'jump', actionId: 'actionJump', sr: '跳跃', short: '跳跃', tip: '跳跃取消' },
  { kind: 'special-skill', actionId: 'actionSpecialSkill', sr: '特殊战技', short: '特殊E', tip: '特殊战技 / 长按战技' },
  { kind: 'special-burst', actionId: 'actionSpecialBurst', sr: '特殊爆发', short: '特殊Q', tip: '特殊爆发 / 短按大招' },
  { kind: 'plunge', actionId: 'actionPlunge', sr: '下落攻击', short: '下落', tip: '下落攻击' },
];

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
  const lines = [`${option.choice.skillName} ${option.choice.name}`];
  if (key) lines.push(`快捷键 ${key}`);
  if (option.choice.scaling) lines.push(`倍率 ${option.choice.scaling}`);
  if (option.choice.note) lines.push(option.choice.note);
  return lines.join('\n');
}

function buffOptionTooltip(option: TimelineQuickBuffOption, index: number): string {
  const key = slotKeycap(index, option.shortcutKey);
  return `${option.label}${key ? `\n快捷键 ${key}` : ''}\n${option.summary}`;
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
</script>

<template>
  <div class="deck-row deck-row-inputs">
    <div class="action-strip skill-palette" role="group" aria-label="当前图层快捷操作">
      <template v-if="focusLayer === 'action'">
        <template v-if="project.candidate.actors.length">
          <button
            v-for="item in coreActions"
            :key="item.kind"
            type="button"
            class="ui-action key-cap"
            :class="item.prime ? '' : 'soft'"
            data-size="md"
            :data-accent="item.prime ? 'anemo' : 'hydro'"
            :title="`${item.tip}${preferences.shortcutKeycap(item.actionId) ? `\n快捷键 ${preferences.shortcutKeycap(item.actionId)}` : ''}`"
            @click="emit('quick-action', item.kind)"
          >
            <span>{{ item.label }}</span>
            <kbd
              v-if="preferences.shortcutKeycap(item.actionId)"
              class="axis-kbd"
              :class="{ 'on-solid': item.prime }"
              data-ui-badge="normal"
            >
              {{ preferences.shortcutKeycap(item.actionId) }}
            </kbd>
          </button>
          <span class="deck-sep" aria-hidden="true"></span>
          <button
            v-for="item in secondaryActions"
            :key="item.kind"
            type="button"
            class="act-secondary"
            :title="`${item.tip}${preferences.shortcutKeycap(item.actionId) ? `\n快捷键 ${preferences.shortcutKeycap(item.actionId)}` : ''}`"
            @click="emit('quick-action', item.kind)"
          >
            <span class="axis-sr-only">{{ item.sr }}</span>
            <span>{{ item.short }}</span>
            <kbd v-if="preferences.shortcutKeycap(item.actionId)" class="axis-kbd" data-ui-badge="normal">
              {{ preferences.shortcutKeycap(item.actionId) }}
            </kbd>
          </button>
          <span class="deck-sep" aria-hidden="true"></span>
          <button
            type="button"
            class="ui-action soft"
            data-size="md"
            data-accent="anemo"
            title="按动作帧表与参考时长展开派生命中点（默认期望暴击，保留已有人工覆写）"
            @click="emit('expand-actions')"
          >
            展开动作
          </button>
          <button
            type="button"
            class="act-secondary"
            :title="`配置理论帧 / 实战节奏与切人/动作延迟（当前：${timingMode === 'optimal' ? '理论帧' : '实战节奏'}）`"
            @click="emit('open-timing')"
          >
            <span>节奏</span>
            <CornerBadge small transparent>{{ timingMode === 'optimal' ? '理论' : '实战' }}</CornerBadge>
          </button>
        </template>
        <span v-else class="strip-hint">载入队伍后即可快捷录入动作</span>
      </template>

      <template v-else-if="focusLayer === 'damage'">
        <template v-if="project.candidate.actors.length">
          <button
            v-for="(option, index) in quickDamages"
            :key="`${option.choice.skillId}-${option.choice.hitId}`"
            type="button"
            class="ui-action soft quick-choice-btn"
            data-size="md"
            data-accent="anemo"
            :title="damageOptionTooltip(option, index)"
            @click="emit('record-damage-choice', option)"
          >
            <span class="choice-lbl">{{ option.shortLabel }}</span>
            <kbd v-if="slotKeycap(index, option.shortcutKey)" class="axis-kbd" data-ui-badge="normal">
              {{ slotKeycap(index, option.shortcutKey) }}
            </kbd>
          </button>
          <span v-if="!quickDamages.length" class="strip-hint">当前角色暂无可录伤害</span>
          <button
            type="button"
            class="ui-action"
            data-size="md"
            data-accent="hydro"
            title="打开完整伤害选择器（支持搜索、武器/圣遗物触发与独立反应）"
            @click="emit('open-damage-picker')"
          >
            更多伤害
          </button>
        </template>
        <span v-else class="strip-hint">载入队伍后即可录入伤害</span>
      </template>

      <template v-else-if="focusLayer === 'buffs'">
        <template v-if="project.candidate.actors.length">
          <button
            v-for="(option, index) in quickBuffs"
            :key="option.key"
            type="button"
            class="ui-action soft quick-choice-btn"
            data-size="md"
            data-accent="electro"
            :title="buffOptionTooltip(option, index)"
            @click="emit('record-buff-choice', option)"
          >
            <span class="choice-lbl">{{ option.label }}</span>
            <kbd v-if="slotKeycap(index, option.shortcutKey)" class="axis-kbd" data-ui-badge="normal">
              {{ slotKeycap(index, option.shortcutKey) }}
            </kbd>
          </button>
          <span v-if="!quickBuffs.length" class="strip-hint">
            {{ focusGlobalBuffs ? '当前队伍暂无可手动添加的全局增益' : '当前队伍暂无可手动触发的限时增益' }}
          </span>
          <button
            type="button"
            class="ui-action"
            data-size="md"
            data-accent="hydro"
            title="打开全部队伍增益选择器"
            @click="emit('open-buff-picker')"
          >
            更多增益
          </button>
        </template>
        <span v-else class="strip-hint">载入队伍后即可录入增益</span>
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

      <template v-else>
        <template v-if="project.candidate.actors.length">
          <button
            v-for="(option, index) in (quickStates ?? []).slice(0, 6)"
            :key="option.key"
            type="button"
            class="ui-action soft quick-choice-btn"
            data-size="md"
            data-accent="anemo"
            :title="stateOptionTooltip(option, index)"
            @click="emit('record-state-choice', option)"
          >
            <span class="choice-lbl">{{ option.label }}</span>
            <kbd v-if="slotKeycap(index)" class="axis-kbd" data-ui-badge="normal">
              {{ slotKeycap(index) }}
            </kbd>
          </button>
          <span v-if="!(quickStates ?? []).length" class="strip-hint">当前角色暂无特殊状态</span>
          <button
            type="button"
            class="ui-action"
            data-size="md"
            data-accent="hydro"
            title="打开全部角色状态选择器"
            @click="emit('open-state-picker')"
          >
            更多状态
          </button>
        </template>
        <span v-else class="strip-hint">载入队伍后即可录入状态</span>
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

.key-cap {
  padding: 0 8px;
  gap: 5px;
  font-weight: 700;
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
