<script setup lang="ts">
import '../../styles/domain-library.css';
</script>

<template>
  <span class="library-corner-ornaments" aria-hidden="true">
    <i v-for="corner in ['top-left', 'top-right', 'bottom-right', 'bottom-left']" :key="corner" :class="corner" />
  </span>
</template>
