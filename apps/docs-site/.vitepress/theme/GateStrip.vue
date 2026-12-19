<script setup>
import NeedsYou from "./NeedsYou.vue";
</script>

<template>
  <aside class="gate-strip" aria-label="A gate">
    <div class="w9r-caution" aria-hidden="true"></div>
    <div class="row">
      <span class="label">Gate · a person decides here</span>
      <span class="text">“Should the facet panel collapse on phone widths?” waits for you.</span>
      <NeedsYou />
    </div>
  </aside>
</template>

<style scoped>
.gate-strip {
  margin: 48px 0 0;
}
.w9r-caution {
  height: 10px;
}
.row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px 16px;
  padding: 16px 64px;
  background: var(--vp-c-bg-alt);
  border-bottom: 1px solid var(--vp-c-divider);
}
.label {
  font-family: var(--vp-font-family-mono);
  font-size: 13px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--w9r-hot);
}
.text {
  color: var(--vp-c-text-2);
  font-size: 15px;
}
.row > :last-child {
  margin-left: auto;
}
@media (max-width: 760px) {
  .row {
    padding: 16px 20px;
  }
}
</style>
