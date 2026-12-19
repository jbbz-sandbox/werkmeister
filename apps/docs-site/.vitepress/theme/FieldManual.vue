<script setup>
import { withBase } from "vitepress";

const rows = [
  {
    icon: "$_",
    title: "Quick start",
    line: "From machine setup to your first ticket",
    link: "/docs/quick-start",
  },
  {
    icon: ">_",
    title: "CLI reference",
    line: "Workspace, session and pull request commands",
    link: "/docs/cli-reference",
  },
  {
    icon: "{ }",
    title: "SDK reference",
    line: "Use Werkmeister from your own tools",
    link: "/sdk/",
  },
];
</script>

<template>
  <section class="field-manual" aria-labelledby="field-manual">
    <p class="w9r-kicker" id="field-manual">Field manual</p>
    <a v-for="row in rows" :key="row.link" class="row" :href="withBase(row.link)">
      <span class="icon" aria-hidden="true">{{ row.icon }}</span>
      <span class="title">{{ row.title }}</span>
      <span class="line">{{ row.line }}</span>
    </a>
  </section>
</template>

<style scoped>
.field-manual {
  max-width: 1152px;
  margin: 48px auto 0;
  padding: 0 64px;
}
.row {
  display: grid;
  grid-template-columns: 44px 1fr;
  column-gap: 16px;
  align-items: center;
  padding: 16px 0;
  border-top: 1px solid var(--vp-c-divider);
  color: var(--vp-c-text-1);
  text-decoration: none;
}
.icon {
  grid-row: span 2;
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  border: 1px solid var(--vp-c-border);
  border-radius: 4px;
  color: var(--vp-c-brand-1);
  font-family: var(--vp-font-family-mono);
  font-size: 14px;
}
.title {
  font-weight: 600;
}
.line {
  color: var(--vp-c-text-2);
  font-size: 14px;
}
.row:hover .title {
  color: var(--vp-c-brand-1);
}
@media (max-width: 760px) {
  .field-manual {
    padding: 0 20px;
  }
}
</style>
