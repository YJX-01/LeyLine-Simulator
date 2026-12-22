<script setup lang="ts">
import { computed, ref, useId } from 'vue';
import { createTimelinePanelReader } from '@leyline/engine';
import type { Build, EvaluationResult, Project } from '@leyline/schema';
import {
  collectActiveBuffSnapshotsAt,
  createOnFieldResolver,
  formatTimelineTime,
  type FocusLayerId,
  type ProjectedBuffBar,
  type TimelineCursorBuffEntry,
  type TimeUnit,
} from '../../../domain/timeline';
import { actorLabel } from '../../../domain/shared/workbench-labels';
import CharacterStatPanel from '../../account/characters/CharacterStatPanel.vue';
import CalculatorChoiceCard from '../../calculator/CalculatorChoiceCard.vue';
import DisclosureHeading from '../../ui/DisclosureHeading.vue';
import GameIcon from '../../ui/GameIcon.vue';
import StatusBadge from '../../ui/StatusBadge.vue';

const props = withDefaults(defineProps<{
  project: Project;
  result?: EvaluationResult;
  cursorMs: number;
  actorId?: string;
  onFieldActorId?: string;
  focusLayer?: FocusLayerId;
  focusGlobalBuffs?: boolean;
  customDurations?: Readonly<Record<string, number>>;
  timeUnit?: TimeUnit;
  fps?: number;
}>(), {
  focusLayer: 'action',
  focusGlobalBuffs: false,
  timeUnit: 's',
  fps: 60,
});

const emit = defineEmits<{
  'select-buff': [bar: ProjectedBuffBar];
}>();

const idPrefix = useId();
const permanentExpanded = ref(false);

const mode = computed<'buffs' | 'panel'>(() => (props.focusLayer === 'buffs' ? 'buffs' : 'panel'));

const hasActors = computed(() => props.project.candidate.actors.length > 0);

const activeActor = computed(() =>
  props.project.candidate.actors.find(actor => actor.id === props.actorId)
  ?? props.project.candidate.actors[0],
);

const activeActorName = computed(() =>
  activeActor.value ? actorLabel(props.project, activeActor.value.id) : '',
);

const onFieldResolver = computed(() => createOnFieldResolver(props.project));

const resolvedOnFieldActorId = computed(() =>
  props.onFieldActorId ?? onFieldResolver.value.resolveAt(props.cursorMs).actorId,
);

const isActorOnField = computed(() =>
  Boolean(activeActor.value && resolvedOnFieldActorId.value === activeActor.value.id),
);

const buildsByActorId = computed(() => {
  const map = new Map<string, Build>();
  for (const actor of props.project.candidate.actors) {
    if (actor.build) map.set(actor.id, actor.build);
  }
  return map;
});

const panelReader = computed(() => createTimelinePanelReader(props.project));

const livePanel = computed(() => {
  if (mode.value !== 'panel' || !activeActor.value?.build) return undefined;
  return panelReader.value.readAt(activeActor.value.id, props.cursorMs);
});

const buffSnapshot = computed(() => {
  if (mode.value !== 'buffs') return { timed: [], permanent: [], totalCount: 0 };
  return collectActiveBuffSnapshotsAt(props.project, props.result, props.cursorMs, {
    actorId: activeActor.value?.id,
    onFieldActorId: resolvedOnFieldActorId.value,
    focusGlobalBuffs: props.focusGlobalBuffs,
    customDurations: props.customDurations,
  });
});

function formatRemaining(ms: number | undefined): string {
  if (ms === undefined) return '常驻';
  return `剩余 ${formatTimelineTime(ms, props.timeUnit, props.fps)}`;
}

function buffMetaTag(entry: TimelineCursorBuffEntry): string | undefined {
  const parts: string[] = [];
  if (entry.bar.meta.stacks !== undefined) parts.push(`${entry.bar.meta.stacks}层`);
  if (entry.bar.scope !== 'owner') parts.push(`→ ${entry.inspection.recipientSummary}`);
  return parts.length ? parts.join(' ') : undefined;
}
</script>

<template>
  <div v-if="mode === 'buffs'" class="cursor-buffs-view" data-testid="cursor-buffs-view">
    <p v-if="!hasActors" class="cursor-empty">载入队伍后即可查看当前时刻增益</p>
    <template v-else>
      <div v-if="buffSnapshot.timed.length" class="cursor-buff-list" role="list" aria-label="当前生效定时增益">
        <button
          v-for="entry in buffSnapshot.timed"
          :key="entry.bar.id"
          type="button"
          class="buff-card-shell chosen"
          :class="{ 'is-secondary': !entry.affectsSelectedActor }"
          role="listitem"
          @click="emit('select-buff', entry.bar)"
        >
          <CalculatorChoiceCard
            :name="entry.inspection.card.name"
            :alias="entry.inspection.card.alias"
            :code="entry.inspection.card.code"
            :origin-tag="entry.inspection.card.originTag"
            :origin-tone="entry.inspection.card.originTone"
            :portrait-tone="entry.inspection.card.originTone"
            :source="entry.inspection.sourceLabel"
            :scope-tag="entry.inspection.card.scopeTag"
            :scope-tone="entry.inspection.card.scopeTone"
            :meta-tag="buffMetaTag(entry)"
            :note="entry.inspection.card.note"
            :note-tone="entry.inspection.card.valueTone"
            :value="entry.inspection.card.valueText"
            :value-tone="entry.inspection.card.valueTone"
          >
            <template #icon>
              <GameIcon
                :kind="entry.inspection.card.icon.kind"
                :id="entry.inspection.card.icon.id"
                :monochrome="entry.inspection.card.icon.kind === 'constellations' || entry.inspection.card.icon.kind === 'buffs'"
                :size="entry.inspection.card.icon.kind === 'elements' ? 22 : 32"
              >
                <template #fallback><GameIcon kind="stats" id="elementalMastery" :size="24" /></template>
              </GameIcon>
            </template>
            <template #trailing>
              <span class="buff-remaining">{{ formatRemaining(entry.remainingMs) }}</span>
            </template>
          </CalculatorChoiceCard>
        </button>
      </div>
      <p v-else class="cursor-empty">当前时刻暂无生效的定时增益</p>

      <section
        v-if="buffSnapshot.permanent.length"
        class="cursor-permanent-section"
        :aria-labelledby="`${idPrefix}-perm-title`"
      >
        <DisclosureHeading
          :title="`常驻增益（${buffSnapshot.permanent.length}）`"
          :title-id="`${idPrefix}-perm-title`"
          :controls="`${idPrefix}-perm-body`"
          :expanded="permanentExpanded"
          @toggle="permanentExpanded = !permanentExpanded"
        />
        <div
          v-show="permanentExpanded"
          :id="`${idPrefix}-perm-body`"
          class="cursor-buff-list"
          role="list"
          aria-label="常驻增益"
        >
          <button
            v-for="entry in buffSnapshot.permanent"
            :key="entry.bar.id"
            type="button"
            class="buff-card-shell chosen"
            :class="{ 'is-secondary': !entry.affectsSelectedActor }"
            role="listitem"
            @click="emit('select-buff', entry.bar)"
          >
            <CalculatorChoiceCard
              :name="entry.inspection.card.name"
              :alias="entry.inspection.card.alias"
              :code="entry.inspection.card.code"
              :origin-tag="entry.inspection.card.originTag"
              :origin-tone="entry.inspection.card.originTone"
              :portrait-tone="entry.inspection.card.originTone"
              :source="entry.inspection.sourceLabel"
              :scope-tag="entry.inspection.card.scopeTag"
              :scope-tone="entry.inspection.card.scopeTone"
              :meta-tag="buffMetaTag(entry)"
              :note="entry.inspection.card.note"
              :note-tone="entry.inspection.card.valueTone"
              :value="entry.inspection.card.valueText"
              :value-tone="entry.inspection.card.valueTone"
            >
              <template #icon>
                <GameIcon
                  :kind="entry.inspection.card.icon.kind"
                  :id="entry.inspection.card.icon.id"
                  :monochrome="entry.inspection.card.icon.kind === 'constellations' || entry.inspection.card.icon.kind === 'buffs'"
                  :size="entry.inspection.card.icon.kind === 'elements' ? 22 : 32"
                >
                  <template #fallback><GameIcon kind="stats" id="elementalMastery" :size="24" /></template>
                </GameIcon>
              </template>
              <template #trailing>
                <span class="buff-remaining is-permanent">常驻</span>
              </template>
            </CalculatorChoiceCard>
          </button>
        </div>
      </section>
    </template>
  </div>

  <div v-else class="cursor-panel-view" data-testid="cursor-panel-view">
    <p v-if="!hasActors" class="cursor-empty">载入队伍后即可查看角色面板</p>
    <template v-else-if="activeActor">
      <div class="cursor-actor-bar">
        <span class="actor-identity">
          <GameIcon
            kind="characters"
            :id="activeActor.build?.character.derivedFrom?.id ?? activeActor.build?.character.id"
            :name="activeActorName"
            :size="24"
          />
          <strong class="actor-name">{{ activeActorName }}</strong>
        </span>
        <StatusBadge
          class="field-badge"
          :label="isActorOnField ? '站场' : '后台'"
          :state="isActorOnField ? 'complete' : 'missing'"
          :description="isActorOnField ? '该角色当前时刻位于前台' : '该角色当前时刻位于后台'"
          :accessible-name="`${activeActorName}${isActorOnField ? '站场' : '后台'}`"
        />
      </div>

      <div v-if="activeActor.build && livePanel" class="cursor-panel-body">
        <CharacterStatPanel
          compact
          :element="activeActor.build.character.identity.element ?? 'physical'"
          :stats="livePanel.stats"
          :panel="livePanel"
          :build="activeActor.build"
          :builds-by-actor-id="buildsByActorId"
        />
      </div>
      <p v-else class="cursor-empty">当前角色尚未配置装备与属性</p>
    </template>
  </div>
</template>

<style scoped>
.cursor-buffs-view,
.cursor-panel-view {
  display: grid;
  gap: 8px;
  min-width: 0;
  font-size: var(--font-timeline-compact);
}

.cursor-empty {
  margin: 0;
  padding: 10px 8px;
  text-align: center;
  color: var(--muted);
  font-size: var(--font-timeline-compact);
}

.cursor-buff-list {
  display: grid;
  gap: 6px;
  min-width: 0;
}

.buff-card-shell {
  width: 100%;
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-top: 2px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface);
  color: var(--ink);
  text-align: left;
  cursor: pointer;
  min-width: 0;
}

.buff-card-shell.chosen {
  border-top-color: var(--element-hydro-primary);
}

.buff-card-shell:hover,
.buff-card-shell:active,
.buff-card-shell:focus-visible {
  border-top-color: var(--element-anemo-primary);
}

.buff-card-shell:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 2px;
}

.buff-card-shell.is-secondary {
  opacity: 0.78;
}

.buff-card-shell :deep(.choice-card) {
  min-height: 0;
}

.buff-card-shell :deep(.details) {
  gap: 4px;
}

.buff-card-shell :deep(.choice-head) {
  grid-template-columns: 34px minmax(0, 1fr);
  gap: 8px;
}

.buff-card-shell :deep(.portrait) {
  width: 34px;
  height: 34px;
}

.buff-card-shell :deep(.title),
.buff-card-shell :deep(.title strong) {
  font-size: 13px;
  line-height: 1.3;
}

.buff-card-shell :deep(.official),
.buff-card-shell :deep(.source),
.buff-card-shell :deep(.meta-row),
.buff-card-shell :deep(.meta-tag),
.buff-card-shell :deep(.note),
.buff-card-shell :deep(.value),
.buff-card-shell :deep(.code),
.buff-card-shell :deep(.scope-tag),
.buff-card-shell :deep(.origin-tag) {
  font-size: var(--font-timeline-compact);
  line-height: 1.35;
}

.buff-card-shell :deep(.note) {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  overflow: hidden;
}

.buff-remaining {
  font-size: var(--font-timeline-compact);
  font-weight: 700;
  color: var(--element-hydro-deep);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.buff-remaining.is-permanent {
  color: var(--muted);
}

.cursor-permanent-section {
  display: grid;
  gap: 6px;
  padding-top: 6px;
  border-top: 1px solid var(--line);
  min-width: 0;
}

.cursor-permanent-section :deep(.disclosure-heading h3) {
  font-size: var(--font-timeline-compact);
  line-height: 20px;
}

.cursor-actor-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 8px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface-subtle);
  min-width: 0;
}

.actor-identity {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.actor-name {
  font-size: 13px;
  font-weight: 700;
  color: var(--ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.field-badge {
  padding-inline: 6px;
  font-size: var(--font-timeline-compact);
  flex-shrink: 0;
}

.cursor-panel-body {
  min-width: 0;
}

.cursor-panel-body :deep(.character-stats) {
  margin-block: 0;
}

.cursor-panel-body :deep(.stats-columns) {
  gap: 12px;
}

.cursor-panel-body :deep(.stat-row) {
  padding: 5px 4px;
  font-size: var(--font-timeline-compact);
}

.cursor-panel-body :deep(.stat-name),
.cursor-panel-body :deep(.stat-value),
.cursor-panel-body :deep(button),
.cursor-panel-body :deep(span),
.cursor-panel-body :deep(strong) {
  font-size: var(--font-timeline-compact);
}

.cursor-panel-body :deep(.stat-chevron) {
  width: 14px;
  height: 14px;
}

.cursor-panel-body :deep(.stat-breakdown) {
  padding: 6px 2px 8px;
}

.cursor-panel-body :deep(.formula-cascade) {
  font-size: var(--font-timeline-compact);
  gap: 6px;
}

.cursor-panel-body :deep(.cascade-layer:not(.is-root)) {
  padding: 6px 8px;
  gap: 6px;
}

.cursor-panel-body :deep(.formula-expr) {
  gap: 4px 6px;
}

.cursor-panel-body :deep(.formula-card) {
  padding: 5px 8px;
  gap: 2px;
  border-width: 1.5px;
  font-size: var(--font-timeline-compact);
}

.cursor-panel-body :deep(.card-chevron) {
  width: 13px;
  height: 13px;
}

.cursor-panel-body :deep(.formula-paren) {
  font-size: 20px;
}

.cursor-panel-body :deep(.card-value),
.cursor-panel-body :deep(.card-inline-note),
.cursor-panel-body :deep(.layer-title),
.cursor-panel-body :deep(.layer-eq),
.cursor-panel-body :deep(.layer-value),
.cursor-panel-body :deep(.layer-inline-note),
.cursor-panel-body :deep(.formula-op),
.cursor-panel-body :deep(.weight-tag),
.cursor-panel-body :deep(.layer-collapse),
.cursor-panel-body :deep(.state-pill) {
  font-size: var(--font-timeline-compact);
}
</style>
