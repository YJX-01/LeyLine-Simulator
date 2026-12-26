<script setup lang="ts">
import '../../../shared/styles/domain-library.css';

defineProps<{ level: number }>();
const corners = [0, 240, 120];
const corner = 'M12 2Q6.8 9 12 12Q17.2 9 12 2Z';
</script>

<template>
  <svg class="favorite-mark" :class="{ active: level > 0 }" :data-level="level" viewBox="0 0 24 24" aria-hidden="true">
    <g transform="translate(0 2.5)">
      <path
        v-for="(angle, index) in corners"
        :key="angle"
        class="favorite-corner"
        :class="{ filled: level > index }"
        :d="corner"
        :transform="`rotate(${angle} 12 12)`"
      />
    </g>
  </svg>
</template>
