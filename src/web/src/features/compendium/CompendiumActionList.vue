<script setup lang="ts">
import { ref, watch } from 'vue';
import { formatCompendiumSeconds, type CompendiumActionRow } from './compendium-model';
import UiBadge from '../../shared/ui/UiBadge.vue';
import UiButton from '../../shared/ui/UiButton.vue';
import UiTable from '../../shared/ui/UiTable.vue';

const props = defineProps<{
  actions: readonly CompendiumActionRow[];
  sectionId: string;
}>();

const expandedIds = ref(new Set<string>());

watch(
  () => props.sectionId,
  () => {
    expandedIds.value = new Set();
  },
);

function isExpanded(id: string): boolean {
  return expandedIds.value.has(id);
}

function toggle(id: string) {
  const next = new Set(expandedIds.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  expandedIds.value = next;
}

function detailId(id: string): string {
  return `${props.sectionId}-action-${id}`;
}

function formatOffset(ms: number | null): string {
  return ms === null ? '—' : `${ms}ms (${formatCompendiumSeconds(ms)})`;
}

function formatOffsets(offsets: readonly (number | null)[]): string {
  return offsets.length ? offsets.map(formatOffset).join(' / ') : '—';
}

function hasAlignedDuration(row: CompendiumActionRow): boolean {
  return row.animFrames !== null
    && row.animMs !== null
    && row.durationMs !== null
    && Math.abs(row.animMs - row.durationMs) <= 20;
}

function hasDivergentCancel(row: CompendiumActionRow): boolean {
  return row.earliestCancelMs !== null
    && row.cancelAfterMs !== null
    && Math.abs(row.earliestCancelMs - row.cancelAfterMs) > 20;
}

function summarizeApplications(row: CompendiumActionRow): string[] {
  const counts = new Map<string, number>();
  for (const app of row.detail.applications) {
    const label = app.units !== null ? `${app.elementLabel} ${app.units}U` : app.elementLabel;
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...counts.entries()].map(([label, count]) => (count > 1 ? `${label} ×${count}` : label));
}

function formatParticleSummary(elementLabel: string, countText: string): string {
  return countText === '待测' ? `${elementLabel}球 待测` : `${elementLabel} ${countText}`;
}

function joinParts(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ');
}

function formatHitBadge(hit: CompendiumActionRow['detail']['hits'][number]): string {
  return joinParts(hit.alias || hit.label, hit.scaling);
}

function formatBuffSpawnBadge(spawn: CompendiumActionRow['detail']['spawnsBuffs'][number]): string {
  return joinParts(
    '触发',
    spawn.label,
    formatCompendiumSeconds(spawn.durationMs),
    spawn.clearOnExitField && '离场清除',
    spawn.activationTag,
  );
}

function formatStateBadge(state: CompendiumActionRow['detail']['states'][number]): string {
  return joinParts(
    '状态',
    state.operationLabel,
    state.label,
    state.durationMs !== null && formatCompendiumSeconds(state.durationMs),
  );
}

function formatVariantDuration(variant: CompendiumActionRow['detail']['variants'][number]): string {
  if (variant.animFrames !== null) {
    return joinParts(
      `${variant.animFrames} 帧`,
      variant.durationMs !== null && `(${formatCompendiumSeconds(variant.durationMs)})`,
    );
  }
  return variant.durationMs !== null ? formatCompendiumSeconds(variant.durationMs) : '—';
}

function hasDetail(row: CompendiumActionRow): boolean {
  const { detail } = row;
  return Boolean(
    detail.cancels.length
    || detail.hitlag
    || detail.hits.length
    || detail.particles.length
    || detail.applications.length
    || detail.summonCadences.length
    || detail.channel
    || detail.variants.length,
  );
}
</script>

<template>
  <div class="ui-stack" data-gap="sm">
    <div
      v-for="row in actions"
      :key="row.id"
      class="compendium-action-item"
      :class="{ expanded: isExpanded(row.id) }"
    >
      <div class="compendium-action-summary">
        <div class="compendium-action-head">
          <div class="ui-cluster">
            <strong>{{ row.label }}</strong>
            <UiBadge
              v-for="tag in row.tags"
              :key="tag"
              size="sm"
              tone="neutral"
              variant="outline"
            >{{ tag }}</UiBadge>
          </div>
          <UiButton
            v-if="hasDetail(row)"
            variant="outline"
            tone="primary"
            size="md"
            class="compendium-action-toggle"
            :aria-expanded="isExpanded(row.id)"
            :aria-controls="detailId(row.id)"
            @click="toggle(row.id)"
          >
            <span>{{ isExpanded(row.id) ? '收起详情' : '展开详情' }}</span>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="m6 9 6 6 6-6" />
            </svg>
          </UiButton>
        </div>

        <div class="compendium-action-metrics ui-tabular">
          <template v-if="row.animFrames !== null && row.animMs !== null && row.durationMs !== null">
            <span v-if="hasAlignedDuration(row)">
              总时长 {{ row.animFrames }} 帧 ({{ formatCompendiumSeconds(row.durationMs) }})
            </span>
            <template v-else>
              <span>动画 {{ row.animFrames }} 帧 ({{ formatCompendiumSeconds(row.animMs) }})</span>
              <span>总时长 {{ formatCompendiumSeconds(row.durationMs) }}</span>
            </template>
          </template>
          <span v-else-if="row.animFrames !== null && row.animMs !== null">
            动画 {{ row.animFrames }} 帧 ({{ formatCompendiumSeconds(row.animMs) }})
          </span>
          <span v-else-if="row.durationMs !== null">总时长 {{ formatCompendiumSeconds(row.durationMs) }}</span>
          <span v-else>总时长 —</span>

          <span v-if="row.hitFrames.length">命中 {{ row.hitFrames.join(' / ') }} 帧</span>

          <template v-if="row.earliestCancelFrames !== null && row.earliestCancelMs !== null">
            <span>最快取消 {{ row.earliestCancelFrames }} 帧 ({{ formatCompendiumSeconds(row.earliestCancelMs) }})</span>
            <span v-if="hasDivergentCancel(row) && row.cancelAfterMs !== null">
              可接续 {{ formatCompendiumSeconds(row.cancelAfterMs) }}
            </span>
          </template>
          <span v-else-if="row.cancelAfterMs !== null">可取消 {{ formatCompendiumSeconds(row.cancelAfterMs) }}</span>
        </div>

        <div
          v-if="
            row.detail.hits.length
              || row.detail.particles.length
              || row.detail.applications.length
              || row.detail.spawnsBuffs.length
              || row.detail.states.length
          "
          class="compendium-action-tags"
        >
          <UiBadge
            v-for="(hit, index) in row.detail.hits"
            :key="`${hit.hitId}-${index}`"
            size="sm"
            tone="neutral"
            variant="soft"
            :title="hit.code || undefined"
          >{{ formatHitBadge(hit) }}</UiBadge>
          <UiBadge
            v-for="(particle, index) in row.detail.particles"
            :key="`particle-${index}`"
            size="sm"
            tone="special"
            variant="soft"
          >{{ formatParticleSummary(particle.elementLabel, particle.countText) }}</UiBadge>
          <UiBadge
            v-for="summary in summarizeApplications(row)"
            :key="`app-${summary}`"
            size="sm"
            tone="info"
            variant="soft"
          >{{ summary }}</UiBadge>
          <UiBadge
            v-for="(spawn, index) in row.detail.spawnsBuffs"
            :key="`buff-${spawn.buffId}-${index}`"
            size="sm"
            tone="primary"
            variant="soft"
            :title="spawn.offsetMs > 0 ? `偏移 ${formatOffset(spawn.offsetMs)}` : undefined"
          >{{ formatBuffSpawnBadge(spawn) }}</UiBadge>
          <UiBadge
            v-for="(state, index) in row.detail.states"
            :key="`state-${state.key}-${index}`"
            size="sm"
            tone="warning"
            variant="soft"
            :title="`${state.operationLabel} ${state.label}`"
          >{{ formatStateBadge(state) }}</UiBadge>
        </div>
      </div>

      <div
        v-if="isExpanded(row.id)"
        :id="detailId(row.id)"
        class="compendium-action-detail ui-stack"
        data-gap="lg"
      >
        <div v-if="row.detail.cancels.length" class="ui-stack" data-gap="sm">
          <h4 class="compendium-subsection-title">取消帧矩阵</h4>
          <div class="compendium-cancel-grid">
            <div
              v-for="cancel in row.detail.cancels"
              :key="cancel.kind"
              class="compendium-cancel-chip"
            >
              <span>{{ cancel.label }}</span>
              <strong class="ui-tabular">{{ cancel.frames }} 帧</strong>
              <span class="ui-tabular">{{ formatCompendiumSeconds(cancel.ms) }}</span>
            </div>
          </div>
        </div>

        <div v-if="row.detail.hitlag" class="ui-stack" data-gap="sm">
          <h4 class="compendium-subsection-title">卡肉参数</h4>
          <div class="compendium-kv-row ui-tabular">
            <span>停顿帧 {{ row.detail.hitlag.haltFrames ?? '—' }}</span>
            <span>倍率 {{ row.detail.hitlag.factor ?? '—' }}</span>
            <span>受防御停顿 {{ row.detail.hitlag.canBeDefenseHalted === null ? '—' : row.detail.hitlag.canBeDefenseHalted ? '是' : '否' }}</span>
            <span>可部署物 {{ row.detail.hitlag.deployable ? '是' : '否' }}</span>
          </div>
        </div>

        <div v-if="row.detail.hits.length" class="ui-stack" data-gap="sm">
          <h4 class="compendium-subsection-title">派生命中</h4>
          <UiTable compact :label="`${row.label}派生命中偏移`">
            <thead>
              <tr>
                <th>命中</th>
                <th>代号</th>
                <th>当前倍率</th>
                <th>偏移</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(hit, index) in row.detail.hits" :key="`${hit.hitId}-${index}`">
                <td>{{ hit.alias || hit.label }}</td>
                <td>{{ hit.code || '—' }}</td>
                <td>{{ hit.scaling || '—' }}</td>
                <td>{{ formatOffsets(hit.offsetsMs) }}</td>
              </tr>
            </tbody>
          </UiTable>
        </div>

        <div v-if="row.detail.applications.length" class="ui-stack" data-gap="sm">
          <h4 class="compendium-subsection-title">元素附着</h4>
          <UiTable compact :label="`${row.label}元素附着`">
            <thead>
              <tr>
                <th>偏移</th>
                <th>元素</th>
                <th>附着量</th>
                <th>ICD</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(app, index) in row.detail.applications" :key="`app-row-${index}`">
                <td>{{ formatOffset(app.offsetMs) }}</td>
                <td>{{ app.elementLabel }}</td>
                <td>{{ app.units !== null ? `${app.units}U` : '—' }}</td>
                <td>{{ app.icdText }}</td>
              </tr>
            </tbody>
          </UiTable>
        </div>

        <div v-if="row.detail.particles.length" class="ui-stack" data-gap="sm">
          <h4 class="compendium-subsection-title">产球明细</h4>
          <UiTable compact :label="`${row.label}产球明细`">
            <thead>
              <tr>
                <th>元素</th>
                <th>数量</th>
                <th>生成偏移</th>
                <th>来源</th>
                <th>概率与分布</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(particle, index) in row.detail.particles" :key="`particle-row-${index}`">
                <td>{{ particle.elementLabel }}</td>
                <td>{{ particle.countText }}</td>
                <td>{{ formatOffset(particle.spawnOffsetMs) }}</td>
                <td>{{ particle.sourceLabel }}</td>
                <td>{{ particle.distributionText || particle.probabilityText || '—' }}</td>
              </tr>
            </tbody>
          </UiTable>
        </div>

        <div v-if="row.detail.summonCadences.length" class="ui-stack" data-gap="sm">
          <h4 class="compendium-subsection-title">召唤节拍</h4>
          <UiTable compact :label="`${row.label}召唤节拍`">
            <thead>
              <tr>
                <th>命中</th>
                <th>生成偏移</th>
                <th>首跳偏移</th>
                <th>间隔</th>
                <th>持续</th>
                <th>上限</th>
                <th>重放规则</th>
                <th>暂停模式</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="cadence in row.detail.summonCadences" :key="cadence.id">
                <td>{{ joinParts(cadence.hitLabel, cadence.hitScaling) }}</td>
                <td>{{ formatOffset(cadence.spawnOffsetMs) }}</td>
                <td>{{ formatOffset(cadence.firstTickOffsetMs) }}</td>
                <td>{{ cadence.intervalText }}</td>
                <td>{{ cadence.durationMs !== null ? formatCompendiumSeconds(cadence.durationMs) : '—' }}</td>
                <td>{{ cadence.tickCap !== null ? `${cadence.tickCap} 次` : '—' }}</td>
                <td>{{ cadence.replayPolicyLabel }}</td>
                <td>{{ cadence.suspendInMode || '—' }}</td>
              </tr>
            </tbody>
          </UiTable>
        </div>

        <div v-if="row.detail.channel" class="ui-stack" data-gap="sm">
          <h4 class="compendium-subsection-title">持续引导</h4>
          <div class="compendium-kv-row ui-tabular">
            <span>默认持续 {{ formatCompendiumSeconds(row.detail.channel.defaultDurationMs) }}</span>
            <span v-if="row.detail.channel.minDurationMs !== undefined">
              最短 {{ formatCompendiumSeconds(row.detail.channel.minDurationMs) }}
            </span>
            <span v-if="row.detail.channel.maxDurationMs !== undefined">
              最长 {{ formatCompendiumSeconds(row.detail.channel.maxDurationMs) }}
            </span>
            <span>跳伤间隔 {{ formatCompendiumSeconds(row.detail.channel.tickIntervalMs) }}</span>
            <span>{{ joinParts('跳伤', row.detail.channel.tickHitLabel, row.detail.channel.tickHitScaling) }}</span>
            <span v-if="row.detail.channel.finishHitLabel">
              {{ joinParts('结束', row.detail.channel.finishHitLabel, row.detail.channel.finishHitScaling) }}
            </span>
          </div>
        </div>

        <div v-if="row.detail.variants.length" class="ui-stack" data-gap="sm">
          <h4 class="compendium-subsection-title">释放变体</h4>
          <UiTable compact :label="`${row.label}释放变体`">
            <thead>
              <tr>
                <th>变体</th>
                <th>时长</th>
                <th>命中</th>
                <th>触发增益</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="variant in row.detail.variants" :key="variant.key">
                <td>{{ variant.label }}</td>
                <td>{{ formatVariantDuration(variant) }}</td>
                <td>{{ variant.hitSummary || '—' }}</td>
                <td>{{ variant.spawnsBuffLabels.length ? variant.spawnsBuffLabels.join(' / ') : '—' }}</td>
              </tr>
            </tbody>
          </UiTable>
        </div>
      </div>
    </div>
  </div>
</template>
