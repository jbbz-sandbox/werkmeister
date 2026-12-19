<!-- The home hero (SW-1500): drawn from the site tokens, so one drawing serves day and night. -->
<template>
  <figure class="crane w9r-frame">
    <!-- The ticket tag is HTML, not SVG text: scaled into the hero, drawing text drops under the guide's 11px. -->
    <figcaption><span>Site plan</span><span class="tag">L3 · checkout-retry</span></figcaption>
    <div class="paper">
      <svg
        viewBox="0 0 560 400"
        role="img"
        aria-label="A crane on a job site: two floors are done and a third is going up in steel, tagged L3 · checkout-retry. Workers in hard hats, scaffolding, and a site fence with a notice board."
      >
        <polygon class="flood" points="516,96 360,372 556,372" />
        <g class="floor">
          <rect x="150" y="280" width="240" height="44" />
          <rect x="150" y="236" width="240" height="44" />
          <rect x="150" y="324" width="240" height="48" />
        </g>
        <g class="window">
          <rect v-for="x in windows" :key="`a${x}`" :x="x" y="296" width="18" height="14" />
          <rect v-for="x in windows" :key="`b${x}`" :x="x" y="252" width="18" height="14" />
        </g>
        <g class="steel"><path d="M152 236 V184 M230 236 V184 M310 236 V184 M388 236 V184 M150 186 H310" /></g>
        <g class="brace"><path d="M152 236 L230 186 M310 236 L388 186" /><path d="M152 184 V164 M230 184 V164" class="dash" /></g>
        <rect class="ticket" x="150" y="186" width="80" height="8" />
        <g class="scaffold">
          <path d="M120 372 V200 M140 372 V200" />
          <path v-for="y in rungs" :key="y" :d="`M116 ${y} H144`" />
        </g>
        <g class="crane-line">
          <path d="M516 372 V40 M534 372 V40" />
          <path d="M516 372 L534 348 L516 324 L534 300 L516 276 L534 252 L516 228 L534 204 L516 180 L534 156 L516 132 L534 108 L516 84 L534 60" />
          <path d="M150 40 H556 M150 54 H556" />
          <path d="M160 54 L174 40 L188 54 L202 40 L216 54 L230 40 L244 54 L258 40 L272 54 L286 40 L300 54 L314 40 L328 54 L342 40 L356 54 L370 40 L384 54 L398 40 L412 54 L426 40 L440 54" />
          <path d="M525 40 V10 L150 40 M525 10 L556 40" />
        </g>
        <rect class="cab" x="538" y="54" width="18" height="26" />
        <rect class="hivis" x="296" y="56" width="22" height="10" />
        <path class="rope" d="M307 66 V100 M307 100 L262 112 M307 100 L352 112" />
        <g class="ticket">
          <rect x="248" y="112" width="118" height="7" />
          <rect x="248" y="127" width="118" height="7" />
          <rect x="304" y="118" width="6" height="10" />
        </g>
        <path class="tagline dash" d="M366 124 Q300 150 286 160" />
        <g class="worker"><path d="M286 186 v-18 M286 172 l-8 6 M286 172 l9 -12" /><path d="M200 186 v-18 M200 172 l-8 6 M200 172 l8 6" /></g>
        <g class="hat"><path d="M279 163 a7 7 0 0 1 14 0 z" /><path d="M193 163 a7 7 0 0 1 14 0 z" /></g>
        <rect class="ground" x="0" y="340" width="560" height="32" />
        <path class="tape" d="M0 340 H560" />
        <g class="notice">
          <rect class="board" x="16" y="304" width="132" height="56" />
          <rect class="head" x="16" y="304" width="132" height="27" />
          <!-- 18 units: at the smallest side-by-side scale (~0.63, 960px) that is 11.3px. -->
          <text x="82" y="323">SITE NOTICE</text>
          <text x="82" y="352">HARD HATS</text>
        </g>
        <path class="base" d="M0 372 H560" />
      </svg>
    </div>
  </figure>
</template>

<script setup>
const windows = [170, 204, 238, 272, 306, 340];
const rungs = [372, 348, 324, 300, 276, 252, 228, 204];
</script>

<style scoped>
.crane {
  margin: 0;
  border: 1px solid var(--vp-c-divider);
  border-radius: 4px;
  background: var(--vp-c-bg-alt);
}
figcaption {
  display: flex;
  justify-content: space-between;
  padding: 12px 18px;
  border-bottom: 1px solid var(--vp-c-divider);
  font-family: var(--vp-font-family-mono);
  font-size: 12px;
  color: var(--vp-c-text-2);
}
.paper {
  padding: 12px;
  background-image:
    linear-gradient(var(--w9r-grid) 1px, transparent 1px),
    linear-gradient(90deg, var(--w9r-grid) 1px, transparent 1px);
  background-size: 24px 24px;
}
svg {
  display: block;
  width: 100%;
  height: auto;
}
.flood {
  fill: var(--w9r-button-bg);
  opacity: 0.07;
}
.floor rect,
.cab {
  fill: var(--w9r-sheet-panel);
  stroke: var(--w9r-ink);
  stroke-width: 1.5;
}
.window rect {
  fill: var(--w9r-ink);
  opacity: 0.35;
}
.steel path {
  stroke: var(--w9r-ink);
  stroke-width: 2.5;
}
.brace path,
.scaffold path {
  stroke: var(--w9r-ink-muted);
  stroke-width: 1.2;
  fill: none;
}
.dash {
  stroke-dasharray: 3 3;
}
.ticket rect,
rect.ticket {
  fill: var(--vp-c-brand-1);
}
.crane-line path,
.worker path {
  stroke: var(--w9r-ink);
  stroke-width: 2;
  fill: none;
  stroke-linecap: round;
}
.hivis {
  fill: var(--w9r-button-bg);
}
/* Orange marks people (decision 2). */
.hat path {
  fill: var(--w9r-hot);
}
.rope {
  stroke: var(--w9r-ink);
  stroke-width: 1.3;
  fill: none;
}
.tagline {
  stroke: var(--w9r-ink-muted);
  stroke-width: 1;
  fill: none;
}
.ground {
  fill: var(--w9r-sheet-panel);
  stroke: var(--w9r-ink-muted);
}
.tape {
  stroke: var(--w9r-caution-a);
  stroke-width: 4;
  stroke-dasharray: 14 14;
}
.base {
  stroke: var(--w9r-ink-muted);
}
.notice .board {
  fill: var(--w9r-sheet);
  stroke: var(--w9r-ink-muted);
}
.notice .head {
  fill: var(--w9r-hot);
}
figcaption .tag {
  color: var(--vp-c-brand-1);
  font-weight: 500;
}
text {
  font-family: var(--vp-font-family-mono);
  font-size: 18px;
}
.notice text {
  fill: var(--w9r-ink);
  text-anchor: middle;
}
.notice text:first-of-type {
  fill: var(--w9r-sheet);
  font-weight: 500;
}
/* Scaled down on a phone the notice would drop under 11px: show fewer, not smaller (guide § Drawings). */
@media (max-width: 640px) {
  .notice text {
    display: none;
  }
}
</style>
