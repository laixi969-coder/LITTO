<template>
  <span class="characterLook">
    <img v-if="imageUrl" :src="imageUrl" alt="" loading="lazy" />
    <span>{{ name }}<small v-if="detail">{{ detail }}</small></span>
  </span>
</template>

<script setup lang="ts">
defineProps<{ name: string; imageUrl?: string; detail?: string }>();
</script>

<style scoped lang="scss">
.characterLook {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  img { width: 44px; height: 56px; object-fit: contain; }
  small { display: block; color: var(--studioMuted); }
}
</style>
