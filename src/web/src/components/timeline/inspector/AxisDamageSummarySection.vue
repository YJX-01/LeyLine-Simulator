<script setup lang="ts">
import { computed, defineAsyncComponent, ref, shallowRef, useId, watch } from 'vue';
import { resolveEquipmentPanel } from '@leyline/engine';
import { stellarSwirlCoefficients } from '@leyline/game-data';
import {
  partyInfusionFact,
  talentInputMaximum,
  type EvaluationResult,
  type Project,
} from '@leyline/schema';
import type { AccountArtifact, AccountCharacter } from '../../../domain/account/account';
import { defaultEffectiveStats } from '../../../domain/account/character-loadout-name';
import { buildRollBasis } from '../../../domain/account/effective-roll-basis';
import { teamArtifactEntries } from '../../../domain/account/team-members';
import {
  damageNumber,
  damageVisualAttrs,
  formatCritical,
  formatExpected,
  resolveDamagePresentation,
  stellarStages,
} from '../../../domain/calculator';
import { realPartsLabels } from '../../../domain/shared/workbench-labels';
import {
  buildTimelineDamageChoices,
  type TimelineDamageDiagnosis,
  type TimelineRecordEdit,
  type TimeUnit,
} from '../../../domain/timeline';
import { useAccountStore } from '../../../stores/account/account';
import { useCharacterLoadoutsStore } from '../../../stores/library/character-loadouts';
import CalculatorBuffSummaryCard from '../../calculator/CalculatorBuffSummaryCard.vue';
import CalculatorBuildSection from '../../calculator/CalculatorBuildSection.vue';
import CalculatorDamageCard from '../../calculator/CalculatorDamageCard.vue';
import CalculatorEnemySettings from '../../calculator/CalculatorEnemySettings.vue';
import CalculatorHitConditions from '../../calculator/CalculatorHitConditions.vue';
import FormulaDrilldown from '../../calculator/FormulaDrilldown.vue';
import DisclosureHeading from '../../ui/DisclosureHeading.vue';
import AxisRecordFormSection from './AxisRecordFormSection.vue';

const ArtifactDetail = defineAsyncComponent(() => import('../../account/artifacts/ArtifactDetailDialog.vue'));

const props = withDefaults(defineProps<{
  project: Project;
  selected: Project['timeline'][number];
  selectedResult?: EvaluationResult['points'][number];
  diagnosis: TimelineDamageDiagnosis;
  selectedTarget: boolean;
  selectedDerivedParentLabel?: string;
  reactionValue?: string;
  timeUnit?: TimeUnit;
  fps?: number;
  locked?: boolean;
  busy?: boolean;
}>(), {
  timeUnit: 's',
  fps: 60,
  locked: false,
  busy: false,
});

const emit = defineEmits<{
  edit: [edit: TimelineRecordEdit];
  'move-time': [timeMs: number];
  'open-buffs': [];
}>();

const account = useAccountStore();
const loadouts = useCharacterLoadoutsStore();
const idPrefix = useId();

const basicsExpanded = ref(true);
const timelineExpanded = ref(true);
const resultExpanded = ref(true);
const buildExpanded = ref(false);

const inspectedArtifact = shallowRef<AccountArtifact>();
const selectedFactorIds = ref<string[]>([]);

watch(() => props.selected.id, () => {
  selectedFactorIds.value = [];
  inspectedArtifact.value = undefined;
});

const primaryActorId = computed(() =>
  props.selected.reactionEvent?.triggerActorId
  ?? props.selected.reactionEvent?.contributors[0]?.actorId
  ?? props.selected.actor,
);

const primaryActor = computed(() =>
  props.project.candidate.actors.find(entry => entry.id === primaryActorId.value),
);

const actorBuild = computed(() => primaryActor.value?.build);

const actorCharacter = computed<AccountCharacter | undefined>(() => {
  const build = actorBuild.value;
  const actor = primaryActor.value;
  if (!build || !actor) return undefined;
  return {
    id: actor.id,
    name: build.character.identity.name,
    attack: 0,
    weapon: build.weapon?.name ?? '',
    equipment: {},
    build,
  };
});

const entries = computed(() => teamArtifactEntries(actorBuild.value, account.account));
const basis = computed(() => buildRollBasis(actorBuild.value));
const effectiveStats = computed(() => {
  const name = actorCharacter.value?.name ?? '';
  if (!name) return [];
  const localChar = account.account.characters.find(entry => entry.name === name);
  return localChar ? loadouts.effectiveStats(account.account.id, localChar.id, name) : defaultEffectiveStats(name);
});

const equipmentPanel = computed(() => actorBuild.value ? resolveEquipmentPanel(actorBuild.value) : undefined);
const candidatePanel = computed(() => props.selectedResult?.real?.panel ?? equipmentPanel.value);
const resolvedInputs = computed<Record<string, number>>(() => {
  const out: Record<string, number> = {};
  for (const term of props.selectedResult?.real?.scaling ?? []) {
    if (term.count && typeof term.count.value === 'number' && Number.isFinite(term.count.value)) {
      out[term.count.input] = term.count.value;
    }
  }
  return out;
});

const damageChoicesBundle = computed(() => buildTimelineDamageChoices(props.project, props.selected.actor));
const matchedHitChoice = computed(() => {
  if (!props.selected.damage) return undefined;
  const target = props.selected.damage.hit;
  return damageChoicesBundle.value.all.find(choice =>
    choice.ref.hitId === target.hitId
    && choice.ref.definition.id === target.definition.id
    && choice.ref.definition.namespace === target.definition.namespace,
  );
});

const canInspectBuffs = computed(() => Boolean(props.diagnosis.damageRequest && props.diagnosis.activeBuffIcons.length > 0));

const standalone = computed(() => props.diagnosis.standalone);
const damageVisual = computed(() =>
  resolveDamagePresentation({
    element: props.diagnosis.hitElement,
    reaction: props.selected.damage?.reaction,
    real: props.selectedResult?.real,
    standalone: standalone.value,
  }),
);
const editableStandaloneCrit = computed(() => standalone.value?.contributors.length === 1 && !standalone.value.jointCrit);
const stellarStage = computed(() => {
  if (standalone.value?.family !== 'stellar-swirl') return undefined;
  return stellarStages.find(stage => standalone.value?.coefficient === stellarSwirlCoefficients[stage.id]);
});

const hasHitConditions = computed(() => {
  const controls = props.diagnosis?.controls;
  if (props.selected.reactionEvent) {
    return props.selected.reactionEvent.family === 'swirl' || props.selected.reactionEvent.family === 'stellar-swirl';
  }
  if (!props.selected.damage || !controls) return false;
  return Boolean(
    controls.reactionChoices.length > 1
    || (controls.partyInfusionSpec?.options.length ?? 0) > 0
    || controls.personalInfusionSpec
    || controls.absorbedElementSpec
    || controls.radianceSpec
    || controls.hitInputs.length > 0
    || controls.extraEventFields.length > 0,
  );
});

function submit(edit: TimelineRecordEdit) {
  if (!props.locked) emit('edit', edit);
}

function changeReaction(value: string) {
  if (value === 'none') {
    submit({ field: 'reaction', value: 'none' });
    return;
  }
  const matched = props.diagnosis.controls.reactionChoices.find(reaction => reaction === value && reaction !== 'none');
  if (matched && matched !== 'none') {
    submit({ field: 'reaction', value: { type: matched, trigger: 'record-owner' } });
  }
}

function handleReactionElement(value: string) {
  if (!props.selected.reactionEvent) return;
  submit({ field: 'reactionElement', element: value as NonNullable<Project['timeline'][number]['reactionEvent']>['element'] });
}

function handleStellarStage(stageId: string) {
  const coeff = stellarSwirlCoefficients[stageId as keyof typeof stellarSwirlCoefficients];
  if (typeof coeff === 'number') {
    submit({ field: 'reactionCoefficient', coefficient: coeff });
  }
}

function handleConditionInput(id: string, rawValue: number) {
  const input = props.diagnosis.controls.hitInputs.find(item => item.id === id);
  if (!input || !Number.isFinite(rawValue)) return;
  const max = talentInputMaximum(input, props.diagnosis.context.constellation);
  let value = Math.max(input.min, Math.min(max, rawValue));
  if (input.integer || input.type.unit === 'count') value = Math.round(value);
  submit({ field: 'hitFact', subject: { kind: 'event' }, key: id, value: { kind: 'quantity', unit: input.type.unit, value } });
}

function handleExtraEventField(key: string, rawValue: string | number) {
  const field = props.diagnosis.controls.extraEventFields.find(item => item.key === key);
  if (!field) return;
  if (field.type.kind === 'enum') {
    submit({ field: 'hitFact', subject: { kind: 'event' }, key, value: { kind: 'enum', value: String(rawValue) } });
    return;
  }
  if (field.type.kind === 'quantity') {
    const num = Number(rawValue);
    if (!Number.isFinite(num)) return;
    let value = num;
    if (field.integer || field.type.unit === 'count') value = Math.round(value);
    if (field.min !== undefined) value = Math.max(field.min, value);
    if (field.max !== undefined) value = Math.min(field.max, value);
    submit({ field: 'hitFact', subject: { kind: 'event' }, key, value: { kind: 'quantity', unit: field.type.unit, value } });
  }
}

const critMode = computed(() => props.selected.damage?.crit ?? 'expected');

const formattedCriticalDamage = computed(() => {
  const val = props.diagnosis.criticalDamage;
  if (val === null || val === undefined || !Number.isFinite(val)) {
    return '—';
  }
  return formatCritical(val);
});

const formattedExpectedDamage = computed(() => {
  const val = props.diagnosis.expectedDamage;
  if (val === null || val === undefined || !Number.isFinite(val)) {
    return '—';
  }
  return formatExpected(val);
});

const exactCriticalTitle = computed(() => {
  const val = props.diagnosis.criticalDamage;
  return val != null && Number.isFinite(val) ? `精确值：${damageNumber(val)}` : undefined;
});

const exactExpectedTitle = computed(() => {
  const val = props.diagnosis.expectedDamage;
  return val != null && Number.isFinite(val) ? `精确值：${damageNumber(val)}` : undefined;
});

const formatNumber = (value: number | null | undefined) =>
  value === null || value === undefined || !Number.isFinite(value)
    ? '—'
    : value.toLocaleString('zh-CN', { useGrouping: false, maximumFractionDigits: 4 });
</script>

<template>
  <div class="timeline-damage-calculator">
    <!-- 1. 基础信息（伤害卡 + 生效增益卡 + 本击设定） -->
    <section class="library-section calculator-basics" :aria-labelledby="`${idPrefix}-basics-title`">
      <header class="result-heading">
        <DisclosureHeading
          title="基础信息"
          :title-id="`${idPrefix}-basics-title`"
          :controls="`${idPrefix}-basics-body`"
          :expanded="basicsExpanded"
          @toggle="basicsExpanded = !basicsExpanded"
        />
      </header>
      <div :id="`${idPrefix}-basics-body`" v-show="basicsExpanded" class="calculator-basics-body">
        <div class="calculator-selections" aria-label="计算选择">
          <div v-if="matchedHitChoice || selected.reactionEvent" class="selection-tile damage-slot readonly-damage-slot" data-density="compact" data-empty="false">
            <CalculatorDamageCard
              v-if="matchedHitChoice"
              class="equipment-slot-card"
              data-density="compact"
              :hit="matchedHitChoice"
            />
            <CalculatorDamageCard
              v-else-if="selected.reactionEvent"
              class="equipment-slot-card"
              data-density="compact"
              :family="selected.reactionEvent.family"
              :element="selected.reactionEvent.element"
              :rules="project.reactionRules"
              :coefficient="selected.reactionEvent.coefficient"
              :single-contributor="editableStandaloneCrit"
            />
          </div>
          <CalculatorBuffSummaryCard
            :tooltip-id="`${idPrefix}-buff-summary`"
            :buff-icons="diagnosis.activeBuffIcons"
            heading="生效增益"
            empty-label="暂无生效增益"
            aria-label="查看生效增益详情"
            action-kind="detail"
            compact
            :interactive="canInspectBuffs"
            hide-tooltip
            @click="emit('open-buffs')"
          />
        </div>

        <div v-if="hasHitConditions && diagnosis.damageRequest" class="timeline-hit-conditions">
          <CalculatorHitConditions
            :visible="hasHitConditions"
            :disabled="Boolean(locked)"
            :damage="diagnosis.damageRequest"
            :infusion-choices="diagnosis.controls.partyInfusionSpec?.options ?? []"
            :personal-infusion-spec="diagnosis.controls.personalInfusionSpec?.spec"
            :radiance-spec="diagnosis.controls.radianceSpec?.spec"
            :absorbed-element-spec="diagnosis.controls.absorbedElementSpec?.spec"
            :standalone="standalone"
            :stellar-stage="stellarStage"
            :has-selected-choice="Boolean(matchedHitChoice)"
            :reaction-choices="diagnosis.controls.reactionChoices"
            :hit-inputs="diagnosis.controls.hitInputs"
            :resolved-inputs="resolvedInputs"
            :extra-event-fields="diagnosis.controls.extraEventFields"
            :has-coordinated-dealer="false"
            :coordinated-dealer-id="diagnosis.context.coordinatedDealerId"
            :actors="project.candidate.actors"
            :constellation="diagnosis.context.constellation"
            :query-facts="diagnosis.controls.queryFacts"
            :party-infusion="diagnosis.controls.partyInfusionSpec?.value ?? 'none'"
            :personal-infusion="diagnosis.controls.personalInfusionSpec?.value ?? false"
            :absorbed-element="diagnosis.controls.absorbedElementSpec?.value ?? 'none'"
            :radiance-mode="diagnosis.controls.radianceSpec?.value ?? ''"
            :reaction-type="reactionValue || 'none'"
            @update:reaction-type="changeReaction"
            @update:party-infusion="submit({ field: 'hitFact', subject: { kind: 'event' }, key: partyInfusionFact, value: { kind: 'enum', value: $event } })"
            @update:personal-infusion="diagnosis.controls.personalInfusionSpec && submit({ field: 'hitFact', subject: { kind: 'actor', id: selected.actor }, key: diagnosis.controls.personalInfusionSpec.key, value: { kind: 'boolean', value: $event } })"
            @update:absorbed-element="submit({ field: 'hitFact', subject: { kind: 'event' }, key: 'absorbedElement', value: { kind: 'enum', value: $event } })"
            @update:radiance-mode="submit({ field: 'hitFact', subject: { kind: 'actor', id: selected.actor }, key: 'radiance', value: { kind: 'enum', value: $event } })"
            @set-reaction-element="handleReactionElement"
            @set-stellar-stage="handleStellarStage"
            @set-input="handleConditionInput"
            @set-extra-event-field="handleExtraEventField"
          />
        </div>
      </div>
    </section>

    <!-- 2. 时间轴记录（排第二块，与动作/增益浮窗统一） -->
    <section class="library-section timeline-record-section" :aria-labelledby="`${idPrefix}-timeline-title`">
      <header class="result-heading">
        <DisclosureHeading
          title="时间轴记录"
          :title-id="`${idPrefix}-timeline-title`"
          :controls="`${idPrefix}-timeline-body`"
          :expanded="timelineExpanded"
          @toggle="timelineExpanded = !timelineExpanded"
        />
        <div class="timeline-record-actions">
          <span v-if="selectedDerivedParentLabel" class="derived-parent-chip" :title="`所属组合：${selectedDerivedParentLabel}`">
            {{ selectedDerivedParentLabel }}
          </span>
          <button
            v-if="selected.provenance === 'derived' && selected.timeOverrideMs !== undefined"
            type="button"
            class="ui-action soft"
            data-size="sm"
            data-accent="hydro"
            :disabled="locked"
            @click="submit({ field: 'resetTimeOverride' })"
          >
            恢复自动时刻
          </button>
          <label
            class="meta-target-toggle"
            title="勾选后，本击会计入轴目标伤害（用于目标总伤统计与圣遗物优化）；取消勾选仍保留该记录但不计入目标"
          >
            <input
              aria-label="计入当前目标"
              type="checkbox"
              :checked="selectedTarget"
              :disabled="locked"
              @change="submit({ field: 'target', value: ($event.target as HTMLInputElement).checked })"
            >
            <span>计入当前目标</span>
          </label>
        </div>
      </header>
      <div :id="`${idPrefix}-timeline-body`" v-show="timelineExpanded" class="timeline-record-body">
        <AxisRecordFormSection
          :project="project"
          :selected="selected"
          :diagnosis="diagnosis"
          :time-unit="timeUnit"
          :fps="fps"
          :locked="locked"
          @edit="submit"
          @move-time="ms => emit('move-time', ms)"
        />
      </div>
    </section>

    <!-- 3. 伤害结果（暴击/期望 + 乘区拆解） -->
    <section class="library-section calculator-result" :aria-labelledby="`${idPrefix}-result-title`">
      <header class="result-heading">
        <DisclosureHeading
          title="伤害结果"
          :title-id="`${idPrefix}-result-title`"
          :controls="`${idPrefix}-result-details`"
          :expanded="resultExpanded"
          @toggle="resultExpanded = !resultExpanded"
        />
      </header>
      <div class="damage-totals" :class="{ 'is-updating': busy }">
        <div class="damage-total-cell critical-total" :class="{ 'inspector-damage': critMode === 'critical' }">
          <span class="damage-label-styled" :data-damage-element="damageVisual?.element">暴击伤害</span>
          <output
            :class="diagnosis.criticalDamage != null ? 'damage-number-styled' : undefined"
            v-bind="diagnosis.criticalDamage != null ? damageVisualAttrs(damageVisual) : {}"
            :title="exactCriticalTitle"
          ><strong>{{ formattedCriticalDamage }}</strong></output>
        </div>
        <div class="damage-total-cell expected-total" :class="{ 'inspector-damage': critMode !== 'critical' }">
          <span>期望伤害</span>
          <output class="damage-expected-value" :title="exactExpectedTitle"><strong>{{ formattedExpectedDamage }}</strong></output>
        </div>
      </div>
      <div :id="`${idPrefix}-result-details`" v-show="resultExpanded" class="result-details">
        <div v-if="diagnosis.formulaTree" class="inspector-formula-wrap">
          <FormulaDrilldown :node="diagnosis.formulaTree" v-model:selected-ids="selectedFactorIds" show-header compact />
        </div>
        <div v-else-if="selectedResult?.real" class="axis-kv-grid">
          <div v-if="selectedResult.real.baseDamage != null" class="axis-kv-line">
            <span>技能基数</span>
            <strong>{{ formatNumber(selectedResult.real.baseDamage) }}</strong>
          </div>
          <div v-if="selectedResult.real.baseDamageBonus != null && selectedResult.real.baseDamageBonus !== 0" class="axis-kv-line">
            <span>附加基础</span>
            <strong>{{ formatNumber(selectedResult.real.baseDamageBonus) }}</strong>
          </div>
          <div v-for="(value, key) in selectedResult.real.parts" :key="key" class="axis-kv-line">
            <span>{{ realPartsLabels[key] }}</span>
            <strong>{{ formatNumber(value) }}</strong>
          </div>
        </div>
        <div
          v-if="selectedResult?.value == null && diagnosis.blockingErrors.length"
          class="missing-panel"
          role="region"
          aria-label="计算阻断"
        >
          <span class="axis-block-label missing-title">
            无法计算（{{ diagnosis.blockingErrors.length }}）
          </span>
          <ul class="blocking-error-list">
            <li v-for="message in diagnosis.blockingErrors" :key="message">{{ message }}</li>
          </ul>
        </div>
      </div>
    </section>

    <!-- 4. 角色配置（默认折叠） -->
    <div class="build-section-anchor">
      <CalculatorBuildSection
        v-if="actorCharacter?.build"
        :character="actorCharacter"
        :expanded="buildExpanded"
        :show-candidate-picker="false"
        :candidate-panel="candidatePanel"
        :equipment-panel="equipmentPanel"
        :candidate-build="actorBuild"
        :hit-owner-build="actorBuild"
        :buffs="diagnosis.buffs"
        :builds-by-actor-id="diagnosis.context.buildsByActorId"
        :basis="basis"
        :entries="entries"
        :effective-stats="effectiveStats"
        @toggle-expanded="buildExpanded = !buildExpanded"
        @inspect-artifact="slot => inspectedArtifact = entries.find(entry => entry.slot === slot)?.item"
      />
    </div>

    <!-- 5. 怪物属性（默认折叠，只读展示本击时刻抗性/等级） -->
    <CalculatorEnemySettings
      :enemy="diagnosis.effectiveEnemy"
      :element="diagnosis.hitElement"
      :default-expanded="false"
      disabled
    />

    <ArtifactDetail
      v-if="inspectedArtifact"
      :item="inspectedArtifact"
      readonly
      @close="inspectedArtifact = undefined"
    />
  </div>
</template>

<style scoped>
.timeline-damage-calculator {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 8px;
  min-width: 0;
  font-size: var(--font-timeline-compact);
  container: calculator / inline-size;
}

.timeline-damage-calculator :deep(.library-section) {
  padding: 9px 11px;
  gap: 8px;
  border-radius: var(--control-radius);
  font-size: var(--font-timeline-compact);
}

.timeline-damage-calculator :deep(.disclosure-heading h3) {
  font-size: var(--font-body);
  line-height: 22px;
}

.calculator-basics,
.calculator-basics-body,
.calculator-result,
.result-details,
.timeline-record-section,
.timeline-record-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
  gap: 8px;
}

.result-heading {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 8px;
  justify-content: space-between;
}

.result-heading > :deep(.disclosure-heading):only-child {
  flex: 1;
}

.calculator-selections {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  align-items: stretch;
  gap: 8px;
}

.calculator-selections > * {
  box-sizing: border-box;
  min-height: 0;
}

.selection-tile {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  min-width: 0;
  width: 100%;
}

.damage-slot[data-empty="false"] {
  display: grid;
  grid-template-rows: minmax(0, 1fr);
  align-items: stretch;
  padding: 0;
  border: 0 solid transparent;
  border-radius: var(--control-radius);
  background: transparent;
}

.damage-slot :deep(.choice-card.equipment-slot-card) {
  box-sizing: border-box;
  min-height: 0;
  padding: 8px 10px;
}

.damage-slot :deep(.choice-head) {
  grid-template-columns: 36px minmax(0, 1fr);
  gap: 7px;
}

.damage-slot :deep(.portrait) {
  width: 36px;
  height: 36px;
}

.damage-slot :deep(.title),
.damage-slot :deep(.title strong) {
  font-size: 13px;
  line-height: 1.3;
  -webkit-line-clamp: 1;
  line-clamp: 1;
}

.damage-slot :deep(.official),
.damage-slot :deep(.source),
.damage-slot :deep(.meta-tag),
.damage-slot :deep(.meta-row),
.damage-slot :deep(.note),
.damage-slot :deep(.value),
.damage-slot :deep(.code),
.damage-slot :deep(.scope-tag),
.damage-slot :deep(.origin-tag) {
  font-size: var(--font-timeline-compact);
  line-height: 1.35;
}

.damage-slot :deep(.value) {
  -webkit-line-clamp: 1;
  line-clamp: 1;
}

.calculator-selections :deep(.buff-slot) {
  padding: 8px 10px;
  min-height: 0;
  font-size: var(--font-timeline-compact);
}

.calculator-selections :deep(.buff-slot-head strong) {
  font-size: 13px;
}

.calculator-selections :deep(.buff-count-badge) {
  font-size: var(--font-timeline-compact);
}

.timeline-hit-conditions {
  min-width: 0;
  position: relative;
  z-index: 4;
}

.timeline-hit-conditions :deep(.hit-conditions-card) {
  gap: 6px;
}

.timeline-hit-conditions :deep(label),
.timeline-hit-conditions :deep(.field-label),
.timeline-hit-conditions :deep(.condition-label),
.timeline-hit-conditions :deep(.picker-trigger),
.timeline-hit-conditions :deep(.picker-option),
.timeline-hit-conditions :deep(select),
.timeline-hit-conditions :deep(input),
.timeline-hit-conditions :deep(.choice-group button) {
  font-size: var(--font-timeline-compact);
}

.timeline-hit-conditions :deep(.picker-trigger),
.timeline-hit-conditions :deep(input:not([type="checkbox"]):not([type="radio"])),
.timeline-hit-conditions :deep(select) {
  height: var(--control-height-md);
  min-height: var(--control-height-md);
}

.timeline-hit-conditions :deep(.single-select-picker[open]) {
  z-index: 25;
}

.timeline-hit-conditions :deep(.picker-menu) {
  max-height: 220px;
  z-index: 25;
}

.damage-totals {
  display: grid;
  grid-template-columns: 1fr 1fr;
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface);
  font-variant-numeric: tabular-nums;
  transition: opacity 120ms ease;
}

.damage-totals.is-updating {
  opacity: 0.72;
}

.damage-totals > div {
  display: grid;
  gap: 2px;
  min-width: 0;
  padding-inline: 6px;
  justify-items: start;
}

.damage-totals > div + div {
  padding-left: 14px;
  border-left: 1px solid var(--line);
}

.damage-totals span {
  font-size: var(--font-timeline-compact);
  font-weight: 600;
}

.expected-total span {
  color: var(--muted);
}

.damage-totals output {
  font-size: var(--font-dialog);
  font-weight: 700;
  line-height: 1.15;
  overflow-wrap: anywhere;
}

.expected-total output {
  color: var(--ink);
}

.inspector-formula-wrap {
  min-width: 0;
  max-width: 100%;
}

.inspector-formula-wrap :deep(.formula-cascade) {
  font-size: var(--font-timeline-compact);
  gap: 6px;
}

.inspector-formula-wrap :deep(.cascade-layer:not(.is-root)) {
  padding: 6px 8px;
  gap: 6px;
}

.inspector-formula-wrap :deep(.formula-expr) {
  gap: 4px 6px;
}

.inspector-formula-wrap :deep(.formula-card) {
  padding: 5px 8px;
  gap: 2px;
  border-width: 1.5px;
  font-size: var(--font-timeline-compact);
}

.inspector-formula-wrap :deep(.card-chevron) {
  width: 13px;
  height: 13px;
}

.inspector-formula-wrap :deep(.formula-paren) {
  font-size: 20px;
}

.inspector-formula-wrap :deep(.card-value),
.inspector-formula-wrap :deep(.card-inline-note),
.inspector-formula-wrap :deep(.layer-title),
.inspector-formula-wrap :deep(.layer-eq),
.inspector-formula-wrap :deep(.layer-value),
.inspector-formula-wrap :deep(.layer-inline-note),
.inspector-formula-wrap :deep(.formula-op),
.inspector-formula-wrap :deep(.weight-tag),
.inspector-formula-wrap :deep(.layer-collapse),
.inspector-formula-wrap :deep(.state-pill) {
  font-size: var(--font-timeline-compact);
}

.timeline-record-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.derived-parent-chip {
  display: inline-flex;
  align-items: center;
  min-height: 22px;
  padding: 0 7px;
  border-radius: var(--control-radius);
  background: var(--surface-subtle);
  border: 1px solid var(--line);
  color: var(--muted);
  font-size: var(--font-timeline-compact);
  font-weight: 600;
  max-width: 22ch;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.meta-target-toggle {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--ink);
  font-size: var(--font-timeline-compact);
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}

.build-section-anchor {
  min-width: 0;
}

.build-section-anchor :deep(h3),
.build-section-anchor :deep(h4),
.timeline-damage-calculator :deep(.monster h3) {
  font-size: var(--font-body);
}

.build-section-anchor :deep(dt),
.build-section-anchor :deep(dd),
.build-section-anchor :deep(button),
.build-section-anchor :deep(span),
.build-section-anchor :deep(strong),
.timeline-damage-calculator :deep(.monster label),
.timeline-damage-calculator :deep(.monster span),
.timeline-damage-calculator :deep(.monster input) {
  font-size: var(--font-timeline-compact);
}

.timeline-damage-calculator :deep(.monster input) {
  height: var(--control-height-md);
  min-height: var(--control-height-md);
}

.missing-panel {
  display: grid;
  gap: 6px;
  padding: 8px 10px;
  border-radius: var(--control-radius);
  border: 1px solid var(--element-pyro-primary);
  background: color-mix(in srgb, var(--element-pyro-light) 42%, var(--surface));
  min-width: 0;
}

.missing-title {
  color: var(--element-pyro-deep);
}

.blocking-error-list {
  margin: 0;
  padding-left: 18px;
  display: grid;
  gap: 4px;
  color: var(--element-pyro-deep);
}

@container calculator (max-width: 480px) {
  .calculator-selections {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
