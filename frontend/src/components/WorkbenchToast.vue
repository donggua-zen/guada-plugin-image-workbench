<template>
  <Transition name="iw-toast">
    <div v-if="message" class="iw-toast" :class="{ 'is-error': type === 'error' }" role="status">
      <span class="iw-toast-dot"></span>
      <span>{{ message }}</span>
    </div>
  </Transition>
</template>

<script setup lang="ts">
defineProps<{
  message: string;
  type?: "info" | "success" | "error";
}>();
</script>

<style scoped>
.iw-toast-enter-active,
.iw-toast-leave-active {
  transition: opacity 0.18s ease, transform 0.18s ease;
}
.iw-toast-enter-from,
.iw-toast-leave-to {
  opacity: 0;
  transform: translate(-50%, 8px);
}
</style>
