<script setup lang="ts">
import type { EnhanceStrategyPreset } from '@leyline/engine';
import ChoiceGroup from '../../shared/workbench/ChoiceGroup.vue';
import SingleSelectPicker from '../../shared/workbench/SingleSelectPicker.vue';
import UiBadge from '../../shared/ui/UiBadge.vue';
import UiButton from '../../shared/ui/UiButton.vue';
import UiCard from '../../shared/ui/UiCard.vue';
import UiField from '../../shared/ui/UiField.vue';
import {
  PROJECTION_ELIXIR_OPTIONS,
  PROJECTION_STRATEGY_OPTIONS,
  readInputValue,
} from './projection-options';
import type { EditableFarmingChannel, EditableFarmingChannelPatch } from './use-projection-farming';

defineProps<{
  channels: readonly EditableFarmingChannel[];
  setOptions: readonly { id: string; name: string }[];
  isTeamMode: boolean;
  running: boolean;
}>();

const emit = defineEmits<{
  add: [];
  remove: [index: number];
  'update-channel': [index: number, patch: EditableFarmingChannelPatch];
}>();
</script>

<template>
  <UiCard>
    <div class="ui-split" data-gap="md">
      <div class="ui-cluster" data-gap="md">
        <h3 title="1 套方案推演成长曲线与短板诊断；2 至 3 套方案自动横向对比每 1000 体力收益">
          刷本方案（{{ channels.length }}/3）
        </h3>
        <span class="panel-hint">
          {{ channels.length >= 2 ? '已切换为多方案每 1000 体力收益对比' : '单方案查看成长曲线，添加对比方案后自动切换收益对比' }}
        </span>
      </div>
      <UiButton
        tone="primary"
        variant="soft"
        size="md"
        :disabled="running || channels.length >= 3"
        title="新增一套对比方案（最多支持 3 套）"
        @click="emit('add')"
      >+ 添加对比方案</UiButton>
    </div>

    <div class="ui-stack" data-gap="md">
      <UiCard v-for="(ch, index) in channels" :key="ch.id" as="article" surface="raised" padding="sm">
        <div v-if="channels.length > 1" class="channel-top">
          <UiBadge class="channel-index" tone="info">方案 {{ index + 1 }}</UiBadge>
          <input
            :value="ch.label"
            type="text"
            maxlength="24"
            placeholder="输入方案名称"
            :disabled="running"
            :aria-label="`方案 ${index + 1} 名称`"
            title="自定义该方案在排行榜和图表中的显示名称"
            @input="emit('update-channel', index, { label: readInputValue($event) })"
          >
          <UiButton
            tone="danger"
            variant="soft"
            size="md"
            :disabled="running || channels.length <= 1"
            :aria-label="`移除方案 ${index + 1}`"
            title="删除该对比方案"
            @click="emit('remove', index)"
          >移除</UiButton>
        </div>
        <div class="ui-cluster" data-align="end" data-gap="lg">
          <UiField
            class="picker-field"
            :label="isTeamMode ? '副本主套装' : '刷取副本套装'"
            :label-title="isTeamMode ? '该方案主要刷取的圣遗物副本套装，系统按掉率分配两套产出' : '选择该方案刷取的圣遗物秘境套装，每次消耗 20 体力'"
          >
            <SingleSelectPicker
              :model-value="ch.domainSetId"
              :options="[...setOptions]"
              :label="`方案 ${index + 1} 副本套装`"
              image-kind="artifacts"
              :disabled="running || setOptions.length === 0"
              @update:model-value="emit('update-channel', index, { domainSetId: $event })"
            />
          </UiField>
          <UiField
            v-if="isTeamMode"
            class="picker-field"
            label="同副本另一套装"
            label-title="同一副本会同时掉落两套圣遗物，若队里两人分别需要这两套，将会同时受益"
          >
            <SingleSelectPicker
              :model-value="ch.companionSetId"
              :options="[...setOptions]"
              :label="`方案 ${index + 1} 同副本另一套装`"
              allow-empty
              empty-label="不指定"
              image-kind="artifacts"
              :disabled="running || setOptions.length === 0"
              @update:model-value="emit('update-channel', index, { companionSetId: $event })"
              @clear="emit('update-channel', index, { companionSetId: '' })"
            />
          </UiField>
          <UiField class="picker-field" label="还圣奥迹" label-title="将刷本淘汰的五星圣遗物 3 合 1 转化为指定套装，额外加快成型">
            <SingleSelectPicker
              :model-value="ch.strongboxSetId"
              :options="[...setOptions]"
              :label="`方案 ${index + 1} 还圣奥迹`"
              allow-empty
              empty-label="不开启"
              image-kind="artifacts"
              :disabled="running || setOptions.length === 0"
              @update:model-value="emit('update-channel', index, { strongboxSetId: $event })"
              @clear="emit('update-channel', index, { strongboxSetId: '' })"
            />
          </UiField>
          <UiField label="强化策略" label-title="决定什么胚子值得强化以及强化中途的止损标准">
            <ChoiceGroup
              joined
              small
              tone="info"
              :label="`方案 ${index + 1} 强化策略`"
              :model-value="ch.strategyPreset"
              :options="PROJECTION_STRATEGY_OPTIONS"
              :disabled="running"
              @update:model-value="emit('update-channel', index, { strategyPreset: $event as EnhanceStrategyPreset })"
            />
          </UiField>
          <UiField label="叠加祝圣之霜" label-title="是否在刷本过程中定期消耗祝圣之霜定向制造短板部位">
            <ChoiceGroup
              joined
              small
              tone="special"
              :label="`方案 ${index + 1} 叠加祝圣之霜`"
              :model-value="ch.elixirEnabled ? 'every90' : 'off'"
              :options="PROJECTION_ELIXIR_OPTIONS"
              :disabled="running"
              @update:model-value="emit('update-channel', index, { elixirEnabled: $event === 'every90' })"
            />
          </UiField>
        </div>
      </UiCard>
    </div>
  </UiCard>
</template>
