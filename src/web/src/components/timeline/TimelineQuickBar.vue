<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { elements, type CombatChange, type Project } from '@leyline/schema';
import type { QuickActionKind } from '../../domain/workbench/timeline-actions';
import { stripSeparatorDot, type FocusLayerId, type TimelineLayerId } from '../../domain/workbench/timeline-nle';
import type { TimelineQuickBuffOption, TimelineQuickDamageOption } from '../../domain/workbench/timeline-quick-options';
import {
  clampScale,
  cursorInputStep,
  formatCursorInputValue,
  parseCursorInputValue,
  type TimelineOrientation,
  type TimeUnit,
} from '../../domain/workbench/timeline-scale';
import { realElementLabel, recordLabel } from '../../domain/shared/workbench-labels';
import ChoiceGroup from '../ChoiceGroup.vue';
import CornerBadge from '../CornerBadge.vue';
import GameIcon from '../GameIcon.vue';

const props = defineProps<{
  project: Project;
  actorId: string;
  onFieldActorId?: string;
  focusLayer: FocusLayerId;
  visibleLayers: Record<TimelineLayerId, boolean>;
  snapEnabled: boolean;
  orientation: TimelineOrientation;
  timeUnit: TimeUnit;
  fps: number;
  cursorMs: number;
  scale: number;
  playing: boolean;
  comboStep: number;
  quickDamages: readonly TimelineQuickDamageOption[];
  quickBuffs: readonly TimelineQuickBuffOption[];
  changes?: CombatChange[];
  timingMode?: 'optimal' | 'practical';
}>();

const emit = defineEmits<{
  'select-actor': [actorId: string];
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
  'toggle-layer': [layer: TimelineLayerId];
  'focus-layer': [layer: FocusLayerId];
  'toggle-snap': [];
  'update-orientation': [orientation: TimelineOrientation];
  'update-time-unit': [unit: TimeUnit];
  'update-fps': [fps: number];
  'update-cursor': [ms: number];
  'update-scale': [scale: number];
  'fit-scale': [];
  'open-shortcuts': [];
  'toggle-play': [];
  'add-marker': [];
  'open-team-picker': [];
}>();

const timePopOpen = ref(false);
const timePopRef = ref<HTMLElement>();
const energyReading = ref<number | ''>('');
const selectedDrop = ref('');
const fpsDraft = ref(String(props.fps));
watch(() => props.fps, next => { fpsDraft.value = String(next); });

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

const layerDefs: { id: TimelineLayerId; label: string; key: string; statIcon: string; desc: string }[] = [
  { id: 'action', label: '动作', key: 'F1', statIcon: 'attack', desc: '角色出招、切人与取消动作' },
  { id: 'damage', label: '伤害', key: 'F2', statIcon: 'critDamage', desc: '伤害命中时间点与快捷录入' },
  { id: 'buffs', label: '增益', key: 'F3', statIcon: 'attackPercent', desc: '队伍增益覆盖与主动触发记录' },
  { id: 'energy', label: '充能', key: 'F4', statIcon: 'energyRecharge', desc: '能量曲线、微粒拾取与能量读数' },
  { id: 'auras', label: '附着', key: 'F5', statIcon: 'elementalMastery', desc: '目标元素附着观测轨' },
  { id: 'monster', label: '怪物', key: 'F6', statIcon: 'defense', desc: '怪物等级、减防与各元素抗性' },
  { id: 'state', label: '状态', key: 'F7', statIcon: 'cooldownReduction', desc: '状态区间、护盾与战斗观测事件' },
];

const inputModeOptions: { id: FocusLayerId; label: string }[] = [
  { id: 'action', label: '动作输入' },
  { id: 'damage', label: '伤害输入' },
  { id: 'buffs', label: '增益输入' },
  { id: 'monster', label: '怪物状态' },
  { id: 'energy', label: '充能记录' },
  { id: 'state', label: '状态观测' },
];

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

const formattedCursorInput = computed(() => formatCursorInputValue(props.cursorMs, props.timeUnit, props.fps));
const cursorStep = computed(() => cursorInputStep(props.timeUnit));
const unitLabel = computed(() => {
  if (props.timeUnit === 'ms') return '毫秒';
  if (props.timeUnit === 'frame') return `${props.fps}帧`;
  return '秒';
});

const cursorInputTitle = computed(() => {
  const unitText = props.timeUnit === 'ms' ? '毫秒 (ms)' : props.timeUnit === 'frame' ? `帧 (${props.fps} FPS)` : '秒 (s)';
  return `播放头当前时刻\n当前单位：${unitText}\n输入数值后按回车跳转`;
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

function layerTooltip(def: (typeof layerDefs)[number]): string {
  const on = props.visibleLayers[def.id];
  return `${def.label}层 (${def.key})：${on ? '已开启' : '已关闭'}\n${def.desc}\n点击或按 ${def.key} 切换显隐`;
}

function actorTitle(actor: Project['candidate']['actors'][number], index: number): string {
  const name = actor.name ?? actor.build?.character.identity.name ?? `队员${index + 1}`;
  const element = actor.build?.character.identity.element ?? actor.element;
  const elText = element ? realElementLabel(element) : '';
  const fieldText = props.onFieldActorId === actor.id ? '当前站场' : '按下技能键自动补切人';
  return `${name}${elText ? ` (${elText})` : ''}\n快捷键 ${index + 1}\n${fieldText}`;
}

function damageOptionTooltip(option: TimelineQuickDamageOption): string {
  const lines = [`${option.choice.skillName} ${option.choice.name}`, `快捷键 ${option.shortcutKey}`];
  if (option.choice.scaling) lines.push(`倍率 ${option.choice.scaling}`);
  if (option.choice.note) lines.push(option.choice.note);
  return lines.join('\n');
}

function buffOptionTooltip(option: TimelineQuickBuffOption): string {
  return `${option.label}\n快捷键 ${option.shortcutKey ?? ''}\n${option.summary}`;
}

function handleInputModeChange(event: Event) {
  const next = (event.target as HTMLSelectElement).value as FocusLayerId;
  emit('focus-layer', next);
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

function handleCursorInput(event: Event) {
  const raw = Number((event.target as HTMLInputElement).value);
  if (!Number.isFinite(raw)) return;
  emit('update-cursor', parseCursorInputValue(raw, props.timeUnit, props.fps));
}

function handleFpsChange(event: Event) {
  const raw = (event.target as HTMLInputElement).value;
  fpsDraft.value = raw;
  const val = Number(raw);
  if (Number.isFinite(val) && val >= 1) emit('update-fps', val);
}

function handleScaleInput(event: Event) {
  const val = Number((event.target as HTMLInputElement).value);
  if (Number.isFinite(val)) emit('update-scale', val);
}

function onDocClick(event: MouseEvent) {
  if (timePopOpen.value && timePopRef.value && !timePopRef.value.contains(event.target as Node)) {
    timePopOpen.value = false;
  }
}

function onDocKeydown(event: KeyboardEvent) {
  if (timePopOpen.value && event.key === 'Escape') {
    timePopOpen.value = false;
    event.preventDefault();
    event.stopPropagation();
  }
}

onMounted(() => {
  document.addEventListener('pointerdown', onDocClick, true);
  document.addEventListener('keydown', onDocKeydown, true);
});
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocClick, true);
  document.removeEventListener('keydown', onDocKeydown, true);
});
</script>

<template>
  <section class="studio-deck" aria-label="快捷输入与视图控制">
    <!-- ROW 2: Left = Layer Filter Toggles (F1-F7, stat icons) | Right = Orientation Switch, Snap, Marker + Transport/Timecode -->
    <div class="deck-row deck-row-global">
      <div class="layer-chips" role="group" aria-label="轨道图层过滤">
        <button
          v-for="def in layerDefs"
          :key="def.id"
          type="button"
          class="layer-toggle"
          :class="{ active: visibleLayers[def.id], focused: def.id !== 'auras' && focusLayer === def.id && visibleLayers[def.id] }"
          :aria-label="`${def.label}层`"
          :aria-pressed="visibleLayers[def.id]"
          :title="layerTooltip(def)"
          @click="emit('toggle-layer', def.id)"
        >
          <GameIcon kind="stats" :id="def.statIcon" :size="15" />
          <span>{{ def.label }}</span>
          <CornerBadge small transparent>{{ def.key }}</CornerBadge>
        </button>
      </div>

      <div class="global-right">
        <!-- Explicit Segmented Orientation Switch + Click-only Snap & Marker -->
        <div class="tools-group" role="group" aria-label="视图与辅助工具">
          <ChoiceGroup
            joined
            small
            class="orient-choice"
            label="排版方向切换"
            tone="anemo"
            :model-value="orientation"
            :options="[{ value: 'horizontal', label: '横排' }, { value: 'vertical', label: '竖排' }]"
            @update:model-value="emit('update-orientation', $event as TimelineOrientation)"
          />

          <button
            type="button"
            class="tool-btn"
            :class="{ active: snapEnabled }"
            :aria-pressed="snapEnabled"
            :title="snapEnabled
              ? '智能磁吸：已开启\n拖动时自动对齐边界、标记与网格，按住 Alt 可临时精确到 1ms'
              : '智能磁吸：已关闭\n拖动按精确毫秒自由放置，点击开启吸附'"
            @click="emit('toggle-snap')"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4v7a6 6 0 0 0 12 0V4M6 8h4M14 8h4" /></svg>
            <span>磁吸</span>
          </button>

          <button
            type="button"
            class="tool-btn"
            :title="`时间标记\n在当前播放头添加或移除标记点`"
            @click="emit('add-marker')"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4h11l4 5-4 5H5Z" /><path d="M5 4v17" /></svg>
            <span>标记</span>
          </button>
        </div>

        <span class="deck-sep" aria-hidden="true"></span>

        <!-- Far-right Transport + Optically Centered Unit-Aware Timecode -->
        <div class="transport-group">
          <button
            type="button"
            class="ui-action icon-btn"
            data-size="md"
            :data-accent="playing ? 'pyro' : 'anemo'"
            :aria-pressed="playing"
            :aria-label="playing ? '暂停播放头' : '播放时间轴'"
            :title="playing ? '暂停播放头\n快捷键 Space' : '播放时间轴\n快捷键 Space'"
            @click="emit('toggle-play')"
          >
            <svg v-if="playing" viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="5" width="4" height="14" /><rect x="14" y="5" width="4" height="14" /></svg>
            <svg v-else viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5v14l12-7Z" /></svg>
          </button>

          <div ref="timePopRef" class="timecode-anchor">
            <div class="timecode-box">
              <input
                class="cursor-input"
                type="number"
                min="0"
                :step="cursorStep"
                aria-label="标注光标时间"
                :title="cursorInputTitle"
                :value="formattedCursorInput"
                @change="handleCursorInput"
                @keydown.enter="handleCursorInput"
              >
              <button
                type="button"
                class="timecode-unit-btn"
                aria-label="时间刻度与帧率设置"
                :aria-expanded="timePopOpen"
                :title="`计时单位与帧率\n当前：${unitLabel}（${fps} FPS）\n点击切换 秒 / 毫秒 / 帧 或自定义帧率`"
                @click="timePopOpen = !timePopOpen"
              >
                <span>{{ unitLabel }}</span>
              </button>
            </div>

            <div v-if="timePopOpen" class="timecode-popover" role="region" aria-label="时间刻度与帧率">
              <ChoiceGroup
                joined
                small
                label="时间刻度单位"
                tone="hydro"
                :model-value="timeUnit"
                :options="[{ value: 's', label: '秒' }, { value: 'ms', label: '毫秒' }, { value: 'frame', label: '帧' }]"
                @update:model-value="emit('update-time-unit', $event as TimeUnit)"
              />
              <label class="pop-field">
                <span>帧率（1 ~ 1000 FPS）</span>
                <input
                  v-model="fpsDraft"
                  class="quick-input"
                  type="number"
                  min="1"
                  max="1000"
                  step="1"
                  aria-label="自定义帧率"
                  @change="handleFpsChange"
                  @keydown.enter="handleFpsChange"
                >
              </label>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- ROW 3: Input Mode Dropdown (first, ` shortcut) + Squad Avatars (1-4) | Right = Zoom, Fit, Shortcuts (?) -->
    <div class="deck-row deck-row-meta">
      <div class="meta-left">
        <div class="mode-select-wrap" :title="`当前输入模式\n按 \`（反引号键）在动作 / 伤害 / 增益间循环切换`">
          <select
            class="mode-select"
            aria-label="当前快捷输入模式"
            :value="focusLayer"
            @change="handleInputModeChange"
          >
            <option v-for="opt in inputModeOptions" :key="opt.id" :value="opt.id">
              {{ opt.label }}
            </option>
          </select>
          <CornerBadge small transparent class="mode-key">`</CornerBadge>
        </div>

        <span class="deck-sep" aria-hidden="true"></span>

        <div v-if="project.candidate.actors.length" class="squad-strip" role="group" aria-label="时间轴队员">
          <button
            v-for="(actor, index) in project.candidate.actors"
            :key="actor.id"
            type="button"
            class="avatar-tile"
            :data-element="actor.build?.character.identity.element ?? actor.element ?? 'anemo'"
            :aria-pressed="actorId === actor.id"
            :title="actorTitle(actor, index)"
            @click="emit('select-actor', actor.id)"
          >
            <GameIcon
              kind="characters"
              :id="actor.build?.character.id"
              :name="actor.name"
              :size="28"
            />
            <CornerBadge small class="squad-num">{{ index + 1 }}</CornerBadge>
            <span v-if="onFieldActorId === actor.id" class="onfield-dot" aria-hidden="true"></span>
            <span class="sr-only">{{ actor.name ?? actor.build?.character.identity.name ?? `队员${index + 1}` }}</span>
          </button>
        </div>
        <div v-else class="roster-empty">
          <span class="strip-hint">空队伍</span>
        </div>
      </div>

      <div class="meta-right">
        <div class="zoom-cluster" role="group" aria-label="时间轴缩放控制">
          <button
            type="button"
            class="ui-action soft sq-btn"
            data-size="md"
            aria-label="缩小时间轴"
            title="缩小时间轴 (-)"
            @click="emit('update-scale', clampScale(scale * 0.85))"
          >−</button>
          <input
            class="zoom-slider"
            type="range"
            min="24"
            max="240"
            aria-label="时间轴缩放"
            :value="scale"
            @input="handleScaleInput"
          >
          <button
            type="button"
            class="ui-action soft sq-btn"
            data-size="md"
            aria-label="放大时间轴"
            title="放大时间轴 (+)"
            @click="emit('update-scale', clampScale(scale * 1.18))"
          >+</button>
          <button
            type="button"
            class="tool-btn"
            aria-label="适配全轴宽度"
            title="一键适配全轴宽度"
            @click="emit('fit-scale')"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" /></svg>
            <span>全轴宽</span>
          </button>
        </div>

        <button
          type="button"
          class="ui-action soft sq-btn"
          data-size="md"
          data-accent="hydro"
          aria-label="快捷键速查"
          title="快捷键速查 (?)"
          @click="emit('open-shortcuts')"
        >?</button>
      </div>
    </div>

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
  </section>
</template>

<style scoped>
.studio-deck,
.studio-deck *,
.studio-deck *::before,
.studio-deck *::after {
  box-sizing: border-box;
}

.studio-deck {
  display: grid;
  border-bottom: 1px solid var(--line);
  background: var(--surface-subtle);
  min-width: 0;
  font-size: var(--font-timeline-compact);
}

.studio-deck :deep(.ui-action) {
  font-size: var(--font-timeline-compact);
  line-height: 1;
}

.studio-deck :deep(.choice-group button) {
  font-size: var(--font-timeline-compact);
}

.deck-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px 6px;
  padding: 5px 10px;
  min-width: 0;
}

.deck-row-global {
  justify-content: space-between;
  border-bottom: 1px solid color-mix(in srgb, var(--line) 75%, transparent);
  background: var(--surface);
}

.deck-row-meta {
  justify-content: space-between;
  border-bottom: 1px solid color-mix(in srgb, var(--line) 65%, transparent);
  background: var(--surface-subtle);
}

.deck-row-inputs {
  background: color-mix(in srgb, var(--surface-raised) 70%, var(--surface-subtle));
}

.layer-chips,
.global-right,
.tools-group,
.transport-group,
.meta-left,
.meta-right,
.squad-strip,
.zoom-cluster,
.action-strip,
.roster-empty {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.global-right,
.meta-right {
  margin-left: auto;
  gap: 6px 8px;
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

.layer-chips {
  gap: 4px;
}

/* Row 2: Layer Filter Toggles (F1-F7, stat icons) */
.layer-toggle {
  height: var(--control-height-md);
  min-height: var(--control-height-md);
  padding: 0 6px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface-raised);
  color: var(--muted);
  font-size: var(--font-timeline-compact);
  font-weight: 700;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  cursor: pointer;
}

.layer-toggle :deep(.stats) {
  color: inherit;
}

.layer-toggle:hover {
  color: var(--ink);
  border-color: var(--element-hydro-primary);
}

.layer-toggle.active {
  background: var(--element-hydro-light);
  border-color: var(--element-hydro-primary);
  color: var(--element-hydro-deep);
}

.layer-toggle.active.focused {
  background: var(--element-anemo-light);
  border-color: var(--element-anemo-primary);
  color: var(--element-anemo-deep);
}

/* Row 2 & Row 3: Click Tools (Icon + 2-char label) */
.tool-btn {
  height: var(--control-height-md);
  min-height: var(--control-height-md);
  padding: 0 7px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface-raised);
  color: var(--muted);
  font-size: var(--font-timeline-compact);
  font-weight: 700;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  cursor: pointer;
}

.tool-btn svg {
  width: 15px;
  height: 15px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.9;
  stroke-linecap: round;
  stroke-linejoin: round;
  flex-shrink: 0;
}

.tool-btn:hover {
  color: var(--ink);
  border-color: var(--element-anemo-primary);
}

.tool-btn.active {
  background: var(--element-anemo-light);
  border-color: var(--element-anemo-primary);
  color: var(--element-anemo-deep);
}

/* Row 2 Far-right: Transport + Optically Centered Timecode */
.studio-deck .icon-btn,
.studio-deck .sq-btn {
  width: var(--control-height-md);
  padding: 0;
}

.icon-btn svg {
  width: 15px;
  height: 15px;
  fill: currentColor;
  stroke: none;
}

.timecode-anchor {
  position: relative;
}

.timecode-box {
  display: inline-flex;
  align-items: stretch;
  height: var(--control-height-md);
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface-raised);
  overflow: hidden;
}

.studio-deck input.cursor-input {
  width: 64px;
  height: 100%;
  min-height: 0;
  padding: 0 6px;
  border: 0;
  border-radius: 0;
  background: transparent;
  color: var(--ink);
  font-size: var(--font-timeline-compact);
  font-weight: 700;
  line-height: normal;
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.studio-deck input.cursor-input:focus {
  outline: none;
  background: var(--element-hydro-light);
}

.timecode-unit-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 100%;
  min-height: 0;
  padding: 0 10px;
  border: 0;
  border-left: 1px solid var(--line);
  border-radius: 0;
  background: var(--surface-subtle);
  color: var(--element-hydro-deep);
  font-size: var(--font-timeline-compact);
  font-weight: 700;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
}

.timecode-unit-btn:hover {
  background: var(--element-hydro-light);
}

.timecode-popover {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 30;
  width: 224px;
  padding: 10px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface-raised);
  box-shadow: 0 10px 26px color-mix(in srgb, var(--ink) 16%, transparent);
  display: grid;
  gap: 10px;
}

.pop-field {
  display: grid;
  gap: 5px;
  font-size: var(--font-timeline-compact);
  color: var(--muted);
}

.studio-deck input.quick-input {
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

/* Row 3: Input Mode Dropdown + Squad Avatars + Zoom Controls */
.mode-select-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
}

.studio-deck select.mode-select {
  height: var(--control-height-md);
  min-height: var(--control-height-md);
  width: auto;
  min-width: 118px;
  padding: 0 40px 0 10px;
  border: 1px solid var(--element-anemo-primary);
  border-radius: var(--control-radius);
  background: var(--element-anemo-light);
  color: var(--element-anemo-deep);
  font-size: var(--font-timeline-compact);
  font-weight: 700;
  line-height: normal;
  cursor: pointer;
}

.mode-key {
  position: absolute;
  right: 24px;
  pointer-events: none;
}

.avatar-tile {
  position: relative;
  width: 32px;
  height: 32px;
  min-height: 32px;
  padding: 0;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface-raised);
  display: grid;
  place-items: center;
  overflow: visible;
  cursor: pointer;
}

.avatar-tile:hover {
  border-color: var(--el-primary);
}

.avatar-tile:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 2px;
}

.avatar-tile[aria-pressed='true'] {
  background: var(--el-light);
  border-color: var(--el-primary);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--el-primary) 30%, transparent);
}

.squad-num {
  position: absolute;
  top: -5px;
  left: -5px;
  min-width: 15px;
  height: 15px;
  padding: 0 3px;
  pointer-events: none;
}

.onfield-dot {
  position: absolute;
  right: -3px;
  bottom: -3px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--element-anemo-primary);
  border: 2px solid var(--surface-raised);
  pointer-events: none;
}

.studio-deck input.zoom-slider {
  width: 88px;
  height: 20px;
  min-height: 0;
  padding: 0;
  border: 0;
  background: transparent;
  accent-color: var(--element-anemo-deep);
  cursor: pointer;
}

/* Row 4: Dedicated Context Inputs */
.studio-deck .key-cap {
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

.studio-deck select.quick-select {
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

.studio-deck input.energy-input {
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

  .global-right,
  .meta-right {
    margin-left: 0;
  }

  .timecode-popover {
    right: auto;
    left: 0;
  }
}
</style>
