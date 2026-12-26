<script setup lang="ts">
defineProps<{ small?:boolean; transparent?:boolean }>();
</script>
<template><span class="corner-badge" :class="{transparent}" :data-ui-badge="small ? 'mini' : 'normal'"><slot /></span></template>
