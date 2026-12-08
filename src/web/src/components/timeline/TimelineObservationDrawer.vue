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
  type Project,
  type TransformativeFamily,
} from '@leyline/schema';
import { getReactionCalculationBundle } from '@leyline/game-data';
import { grantedDamageChanges } from '@leyline/engine';
import { ordinaryReactions } from '@leyline/schema/hit-bindings';
import { reactionNames } from '../../domain/calculator/factors';
import {
  addAttributeCapture,
  addAuraObservation,
  addCombatObservation,
  addFieldChange,
  addParticlePickup,
  addReactionObservation,
  addSkillAction,
  addSkillHit,
  addTalentHeal,
  addTransformativeReaction,
} from '../../domain/workbench/real-project';
import { setCombatStateInterval } from '../../domain/workbench/combat-state';
import { syncTimelineBuffEffects } from '../../domain/workbench/timeline-buff-sync';
import { nextCombatStateId } from '../../domain/workbench/timeline-nle';
import { damageFamilyLabel, realElementLabel } from '../../domain/shared/workbench-labels';
import { useAxisWorkspaceStore } from '../../stores/axis-workspace';
import AuraObservationForm from '../AuraObservationForm.vue';
import BattleSceneSettings from '../BattleSceneSettings.vue';
import ChoiceGroup from '../ChoiceGroup.vue';
import ReactionRecordForm from '../ReactionRecordForm.vue';
import TalentHealingForm from '../TalentHealingForm.vue';
import WorkbenchDialog from '../WorkbenchDialog.vue';

export type ObservationTab = 'combat' | 'aura' | 'heal' | 'reaction' | 'scene' | 'interval' | 'advanced';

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
const error = ref('');

const tabOptions: { value: ObservationTab; label: string }[] = [
  { value: 'combat', label: '战斗事件' },
  { value: 'interval', label: '状态区间' },
  { value: 'aura', label: '元素附着' },
  { value: 'heal', label: '技能治疗' },
  { value: 'reaction', label: '反应与微粒' },
  { value: 'scene', label: '场景效果' },
  { value: 'advanced', label: '召唤协同与种子' },
];

// Combat observation & attribute capture
const observationLabels: Record<CombatObservation, string> = {
  hpRatioChange: '生命变化（%）',
  damageTaken: '实际受到的伤害',
  healingDone: '治疗量（含溢出）',
  healingReceived: '受到治疗量（含溢出）',
  bondOfLifeChange: '生命之契变化量',
  nightsoulChange: '夜魂值变化量',
  nightsoulBurst: '触发夜魂迸发',
  shieldCreated: '创造护盾',
};
const healthField = ref<CombatObservation>('hpRatioChange');
const healthValue = ref<number | string>('');
const booleanObservation = computed(() => combatObservationUnits[healthField.value] === 'boolean');
const exitCrit = ref<NonNullable<Project['timeline'][number]['fieldSwitch']>['crit']>(null);
const energyReading = ref<number | ''>('');

function recordHealth() {
  const actor = axis.actor;
  if (!actor || (!booleanObservation.value && (healthValue.value === '' || !Number.isFinite(Number(healthValue.value))))) {
    error.value = '请填写所选事件的变化量。';
    return;
  }
  const value = booleanObservation.value ? true : Number(healthValue.value) / (healthField.value === 'hpRatioChange' ? 100 : 1);
  try {
    axis.command(draft => {
      axis.selectedId = addCombatObservation(draft, actor.id, Math.round(props.cursorMs), healthField.value, value);
    });
    error.value = '';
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
        ...(enter ? { mode: { crit: exitCrit.value, reaction: exitCrit.value === null ? null : 'none' } } : {}),
        ...(energyReading.value === '' ? {} : { energy: energyReading.value }),
      });
    });
    error.value = '';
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
    error.value = '';
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法记录属性捕获点。';
  }
}

// Combat state interval
const intervalActor = ref(axis.actorId);
watch(() => axis.actorId, id => { intervalActor.value = id; });
const intervalStartMs = ref(props.cursorMs);
const intervalEndMs = ref(Math.min(3600000, props.cursorMs + 5000));
watch(() => props.cursorMs, ms => {
  intervalStartMs.value = Math.round(ms);
  intervalEndMs.value = Math.min(3600000, Math.round(ms) + 5000);
});
const intervalHp = ref<number | ''>('');
const intervalShield = ref<'unset' | 'true' | 'false' | 'null'>('unset');
const intervalOnField = ref<'unset' | 'true' | 'false' | 'null'>('unset');

function addStateInterval() {
  if (!intervalActor.value) return;
  const values: { hpRatio?: number | null; shielded?: boolean | null; onField?: boolean | null } = {};
  if (intervalHp.value !== '' && Number.isFinite(Number(intervalHp.value))) {
    values.hpRatio = Math.max(0, Math.min(1, Number(intervalHp.value) / 100));
  }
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
        startMs: Math.round(intervalStartMs.value),
        endMs: Math.round(intervalEndMs.value),
        values,
      });
    });
    error.value = '';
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
      syncTimelineBuffEffects(draft);
    });
    error.value = '';
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法记录反应伤害。';
  }
}

// Advanced summon / coordinated / trigger facts / project seed
const selectedSkill = computed(() => skills.value.find(item => item.id === props.selectedSkillId) ?? skills.value[0]);
const summonTalent = computed(() => skills.value.find(t => t.summon && (t.id === selectedSkill.value?.id || t.summon.release.skill === selectedSkill.value?.id)));
const priorSummons = computed(() => axis.project.timeline.filter(record =>
  record.actor === axis.actorId && record.kind === 'action' && record.skillId === summonTalent.value?.id && record.summon && record.timeMs <= props.cursorMs,
));
const nearby = ref<string[]>([]);
const replace = ref('');
const targetInRange = ref(true);
const summonCrit = ref<'noncritical' | 'critical' | 'expected'>('expected');
const summonReaction = ref<'none' | 'aggravate'>('none');
const coordinatedCrit = ref<'inherit' | 'unknown' | 'noncritical' | 'critical' | 'expected'>('inherit');
const coordinatedReaction = ref<'unknown' | keyof typeof reactionNames>('unknown');
const projectionReactions = computed(() => ordinaryReactions(axis.actor?.build?.character.identity.element));
const damageChanges = computed(() => axis.actor?.build ? grantedDamageChanges(axis.actor.build) : []);
const hasDefeatTrigger = computed(() => axis.actor?.build?.weapon?.metadata.buffs?.some(b =>
  typeof b.trigger === 'object' && 'selector' in b.trigger && buffEventSelectors(b.trigger.selector).some(branch => branch.observation?.key === 'enemyDefeated'),
));
const hitTargets = ref<number | ''>('');
const criticalTargets = ref<number | ''>('');
const triggerRoll = ref<number | ''>('');
const remainingCooldown = ref<number | ''>('');
const defeated = ref('');

function setSeed(event: Event) {
  const raw = (event.target as HTMLInputElement).value;
  if (raw && (!Number.isInteger(Number(raw)) || Number(raw) < 0 || Number(raw) > 4294967295)) {
    error.value = '随机种子须为 0 到 4294967295 的整数。';
    return;
  }
  axis.command(draft => {
    if (raw) draft.seed = Number(raw);
    else delete draft.seed;
  });
  error.value = '';
}

function recordAdvancedAction() {
  const owner = axis.actor;
  const skill = selectedSkill.value;
  if (!owner || !skill) return;
  try {
    axis.command(draft => {
      const rule = summonTalent.value;
      const summon: Project['timeline'][number]['summon'] = rule
        ? {
            nearby: nearby.value.filter(id => priorSummons.value.some(r => r.id === id)),
            ...(rule.id === skill.id && replace.value ? { replace: replace.value } : {}),
            targetInRange: targetInRange.value,
            crit: summonCrit.value,
            reaction: summonReaction.value === 'none' ? 'none' : { type: summonReaction.value, trigger: 'record-owner' },
          }
        : undefined;
      const id = addSkillAction(draft, owner.id, skill.id, Math.round(props.cursorMs), summon);
      if (coordinatedCrit.value !== 'inherit') {
        const reaction = coordinatedReaction.value;
        draft.timeline.find(entry => entry.id === id)!.coordinatedMode = {
          crit: coordinatedCrit.value === 'unknown' ? null : coordinatedCrit.value,
          reaction: reaction === 'unknown' ? null : reaction === 'none' ? 'none' : { type: reaction, trigger: 'record-owner' },
        };
      }
      syncTimelineBuffEffects(draft);
      axis.selectedId = id;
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
      for (const [key, input] of [['targetsDamaged', hitTargets], ['criticalTargets', criticalTargets], ['triggerRoll', triggerRoll]] as const) {
        if (input.value !== '') {
          putHitFact(facts, { kind: 'event' }, key, { kind: 'quantity', unit: key === 'triggerRoll' ? 'scalar' : 'count', value: input.value });
        }
      }
      if (remainingCooldown.value !== '') {
        putHitFact(facts, { kind: 'actor', id: owner.id }, 'skillCooldownRemaining', { kind: 'quantity', unit: 'milliseconds', value: remainingCooldown.value });
      }
      if (hasDefeatTrigger.value && defeated.value) {
        putHitFact(facts, { kind: 'event' }, 'enemyDefeated', { kind: 'boolean', value: defeated.value === 'true' });
      }
      const id = addSkillHit(draft, owner.id, skill.id, props.hitIndex, Math.round(props.cursorMs), {
        crit: null,
        reaction: null,
        ...(facts.length ? { facts } : {}),
      });
      if (coordinatedCrit.value !== 'inherit') {
        const reaction = coordinatedReaction.value;
        draft.timeline.find(entry => entry.id === id)!.coordinatedMode = {
          crit: coordinatedCrit.value === 'unknown' ? null : coordinatedCrit.value,
          reaction: reaction === 'unknown' ? null : reaction === 'none' ? 'none' : { type: reaction, trigger: 'record-owner' },
        };
      }
      syncTimelineBuffEffects(draft);
      axis.selectedId = id;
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
        @update:model-value="emit('update:tab', $event as ObservationTab)"
      />

      <p v-if="error" role="alert">{{ error }}</p>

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
          <label>
            离场追击口径
            <select v-model="exitCrit">
              <option :value="null">待确认</option>
              <option value="noncritical">非暴击、无反应</option>
              <option value="critical">暴击、无反应</option>
              <option value="expected">暴击期望、无反应</option>
            </select>
          </label>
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
            开始时刻（毫秒）
            <input v-model.number="intervalStartMs" type="number" min="0" max="3600000" step="1">
          </label>
          <label>
            结束时刻（毫秒）
            <input v-model.number="intervalEndMs" type="number" min="1" max="3600000" step="1">
          </label>
          <label>
            生命比例（%）
            <input v-model.number="intervalHp" type="number" min="0" max="100" step="1" placeholder="不标注">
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
          @apply="(id, aura) => axis.command(draft => { axis.selectedId = addAuraObservation(draft, id, Math.round(cursorMs), aura); })"
        />
        <p v-else class="muted">请先选择有配装的队员。</p>
      </section>

      <section v-else-if="tab === 'heal'" class="drawer-section">
        <TalentHealingForm
          :members="axis.project.candidate.actors"
          @apply="(actor, recipient, heal, facts) => axis.command(draft => { axis.selectedId = addTalentHeal(draft, actor, recipient, heal, Math.round(cursorMs), facts); })"
        />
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
            :changes="axis.result.combatChanges"
            @reaction="(actor, reaction, element) => axis.command(draft => { axis.selectedId = addReactionObservation(draft, actor, Math.round(cursorMs), reaction, element); })"
            @pickup="(actor, source, effect) => axis.command(draft => { axis.selectedId = addParticlePickup(draft, actor, source, Math.round(cursorMs), effect); })"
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
          <label>
            项目随机种子
            <input type="number" min="0" max="4294967295" step="1" :value="axis.project.seed" placeholder="待确认" @change="setSeed">
          </label>
          <label>
            协同伤害暴击
            <select v-model="coordinatedCrit">
              <option value="inherit">继承施放设置</option>
              <option value="unknown">待确认</option>
              <option value="noncritical">不暴击</option>
              <option value="critical">暴击</option>
              <option value="expected">期望</option>
            </select>
          </label>
          <label v-if="coordinatedCrit !== 'inherit'">
            协同伤害反应
            <select v-model="coordinatedReaction">
              <option value="unknown">待确认</option>
              <option value="none">无反应</option>
              <option v-for="reaction in projectionReactions" :key="reaction" :value="reaction">{{ reactionNames[reaction] }}</option>
            </select>
          </label>
          <template v-if="damageChanges.length">
            <label>受击目标数<input v-model.number="hitTargets" type="number" min="0" max="1000" placeholder="待确认"></label>
            <label v-if="damageChanges.some(c => c.rule.critical)">暴击目标数<input v-model.number="criticalTargets" type="number" min="0" max="1000" placeholder="待确认"></label>
            <label>触发抽样值<input v-model.number="triggerRoll" type="number" min="0" max="0.999999999" step="any" placeholder="使用项目种子"></label>
            <label v-if="damageChanges.some(c => c.rule.change.kind === 'reset-skill')">战技剩余冷却（毫秒）<input v-model.number="remainingCooldown" type="number" min="0" placeholder="继承记录"></label>
          </template>
          <label v-if="hasDefeatTrigger">
            本击击败目标
            <select v-model="defeated"><option value="">未记录</option><option value="true">是</option><option value="false">否</option></select>
          </label>
        </div>

        <div v-if="summonTalent" class="form-grid divider-top">
          <label class="check-row"><input v-model="targetInRange" type="checkbox">目标在作用范围内</label>
          <label v-for="source in priorSummons" :key="source.id" class="check-row">
            <input v-model="nearby" type="checkbox" :value="source.id">{{ source.timeMs }}ms 召唤物在附近
          </label>
          <label v-if="selectedSkill?.id === summonTalent.id && priorSummons.length">
            过近时替换
            <select v-model="replace"><option value="">无</option><option v-for="source in priorSummons" :key="source.id" :value="source.id">{{ source.timeMs }}ms</option></select>
          </label>
          <label>
            召唤伤害暴击
            <select v-model="summonCrit"><option value="expected">期望</option><option value="critical">暴击</option><option value="noncritical">不暴击</option></select>
          </label>
          <label>
            召唤伤害反应
            <select v-model="summonReaction"><option value="none">无反应</option><option value="aggravate">超激化</option></select>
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

.check-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.muted {
  color: var(--muted);
}
</style>
