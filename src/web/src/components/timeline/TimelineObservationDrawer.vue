<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  buffEventSelectors,
  combatObservationUnits,
  putHitFact,
  transformativeElements,
  transformativeFamilies,
  type CombatObservation,
  type HitFacts,
  type TransformativeFamily,
} from '@leyline/schema';
import { getReactionCalculationBundle } from '@leyline/game-data';
import { grantedDamageChanges } from '@leyline/engine';
import {
  addAttributeCapture,
  addAuraObservation,
  addCombatObservation,
  addFieldChange,
  addParticlePickup,
  addReactionObservation,
  addSkillAction,
  addSkillHit,
  addTransformativeReaction,
} from '../../domain/workbench/real-project';
import { setCombatStateInterval } from '../../domain/workbench/combat-state';
import {
  cursorInputStep,
  formatCursorInputValue,
  nextCombatStateId,
  parseCursorInputValue,
  timelineInputMax,
  timelineMinPositiveInput,
  timeUnitLabel,
} from '../../domain/timeline';
import { damageFamilyLabel, realElementLabel } from '../../domain/shared/workbench-labels';
import { useAxisEditorStore } from '../../stores/axis-editor';
import { useAxisWorkspaceStore } from '../../stores/axis-workspace';
import { useErrorToast } from '../../composables/use-error-toast';
import AuraObservationForm from './AuraObservationForm.vue';
import BattleSceneSettings from './BattleSceneSettings.vue';
import ChoiceGroup from '../ui/ChoiceGroup.vue';
import ReactionRecordForm from './ReactionRecordForm.vue';
import WorkbenchDialog from '../ui/WorkbenchDialog.vue';

export type ObservationTab = 'combat' | 'aura' | 'reaction' | 'scene' | 'interval' | 'advanced';

const props = defineProps<{
  tab: ObservationTab;
  cursorMs: number;
  selectedSkillId: string;
  hitIndex: number;
}>();

const emit = defineEmits<{
  close: [];
  'update:tab': [tab: ObservationTab];
}>();

const axis = useAxisWorkspaceStore();
const editor = useAxisEditorStore();
const error = ref('');
const notice = ref('');
useErrorToast(error, { onDismiss: () => { error.value = ''; } });

function reportRecorded(text: string) {
  error.value = '';
  notice.value = text;
  editor.statusHint = text;
}

const tabOptions: { value: ObservationTab; label: string }[] = [
  { value: 'combat', label: '战斗事件' },
  { value: 'interval', label: '状态区间' },
  { value: 'aura', label: '元素附着' },
  { value: 'reaction', label: '反应与微粒' },
  { value: 'scene', label: '场景效果' },
  { value: 'advanced', label: '高级条件' },
];

// Combat observation & attribute capture
const observationLabels: Record<CombatObservation, string> = {
  damageTaken: '实际受到的伤害',
  bondOfLifeChange: '生命之契变化量',
  nightsoulChange: '夜魂值变化量',
  nightsoulBurst: '触发夜魂迸发',
  shieldCreated: '创造护盾',
};
const healthField = ref<CombatObservation>('shieldCreated');
const healthValue = ref<number | string>('');
const booleanObservation = computed(() => combatObservationUnits[healthField.value] === 'boolean');
const energyReading = ref<number | ''>('');

function recordHealth() {
  const actor = axis.actor;
  if (!actor || (!booleanObservation.value && (healthValue.value === '' || !Number.isFinite(Number(healthValue.value))))) {
    error.value = '请填写所选事件的变化量。';
    return;
  }
  const value = booleanObservation.value ? true : Number(healthValue.value);
  try {
    axis.command(draft => {
      axis.selectedId = addCombatObservation(draft, actor.id, Math.round(props.cursorMs), healthField.value, value);
    });
    reportRecorded(`已记录${observationLabels[healthField.value]}`);
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法记录战斗事件。';
  }
}

function recordField(enter: boolean) {
  const id = axis.actor?.id;
  if (!id) return;
  try {
    axis.command(draft => {
      axis.selectedId = addFieldChange(draft, id, Math.round(props.cursorMs), {
        ...(enter ? { mode: { crit: 'expected', reaction: 'none' } } : {}),
        ...(energyReading.value === '' ? {} : { energy: energyReading.value }),
      });
    });
    reportRecorded(enter ? '已记录切人状态' : '已记录能量读数');
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '状态记录无效。';
  }
}

// Attribute capture
const captureSkillId = ref('');
const skills = computed(() => axis.actor?.build?.character.talents ?? []);
watch(skills, list => {
  if (!list.some(item => item.id === captureSkillId.value)) {
    captureSkillId.value = list[0]?.id ?? '';
  }
}, { immediate: true });

function recordCapture() {
  const actor = axis.actor;
  if (!actor?.build || !captureSkillId.value) return;
  try {
    axis.command(draft => {
      axis.selectedId = addAttributeCapture(draft, actor.id, captureSkillId.value, Math.round(props.cursorMs));
    });
    reportRecorded('已记录属性捕获点');
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法记录属性捕获点。';
  }
}

// Combat state interval
const intervalActor = ref(axis.actorId);
watch(() => axis.actorId, id => { intervalActor.value = id; });
const unitName = computed(() => timeUnitLabel(editor.timeUnit));
const timeStep = computed(() => cursorInputStep(editor.timeUnit));
const timeMax = computed(() => timelineInputMax(editor.timeUnit, editor.fps));
const minPositive = computed(() => timelineMinPositiveInput(editor.timeUnit));
const intervalStartMs = ref(Math.round(props.cursorMs));
const intervalEndMs = ref(Math.min(3600000, Math.round(props.cursorMs) + 5000));
const intervalStartInput = ref(formatCursorInputValue(intervalStartMs.value, editor.timeUnit, editor.fps));
const intervalEndInput = ref(formatCursorInputValue(intervalEndMs.value, editor.timeUnit, editor.fps));
watch(() => props.cursorMs, ms => {
  intervalStartMs.value = Math.round(ms);
  intervalEndMs.value = Math.min(3600000, Math.round(ms) + 5000);
  intervalStartInput.value = formatCursorInputValue(intervalStartMs.value, editor.timeUnit, editor.fps);
  intervalEndInput.value = formatCursorInputValue(intervalEndMs.value, editor.timeUnit, editor.fps);
});
watch(() => [editor.timeUnit, editor.fps] as const, ([unit, fps]) => {
  intervalStartInput.value = formatCursorInputValue(intervalStartMs.value, unit, fps);
  intervalEndInput.value = formatCursorInputValue(intervalEndMs.value, unit, fps);
});
const intervalShield = ref<'unset' | 'true' | 'false' | 'null'>('unset');
const intervalOnField = ref<'unset' | 'true' | 'false' | 'null'>('unset');

function addStateInterval() {
  if (!intervalActor.value) return;
  const startVal = Number(intervalStartInput.value);
  const endVal = Number(intervalEndInput.value);
  if (!Number.isFinite(startVal) || !Number.isFinite(endVal) || startVal < 0 || endVal <= startVal) {
    error.value = '状态区间无效，请确保起止时刻与字段合法且无重叠。';
    return;
  }
  intervalStartMs.value = parseCursorInputValue(startVal, editor.timeUnit, editor.fps);
  intervalEndMs.value = parseCursorInputValue(endVal, editor.timeUnit, editor.fps);
  const values: { shielded?: boolean | null; onField?: boolean | null } = {};
  if (intervalShield.value !== 'unset') {
    values.shielded = intervalShield.value === 'null' ? null : intervalShield.value === 'true';
  }
  if (intervalOnField.value !== 'unset') {
    values.onField = intervalOnField.value === 'null' ? null : intervalOnField.value === 'true';
  }
  try {
    axis.command(draft => {
      setCombatStateInterval(draft, {
        id: nextCombatStateId(draft),
        actor: intervalActor.value,
        startMs: intervalStartMs.value,
        endMs: intervalEndMs.value,
        values,
      });
    });
    reportRecorded('已添加状态区间');
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '状态区间无效，请确保起止时刻与字段合法且无重叠。';
  }
}

// Independent transformative reaction
const reactionFamily = ref<TransformativeFamily>('swirl');
const reactionElement = ref<typeof transformativeElements.swirl[number]>('pyro');
watch(reactionFamily, family => { reactionElement.value = transformativeElements[family][0]; });
async function addReactionDamage() {
  const owner = axis.actor?.id;
  const at = Math.round(props.cursorMs);
  const projectId = axis.project.id;
  if (!owner) return;
  try {
    const rules = axis.project.reactionRules ?? await getReactionCalculationBundle();
    if (axis.project.id !== projectId) return;
    axis.command(draft => {
      axis.selectedId = addTransformativeReaction(draft, owner, reactionFamily.value, reactionElement.value, at, rules);
    });
    reportRecorded(`已记录${damageFamilyLabel(reactionFamily.value)}伤害`);
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法记录反应伤害。';
  }
}

// Advanced trigger facts / project seed
const selectedSkill = computed(() => skills.value.find(item => item.id === props.selectedSkillId) ?? skills.value[0]);
const damageChanges = computed(() => axis.actor?.build ? grantedDamageChanges(axis.actor.build) : []);
const hasDefeatTrigger = computed(() => axis.actor?.build?.weapon?.metadata.buffs?.some(b =>
  typeof b.trigger === 'object' && 'selector' in b.trigger && buffEventSelectors(b.trigger.selector).some(branch => branch.observation?.key === 'enemyDefeated'),
));
const hitTargets = ref<number | ''>('');
const criticalTargets = ref<number | ''>('');
const remainingCooldown = ref<number | ''>('');
const defeated = ref('');

function recordAdvancedAction() {
  const owner = axis.actor;
  const skill = selectedSkill.value;
  if (!owner || !skill) return;
  try {
    axis.command(draft => {
      axis.selectedId = addSkillAction(draft, owner.id, skill.id, Math.round(props.cursorMs));
    });
    error.value = '';
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法记录动作。';
  }
}

function recordAdvancedHit() {
  const owner = axis.actor;
  const skill = selectedSkill.value;
  if (!owner || !skill?.hits[props.hitIndex]) return;
  try {
    axis.command(draft => {
      const facts: HitFacts = [];
      for (const [key, input] of [['targetsDamaged', hitTargets], ['criticalTargets', criticalTargets]] as const) {
        if (input.value !== '') {
          putHitFact(facts, { kind: 'event' }, key, { kind: 'quantity', unit: 'count', value: input.value });
        }
      }
      if (remainingCooldown.value !== '') {
        putHitFact(facts, { kind: 'actor', id: owner.id }, 'skillCooldownRemaining', { kind: 'quantity', unit: 'milliseconds', value: remainingCooldown.value });
      }
      if (hasDefeatTrigger.value && defeated.value) {
        putHitFact(facts, { kind: 'event' }, 'enemyDefeated', { kind: 'boolean', value: defeated.value === 'true' });
      }
      axis.selectedId = addSkillHit(draft, owner.id, skill.id, props.hitIndex, Math.round(props.cursorMs), {
        crit: 'expected',
        reaction: 'none',
        ...(facts.length ? { facts } : {}),
      });
    });
    error.value = '';
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法记录带触发条件的命中。';
  }
}
</script>

<template>
  <WorkbenchDialog title="补充观测与高级条件" @close="emit('close')">
    <div class="drawer-body">
      <ChoiceGroup
        small
        label="观测分类"
        tone="hydro"
        :model-value="tab"
        :options="tabOptions"
        @update:model-value="notice = ''; emit('update:tab', $event as ObservationTab)"
      />
      <p v-if="notice" class="obs-notice" role="status">{{ notice }}</p>

      <section v-if="tab === 'combat'" class="drawer-section" aria-label="战斗事件记录">
        <div class="form-row">
          <label>
            记录类型
            <select v-model="healthField" aria-label="记录类型">
              <option v-for="(name, id) in observationLabels" :key="id" :value="id">{{ name }}</option>
            </select>
          </label>
          <label v-if="!booleanObservation">
            {{ observationLabels[healthField] }}
            <input v-model="healthValue" type="number" step="any">
          </label>
          <button type="button" class="ui-action" @click="recordHealth">在光标处记录</button>
        </div>

        <div class="form-row divider-top">
          <label>
            当前队员元素能量
            <input v-model.number="energyReading" type="number" min="0" step="any" placeholder="待确认">
          </label>
          <button type="button" class="ui-action soft" :disabled="energyReading === ''" @click="recordField(false)">记录能量</button>
          <button type="button" class="ui-action soft" @click="recordField(true)">切换至当前队员</button>
        </div>

        <div v-if="skills.length" class="form-row divider-top">
          <label>
            独立属性捕获技能
            <select v-model="captureSkillId">
              <option v-for="item in skills" :key="item.id" :value="item.id">{{ item.name }}</option>
            </select>
          </label>
          <button type="button" class="ui-action soft" @click="recordCapture">记录属性捕获点</button>
        </div>
      </section>

      <section v-else-if="tab === 'interval'" class="drawer-section" aria-label="状态区间">
        <div class="form-grid">
          <label>
            队员
            <select v-model="intervalActor">
              <option v-for="actor in axis.project.candidate.actors" :key="actor.id" :value="actor.id">
                {{ actor.name ?? actor.build?.character.identity.name ?? actor.id }}
              </option>
            </select>
          </label>
          <label>
            开始时刻（{{ unitName }}）
            <input v-model="intervalStartInput" type="number" min="0" :max="timeMax" :step="timeStep">
          </label>
          <label>
            结束时刻（{{ unitName }}）
            <input v-model="intervalEndInput" type="number" :min="minPositive" :max="timeMax" :step="timeStep">
          </label>
          <label>
            护盾状态
            <select v-model="intervalShield">
              <option value="unset">不标注</option>
              <option value="true">有护盾</option>
              <option value="false">无护盾</option>
              <option value="null">待确认</option>
            </select>
          </label>
          <label>
            站场状态
            <select v-model="intervalOnField">
              <option value="unset">不标注</option>
              <option value="true">站场</option>
              <option value="false">后台</option>
              <option value="null">待确认</option>
            </select>
          </label>
        </div>
        <button type="button" class="ui-action" @click="addStateInterval">添加状态区间</button>
      </section>

      <section v-else-if="tab === 'aura'" class="drawer-section">
        <AuraObservationForm
          v-if="axis.actor?.build"
          :members="axis.project.candidate.actors.filter(a => a.build)"
          :actor="axis.actor.id"
          @apply="(id, aura) => { axis.command(draft => { axis.selectedId = addAuraObservation(draft, id, Math.round(cursorMs), aura); }); reportRecorded('已记录元素附着'); }"
        />
        <p v-else class="muted">请先选择有配装的队员。</p>
      </section>

      <section v-else-if="tab === 'reaction'" class="drawer-section">
        <div v-if="axis.actor?.build" class="form-row">
          <label>
            剧变反应
            <select v-model="reactionFamily">
              <option v-for="key in transformativeFamilies" :key="key" :value="key">{{ damageFamilyLabel(key) }}</option>
            </select>
          </label>
          <label v-if="transformativeElements[reactionFamily].length > 1">
            反应伤害元素
            <select v-model="reactionElement">
              <option v-for="el in transformativeElements[reactionFamily]" :key="el" :value="el">{{ realElementLabel(el) }}</option>
            </select>
          </label>
          <button type="button" class="ui-action" @click="addReactionDamage">记录反应伤害</button>
        </div>
        <div class="divider-top">
          <ReactionRecordForm
            v-if="axis.actor?.build"
            :project="axis.project"
            :actor="axis.actor.id"
            :time-ms="Math.round(cursorMs)"
            @reaction="(actor, reaction, element) => { axis.command(draft => { axis.selectedId = addReactionObservation(draft, actor, Math.round(cursorMs), reaction, element); }); reportRecorded('已记录反应触发'); }"
          />
        </div>
      </section>

      <section v-else-if="tab === 'scene'" class="drawer-section">
        <BattleSceneSettings
          :selections="axis.project.sceneEffects"
          @change="entries => axis.command(draft => { draft.sceneEffects = entries; })"
        />
      </section>

      <section v-else class="drawer-section">
        <div class="form-grid">
          <template v-if="damageChanges.length">
            <label>受击目标数<input v-model.number="hitTargets" type="number" min="0" max="1000" placeholder="待确认"></label>
            <label v-if="damageChanges.some(c => c.rule.critical)">暴击目标数<input v-model.number="criticalTargets" type="number" min="0" max="1000" placeholder="待确认"></label>
            <label v-if="damageChanges.some(c => c.rule.change.kind === 'reset-skill')">战技剩余冷却（毫秒）<input v-model.number="remainingCooldown" type="number" min="0" placeholder="继承记录"></label>
          </template>
          <label v-if="hasDefeatTrigger">
            本击击败目标
            <select v-model="defeated"><option value="">未记录</option><option value="true">是</option><option value="false">否</option></select>
          </label>
        </div>

        <div class="form-row divider-top">
          <button type="button" class="ui-action soft" :disabled="!selectedSkill" @click="recordAdvancedAction">按高级条件记录动作</button>
          <button type="button" class="ui-action" :disabled="!selectedSkill?.hits[hitIndex]" @click="recordAdvancedHit">按高级条件记录伤害</button>
        </div>
      </section>
    </div>
  </WorkbenchDialog>
</template>

<style scoped>
.drawer-body,
.drawer-section {
  display: grid;
  gap: 14px;
}

.form-row {
  display: flex;
  flex-wrap: wrap;
  align-items: end;
  gap: 10px;
}

.form-row > label {
  flex: 1 1 160px;
  min-width: 0;
}

.form-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 190px), 1fr));
  gap: 12px;
}

.divider-top {
  padding-top: 12px;
  border-top: 1px solid var(--line);
}

.obs-notice {
  margin: 0;
  padding: 6px 10px;
  border-radius: var(--control-radius);
  background: var(--element-anemo-light);
  color: var(--element-anemo-deep);
  font-weight: 700;
}

.muted {
  color: var(--muted);
}
</style>
