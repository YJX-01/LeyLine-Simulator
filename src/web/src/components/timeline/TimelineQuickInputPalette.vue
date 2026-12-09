<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { elements, type CombatChange, type Project } from '@leyline/schema';
import {
  stripSeparatorDot,
  type FocusLayerId,
  type QuickActionKind,
  type TimelineQuickBuffOption,
  type TimelineQuickDamageOption,
} from '../../domain/timeline';
import { realElementLabel, recordLabel } from '../../domain/shared/workbench-labels';
import CornerBadge from '../ui/CornerBadge.vue';

const props = defineProps<{
  project: Project;
  focusLayer: FocusLayerId;
  cursorMs: number;
  comboStep: number;
  quickDamages: readonly TimelineQuickDamageOption[];
  quickBuffs: readonly TimelineQuickBuffOption[];
  changes?: CombatChange[];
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
  'open-observation': [tab: 'combat' | 'aura' | 'heal' | 'reaction' | 'scene' | 'interval' | 'advanced'];
}>();

const energyReading = ref<number | ''>('');
const selectedDrop = ref('');

const availableDrops = computed(() => {
  const rows = (props.changes ?? []).filter(row =>
    (row.kind === 'clear-particles' || row.kind === 'elemental-particles')
    && row.status !== 'excluded'
    && row.timeMs <= props.cursorMs,
  );
  return rows.flatMap(row => {
    const effect = row.kind === 'clear-particles' ? undefined : row.effect;
    if (props.project.timeline.some(entry => entry.particleSource === row.source && entry.particleEffect === effect)) return [];
    const label = `${stripSeparatorDot(recordLabel(props.project, row.source))} ${row.particleElement ? realElementLabel(row.particleElement) : '无元素'}微粒 ${row.timeMs}ms`;
    return [{ key: JSON.stringify([row.source, effect]), source: row.source, effect, label }];
  });
});

watch(availableDrops, drops => {
  if (!drops.some(drop => drop.key === selectedDrop.value)) {
    selectedDrop.value = drops[0]?.key ?? '';
  }
}, { immediate: true });

const coreActions = computed<{ kind: QuickActionKind; sr: string; short: string; tip: string; prime?: boolean }[]>(() => [
  { kind: 'normal', sr: '普攻', short: 'A', tip: `普攻 A${props.comboStep}\n快捷键 A（连按自动递进连段）` },
  { kind: 'charged', sr: '重击', short: 'Z', tip: '重击\n快捷键 Z（重置普攻连段）' },
  { kind: 'skill', sr: '战技', short: 'E', tip: '元素战技\n快捷键 E', prime: true },
  { kind: 'burst', sr: '爆发', short: 'Q', tip: '元素爆发\n快捷键 Q', prime: true },
]);

const secondaryActions: { kind: QuickActionKind; sr: string; short: string; key: string; tip: string }[] = [
  { kind: 'switch', sr: '切人', short: '切人', key: 'C', tip: '显式插入切人\n快捷键 C' },
  { kind: 'dash', sr: '闪避', short: '闪避', key: 'D', tip: '闪避取消\n快捷键 D' },
  { kind: 'jump', sr: '跳跃', short: '跳跃', key: 'J', tip: '跳跃取消\n快捷键 J' },
  { kind: 'special-skill', sr: '特殊战技', short: '特殊E', key: '', tip: '特殊战技 / 长按战技\n快捷键 Shift+E' },
  { kind: 'special-burst', sr: '特殊爆发', short: '特殊Q', key: '', tip: '特殊爆发 / 短按大招\n快捷键 Shift+Q' },
  { kind: 'plunge', sr: '下落攻击', short: '下落', key: 'P', tip: '下落攻击\n快捷键 P' },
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

function damageOptionTooltip(option: TimelineQuickDamageOption): string {
  const lines = [`${option.choice.skillName} ${option.choice.name}`, `快捷键 ${option.shortcutKey}`];
  if (option.choice.scaling) lines.push(`倍率 ${option.choice.scaling}`);
  if (option.choice.note) lines.push(option.choice.note);
  return lines.join('\n');
}

function buffOptionTooltip(option: TimelineQuickBuffOption): string {
  return `${option.label}\n快捷键 ${option.shortcutKey ?? ''}\n${option.summary}`;
}

function submitPickup() {
  const found = availableDrops.value.find(drop => drop.key === selectedDrop.value);
  if (found) emit('record-particle-pickup', found.source, found.effect);
}

function submitEnergy() {
  if (energyReading.value === '' || !Number.isFinite(Number(energyReading.value)) || Number(energyReading.value) < 0) return;
  emit('record-energy', Number(energyReading.value));
  energyReading.value = '';
}
</script>

<template>
  <!-- ROW 4: Dedicated Context Input Buttons for Active Mode (Action / Damage / Buff / Monster / Energy / State) -->
  <div class="deck-row deck-row-inputs">
    <div class="action-strip skill-palette" role="group" aria-label="当前图层快捷操作">
      <!-- Action Layer -->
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
            :title="item.tip"
            @click="emit('quick-action', item.kind)"
          >
            <span class="sr-only">{{ item.sr }}</span>
            <span>{{ item.short }}</span>
          </button>
          <span class="deck-sep" aria-hidden="true"></span>
          <button
            v-for="item in secondaryActions"
            :key="item.kind"
            type="button"
            class="act-secondary"
            :title="item.tip"
            @click="emit('quick-action', item.kind)"
          >
            <span class="sr-only">{{ item.sr }}</span>
            <span>{{ item.short }}</span>
            <CornerBadge v-if="item.key" small transparent>{{ item.key }}</CornerBadge>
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

      <!-- Damage Layer -->
      <template v-else-if="focusLayer === 'damage'">
        <template v-if="project.candidate.actors.length">
          <button
            v-for="option in quickDamages"
            :key="`${option.choice.skillId}-${option.choice.hitId}`"
            type="button"
            class="ui-action soft quick-choice-btn"
            data-size="md"
            data-accent="anemo"
            :title="damageOptionTooltip(option)"
            @click="emit('record-damage-choice', option)"
          >
            <span class="choice-lbl">{{ option.shortLabel }}</span>
            <CornerBadge small transparent>{{ option.shortcutKey }}</CornerBadge>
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

      <!-- Buffs Layer -->
      <template v-else-if="focusLayer === 'buffs'">
        <template v-if="project.candidate.actors.length">
          <button
            v-for="option in quickBuffs"
            :key="option.key"
            type="button"
            class="ui-action soft quick-choice-btn"
            data-size="md"
            data-accent="electro"
            :title="buffOptionTooltip(option)"
            @click="emit('record-buff-choice', option)"
          >
            <span class="choice-lbl">{{ option.label }}</span>
            <CornerBadge v-if="option.shortcutKey" small transparent>{{ option.shortcutKey }}</CornerBadge>
          </button>
          <span v-if="!quickBuffs.length" class="strip-hint">当前队伍暂无可手动触发的限时增益</span>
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

      <!-- Monster State Layer -->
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

      <!-- Energy Layer -->
      <template v-else-if="focusLayer === 'energy'">
        <template v-if="availableDrops.length">
          <select v-model="selectedDrop" class="quick-select" aria-label="微粒来源">
            <option v-for="drop in availableDrops" :key="drop.key" :value="drop.key">{{ drop.label }}</option>
          </select>
          <button type="button" class="ui-action" data-size="md" :disabled="!selectedDrop" @click="submitPickup">拾取微粒</button>
        </template>
        <span v-else class="strip-hint">无可拾取微粒</span>
        <input
          v-model.number="energyReading"
          class="quick-input energy-input"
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

      <!-- State Layer -->
      <template v-else>
        <button type="button" class="ui-action" data-size="md" @click="emit('open-observation', 'interval')">状态区间</button>
        <button type="button" class="ui-action soft" data-size="md" data-accent="hydro" @click="emit('open-observation', 'combat')">战斗事件</button>
        <button type="button" class="ui-action soft" data-size="md" data-accent="hydro" @click="emit('open-observation', 'aura')">角色附着</button>
        <button type="button" class="ui-action soft" data-size="md" data-accent="hydro" @click="emit('open-observation', 'heal')">技能治疗</button>
        <button type="button" class="ui-action soft" data-size="md" @click="emit('open-observation', 'scene')">场景效果</button>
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

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

.key-cap {
  min-width: 36px;
  padding: 0 10px;
  font-weight: 800;
}

.act-secondary {
  height: var(--control-height-md);
  min-height: var(--control-height-md);
  padding: 0 9px;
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
  border-color: var(--element-hydro-primary);
  background: var(--element-hydro-light);
  color: var(--element-hydro-deep);
}

.quick-choice-btn {
  max-width: 176px;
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
  border-radius: var(--control-radius);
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

select.quick-select {
  height: var(--control-height-md);
  min-height: var(--control-height-md);
  width: auto;
  max-width: 240px;
  padding: 0 8px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface-raised);
  color: var(--ink);
  font-size: var(--font-timeline-compact);
}

input.quick-input {
  height: var(--control-height-md);
  min-height: var(--control-height-md);
  padding: 0 8px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface-raised);
  color: var(--ink);
  font-size: var(--font-timeline-compact);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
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
