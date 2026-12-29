<script setup lang="ts">
import { computed, ref, useId } from 'vue';
import { createOnFieldResolver, createTimelinePanelReader } from '@leyline/engine';
import type { Build, EvaluationResult, Project } from '@leyline/schema';
import { collectActiveBuffSnapshotsAt, type ProjectedBuffBar, type TimelineCursorBuffEntry } from '../domain';
import { formatTimelineTime, type FocusLayerId, type TimeUnit } from '../../../entities/project/timeline';
import { actorLabel } from '../../../shared/lib/workbench-labels';
import CharacterStatPanel from '../../../entities/account/characters/CharacterStatPanel.vue';
import CalculatorChoiceCard from '../../../entities/combat/ui/CalculatorChoiceCard.vue';
import UiDisclosureHeading from '../../../shared/ui/UiDisclosureHeading.vue';
import GameIcon from '../../../shared/game/GameIcon.vue';
import UiStatusBadge from '../../../shared/ui/UiStatusBadge.vue';
import UiBanner from '../../../shared/ui/UiBanner.vue';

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
  if (entry.inspection.activeTierLabel) parts.push(entry.inspection.activeTierLabel);
  if (entry.bar.meta.stacks !== undefined) {
    const stackLabel = `${entry.bar.meta.stacks}层`;
    if (!parts.includes(stackLabel)) parts.push(stackLabel);
  }
  if (entry.bar.scope !== 'owner') parts.push(`→ ${entry.inspection.recipientSummary}`);
  return parts.length ? parts.join(' ') : undefined;
}
</script>

<template>
  <div v-if="mode === 'buffs'" class="ui-stack cursor-buffs-view" data-gap="md" data-testid="cursor-buffs-view">
    <UiBanner v-if="!hasActors" variant="empty" as="p" class="cursor-empty">载入队伍后即可查看当前时刻增益</UiBanner>
    <template v-else>
      <div v-if="buffSnapshot.timed.length" class="ui-stack" data-gap="sm" role="list" aria-label="当前生效定时增益">
        <button
          v-for="entry in buffSnapshot.timed"
          :key="entry.bar.id"
          type="button"
          class="buff-card-shell chosen"
          :class="{ 'is-secondary': !entry.affectsSelectedActor }"
          data-card-action="select"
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
            :source="entry.inspection.card.source"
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
              <span class="buff-remaining ui-tabular">{{ formatRemaining(entry.remainingMs) }}</span>
            </template>
          </CalculatorChoiceCard>
        </button>
      </div>
      <UiBanner v-else variant="empty" as="p" class="cursor-empty">当前时刻暂无生效的定时增益</UiBanner>

      <section
        v-if="buffSnapshot.permanent.length"
        class="ui-stack cursor-permanent-section"
        data-gap="sm"
        :aria-labelledby="`${idPrefix}-perm-title`"
      >
        <UiDisclosureHeading
          :title="`常驻增益（${buffSnapshot.permanent.length}）`"
          :title-id="`${idPrefix}-perm-title`"
          :controls="`${idPrefix}-perm-body`"
          :expanded="permanentExpanded"
          @toggle="permanentExpanded = !permanentExpanded"
        />
        <div
          v-show="permanentExpanded"
          :id="`${idPrefix}-perm-body`"
          class="ui-stack"
          data-gap="sm"
          role="list"
          aria-label="常驻增益"
        >
          <button
            v-for="entry in buffSnapshot.permanent"
            :key="entry.bar.id"
            type="button"
            class="buff-card-shell chosen"
            :class="{ 'is-secondary': !entry.affectsSelectedActor }"
            data-card-action="select"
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
              :source="entry.inspection.card.source"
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
                <span class="buff-remaining is-permanent ui-tabular">常驻</span>
              </template>
            </CalculatorChoiceCard>
          </button>
        </div>
      </section>
    </template>
  </div>

  <div v-else class="ui-stack" data-gap="md" data-testid="cursor-panel-view">
    <UiBanner v-if="!hasActors" variant="empty" as="p" class="cursor-empty">载入队伍后即可查看角色面板</UiBanner>
    <template v-else-if="activeActor">
      <div class="ui-split cursor-actor-bar" data-gap="sm">
        <span class="actor-identity">
          <GameIcon
            kind="characters"
            :id="activeActor.build?.character.derivedFrom?.id ?? activeActor.build?.character.id"
            :name="activeActorName"
            :size="24"
          />
          <strong class="ui-truncate actor-name">{{ activeActorName }}</strong>
        </span>
        <UiStatusBadge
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
      <UiBanner v-else variant="empty" as="p" class="cursor-empty">当前角色尚未配置装备与属性</UiBanner>
    </template>
  </div>
</template>
