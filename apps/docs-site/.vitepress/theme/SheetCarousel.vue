<!-- The Architecture page hero (SW-1500): the reader drives it; it never moves on its own (guide § Principles 4). -->
<script setup>
import { withBase } from "vitepress";
import { nextTick, ref } from "vue";
import SheetCover from "./SheetCover.vue";
import SheetFloorPlan from "./SheetFloorPlan.vue";
import SheetSection from "./SheetSection.vue";

const sheets = [
  { id: "G-001", name: "Cover sheet", drawing: SheetCover },
  { id: "A-101", name: "Floor plan", drawing: SheetFloorPlan },
  { id: "A-301", name: "Building section", drawing: SheetSection },
];
const links = [
  {
    title: "Topology",
    line: "What runs where, with and without Kubernetes",
    link: "/docs/topology",
  },
  {
    title: "Routing",
    line: "How Caddy sends a request to the right bay",
    link: "/docs/werkmeister-architecture#1-reverse-proxy-caddy",
  },
  { title: "The gates", line: "Where the agent stops for a person", link: "/docs/pillars/gates" },
];
const current = ref(0);
const tabs = ref([]);

const go = (n) => {
  current.value = (n + sheets.length) % sheets.length;
};
// Arrow keys move between tabs while a tab has focus (roving tabindex, WAI-ARIA tabs pattern).
const onKey = async (e) => {
  const moves = {
    ArrowLeft: current.value - 1,
    ArrowRight: current.value + 1,
    Home: 0,
    End: sheets.length - 1,
  };
  if (!(e.key in moves)) return;
  e.preventDefault();
  go(moves[e.key]);
  await nextTick();
  tabs.value[current.value]?.focus();
};
</script>

<template>
  <section class="sheet-carousel" aria-roledescription="carousel" aria-label="Drawing set">
    <div class="bar">
      <div role="tablist" aria-label="Sheets" class="tabs" @keydown="onKey">
        <button
          v-for="(sheet, n) in sheets"
          :id="`sheet-tab-${sheet.id}`"
          :key="sheet.id"
          ref="tabs"
          type="button"
          role="tab"
          :aria-selected="n === current"
          aria-controls="sheet-panel"
          :tabindex="n === current ? 0 : -1"
          @click="go(n)"
        >
          <span class="num">{{ sheet.id }}</span> {{ sheet.name }}
        </button>
      </div>
      <div class="nav">
        <span class="count">{{ current + 1 }} / {{ sheets.length }}</span>
        <button type="button" class="arrow" aria-label="Previous sheet" @click="go(current - 1)">‹</button>
        <button type="button" class="arrow" aria-label="Next sheet" @click="go(current + 1)">›</button>
      </div>
    </div>
    <div id="sheet-panel" role="tabpanel" class="panel" :aria-labelledby="`sheet-tab-${sheets[current].id}`">
      <div class="sheet w9r-frame">
        <component :is="sheets[current].drawing" />
      </div>
    </div>
    <nav class="links" aria-label="Architecture topics">
      <a v-for="l in links" :key="l.title" :href="withBase(l.link)">
        <span class="title">{{ l.title }}</span>
        <span class="line">{{ l.line }}</span>
      </a>
    </nav>
  </section>
</template>

<style scoped>
.sheet-carousel {
  margin: 24px 0 40px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 4px;
  background: var(--vp-c-bg-alt);
}
.bar {
  display: flex;
  align-items: center;
  border-bottom: 1px solid var(--vp-c-divider);
}
.tabs {
  display: flex;
  min-width: 0;
  overflow-x: auto;
}
[role="tab"] {
  min-height: 44px;
  padding: 0 16px;
  border-bottom: 3px solid transparent;
  color: var(--vp-c-text-2);
  font-size: 14px;
  white-space: nowrap;
}
[role="tab"]:hover {
  color: var(--vp-c-text-1);
  border-bottom-color: var(--vp-c-divider);
}
[role="tab"][aria-selected="true"] {
  color: var(--vp-c-text-1);
  border-bottom-color: var(--vp-c-brand-1);
  background: var(--vp-c-bg);
}
.num {
  font-family: var(--vp-font-family-mono);
  font-size: 12px;
}
[aria-selected="true"] .num {
  color: var(--vp-c-brand-1);
}
.nav {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
  padding: 0 12px;
}
.count {
  font-family: var(--vp-font-family-mono);
  font-size: 12px;
  color: var(--vp-c-text-2);
  white-space: nowrap;
}
.arrow {
  width: 44px;
  height: 44px;
  border: 1px solid var(--vp-c-border);
  border-radius: 5px;
  color: var(--vp-c-text-1);
  font-size: 20px;
  line-height: 1;
}
.arrow:hover {
  background: var(--vp-c-bg);
  border-color: var(--vp-c-text-1);
}
.panel {
  padding: 16px;
}
.sheet {
  aspect-ratio: 16 / 10;
}
/* Sheet text, sized for the guide's 11px at display size: the 1280-unit sheets show at ~0.44 (960px, with the sidebar)
   to ~0.51, so labels are 26 units; on a phone (~0.186 at 320px) only the 60-unit sheet title and number stay (11.1px). */
.sheet :deep(svg) {
  display: block;
  width: 100%;
  height: auto;
  font-family: var(--vp-font-family-mono);
}
.sheet :deep(text) {
  fill: var(--w9r-ink);
  font-size: 26px;
}
.sheet :deep(.m) {
  fill: var(--w9r-ink-muted);
}
.sheet :deep(.hot) {
  fill: var(--w9r-hot);
}
.sheet :deep(.acc) {
  fill: var(--vp-c-brand-1);
}
.sheet :deep(.head),
.sheet :deep(.big) {
  font-family: var(--vp-font-family-base);
  font-weight: 700;
}
.sheet :deep(.big) {
  font-size: 60px;
}
@media (max-width: 640px) {
  .sheet :deep(text:not(.big)) {
    display: none;
  }
}
.links {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 16px;
  padding: 0 16px 16px;
}
.links a {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-top: 12px;
  border-top: 2px solid var(--vp-c-text-1);
  color: var(--vp-c-text-1);
  text-decoration: none;
}
.links .title {
  font-weight: 600;
}
.links .line {
  color: var(--vp-c-text-2);
  font-size: 14px;
}
.links a:hover .title {
  color: var(--vp-c-brand-1);
}
@media (max-width: 760px) {
  .links {
    grid-template-columns: 1fr;
  }
}
</style>
