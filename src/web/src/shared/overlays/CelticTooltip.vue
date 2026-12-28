<script setup lang="ts">
/**
 * Global hover tooltip intercepting native `title` attributes across the document (excluding touch).
 * - Stashes and strips the owner + ancestor `title` chain while active to suppress browser tooltips,
 *   restoring them on hide/unmount and watching dynamic attribute updates via `MutationObserver`.
 * - Renders inside the topmost open `<dialog>` (or `body`) with `popover="manual"` in the top layer.
 * - Uses a shorter warm delay when moving rapidly between triggers and suppresses reopen after press
 *   until the pointer moves past 4px or hovers another tooltip owner.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import {
  computeTooltipPosition,
  shouldShowTooltip,
  type TooltipPoint,
  type TooltipPosition,
} from './tooltip-geometry';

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
  // Guard against re-entrancy when our own stash/restore mutates `title`.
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
  // Discard stale async ticks if hover moved or hid before teleport/layout finished.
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
