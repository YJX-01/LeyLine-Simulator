<script setup lang="ts">
/**
 * Corner overlay badge for icon cards (constellation rank, weapon refinement, level).
 * Maps `small` to `data-ui-badge="mini"` vs `"normal"`, with optional transparent chrome.
 */
defineProps<{ small?:boolean; transparent?:boolean }>();
</script>
<template><span class="corner-badge" :class="{transparent}" :data-ui-badge="small ? 'mini' : 'normal'"><slot /></span></template>
