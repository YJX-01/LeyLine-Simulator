<script setup lang="ts">
import { ref, useId, watch } from 'vue';
import {
  formatSignedTimelineDelta,
  formatTimelineRange,
  type ActionGroupInspection,
  type TimeUnit,
} from '../../../domain/timeline';
import DisclosureHeading from '../../ui/DisclosureHeading.vue';
import StatusBadge from '../../ui/StatusBadge.vue';

const props = withDefaults(defineProps<{
  actionGroup: ActionGroupInspection;
  timeUnit?: TimeUnit;
  fps?: number;
  locked?: boolean;
}>(), {
  timeUnit: 's',
  fps: 60,
});

const emit = defineEmits<{
  'replace-derived-hit': [hitRecordId: string, hitId: string];
  'append-derived-hit': [hitId: string];
  'jump-record': [id: string];
  ungroup: [id: string];
  remove: [id: string];
}>();

const idPrefix = useId();
const groupExpanded = ref(true);
const appendOpen = ref(false);
const appendHitId = ref('');

watch(
  () => props.actionGroup.actionId,
  () => { appendOpen.value = false; },
);

watch(
  () => props.actionGroup,
  group => {
    if (!group.candidateHits.length) {
      appendHitId.value = '';
      appendOpen.value = false;
      return;
    }
    if (group.candidateHits.some(cand => cand.hitId === appendHitId.value)) return;
    const primary = group.candidateHits.find(cand => cand.isDefaultPrimary) ?? group.candidateHits[0];
    appendHitId.value = primary?.hitId ?? '';
  },
  { immediate: true },
);

const formatCompactDamage = (value: number | null | undefined) =>
  value === null || value === undefined || !Number.isFinite(value)
    ? '—'
    : value.toLocaleString('zh-CN', { useGrouping: false, maximumFractionDigits: 1 });

const formatExactDamage = (value: number | null | undefined) =>
  value === null || value === undefined || !Number.isFinite(value)
    ? undefined
    : `精确值：${value.toLocaleString('zh-CN', { useGrouping: false, maximumFractionDigits: 4 })}`;

function hasCandidateHit(hitId: string): boolean {
  return props.actionGroup.candidateHits.some(cand => cand.hitId === hitId);
}

function formatOffset(offsetMs: number): string {
  return formatSignedTimelineDelta(offsetMs, props.timeUnit, props.fps);
}

function formatBuffSpan(startMs: number, endMs: number): string {
  return formatTimelineRange(startMs, endMs, props.timeUnit, props.fps);
}

function handleReplaceDerivedHit(hitRecordId: string, event: Event) {
  const hitId = (event.target as HTMLSelectElement).value;
  if (props.locked || !hitId) return;
  emit('replace-derived-hit', hitRecordId, hitId);
}

function handleAppendDerivedHit() {
  if (props.locked || !appendHitId.value) return;
  emit('append-derived-hit', appendHitId.value);
  appendOpen.value = false;
}
</script>

<template>
  <section class="library-section action-group-panel" :aria-labelledby="`${idPrefix}-group-title`">
    <header class="group-panel-head">
      <DisclosureHeading
        title="组合子项"
        :title-id="`${idPrefix}-group-title`"
        :controls="`${idPrefix}-group-body`"
        :expanded="groupExpanded"
        @toggle="groupExpanded = !groupExpanded"
      />
      <span class="group-count-badge">
        {{ actionGroup.derivedHits.length + actionGroup.derivedParticles.length + actionGroup.childBuffs.length }} 项
      </span>
    </header>

    <div :id="`${idPrefix}-group-body`" v-show="groupExpanded" class="group-panel-body">

    <div v-if="actionGroup.derivedHits.length || actionGroup.candidateHits.length" class="group-subblock">
      <div class="group-subtitle-row">
        <span class="group-subtitle">子命中</span>
        <span class="group-subcount">{{ actionGroup.derivedHits.length }}</span>
        <button
          v-if="actionGroup.candidateHits.length && !locked"
          type="button"
          class="ui-action soft row-act-btn append-toggle-btn"
          data-size="sm"
          data-accent="anemo"
          :aria-expanded="appendOpen"
          aria-label="追加子命中"
          @click="appendOpen = !appendOpen"
        >
          {{ appendOpen ? '收起' : '+ 追加' }}
        </button>
      </div>
      <div v-if="appendOpen && actionGroup.candidateHits.length" class="group-append-row">
        <select
          v-model="appendHitId"
          class="axis-compact-select group-append-select"
          aria-label="选择要追加的子命中"
          :disabled="locked"
        >
          <option v-for="cand in actionGroup.candidateHits" :key="cand.hitId" :value="cand.hitId">
            {{ cand.name }}（{{ formatOffset(cand.defaultOffsetMs) }}）
          </option>
        </select>
        <button
          type="button"
          class="ui-action soft row-act-btn"
          data-size="sm"
          data-accent="anemo"
          :disabled="locked || !appendHitId"
          @click="handleAppendDerivedHit"
        >
          确认追加
        </button>
      </div>
      <div v-if="actionGroup.derivedHits.length" class="group-sublist">
        <div v-for="child in actionGroup.derivedHits" :key="child.id" class="group-child-row hit-row">
          <span class="group-time">{{ formatOffset(child.offsetMs) }}</span>
          <select
            class="axis-compact-select group-hit-select"
            :aria-label="`替换子命中 ${child.hitName}`"
            :disabled="locked || !actionGroup.candidateHits.length"
            :value="child.hitId"
            @change="handleReplaceDerivedHit(child.id, $event)"
          >
            <option v-if="child.hitId && !hasCandidateHit(child.hitId)" :value="child.hitId">
              {{ child.hitName }}
            </option>
            <option v-for="cand in actionGroup.candidateHits" :key="cand.hitId" :value="cand.hitId">
              {{ cand.name }}
            </option>
          </select>
          <span
            v-if="child.damageValue != null"
            class="group-dmg"
            :title="formatExactDamage(child.damageValue)"
          >
            {{ formatCompactDamage(child.damageValue) }}
          </span>
          <div class="group-row-actions">
            <button
              type="button"
              class="ui-action soft row-act-btn"
              data-size="sm"
              data-accent="anemo"
              :aria-label="`定位子命中 ${child.hitName}`"
              @click="emit('jump-record', child.id)"
            >
              定位
            </button>
            <button
              type="button"
              class="ui-action soft row-act-btn"
              data-size="sm"
              data-accent="hydro"
              :disabled="locked"
              :aria-label="`解除子命中 ${child.hitName} 组合`"
              @click="emit('ungroup', child.id)"
            >
              移出组
            </button>
            <button
              type="button"
              class="ui-action soft row-act-btn"
              data-size="sm"
              data-accent="pyro"
              :disabled="locked"
              :aria-label="`删除子命中 ${child.hitName}`"
              @click="emit('remove', child.id)"
            >
              删除
            </button>
          </div>
        </div>
      </div>
    </div>

    <div v-if="actionGroup.derivedParticles.length" class="group-subblock">
      <div class="group-subtitle-row">
        <span class="group-subtitle">子产球</span>
        <span class="group-subcount">{{ actionGroup.derivedParticles.length }}</span>
      </div>
      <div class="group-sublist">
        <div v-for="particle in actionGroup.derivedParticles" :key="particle.id" class="group-child-row">
          <div class="group-child-info">
            <span class="group-time">{{ formatOffset(particle.offsetMs) }}</span>
            <strong>{{ particle.label }}</strong>
          </div>
          <div class="group-row-actions">
            <button
              type="button"
              class="ui-action soft row-act-btn"
              data-size="sm"
              data-accent="anemo"
              :aria-label="`定位子产球 ${particle.label}`"
              @click="emit('jump-record', particle.id)"
            >
              定位
            </button>
            <button
              type="button"
              class="ui-action soft row-act-btn"
              data-size="sm"
              data-accent="hydro"
              :disabled="locked"
              :aria-label="`解除子产球 ${particle.label} 组合`"
              @click="emit('ungroup', particle.id)"
            >
              移出组
            </button>
            <button
              type="button"
              class="ui-action soft row-act-btn"
              data-size="sm"
              data-accent="pyro"
              :disabled="locked"
              :aria-label="`删除子产球 ${particle.label}`"
              @click="emit('remove', particle.id)"
            >
              删除
            </button>
          </div>
        </div>
      </div>
    </div>

    <div v-if="actionGroup.childBuffs.length" class="group-subblock">
      <div class="group-subtitle-row">
        <span class="group-subtitle">子增益</span>
        <span class="group-subcount">{{ actionGroup.childBuffs.length }}</span>
      </div>
      <div class="group-sublist">
        <div v-for="buff in actionGroup.childBuffs" :key="buff.id" class="group-child-row">
          <div class="group-child-info">
            <span class="group-time">{{ formatBuffSpan(buff.startMs, buff.endMs) }}</span>
            <strong>{{ buff.label }}</strong>
            <StatusBadge v-if="buff.disabled" class="compact-badge" label="已禁用" state="missing" description="该增益已禁用" accessible-name="已禁用" />
          </div>
          <div class="group-row-actions">
            <button
              type="button"
              class="ui-action soft row-act-btn"
              data-size="sm"
              data-accent="anemo"
              :aria-label="`定位子增益 ${buff.label}`"
              @click="emit('jump-record', buff.id)"
            >
              定位
            </button>
            <button
              type="button"
              class="ui-action soft row-act-btn"
              data-size="sm"
              data-accent="hydro"
              :disabled="locked"
              :aria-label="`解除子增益 ${buff.label} 组合`"
              @click="emit('ungroup', buff.id)"
            >
              移出组
            </button>
            <button
              type="button"
              class="ui-action soft row-act-btn"
              data-size="sm"
              data-accent="pyro"
              :disabled="locked"
              :aria-label="`删除子增益 ${buff.label}`"
              @click="emit('remove', buff.id)"
            >
              删除
            </button>
          </div>
        </div>
      </div>
    </div>

    <span
      v-if="!actionGroup.derivedHits.length && !actionGroup.derivedParticles.length && !actionGroup.childBuffs.length && !actionGroup.candidateHits.length"
      class="axis-muted group-empty"
    >
      当前无组合子项
    </span>
    </div>
  </section>
</template>

<style scoped>
.action-group-panel.library-section {
  display: grid;
  gap: 8px;
  padding: 9px 11px;
  border-radius: var(--control-radius);
  font-size: var(--font-timeline-compact);
  min-width: 0;
}

.action-group-panel :deep(.disclosure-heading h3) {
  font-size: var(--font-body);
  line-height: 22px;
}

.group-panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.group-panel-body {
  display: grid;
  gap: 8px;
  min-width: 0;
}

.group-count-badge {
  display: inline-flex;
  align-items: center;
  min-height: 20px;
  padding: 0 7px;
  border-radius: 5px;
  background: var(--element-anemo-light);
  color: var(--element-anemo-deep);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--element-anemo-primary) 32%, transparent);
  font-size: var(--font-timeline-compact);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.group-subblock {
  display: grid;
  gap: 4px;
  min-width: 0;
}

.group-subtitle-row {
  display: flex;
  align-items: center;
  gap: 5px;
}

.append-toggle-btn {
  margin-inline-start: auto;
}

.group-subtitle {
  color: var(--muted);
  font-weight: 700;
}

.group-subcount {
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}

.group-sublist {
  display: grid;
  gap: 5px;
  min-width: 0;
}

.group-child-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 8px;
  padding: 5px 8px;
  border-radius: 5px;
  border: 1px solid var(--line);
  background: var(--surface-raised);
  min-width: 0;
}

.group-child-row.hit-row {
  justify-content: flex-start;
}

.group-child-info {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px 8px;
  flex: 1 1 180px;
  min-width: 0;
}

.group-child-info strong {
  color: var(--ink);
  font-weight: 700;
  overflow-wrap: anywhere;
}

.group-time {
  color: var(--muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  flex-shrink: 0;
}

.group-dmg {
  color: var(--element-anemo-deep);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  flex-shrink: 0;
}

select.axis-compact-select.group-hit-select {
  height: var(--control-height-sm);
  min-height: var(--control-height-sm);
  padding: 0 7px;
  border-radius: 5px;
  width: auto;
  min-width: 108px;
  flex: 1 1 130px;
}

.group-row-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
  margin-inline-start: auto;
}

.row-act-btn {
  padding-inline: 7px;
}

.group-empty {
  padding: 2px 0;
}

.group-append-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 8px;
  border-radius: 5px;
  border: 1px dashed color-mix(in srgb, var(--element-anemo-primary) 55%, var(--line));
  background: color-mix(in srgb, var(--element-anemo-light) 26%, var(--surface-raised));
  min-width: 0;
}

select.axis-compact-select.group-append-select {
  height: var(--control-height-sm);
  min-height: var(--control-height-sm);
  padding: 0 7px;
  border-radius: 5px;
  width: auto;
  min-width: 0;
  flex: 1 1 auto;
}

.compact-badge {
  padding-inline: 6px;
  font-size: var(--font-timeline-compact);
}

@media (max-width: 480px) {
  .group-append-row {
    flex-wrap: wrap;
  }

  select.axis-compact-select.group-append-select {
    flex: 1 1 160px;
  }
}
</style>
