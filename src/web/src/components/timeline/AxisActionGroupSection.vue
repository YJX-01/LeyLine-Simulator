<script setup lang="ts">
import { ref, watch } from 'vue';
import type { ActionGroupInspection } from '../../domain/timeline';

const props = defineProps<{
  actionGroup: ActionGroupInspection;
  locked?: boolean;
}>();

const emit = defineEmits<{
  'replace-derived-hit': [hitRecordId: string, hitId: string];
  'append-derived-hit': [hitId: string];
  'jump-record': [id: string];
  ungroup: [id: string];
  remove: [id: string];
}>();

const appendHitId = ref('');

watch(
  () => props.actionGroup,
  group => {
    if (!group.candidateHits.length) {
      appendHitId.value = '';
      return;
    }
    if (group.candidateHits.some(cand => cand.hitId === appendHitId.value)) return;
    const primary = group.candidateHits.find(cand => cand.isDefaultPrimary) ?? group.candidateHits[0];
    appendHitId.value = primary?.hitId ?? '';
  },
  { immediate: true },
);

const formatNumber = (value: number | null | undefined) =>
  value === null || value === undefined || !Number.isFinite(value)
    ? '待确认'
    : value.toLocaleString('zh-CN', { useGrouping: false, maximumFractionDigits: 4 });

function hasCandidateHit(hitId: string): boolean {
  return props.actionGroup.candidateHits.some(cand => cand.hitId === hitId);
}

function formatOffsetMs(offsetMs: number): string {
  return offsetMs >= 0 ? `+${offsetMs}ms` : `${offsetMs}ms`;
}

function handleReplaceDerivedHit(hitRecordId: string, event: Event) {
  const hitId = (event.target as HTMLSelectElement).value;
  if (props.locked || !hitId) return;
  emit('replace-derived-hit', hitRecordId, hitId);
}

function handleAppendDerivedHit() {
  if (props.locked || !appendHitId.value) return;
  emit('append-derived-hit', appendHitId.value);
}
</script>

<template>
  <div class="action-group-panel" role="region" aria-label="组合子项">
    <span class="block-label">
      组合子项（{{ actionGroup.derivedHits.length + actionGroup.derivedParticles.length + actionGroup.childBuffs.length }}）
    </span>

    <div v-if="actionGroup.derivedHits.length" class="group-subblock">
      <span class="group-subtitle">子命中（{{ actionGroup.derivedHits.length }}）</span>
      <div class="group-sublist">
        <div v-for="child in actionGroup.derivedHits" :key="child.id" class="group-child-row hit-row">
          <div class="group-child-meta">
            <span class="group-time">{{ formatOffsetMs(child.offsetMs) }}</span>
            <span v-if="child.damageValue != null" class="group-dmg">{{ formatNumber(child.damageValue) }}</span>
          </div>
          <select
            class="compact-select group-hit-select"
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
          <div class="group-row-actions">
            <button
              type="button"
              class="ui-action soft"
              data-size="sm"
              data-accent="anemo"
              :aria-label="`定位子命中 ${child.hitName}`"
              @click="emit('jump-record', child.id)"
            >
              定位
            </button>
            <button
              type="button"
              class="ui-action soft"
              data-size="sm"
              data-accent="hydro"
              :disabled="locked"
              :aria-label="`解除子命中 ${child.hitName} 组合`"
              @click="emit('ungroup', child.id)"
            >
              解组
            </button>
            <button
              type="button"
              class="ui-action soft"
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
      <span class="group-subtitle">子产球（{{ actionGroup.derivedParticles.length }}）</span>
      <div class="group-sublist">
        <div v-for="particle in actionGroup.derivedParticles" :key="particle.id" class="group-child-row">
          <div class="group-child-info">
            <span class="group-time">{{ formatOffsetMs(particle.offsetMs) }}</span>
            <strong>{{ particle.label }}</strong>
          </div>
          <div class="group-row-actions">
            <button
              type="button"
              class="ui-action soft"
              data-size="sm"
              data-accent="anemo"
              :aria-label="`定位子产球 ${particle.label}`"
              @click="emit('jump-record', particle.id)"
            >
              定位
            </button>
            <button
              type="button"
              class="ui-action soft"
              data-size="sm"
              data-accent="hydro"
              :disabled="locked"
              :aria-label="`解除子产球 ${particle.label} 组合`"
              @click="emit('ungroup', particle.id)"
            >
              解组
            </button>
            <button
              type="button"
              class="ui-action soft"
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
      <span class="group-subtitle">子增益（{{ actionGroup.childBuffs.length }}）</span>
      <div class="group-sublist">
        <div v-for="buff in actionGroup.childBuffs" :key="buff.id" class="group-child-row">
          <div class="group-child-info">
            <span class="group-time">{{ (buff.startMs / 1000).toFixed(2) }}s 至 {{ (buff.endMs / 1000).toFixed(2) }}s</span>
            <strong>{{ buff.label }}</strong>
            <span v-if="buff.disabled" class="subtle-tag warn-tag">已禁用</span>
          </div>
          <div class="group-row-actions">
            <button
              type="button"
              class="ui-action soft"
              data-size="sm"
              data-accent="anemo"
              :aria-label="`定位子增益 ${buff.label}`"
              @click="emit('jump-record', buff.id)"
            >
              定位
            </button>
            <button
              type="button"
              class="ui-action soft"
              data-size="sm"
              data-accent="hydro"
              :disabled="locked"
              :aria-label="`解除子增益 ${buff.label} 组合`"
              @click="emit('ungroup', buff.id)"
            >
              解组
            </button>
            <button
              type="button"
              class="ui-action soft"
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
      v-if="!actionGroup.derivedHits.length && !actionGroup.derivedParticles.length && !actionGroup.childBuffs.length"
      class="muted"
    >
      当前无组合子项
    </span>

    <div v-if="actionGroup.candidateHits.length" class="group-append-row">
      <select
        v-model="appendHitId"
        class="compact-select group-append-select"
        aria-label="选择要追加的子命中"
        :disabled="locked"
      >
        <option v-for="cand in actionGroup.candidateHits" :key="cand.hitId" :value="cand.hitId">
          {{ cand.name }}（+{{ cand.defaultOffsetMs }}ms）
        </option>
      </select>
      <button
        type="button"
        class="ui-action soft"
        data-size="md"
        data-accent="anemo"
        :disabled="locked || !appendHitId"
        aria-label="追加子命中"
        @click="handleAppendDerivedHit"
      >
        追加子命中
      </button>
    </div>
  </div>
</template>

<style scoped>
.action-group-panel {
  display: grid;
  gap: 8px;
  min-width: 0;
}

.block-label {
  color: var(--neutral-muted);
  font-weight: 700;
}

.group-subblock {
  display: grid;
  gap: 5px;
  min-width: 0;
}

.group-subtitle {
  color: var(--neutral-muted);
  font-weight: 700;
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
  border-radius: 6px;
  border: 1px solid var(--line);
  background: var(--surface-raised);
  min-width: 0;
}

.group-child-meta,
.group-child-info {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.group-child-info strong {
  color: var(--ink);
  overflow-wrap: anywhere;
}

.group-time {
  color: var(--neutral-muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.group-dmg {
  color: var(--element-anemo-deep);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

select.compact-select {
  width: 100%;
  min-width: 0;
  height: var(--control-height-md);
  min-height: var(--control-height-md);
  font-size: var(--font-timeline-compact);
  padding: 0 8px;
}

select.group-hit-select {
  width: auto;
  min-width: 130px;
  flex: 1 1 150px;
}

.group-row-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.group-append-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding-top: 4px;
  border-top: 1px dashed var(--neutral-line);
}

select.group-append-select {
  width: auto;
  min-width: 140px;
  flex: 1 1 180px;
}

.subtle-tag {
  color: var(--element-hydro-deep);
  background: var(--element-hydro-light);
  border: 1px solid var(--element-hydro-primary);
  border-radius: 5px;
  padding: 2px 7px;
  font-weight: 700;
  white-space: nowrap;
}

.subtle-tag.warn-tag {
  color: var(--element-pyro-deep);
  background: var(--element-pyro-light);
  border-color: var(--element-pyro-primary);
}

.muted {
  color: var(--neutral-muted);
  line-height: 1.5;
}
</style>
