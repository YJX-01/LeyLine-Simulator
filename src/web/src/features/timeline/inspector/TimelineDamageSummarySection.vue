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
import type { AccountArtifact, AccountCharacter } from '../../../entities/account/model/account';
import { defaultEffectiveStats } from '../../../entities/account/model/loadouts';
import { buildRollBasis } from '../../../entities/account/model/artifacts';
import { teamArtifactEntries } from '../../../entities/account/model/team-members';
import { damageNumber } from '../../../shared/lib/formula-tree';
import {
  damageVisualAttrs,
  formatCritical,
  formatExpected,
  resolveDamagePresentation,
  stellarStages,
} from '../../../entities/combat';
import { realPartsLabels } from '../../../shared/lib/workbench-labels';
import { buildTimelineDamageChoices, type TimelineRecordEdit } from '../domain';
import type { TimelineDamageDiagnosis, TimeUnit } from '../../../entities/project/timeline';
import { useAccountStore } from '../../../entities/account/stores/account';
import { useCharacterLoadoutsStore } from '../../../entities/account/stores/character-loadouts';
import CalculatorBuffSummaryCard from '../../../entities/combat/ui/CalculatorBuffSummaryCard.vue';
import CalculatorBuildSection from '../../../entities/project/ui/CalculatorBuildSection.vue';
import CalculatorDamageCard from '../../../entities/combat/ui/CalculatorDamageCard.vue';
import CalculatorEnemySettings from '../../../entities/combat/ui/CalculatorEnemySettings.vue';
import CalculatorHitConditions from '../../../entities/combat/ui/CalculatorHitConditions.vue';
import FormulaDrilldown from '../../../shared/game/FormulaDrilldown.vue';
import UiDisclosureHeading from '../../../shared/ui/UiDisclosureHeading.vue';
import UiBadge from '../../../shared/ui/UiBadge.vue';
import UiBanner from '../../../shared/ui/UiBanner.vue';
import UiButton from '../../../shared/ui/UiButton.vue';
import UiPanel from '../../../shared/ui/UiPanel.vue';
import TimelineRecordFormSection from './TimelineRecordFormSection.vue';

const ArtifactDetail = defineAsyncComponent(() => import('../../../entities/account/artifacts/ArtifactDetailDialog.vue'));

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

const formatHeadline = (val: number | null | undefined, fmt: (n: number) => string) =>
  val === null || val === undefined || !Number.isFinite(val) ? '—' : fmt(val);

const headlineTitle = (val: number | null | undefined) =>
  val != null && Number.isFinite(val) ? `精确值：${damageNumber(val)}` : undefined;

const formatNumber = (value: number | null | undefined) =>
  formatHeadline(value, v => v.toLocaleString('zh-CN', { useGrouping: false, maximumFractionDigits: 4 }));
</script>

<template>
  <div class="timeline-damage-calculator">
    <!-- 1. 基础信息（伤害卡 + 生效增益卡 + 本击设定） -->
    <UiPanel surface="raised" class="calculator-basics" :aria-labelledby="`${idPrefix}-basics-title`">
      <template #header>
        <UiDisclosureHeading
          title="基础信息"
          :title-id="`${idPrefix}-basics-title`"
          :controls="`${idPrefix}-basics-body`"
          :expanded="basicsExpanded"
          @toggle="basicsExpanded = !basicsExpanded"
        />
      </template>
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
    </UiPanel>

    <!-- 2. 时间轴记录（排第二块，与动作/增益浮窗统一） -->
    <UiPanel surface="raised" class="timeline-record-section" :aria-labelledby="`${idPrefix}-timeline-title`">
      <template #header>
        <UiDisclosureHeading
          title="时间轴记录"
          :title-id="`${idPrefix}-timeline-title`"
          :controls="`${idPrefix}-timeline-body`"
          :expanded="timelineExpanded"
          @toggle="timelineExpanded = !timelineExpanded"
        />
        <div class="ui-cluster" data-gap="sm">
          <UiBadge
            v-if="selectedDerivedParentLabel"
            tone="neutral"
            variant="outline"
            size="sm"
            class="ui-truncate derived-parent-chip"
            :title="`所属组合：${selectedDerivedParentLabel}`"
          >
            {{ selectedDerivedParentLabel }}
          </UiBadge>
          <UiButton
            v-if="selected.provenance === 'derived' && selected.timeOverrideMs !== undefined"
            variant="soft"
            tone="info"
            size="sm"
            :disabled="locked"
            @click="submit({ field: 'resetTimeOverride' })"
          >
            恢复自动时刻
          </UiButton>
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
      </template>
      <div :id="`${idPrefix}-timeline-body`" v-show="timelineExpanded" class="timeline-record-body">
        <TimelineRecordFormSection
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
    </UiPanel>

    <!-- 3. 伤害结果（暴击/期望 + 乘区拆解） -->
    <UiPanel surface="raised" class="calculator-result" :aria-labelledby="`${idPrefix}-result-title`">
      <template #header>
        <UiDisclosureHeading
          title="伤害结果"
          :title-id="`${idPrefix}-result-title`"
          :controls="`${idPrefix}-result-details`"
          :expanded="resultExpanded"
          @toggle="resultExpanded = !resultExpanded"
        />
      </template>
      <div class="damage-totals ui-tabular" :class="{ 'is-updating': busy }">
        <div class="damage-total-cell critical-total" :class="{ 'inspector-damage': critMode === 'critical' }">
          <span class="damage-label-styled" :data-damage-element="damageVisual?.element">暴击伤害</span>
          <output
            :class="diagnosis.criticalDamage != null ? 'damage-number-styled' : undefined"
            v-bind="diagnosis.criticalDamage != null ? damageVisualAttrs(damageVisual) : {}"
            :title="headlineTitle(diagnosis.criticalDamage)"
          ><strong>{{ formatHeadline(diagnosis.criticalDamage, formatCritical) }}</strong></output>
        </div>
        <div class="damage-total-cell expected-total" :class="{ 'inspector-damage': critMode !== 'critical' }">
          <span>期望伤害</span>
          <output
            data-testid="timeline-expected-damage"
            class="damage-expected-value"
            :title="headlineTitle(diagnosis.expectedDamage)"
          ><strong>{{ formatHeadline(diagnosis.expectedDamage, formatExpected) }}</strong></output>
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
        <UiBanner
          v-if="selectedResult?.value == null && diagnosis.blockingErrors.length"
          tone="danger"
          variant="preview"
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
        </UiBanner>
      </div>
    </UiPanel>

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
