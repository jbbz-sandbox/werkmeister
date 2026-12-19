<script setup>
import { onBeforeUnmount, onMounted, ref } from "vue";
import { pickInitial, readChoice, remember, SURFACES } from "../../surface-choice.mjs";

const props = defineProps({ surfaces: { type: Array, required: true } });
const label = Object.fromEntries(SURFACES);
const active = ref(props.surfaces[0]);

// Touching `localStorage` itself throws when storage is blocked, so it is read inside a guard.
const storage = () => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};
const onPick = (e) => {
  if (props.surfaces.includes(e.detail)) active.value = e.detail;
};
function pick(id) {
  active.value = id;
  const s = storage();
  if (s) remember(s, id);
  window.dispatchEvent(new CustomEvent("werkmeister-surface", { detail: id }));
}

// Storage is read after mount only, so the server render and hydration both show the first tab.
onMounted(() => {
  const s = storage();
  active.value = pickInitial(props.surfaces, s && readChoice(s));
  window.addEventListener("werkmeister-surface", onPick);
});
onBeforeUnmount(() => window.removeEventListener("werkmeister-surface", onPick));
</script>

<template>
  <div class="vp-code-group surface-tabs">
    <div class="tabs" role="tablist">
      <button
        v-for="id in surfaces"
        :key="id"
        type="button"
        role="tab"
        :aria-selected="active === id"
        :class="{ active: active === id }"
        @click="pick(id)"
      >
        {{ label[id] ?? id }}
      </button>
    </div>
    <div v-for="id in surfaces" v-show="active === id" :key="id" role="tabpanel" class="panel">
      <slot :name="id" />
    </div>
  </div>
</template>

<style scoped>
/* VitePress styles code-group tabs as label/input pairs; buttons need the label look restated. */
.tabs button {
  position: relative;
  padding: 0 12px;
  line-height: 48px;
  font-size: 14px;
  font-weight: 500;
  color: var(--vp-code-tab-text-color);
  white-space: nowrap;
  background: none;
  border: 0;
  cursor: pointer;
}
.tabs button:hover {
  color: var(--vp-code-tab-hover-text-color);
}
.tabs button.active {
  color: var(--vp-code-tab-active-text-color);
  box-shadow: inset 0 -2px var(--vp-code-tab-active-bar-color);
}
.panel {
  padding: 0 16px;
  border-radius: 0 0 8px 8px;
  background: var(--vp-c-bg-soft);
  overflow: hidden;
}
</style>
