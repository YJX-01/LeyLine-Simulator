<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { computeTooltipPosition, type TooltipPoint, type TooltipPosition } from '../../composables/ui/tooltip-position';
import { shouldShowTooltip } from '../../composables/ui/tooltip-eligibility';

const OPEN_DELAY_MS = 220;
const WARM_DELAY_MS = 30;
const WARM_WINDOW_MS = 260;
const CORNER_KEYS = ['top-left', 'top-right', 'bottom-right', 'bottom-left'] as const;

const visible = ref(false);
const positioned = ref(false);
const rawText = ref('');
const portalTarget = ref<HTMLElement>(document.body);
const tooltipEl = ref<HTMLElement>();
const position = ref<TooltipPosition>({ left: 0, top: 0, placement: 'top', arrowX: 24 });

const lines = computed(() =>
  rawText.value
    .split(/\r?\n/)
    .map(line => line.trimEnd())
    .filter((line, index, all) => line.length > 0 || (index > 0 && index < all.length - 1)),
);

const tooltipStyle = computed(() => ({
  left: `${position.value.left}px`,
  top: `${position.value.top}px`,
  '--tooltip-arrow-x': `${position.value.arrowX}px`,
}));

const stashedTitles = new Map<Element, string>();
let activeOwner: Element | null = null;
let lastPointer: TooltipPoint = { x: 0, y: 0 };
let openTimer = 0;
let lastHiddenAt = 0;
let showGeneration = 0;
let internalMutation = false;
let suppressedAfterPress: { owner: Element; x: number; y: number } | null = null;

function isSkippableElement(el: Element): boolean {
  return el.localName === 'title' || el.localName === 'option';
}

function getParentElementNode(el: Element): Element | null {
  return el.parentElement ?? (el.parentNode instanceof Element ? el.parentNode : null);
}

function getElementTitle(el: Element): string | undefined {
  const stashed = stashedTitles.get(el);
  if (stashed && stashed.trim().length > 0) return stashed;
  const attr = el.getAttribute('title');
  if (attr && attr.trim().length > 0) return attr;
  return undefined;
}

function findTooltipOwner(start: EventTarget | null): Element | null {
  let current: Element | null = start instanceof Element ? start : null;
  while (current) {
    if (!isSkippableElement(current) && getElementTitle(current) !== undefined) {
      return current;
    }
    current = getParentElementNode(current);
  }
  return null;
}

function collectAncestors(owner: Element): Set<Element> {
  const chain = new Set<Element>();
  let current: Element | null = owner;
  while (current) {
    chain.add(current);
    current = getParentElementNode(current);
  }
  return chain;
}

function restoreElementTitle(el: Element, value: string) {
  if (!el.isConnected || el.hasAttribute('title')) return;
  internalMutation = true;
  try {
    el.setAttribute('title', value);
  } finally {
    internalMutation = false;
  }
}

const titleObserver = new MutationObserver(records => {
  if (internalMutation) return;
  let ownerTextChanged = false;
  for (const record of records) {
    if (record.type !== 'attributes' || record.attributeName !== 'title') continue;
    const el = record.target;
    if (!(el instanceof Element) || !stashedTitles.has(el)) continue;
    if (el.hasAttribute('title')) {
      const next = el.getAttribute('title') ?? '';
      internalMutation = true;
      try {
        el.removeAttribute('title');
      } finally {
        internalMutation = false;
      }
      if (next.trim().length > 0) {
        stashedTitles.set(el, next);
        if (el === activeOwner) {
          rawText.value = next;
          ownerTextChanged = true;
        }
      } else {
        stashedTitles.delete(el);
        if (el === activeOwner) {
          hideAndRestore();
          return;
        }
      }
    }
  }
  if (ownerTextChanged && visible.value) {
    void nextTick(() => {
      if (visible.value) updatePosition();
    });
  }
});

function stashTitleChain(owner: Element) {
  const chain = collectAncestors(owner);
  for (const [el, value] of Array.from(stashedTitles.entries())) {
    if (!chain.has(el)) {
      restoreElementTitle(el, value);
      stashedTitles.delete(el);
    }
  }
  for (const el of chain) {
    if (isSkippableElement(el) || !el.hasAttribute('title')) continue;
    const raw = el.getAttribute('title') ?? '';
    if (raw.trim().length > 0) stashedTitles.set(el, raw);
    internalMutation = true;
    try {
      el.removeAttribute('title');
    } finally {
      internalMutation = false;
    }
  }
  titleObserver.disconnect();
  for (const el of stashedTitles.keys()) {
    if (el.isConnected) {
      titleObserver.observe(el, { attributes: true, attributeFilter: ['title'] });
    }
  }
}

function restoreAllTitles() {
  titleObserver.disconnect();
  for (const [el, value] of stashedTitles.entries()) {
    restoreElementTitle(el, value);
  }
  stashedTitles.clear();
}

function getTopPortalTarget(): HTMLElement {
  return Array.from(document.querySelectorAll<HTMLDialogElement>('dialog[open]')).at(-1) ?? document.body;
}

function openPopoverElement(el: HTMLElement) {
  const popoverEl = el as HTMLElement & { showPopover?: () => void };
  if (typeof popoverEl.showPopover !== 'function') return;
  try {
    if (!el.matches(':popover-open')) popoverEl.showPopover();
  } catch {
    // Fallback to fixed positioning if popover top-layer API is unavailable or blocked.
  }
}

function closePopoverElement(el: HTMLElement | undefined) {
  if (!el) return;
  const popoverEl = el as HTMLElement & { hidePopover?: () => void };
  if (typeof popoverEl.hidePopover !== 'function') return;
  try {
    if (el.matches(':popover-open')) popoverEl.hidePopover();
  } catch {
    // Ignore errors if already closed or disconnected.
  }
}

function clearPendingTimer() {
  if (openTimer) {
    window.clearTimeout(openTimer);
    openTimer = 0;
  }
}

function hideTooltip() {
  clearPendingTimer();
  showGeneration++;
  if (visible.value) {
    lastHiddenAt = performance.now();
    closePopoverElement(tooltipEl.value);
    visible.value = false;
  }
  positioned.value = false;
}

function hideAndRestore() {
  hideTooltip();
  activeOwner = null;
  restoreAllTitles();
}

function updatePosition() {
  if (!activeOwner || !activeOwner.isConnected || !tooltipEl.value) return;
  const anchorRect = activeOwner.getBoundingClientRect();
  if (!anchorRect.width && !anchorRect.height) return;
  const tipRect = tooltipEl.value.getBoundingClientRect();
  position.value = computeTooltipPosition({
    anchor: anchorRect,
    tooltip: { width: tipRect.width, height: tipRect.height },
    viewport: { width: window.innerWidth, height: window.innerHeight },
    pointer: lastPointer,
    cornerSafeInset: 22,
  });
}

async function showForActiveOwner(text: string) {
  openTimer = 0;
  const owner = activeOwner;
  if (!owner || !owner.isConnected || !text.trim().length) {
    hideAndRestore();
    return;
  }
  const target = getTopPortalTarget();
  if (visible.value && portalTarget.value !== target) {
    closePopoverElement(tooltipEl.value);
    visible.value = false;
    positioned.value = false;
    await nextTick();
    if (activeOwner !== owner || !owner.isConnected) return;
  }
  const generation = ++showGeneration;
  portalTarget.value = target;
  rawText.value = text;
  if (!visible.value) positioned.value = false;
  visible.value = true;
  await nextTick();
  if (generation !== showGeneration || activeOwner !== owner || !owner.isConnected || !tooltipEl.value) return;
  openPopoverElement(tooltipEl.value);
  updatePosition();
  positioned.value = true;
}

function armTooltip(owner: Element) {
  const text = getElementTitle(owner);
  if (!text) return;
  if (owner === activeOwner && (visible.value || openTimer)) {
    stashTitleChain(owner);
    return;
  }
  activeOwner = owner;
  stashTitleChain(owner);
  clearPendingTimer();
  if (!shouldShowTooltip(owner, text)) {
    hideTooltip();
    return;
  }
  const warm = visible.value || performance.now() - lastHiddenAt < WARM_WINDOW_MS;
  openTimer = window.setTimeout(() => {
    void showForActiveOwner(text);
  }, warm ? WARM_DELAY_MS : OPEN_DELAY_MS);
}

function onPointerOver(event: PointerEvent) {
  if (event.pointerType === 'touch') return;
  lastPointer = { x: event.clientX, y: event.clientY };
  const owner = findTooltipOwner(event.target);
  if (!owner) {
    hideAndRestore();
    return;
  }
  if (suppressedAfterPress) {
    if (owner === suppressedAfterPress.owner) {
      if (Math.hypot(event.clientX - suppressedAfterPress.x, event.clientY - suppressedAfterPress.y) <= 4) {
        return;
      }
    }
    suppressedAfterPress = null;
  }
  armTooltip(owner);
}

function onPointerMove(event: PointerEvent) {
  if (event.pointerType === 'touch') return;
  lastPointer = { x: event.clientX, y: event.clientY };
  if (suppressedAfterPress) {
    if (Math.hypot(event.clientX - suppressedAfterPress.x, event.clientY - suppressedAfterPress.y) > 4) {
      const currentOwner = findTooltipOwner(event.target);
      const wasSuppressedOwner = currentOwner === suppressedAfterPress.owner;
      suppressedAfterPress = null;
      if (wasSuppressedOwner && currentOwner) {
        armTooltip(currentOwner);
        return;
      }
    }
  }
  if (visible.value && activeOwner && activeOwner.isConnected) {
    if (activeOwner.getBoundingClientRect().width > 240) {
      updatePosition();
    }
  }
}

function onPointerOut(event: PointerEvent) {
  if (!activeOwner) return;
  const related = event.relatedTarget as Node | null;
  if (related && activeOwner.contains(related)) return;
  if (!related || !findTooltipOwner(related)) {
    hideAndRestore();
  }
}

function onPointerDown(event: PointerEvent) {
  const owner = activeOwner ?? findTooltipOwner(event.target);
  hideAndRestore();
  if (owner) {
    suppressedAfterPress = { owner, x: event.clientX, y: event.clientY };
  }
}

function onClick() {
  hideAndRestore();
}

function onKeyDown() {
  hideAndRestore();
}

function onScrollOrResize() {
  hideAndRestore();
}

onMounted(() => {
  document.addEventListener('pointerover', onPointerOver, true);
  document.addEventListener('pointermove', onPointerMove, true);
  document.addEventListener('pointerout', onPointerOut, true);
  document.addEventListener('pointerdown', onPointerDown, true);
  document.addEventListener('click', onClick, true);
  document.addEventListener('keydown', onKeyDown, true);
  document.addEventListener('scroll', onScrollOrResize, true);
  document.addEventListener('wheel', onScrollOrResize, { passive: true, capture: true });
  window.addEventListener('blur', onScrollOrResize);
  window.addEventListener('resize', onScrollOrResize);
});

onBeforeUnmount(() => {
  hideAndRestore();
  document.removeEventListener('pointerover', onPointerOver, true);
  document.removeEventListener('pointermove', onPointerMove, true);
  document.removeEventListener('pointerout', onPointerOut, true);
  document.removeEventListener('pointerdown', onPointerDown, true);
  document.removeEventListener('click', onClick, true);
  document.removeEventListener('keydown', onKeyDown, true);
  document.removeEventListener('scroll', onScrollOrResize, true);
  document.removeEventListener('wheel', onScrollOrResize, true);
  window.removeEventListener('blur', onScrollOrResize);
  window.removeEventListener('resize', onScrollOrResize);
});
</script>

<template>
  <Teleport :to="portalTarget">
    <div
      v-if="visible"
      ref="tooltipEl"
      class="celtic-tooltip"
      :class="{ 'is-ready': positioned, 'is-multiline': lines.length > 1 }"
      :data-placement="position.placement"
      role="tooltip"
      popover="manual"
      :style="tooltipStyle"
    >
      <div class="celtic-tooltip-frame">
        <span class="celtic-tooltip-arrow" aria-hidden="true" />
        <span class="celtic-tooltip-corners" aria-hidden="true">
          <i v-for="corner in CORNER_KEYS" :key="corner" :class="corner" />
        </span>
        <div class="celtic-tooltip-body">
          <template v-if="lines.length <= 1">
            <span class="celtic-tooltip-line">{{ lines[0] ?? '' }}</span>
          </template>
          <template v-else>
            <span class="celtic-tooltip-heading">{{ lines[0] }}</span>
            <span class="celtic-tooltip-divider" aria-hidden="true" />
            <span v-for="(line, index) in lines.slice(1)" :key="index" class="celtic-tooltip-line">{{ line }}</span>
          </template>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.celtic-tooltip {
  --tooltip-border: color-mix(in srgb, var(--element-geo-primary) 82%, var(--neutral-line));
  --tooltip-surface-top: var(--neutral-surface);
  --tooltip-surface-bottom: color-mix(in srgb, var(--element-geo-light) 36%, var(--neutral-surface));
  position: fixed;
  inset: auto;
  right: auto;
  bottom: auto;
  z-index: 1200;
  width: max-content;
  max-width: none;
  height: auto;
  margin: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--neutral-ink);
  overflow: visible;
  pointer-events: none;
  user-select: none;
  opacity: 0;
  transform: translateY(3px);
  transition: opacity 120ms ease, transform 120ms ease;
}

.celtic-tooltip[data-placement='bottom'] {
  transform: translateY(-3px);
}

.celtic-tooltip.is-ready {
  opacity: 1;
  transform: translateY(0);
}

.celtic-tooltip-frame {
  position: relative;
  box-sizing: border-box;
  min-width: 64px;
  max-width: min(340px, calc(100vw - 24px));
  padding: 6px 14px;
  border: 1px solid var(--tooltip-border);
  border-radius: 9px;
  background: linear-gradient(180deg, var(--tooltip-surface-top) 0%, var(--tooltip-surface-bottom) 100%);
  box-shadow:
    inset 0 0 0 2px color-mix(in srgb, var(--element-geo-light) 58%, transparent),
    0 10px 26px color-mix(in srgb, var(--neutral-ink) 16%, transparent),
    0 2px 6px color-mix(in srgb, var(--element-geo-deep) 10%, transparent);
}

.celtic-tooltip-frame::before {
  content: '';
  position: absolute;
  inset: 4px;
  z-index: 1;
  border-radius: 5px;
  border: 1px solid color-mix(in srgb, var(--element-geo-primary) 26%, transparent);
  pointer-events: none;
}

.celtic-tooltip-corners {
  position: absolute;
  inset: 2px;
  z-index: 1;
  pointer-events: none;
}

.celtic-tooltip-corners i {
  position: absolute;
  width: 18px;
  height: 18px;
  background: var(--element-geo-primary);
  mask: url('../../../../../assets/ui/ornaments/celtic-tooltip-corner.svg') center / contain no-repeat;
  opacity: 0.85;
}

.celtic-tooltip-corners .top-left {
  top: 0;
  left: 0;
}

.celtic-tooltip-corners .top-right {
  top: 0;
  right: 0;
  transform: rotate(90deg);
}

.celtic-tooltip-corners .bottom-right {
  bottom: 0;
  right: 0;
  transform: rotate(180deg);
}

.celtic-tooltip-corners .bottom-left {
  bottom: 0;
  left: 0;
  transform: rotate(270deg);
}

.celtic-tooltip-arrow {
  position: absolute;
  left: var(--tooltip-arrow-x, 50%);
  z-index: 0;
  box-sizing: border-box;
  width: 10px;
  height: 10px;
  transform: translateX(-50%) rotate(45deg);
  pointer-events: none;
}

.celtic-tooltip[data-placement='top'] .celtic-tooltip-arrow {
  bottom: -5.5px;
  background: var(--tooltip-surface-bottom);
  border-right: 1px solid var(--tooltip-border);
  border-bottom: 1px solid var(--tooltip-border);
}

.celtic-tooltip[data-placement='bottom'] .celtic-tooltip-arrow {
  top: -5.5px;
  background: var(--tooltip-surface-top);
  border-left: 1px solid var(--tooltip-border);
  border-top: 1px solid var(--tooltip-border);
}

.celtic-tooltip-body {
  position: relative;
  z-index: 2;
  display: grid;
  gap: 2px;
  font-family: var(--font-ui);
  font-size: var(--font-body, 14px);
  font-weight: 500;
  line-height: 1.35;
  color: var(--neutral-ink);
  overflow-wrap: anywhere;
  font-variant-numeric: tabular-nums;
}

.celtic-tooltip-heading {
  font-weight: 700;
  color: var(--element-geo-deep);
}

.celtic-tooltip-divider {
  position: relative;
  display: block;
  height: 1px;
  margin: 1px 0;
  background: linear-gradient(
    90deg,
    transparent 0%,
    color-mix(in srgb, var(--element-geo-primary) 45%, transparent) 30%,
    color-mix(in srgb, var(--element-geo-primary) 45%, transparent) 70%,
    transparent 100%
  );
}

.celtic-tooltip-divider::after {
  content: '';
  position: absolute;
  top: 50%;
  left: 50%;
  width: 4px;
  height: 4px;
  background: var(--element-geo-primary);
  transform: translate(-50%, -50%) rotate(45deg);
  opacity: 0.72;
}

.celtic-tooltip-line {
  display: block;
}

@media (prefers-reduced-motion: reduce) {
  .celtic-tooltip {
    transition: none;
    transform: none;
  }
}
</style>
