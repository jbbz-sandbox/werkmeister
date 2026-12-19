<script setup>
defineProps({
  label: { type: String, required: true },
  steps: { type: Array, required: true },
});
</script>

<template>
  <ol class="flow" :aria-label="label">
    <li v-for="step in steps" :key="step.label" :class="{ gate: step.gate }">
      <strong>{{ step.label }}</strong>
      <span v-if="step.note" class="note">{{ step.note }}</span>
      <!-- docs/icm-workflows.md names this label: keep its words. -->
      <em v-if="step.gate" class="ask">you're asked</em>
    </li>
  </ol>
</template>

<style scoped>
/* Theme variables only, so the light/dark toggle restyles it with no filter. */
.flow {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem 0;
  list-style: none;
  margin: 1rem 0 1.5rem;
  padding: 0;
}
.flow li {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  margin: 0;
  padding: 0.4rem 0.75rem;
  border: 1px solid var(--vp-c-divider);
  border-radius: 4px;
  background: var(--vp-c-bg-alt);
  color: var(--vp-c-text-1);
}
.flow li + li {
  margin-left: 1.75rem;
}
.flow li + li::before {
  /* Empty alt text: screen readers already hear an ordered list. */
  content: "→" / "";
  position: absolute;
  left: -1.35rem;
  top: 50%;
  transform: translateY(-50%);
  color: var(--vp-c-text-2);
}
.flow .note {
  font-size: 0.8em;
  color: var(--vp-c-text-2);
}
/* A gate: caution tape over the box, and a badge in the colour that means a person. */
.flow li.gate {
  padding-top: calc(0.4rem + 10px);
}
.flow li.gate::after {
  content: "";
  position: absolute;
  inset: 0 0 auto;
  height: 10px;
  border-radius: 3px 3px 0 0;
  background: repeating-linear-gradient(-45deg, var(--w9r-caution-a) 0 7px, var(--w9r-caution-b) 7px 14px);
}
.flow .ask {
  margin-top: 4px;
  padding: 1px 6px;
  border: 1px solid var(--w9r-hot);
  border-radius: 3px;
  color: var(--w9r-hot);
  font-family: var(--vp-font-family-mono);
  font-size: 11px;
  font-style: normal;
  font-weight: 500;
  letter-spacing: 0.04em;
}
</style>
