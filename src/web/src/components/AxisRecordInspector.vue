<script setup lang="ts">
import type { EvaluationResult, Project } from '@leyline/schema';
import type { getDamagePresentation } from '../domain/workbench/workbench-display';
import { actorLabel, definitionLabel, effectLabel, recordLabel } from '../domain/shared/workbench-labels';

const props = defineProps<{
  project: Project;
  selected?: Project['timeline'][number];
  selectedResult?: EvaluationResult['points'][number];
  presentation: ReturnType<typeof getDamagePresentation>;
  selectedTarget: boolean;
}>();

const emit = defineEmits<{
  'toggle-target': [checked: boolean];
  remove: [id: string];
}>();

const realPartsLabels: Record<string, string> = {
  attack: '攻击力',
  multiplier: '技能倍率',
  bonus: '增伤乘区',
  crit: '暴击乘区',
  defense: '防御乘区',
  resistance: '抗性乘区',
};

const formatNumber = (value: number | null | undefined) =>
  value === null || value === undefined || !Number.isFinite(value)
    ? '待确认'
    : value.toLocaleString('zh-CN', { useGrouping: false, maximumFractionDigits: 4 });

const formatDamageNumber = (value: number | null | undefined, subtotal?: number) =>
  value == null && subtotal !== undefined ? '已知小计 ' + formatNumber(subtotal) : formatNumber(value);

function parseInputNumber(event: Event) {
  const value = (event.target as HTMLInputElement).value;
  return value.trim() ? Number(value) : NaN;
}

function updateTime(event: Event) {
  if (props.selected) props.selected.timeMs = parseInputNumber(event);
}

function updateOrder(event: Event) {
  if (props.selected) props.selected.order = parseInputNumber(event);
}

function updateTarget(event: Event) {
  if (props.selected?.kind === 'damage') emit('toggle-target', (event.target as HTMLInputElement).checked);
}
</script>

<template>
  <aside class="record-inspector library-section" aria-label="所选记录详情">
    <template v-if="selected">
      <div class="inspector-title">
        <span class="section-eyebrow">记录详情</span>
        <span class="subtle-tag">{{ selected.kind === 'damage' ? '伤害点' : '动作' }}</span>
      </div>
      <h2>{{ recordLabel(project, selected.id) }}</h2>
      <p class="monospace muted">{{ definitionLabel(project, selected.definition) }}</p>
      <div v-if="selected.kind === 'damage'" class="inspector-damage">
        {{ formatDamageNumber(selectedResult?.value) }}<small>计算伤害</small>
      </div>
      <div class="inspector-fields">
        <label>
          命中时间（毫秒）
          <input aria-label="命中时间（毫秒）" type="number" min="0" step="1" :value="selected.timeMs" @input="updateTime">
        </label>
        <label>
          同刻顺序
          <input type="number" min="0" step="1" :value="selected.order" @input="updateOrder">
        </label>
        <label>
          归属角色
          <select v-model="selected.actor" aria-label="归属角色">
            <option v-for="owner in project.candidate.actors" :key="owner.id" :value="owner.id">
              {{ actorLabel(project, owner.id) }}
            </option>
          </select>
        </label>
        <label v-if="!selected.damage">
          记录定义
          <select v-model="selected.definition" aria-label="记录定义">
            <option
              v-for="definition in project.definitions.filter(d => selected?.kind === 'action' || d.damage)"
              :key="definition.id"
              :value="definition.id"
            >
              {{ definitionLabel(project, definition.id) }}
            </option>
          </select>
        </label>
        <label v-if="selected.kind === 'damage'" class="checkbox-line">
          <input aria-label="计入当前目标" type="checkbox" :checked="selectedTarget" @change="updateTarget">计入当前目标
        </label>
      </div>

      <div v-if="selected.kind === 'damage' && !selected.damage && !selected.reactionEvent" class="inspector-section">
        <h3>基础计算关系</h3>
        <div class="formula-box">
          <span>{{ presentation.definitionLabel }} / {{ presentation.rootLabel }}</span>
          <strong>{{ presentation.expression }}</strong>
        </div>
        <p class="muted">实际结果同时读取当前候选条件与区间效果，不推断暴击或反应。</p>
      </div>

      <div v-if="selected.damage" class="inspector-section">
        <h3>命中条件</h3>
        <label>
          暴击口径
          <select v-model="selected.damage.crit" aria-label="所选真实命中暴击">
            <option :value="null">待确认</option>
            <option value="noncritical">明确不暴击</option>
            <option value="critical">明确暴击</option>
            <option value="expected">静态暴击期望</option>
          </select>
        </label>
        <label>
          反应
          <select v-model="selected.damage.reaction" aria-label="所选真实命中反应">
            <option :value="null">待确认</option>
            <option value="none">明确无反应</option>
          </select>
        </label>
      </div>

      <div v-if="selectedResult?.real" class="inspector-section">
        <h3>{{ selected.reactionEvent ? '反应贡献' : '真实伤害乘区' }}</h3>
        <template v-if="selected.reactionEvent">
          <p v-for="contributor in selected.reactionEvent.contributors" :key="contributor.actorId">
            {{ actorLabel(project, contributor.actorId) }}
          </p>
        </template>
        <div v-else v-for="(value, key) in selectedResult.real.parts" :key="key" class="field-line">
          <span>{{ realPartsLabels[key] }}</span>
          <strong>{{ formatNumber(value) }}</strong>
        </div>
        <p v-for="message in selectedResult.real.diagnostics" :key="message" class="muted">{{ message }}</p>
      </div>

      <div class="inspector-section">
        <h3>候选效果与来源</h3>
        <div
          v-for="source in selectedResult?.formula.effects"
          :key="`${source.definition}/${source.effect}/${source.action}`"
          class="source-pill"
        >
          <strong>{{ definitionLabel(project, source.definition) }} / {{ effectLabel(project, source.definition, source.effect) }}</strong>
        </div>
        <p v-if="!selectedResult?.formula.effects.length" class="muted">此记录没有读取候选区间效果。</p>
        <details>
          <summary>技术详情：查看节点来源</summary>
          <code v-for="source in selectedResult?.sources" :key="source.path" class="source-path">{{ source.path }}</code>
        </details>
      </div>

      <button class="ui-action soft" data-accent="pyro" @click="emit('remove', selected.id)">删除所选记录</button>
    </template>
    <p v-else class="muted">选择一条记录查看明细。</p>
  </aside>
</template>

<style scoped>
.record-inspector {
  align-self: start;
  position: sticky;
  top: 16px;
  padding: 22px !important;
}

.inspector-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 21px;
}

.inspector-title .section-eyebrow {
  font-size: var(--font-body);
  letter-spacing: 1.1px;
  font-weight: 600;
  color: var(--neutral-muted);
}

.subtle-tag {
  color: var(--neutral-muted);
  background: var(--element-pyro-light);
  border: 1px solid var(--neutral-line);
  border-radius: 4px;
  padding: 5px 7px;
  font-size: var(--font-body);
  display: inline-block;
  white-space: nowrap;
}

.record-inspector h2 {
  font-size: 17px;
  margin-bottom: 7px;
}

.record-inspector > .monospace {
  font-size: var(--font-body);
}

.muted {
  color: var(--neutral-muted);
  font-size: var(--font-body);
  line-height: 1.85;
}

.inspector-damage {
  font-size: 33px;
  letter-spacing: -1px;
  font-weight: 600;
  color: var(--element-anemo-deep);
  margin: 27px 0;
}

.inspector-damage small {
  display: block;
  font-weight: 400;
  font-size: var(--font-body);
  color: var(--neutral-muted);
  letter-spacing: 0;
  margin-top: 8px;
}

.inspector-fields {
  border-top: 1px solid var(--neutral-line);
  padding-top: 18px;
}

.inspector-fields label {
  color: var(--neutral-muted);
  font-size: var(--font-body);
}

.inspector-fields input[type='number'] {
  color: var(--element-anemo-deep);
  background: var(--neutral-canvas);
  font-size: var(--font-body);
}

.field-line {
  display: flex;
  gap: 10px;
  justify-content: space-between;
  align-items: center;
  margin: 17px 0;
  font-size: var(--font-body);
}

.field-line > span {
  color: var(--neutral-muted);
}

.field-line strong,
.field-line code {
  color: var(--neutral-muted);
  font-size: var(--font-body);
  font-weight: 400;
}

.inspector-fields .checkbox-line {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-top: 4px;
  font-size: var(--font-body);
}

.checkbox-line input {
  width: 13px;
  height: 13px;
  accent-color: var(--element-dendro-primary);
  padding: 0;
}

.inspector-section {
  border-top: 1px solid var(--neutral-line);
  margin-top: 22px;
  padding-top: 20px;
}

.inspector-section h3 {
  font-size: var(--font-body);
  color: var(--neutral-muted);
  margin-bottom: 13px;
}

.inspector-section h3 > span {
  color: var(--element-dendro-deep);
  font-size: var(--font-body);
  margin-left: 7px;
}

.formula-box {
  padding: 13px 12px;
  border-radius: 5px;
  background: var(--element-dendro-light);
  border: 1px solid var(--neutral-line);
  display: grid;
  gap: 10px;
  color: var(--neutral-muted);
}

.formula-box > span {
  font-size: var(--font-body);
}

.formula-box > strong {
  font-family: var(--font-ui);
  font-size: var(--font-body);
  font-weight: 500;
  color: var(--element-cryo-deep);
  overflow-wrap: anywhere;
  white-space: normal;
}

.inspector-section > .muted {
  margin-top: 10px;
  font-size: var(--font-body);
}

.source-pill {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 12px 10px;
  background: var(--element-geo-light);
  border: 1px solid var(--neutral-line);
  border-radius: 5px;
}

.source-pill strong {
  font-size: var(--font-body);
  color: var(--element-geo-deep);
  font-weight: 500;
}

.record-inspector details {
  margin-top: 17px;
}

.record-inspector summary {
  color: var(--neutral-muted);
  font-size: var(--font-body);
  cursor: pointer;
}

.source-path {
  display: block;
  font-size: var(--font-body);
  line-height: 1.8;
  color: var(--neutral-muted);
  margin-top: 7px;
  overflow-wrap: anywhere;
}

@media (max-width: 1020px) {
  .record-inspector {
    position: static;
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 0 25px;
  }

  .record-inspector > .inspector-title {
    grid-column: 1 / -1;
    margin-bottom: 17px;
  }

  .record-inspector > h2,
  .record-inspector > .monospace {
    grid-column: 1;
  }

  .record-inspector > .inspector-damage {
    grid-column: 1;
    margin: 20px 0;
  }

  .record-inspector > .inspector-fields {
    grid-column: 2;
    grid-row: 2 / 5;
    padding-top: 0;
    border: 0;
  }

  .record-inspector > .inspector-section {
    grid-column: auto;
    margin-top: 13px;
  }
}

@media (max-width: 700px) {
  .record-inspector {
    position: static;
    display: block;
  }

  .record-inspector > .inspector-fields {
    padding-top: 18px;
    border-top: 1px solid var(--neutral-line);
  }

  .record-inspector > .inspector-section {
    margin-top: 22px;
  }
}
</style>
