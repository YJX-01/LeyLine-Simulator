<script setup lang="ts">
const props = withDefaults(defineProps<{
  modelValue: number;
  bonus?: number;
  minimum?: number;
  maximum?: number;
  step?: number;
  allowDecimal?: boolean;
  disabled?: boolean;
  label: string;
  inputId?: string;
  values?: readonly number[];
}>(), { bonus: 0, minimum: 1, step: 1, allowDecimal: false, disabled: false });
const emit = defineEmits<{ 'update:modelValue': [value: number] }>();
function normalized(value: number) {
  const upper = props.maximum ?? Infinity;
  const rounded = props.allowDecimal ? Number(value.toFixed(4)) : Math.round(value);
  const bounded = Math.max(props.minimum, Math.min(upper, rounded));
  return props.values ? props.values.reduce((best, item) => Math.abs(item - bounded) < Math.abs(best - bounded) ? item : best, props.values[0]) : bounded;
}
function update(value: number) {
  if (!props.disabled && Number.isFinite(value)) emit('update:modelValue', normalized(value));
}
function stepBy(direction: number) {
  if (props.disabled) return;
  const choices = props.values;
  if (choices) {
    const index = choices.indexOf(props.modelValue);
    emit('update:modelValue', choices[Math.max(0, Math.min(choices.length - 1, index + direction))]);
  } else {
    update(props.modelValue + direction * props.step);
  }
}
function input(event: Event) {
  const target = event.target as HTMLInputElement;
  const value = Number(target.value) - props.bonus;
  const base = Number.isFinite(value) ? normalized(value) : props.modelValue;
  update(base);
  target.value = String(Number((base + props.bonus).toFixed(4)));
}
function liveInput(event: Event) {
  if (props.disabled) return;
  const raw = (event.target as HTMLInputElement).value;
  if (!raw.trim() || raw.trim().endsWith('.')) return;
  const base = Number(raw) - props.bonus;
  const upper = props.maximum ?? Infinity;
  const validKind = props.allowDecimal ? Number.isFinite(base) : Number.isInteger(base);
  // Do not clamp a partial keystroke (e.g. the first "1" in a displayed 12 with +3).
  // Valid complete values update the draft immediately; blur commits normalization.
  if (validKind && base >= props.minimum && base <= upper && (!props.values || props.values.includes(base))) {
    emit('update:modelValue', props.allowDecimal ? Number(base.toFixed(4)) : base);
  }
}
</script>
<template>
  <span class="number-stepper ui-control" :data-disabled="disabled || undefined" :title="bonus ? `基础 ${modelValue} + 命座 ${bonus}` : undefined">
    <button type="button" :aria-label="`降低${label}`" :disabled="disabled || modelValue <= minimum" @click="stepBy(-1)"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14"/></svg></button>
    <span class="number-value"><input :id="inputId" type="number" :step="allowDecimal ? 'any' : step" :name="label" autocomplete="off" :aria-label="label" :disabled="disabled" :value="Number((modelValue + bonus).toFixed(4))" :min="minimum + bonus" :max="maximum !== undefined ? maximum + bonus : undefined" @input="liveInput" @change="input" @keydown.up.prevent="stepBy(1)" @keydown.down.prevent="stepBy(-1)"><sup data-ui-badge="mini" v-if="bonus">*</sup></span>
    <button type="button" :aria-label="`提高${label}`" :disabled="disabled || (maximum !== undefined && modelValue >= maximum)" @click="stepBy(1)"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M12 5v14"/></svg></button>
  </span>
</template>
<style scoped>
.number-stepper {
  display: grid;
  grid-template-columns: 32px minmax(36px,1fr) 32px;
  align-items: center;
  overflow: hidden;
}
.number-stepper[data-disabled=true] { opacity:.6; }
.number-stepper button {
  display: flex;
  align-items: center;
  justify-content: center;
  line-height: 1;
  align-self: stretch;
  padding: 0;
  min-height: 0;
  height: calc(var(--control-height) - 2px);
  border: 0;
  border-radius: 0;
  color: var(--ink);
  background: transparent;
  font-size: var(--font-title);
}
.number-stepper button svg {
  display: block;
  width: 18px;
  height: 18px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
}
.number-stepper:has(input:focus-visible) { outline:2px solid var(--focus); outline-offset:3px; }
.number-value input:focus-visible { outline:none; }
.number-value {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  min-width: 0;
}
.number-value input {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  height: calc(var(--control-height) - 2px);
  min-height: 0;
  padding: 0;
  line-height: normal;
  border: 0;
  background: transparent;
  text-align: center;
  color: var(--ink);
  font-size: var(--control-font-size);
  font-weight: var(--control-font-weight);
  appearance: textfield;
  -moz-appearance: textfield;
}
input::-webkit-inner-spin-button,input::-webkit-outer-spin-button { -webkit-appearance:none; margin:0; }
sup {
  position: absolute;
  top: 4px;
  right: 4px;
  color: var(--element-electro-deep);
  font-size: var(--font-badge-mini);
  pointer-events: none;
}
</style>
