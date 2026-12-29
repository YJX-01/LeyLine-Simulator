<script setup lang="ts">
import { ref, useId, watch } from 'vue';
import type { ActionGroupInspection } from '../domain';
import { formatSignedTimelineDelta, formatTimelineRange, formatTimelineTime, type TimeUnit } from '../../../entities/project/timeline';
import UiDisclosureHeading from '../../../shared/ui/UiDisclosureHeading.vue';
import UiStatusBadge from '../../../shared/ui/UiStatusBadge.vue';
import UiBadge from '../../../shared/ui/UiBadge.vue';
import UiButton from '../../../shared/ui/UiButton.vue';
import UiPanel from '../../../shared/ui/UiPanel.vue';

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
  'ungroup-buff': [id: string];
  'ungroup-state': [id: string];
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

function formatStateSpan(state: ActionGroupInspection['childStates'][number]): string {
  if (state.openEnded || state.endMs === undefined) {
    return `${formatTimelineTime(state.startMs, props.timeUnit, props.fps)} 起`;
  }
  return formatTimelineRange(state.startMs, state.endMs, props.timeUnit, props.fps);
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
  <UiPanel surface="raised" class="action-group-panel" :aria-labelledby="`${idPrefix}-group-title`">
    <template #header>
      <UiDisclosureHeading
        title="组合子项"
        :title-id="`${idPrefix}-group-title`"
        :controls="`${idPrefix}-group-body`"
        :expanded="groupExpanded"
        @toggle="groupExpanded = !groupExpanded"
      />
      <UiBadge tone="primary" variant="outline" size="sm">
        {{ actionGroup.derivedHits.length + actionGroup.derivedParticles.length + actionGroup.childBuffs.length + actionGroup.childStates.length }} 项
      </UiBadge>
    </template>

    <div :id="`${idPrefix}-group-body`" v-show="groupExpanded" class="ui-stack" data-gap="md">
      <div v-if="actionGroup.derivedHits.length || actionGroup.candidateHits.length" class="ui-stack" data-gap="xs">
        <div class="ui-cluster" data-gap="sm">
          <span class="group-subtitle">子命中</span>
          <span class="group-subcount ui-tabular">{{ actionGroup.derivedHits.length }}</span>
          <UiButton
            v-if="actionGroup.candidateHits.length && !locked"
            variant="soft"
            tone="primary"
            size="sm"
            class="append-toggle-btn"
            :aria-expanded="appendOpen"
            aria-label="追加子命中"
            @click="appendOpen = !appendOpen"
          >
            {{ appendOpen ? '收起' : '+ 追加' }}
          </UiButton>
        </div>
        <div v-if="appendOpen && actionGroup.candidateHits.length" class="group-append-row" data-tone="primary">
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
          <UiButton
            variant="soft"
            tone="primary"
            size="sm"
            :disabled="locked || !appendHitId"
            @click="handleAppendDerivedHit"
          >
            确认追加
          </UiButton>
        </div>
        <div v-if="actionGroup.derivedHits.length" class="ui-stack" data-gap="sm">
          <div v-for="child in actionGroup.derivedHits" :key="child.id" class="group-child-row hit-row">
            <span class="group-time ui-tabular">{{ formatOffset(child.offsetMs) }}</span>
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
              class="group-dmg ui-tabular"
              :title="formatExactDamage(child.damageValue)"
            >
              {{ formatCompactDamage(child.damageValue) }}
            </span>
            <div class="ui-cluster group-row-actions" data-gap="xs">
              <UiButton
                variant="soft"
                tone="primary"
                size="sm"
                :aria-label="`定位子命中 ${child.hitName}`"
                @click="emit('jump-record', child.id)"
              >
                定位
              </UiButton>
              <UiButton
                variant="soft"
                tone="info"
                size="sm"
                :disabled="locked"
                :aria-label="`解除子命中 ${child.hitName} 组合`"
                @click="emit('ungroup', child.id)"
              >
                移出组
              </UiButton>
              <UiButton
                variant="soft"
                tone="danger"
                size="sm"
                :disabled="locked"
                :aria-label="`删除子命中 ${child.hitName}`"
                @click="emit('remove', child.id)"
              >
                删除
              </UiButton>
            </div>
          </div>
        </div>
      </div>

      <div v-if="actionGroup.derivedParticles.length" class="ui-stack" data-gap="xs">
        <div class="ui-cluster" data-gap="sm">
          <span class="group-subtitle">子产球</span>
          <span class="group-subcount ui-tabular">{{ actionGroup.derivedParticles.length }}</span>
        </div>
        <div class="ui-stack" data-gap="sm">
          <div v-for="particle in actionGroup.derivedParticles" :key="particle.id" class="group-child-row">
            <div class="group-child-info">
              <span class="group-time ui-tabular">{{ formatOffset(particle.offsetMs) }}</span>
              <strong>{{ particle.label }}</strong>
            </div>
            <div class="ui-cluster group-row-actions" data-gap="xs">
              <UiButton
                variant="soft"
                tone="primary"
                size="sm"
                :aria-label="`定位子产球 ${particle.label}`"
                @click="emit('jump-record', particle.id)"
              >
                定位
              </UiButton>
              <UiButton
                variant="soft"
                tone="info"
                size="sm"
                :disabled="locked"
                :aria-label="`解除子产球 ${particle.label} 组合`"
                @click="emit('ungroup', particle.id)"
              >
                移出组
              </UiButton>
              <UiButton
                variant="soft"
                tone="danger"
                size="sm"
                :disabled="locked"
                :aria-label="`删除子产球 ${particle.label}`"
                @click="emit('remove', particle.id)"
              >
                删除
              </UiButton>
            </div>
          </div>
        </div>
      </div>

      <div v-if="actionGroup.childBuffs.length" class="ui-stack" data-gap="xs">
        <div class="ui-cluster" data-gap="sm">
          <span class="group-subtitle">子增益</span>
          <span class="group-subcount ui-tabular">{{ actionGroup.childBuffs.length }}</span>
        </div>
        <div class="ui-stack" data-gap="sm">
          <div v-for="buff in actionGroup.childBuffs" :key="buff.id" class="group-child-row">
            <div class="group-child-info">
              <span class="group-time ui-tabular">{{ formatBuffSpan(buff.startMs, buff.endMs) }}</span>
              <strong>{{ buff.label }}</strong>
              <UiStatusBadge v-if="buff.disabled" label="已禁用" state="missing" description="该增益已禁用" accessible-name="已禁用" />
            </div>
            <div class="ui-cluster group-row-actions" data-gap="xs">
              <UiButton
                variant="soft"
                tone="primary"
                size="sm"
                :aria-label="`定位子增益 ${buff.label}`"
                @click="emit('jump-record', buff.id)"
              >
                定位
              </UiButton>
              <UiButton
                variant="soft"
                tone="info"
                size="sm"
                :disabled="locked"
                :aria-label="`解除子增益 ${buff.label} 组合`"
                @click="emit('ungroup-buff', buff.id)"
              >
                移出组
              </UiButton>
              <UiButton
                variant="soft"
                tone="danger"
                size="sm"
                :disabled="locked"
                :aria-label="`删除子增益 ${buff.label}`"
                @click="emit('remove', buff.id)"
              >
                删除
              </UiButton>
            </div>
          </div>
        </div>
      </div>

      <div v-if="actionGroup.childStates.length" class="ui-stack" data-gap="xs">
        <div class="ui-cluster" data-gap="sm">
          <span class="group-subtitle">子状态</span>
          <span class="group-subcount ui-tabular">{{ actionGroup.childStates.length }}</span>
        </div>
        <div class="ui-stack" data-gap="sm">
          <div v-for="state in actionGroup.childStates" :key="state.id" class="group-child-row">
            <div class="group-child-info">
              <span class="group-time ui-tabular">{{ formatStateSpan(state) }}</span>
              <strong>{{ state.label }}</strong>
              <UiBadge
                v-if="!state.disabled && state.valueText"
                tone="neutral"
                variant="outline"
                size="sm"
                class="ui-tabular"
              >
                {{ state.valueText }}
              </UiBadge>
              <UiStatusBadge v-if="state.disabled" label="已禁用" state="missing" description="该状态已禁用" accessible-name="已禁用" />
            </div>
            <div class="ui-cluster group-row-actions" data-gap="xs">
              <UiButton
                variant="soft"
                tone="primary"
                size="sm"
                :aria-label="`定位子状态 ${state.label}`"
                @click="emit('jump-record', state.id)"
              >
                定位
              </UiButton>
              <UiButton
                variant="soft"
                tone="info"
                size="sm"
                :disabled="locked"
                :aria-label="`解除子状态 ${state.label} 组合`"
                @click="emit('ungroup-state', state.id)"
              >
                移出组
              </UiButton>
              <UiButton
                variant="soft"
                tone="danger"
                size="sm"
                :disabled="locked"
                :aria-label="`删除子状态 ${state.label}`"
                @click="emit('remove', state.id)"
              >
                删除
              </UiButton>
            </div>
          </div>
        </div>
      </div>

      <span
        v-if="!actionGroup.derivedHits.length && !actionGroup.derivedParticles.length && !actionGroup.childBuffs.length && !actionGroup.childStates.length && !actionGroup.candidateHits.length"
        class="axis-muted group-empty"
      >
        当前无组合子项
      </span>
    </div>
  </UiPanel>
</template>
