<!-- Orange means a person: the badge beside anything waiting on one (site theme guide § Components). -->
<template>
  <span class="needs-you">
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M3 17h18" /><path d="M5 17a7 7 0 0 1 14 0" /><path d="M10 10V7.5a2 2 0 0 1 4 0V10" />
    </svg>
    <slot>NEEDS YOU</slot>
  </span>
</template>

<style scoped>
.needs-you {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  border: 1px solid var(--w9r-hot);
  border-radius: 3px;
  color: var(--w9r-hot);
  font-family: var(--vp-font-family-mono);
  font-size: 12px;
  font-style: normal;
  font-weight: 500;
  letter-spacing: 0.04em;
  line-height: 1.2;
  white-space: nowrap;
}
svg {
  width: 16px;
  height: 16px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}
</style>
