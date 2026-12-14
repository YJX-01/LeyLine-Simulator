<script setup lang="ts">
export interface InspectorMetaItem {
  label: string;
  value: string;
}

defineProps<{
  title?: string;
  items: readonly InspectorMetaItem[];
}>();
</script>

<template>
  <div class="inspector-meta-card">
    <div v-if="title || $slots.title || $slots.actions" class="meta-card-head">
      <div class="meta-card-title-wrap">
        <slot name="title">
          <span class="axis-block-label">{{ title }}</span>
        </slot>
      </div>
      <div v-if="$slots.actions" class="meta-card-actions">
        <slot name="actions" />
      </div>
    </div>
    <div v-if="items.length" class="meta-card-grid">
      <div v-for="item in items" :key="item.label" class="meta-card-item">
        <span>{{ item.label }}</span>
        <strong>{{ item.value }}</strong>
      </div>
    </div>
  </div>
</template>

<style scoped>
.inspector-meta-card {
  display: grid;
  gap: 6px;
  padding: 9px 12px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
  background: var(--surface);
  min-width: 0;
}

.meta-card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 10px;
  min-width: 0;
}

.meta-card-title-wrap {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px 8px;
  min-width: 0;
}

.meta-card-actions {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.meta-card-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 4px 16px;
  min-width: 0;
}

.meta-card-item {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  padding: 3px 0;
  border-top: 1px solid color-mix(in srgb, var(--line) 55%, transparent);
  font-variant-numeric: tabular-nums;
  min-width: 0;
}

.meta-card-item > span {
  color: var(--muted);
  flex-shrink: 0;
}

.meta-card-item > strong {
  color: var(--ink);
  font-weight: 700;
  text-align: right;
  overflow-wrap: anywhere;
}

@media (max-width: 480px) {
  .meta-card-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
