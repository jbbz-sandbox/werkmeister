<!-- Stands in for VitePress's VPSwitchAppearance (aliased in config.mjs): the guide labels the current mode. -->
<script setup>
import { useData } from "vitepress";
import { computed, inject } from "vue";

const { isDark, theme } = useData();
const toggle = inject("toggle-appearance", () => {
  isDark.value = !isDark.value;
});
const title = computed(() =>
  isDark.value ? theme.value.lightModeSwitchTitle : theme.value.darkModeSwitchTitle,
);
</script>

<template>
  <button type="button" class="mode-toggle" :title="title" @click="toggle">
    <span class="dot" aria-hidden="true"></span>
    <ClientOnly>{{ isDark ? "Night shift" : "Site by day" }}</ClientOnly>
  </button>
</template>

<style scoped>
.mode-toggle {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 44px;
  padding: 0 12px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 5px;
  color: var(--vp-c-text-1);
  font-family: var(--vp-font-family-mono);
  font-size: 12px;
  letter-spacing: 0.04em;
  white-space: nowrap;
}
.mode-toggle:hover {
  border-color: var(--vp-c-text-1);
  background: var(--vp-c-bg-alt);
}
.dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--vp-c-brand-1);
}
</style>
