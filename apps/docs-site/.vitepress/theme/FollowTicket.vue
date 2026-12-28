<!-- Home: one ticket through its stages. The reader picks the stage; nothing moves on its own (SW-1509). -->
<script setup>
import { withBase } from "vitepress";
import { computed } from "vue";
import { STAGES } from "../../home-sections.mjs";
import NeedsYou from "./NeedsYou.vue";
import { useTabs } from "./tabs.mjs";

const { current, tabs, go, onKey } = useTabs(STAGES.length);
const stage = computed(() => STAGES[current.value]);
</script>

<template>
  <section class="follow-ticket" aria-labelledby="follow-a-ticket">
    <p class="w9r-kicker">One ticket: checkout-retry</p>
    <h2 id="follow-a-ticket">Follow a ticket.</h2>
    <div class="board">
      <div role="tablist" aria-label="Stages" class="tabs" @keydown="onKey">
        <button
          v-for="(s, n) in STAGES"
          :id="`stage-tab-${n}`"
          :key="s.name"
          ref="tabs"
          type="button"
          role="tab"
          :aria-selected="n === current"
          aria-controls="stage-panel"
          :tabindex="n === current ? 0 : -1"
          @click="go(n)"
        >
          <span class="num">{{ n + 1 }}</span> {{ s.name }}
        </button>
      </div>
      <div id="stage-panel" role="tabpanel" class="panel" :aria-labelledby="`stage-tab-${current}`">
        <div class="what">
          <h3>{{ stage.title }}</h3>
          <p>{{ stage.body }}</p>
        </div>
        <dl>
          <div><dt>Stage folder</dt><dd>{{ stage.folder }}</dd></div>
          <div><dt>Writes</dt><dd>{{ stage.writes }}</dd></div>
          <div><dt>Issue</dt><dd>{{ stage.issue }}</dd></div>
        </dl>
        <div class="gate">
          <div class="w9r-caution" aria-hidden="true"></div>
          <p><span class="label">Gate</span> {{ stage.gate }} <NeedsYou /></p>
        </div>
      </div>
    </div>
    <p class="note">
      An autonomous run checks its own stages, and you review on the pull request.
      <a :href="withBase('/docs/icm-workflows')">Every stage, step by step</a>
    </p>
  </section>
</template>

<style scoped>
.follow-ticket {
  max-width: 1152px;
  margin: 64px auto 0;
  padding: 0 64px;
}
h2 {
  margin: 0 0 24px;
  font-size: 40px;
  font-weight: 700;
  letter-spacing: -0.05em;
  line-height: 1.1;
}
.board {
  border: 1px solid var(--vp-c-divider);
  border-radius: 4px;
  background: var(--vp-c-bg-alt);
}
.tabs {
  display: flex;
  overflow-x: auto;
  border-bottom: 1px solid var(--vp-c-divider);
}
[role="tab"] {
  flex: 1 0 auto;
  min-height: 44px;
  padding: 0 16px;
  border-bottom: 3px solid transparent;
  color: var(--vp-c-text-2);
  font-size: 15px;
  text-align: left;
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
/* The tab row scrolls, so an outline outside the button would be cut off. */
[role="tab"]:focus-visible {
  outline-offset: -4px;
}
.num {
  font-family: var(--vp-font-family-mono);
  font-size: 12px;
}
[aria-selected="true"] .num {
  color: var(--vp-c-brand-1);
}
.panel {
  display: grid;
  grid-template-columns: minmax(0, 3fr) minmax(0, 2fr);
  gap: 24px 48px;
  padding: 32px;
}
h3 {
  font-size: 22px;
  font-weight: 700;
  letter-spacing: -0.03em;
  line-height: 1.25;
}
.what p {
  margin-top: 12px;
  color: var(--vp-c-text-2);
  line-height: 1.6;
}
/* Room for the longest stage, so the gate and the page below don't jump between tabs. */
@media (min-width: 961px) {
  .what {
    min-height: 150px;
  }
}
dl > div {
  display: grid;
  grid-template-columns: 104px minmax(0, 1fr);
  gap: 16px;
  padding: 10px 0;
  border-top: 1px solid var(--vp-c-divider);
}
dt {
  color: var(--vp-c-text-2);
  font-size: 14px;
}
dd {
  margin: 0;
  font-family: var(--vp-font-family-mono);
  font-size: 14px;
  overflow-wrap: anywhere;
}
.gate {
  grid-column: 1 / -1;
}
.w9r-caution {
  height: 8px;
}
.gate p {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 16px;
  padding: 12px 16px;
  background: var(--vp-c-bg);
}
.label {
  color: var(--w9r-hot);
  font-family: var(--vp-font-family-mono);
  font-size: 13px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}
.gate :deep(.needs-you) {
  margin-left: auto;
}
.note {
  margin-top: 16px;
  color: var(--vp-c-text-2);
  font-size: 15px;
}
.note a {
  color: var(--vp-c-brand-1);
  text-decoration: underline;
}
@media (max-width: 760px) {
  .follow-ticket {
    padding: 0 20px;
  }
  h2 {
    font-size: 32px;
  }
  .panel {
    grid-template-columns: minmax(0, 1fr);
    padding: 20px;
  }
  .gate :deep(.needs-you) {
    margin-left: 0;
  }
}
</style>
