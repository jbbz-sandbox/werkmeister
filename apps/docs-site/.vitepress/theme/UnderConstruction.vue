<!-- Every page not yet approved (`approved: true` in its frontmatter), never the home page: a barricade while the docs are reworked. Visual only, clicks pass through. -->
<script setup>
import { useData } from "vitepress";
import { computed } from "vue";
import { showsBarricade } from "../../under-construction.mjs";

const { frontmatter } = useData();
const show = computed(() => showsBarricade(frontmatter.value));
const stripes = [0, 1, 2, 3, 4, 5, 6, 7, 8];
</script>

<template>
  <div v-if="show" class="under-construction" role="note" aria-label="These docs are under construction.">
    <svg viewBox="0 0 480 300" aria-hidden="true">
      <defs>
        <clipPath id="uc-board-top"><rect x="20" y="70" width="440" height="56" rx="6" /></clipPath>
        <clipPath id="uc-board-low"><rect x="40" y="150" width="400" height="44" rx="6" /></clipPath>
      </defs>
      <g class="leg">
        <path d="M80 50 L50 290 M80 50 L110 290 M400 50 L370 290 M400 50 L430 290" />
        <path d="M58 230 H102 M378 230 H422" />
      </g>
      <g class="lamp">
        <rect x="68" y="30" width="24" height="20" rx="4" />
        <rect x="388" y="30" width="24" height="20" rx="4" />
      </g>
      <g clip-path="url(#uc-board-top)">
        <rect class="stripe-b" x="20" y="70" width="440" height="56" />
        <path v-for="i in stripes" :key="`t${i}`" class="stripe-a" :d="`M${i * 56 - 20} 126 L${i * 56 + 8} 70 H${i * 56 + 36} L${i * 56 + 8} 126 Z`" />
      </g>
      <g clip-path="url(#uc-board-low)">
        <rect class="stripe-b" x="40" y="150" width="400" height="44" />
        <path v-for="i in stripes" :key="`l${i}`" class="stripe-a" :d="`M${i * 56} 194 L${i * 56 + 22} 150 H${i * 56 + 50} L${i * 56 + 28} 194 Z`" />
      </g>
      <rect class="edge" x="20" y="70" width="440" height="56" rx="6" />
      <rect class="edge" x="40" y="150" width="400" height="44" rx="6" />
    </svg>
    <p class="sign">Under construction<span>The documentation needs some work.</span></p>
  </div>
</template>

<style scoped>
.under-construction {
  position: fixed;
  inset: 0;
  z-index: 200;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 24px;
  pointer-events: none;
  /* A veil, not a wall: the page still shows through. */
  background: color-mix(in srgb, var(--vp-c-bg) 55%, transparent);
}
svg {
  width: min(520px, 86vw);
  height: auto;
  filter: drop-shadow(0 6px 12px color-mix(in srgb, var(--w9r-ink) 30%, transparent));
}
.leg path {
  fill: none;
  stroke: var(--w9r-ink);
  stroke-width: 10;
  stroke-linecap: round;
}
.lamp rect {
  fill: var(--w9r-hot);
  stroke: var(--w9r-ink);
  stroke-width: 3;
}
.stripe-a {
  fill: var(--w9r-caution-a);
}
.stripe-b {
  fill: var(--w9r-caution-b);
}
.edge {
  fill: none;
  stroke: var(--w9r-caution-b);
  stroke-width: 4;
}
.sign {
  margin: 0;
  padding: 10px 18px;
  border: 2px solid var(--w9r-caution-b);
  border-radius: 6px;
  background: var(--w9r-button-bg);
  color: var(--w9r-button-ink);
  font-family: var(--vp-font-family-mono);
  font-size: 18px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  text-align: center;
}
.sign span {
  display: block;
  font-size: 13px;
  font-weight: 400;
  letter-spacing: 0;
  text-transform: none;
}
</style>
