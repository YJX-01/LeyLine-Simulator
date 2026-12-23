<script setup lang="ts">
withDefaults(defineProps<{characterName:string;name?:string;truncateName?:boolean;preferred?:boolean}>(), { preferred: undefined });
</script>
<template>
  <h3 class="configuration-title" :class="{ truncated: truncateName }">
    <span>{{ characterName }}</span>
    <span v-if="preferred!==undefined" class="configuration-kind" :class="preferred?'preferred':'alternate'">{{ preferred?'首选':'备选' }}</span>
    <span v-if="name" class="configuration-name">{{ name }}</span>
  </h3>
</template>
