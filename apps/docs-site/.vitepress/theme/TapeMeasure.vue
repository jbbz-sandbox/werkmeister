<!-- Decorative only: the guide rules out a scroll indicator (SW-1500 decision 3). -->
<template>
  <div class="tape-measure" aria-hidden="true"></div>
</template>

<style scoped>
.tape-measure {
  height: 40px;
  border-top: 1px solid var(--vp-c-divider);
  background-image:
    repeating-linear-gradient(90deg, var(--vp-c-text-2) 0 1px, transparent 1px 16px),
    repeating-linear-gradient(90deg, var(--vp-c-text-1) 0 2px, transparent 2px 80px);
  background-size:
    100% 10px,
    100% 18px;
  background-repeat: no-repeat;
}
</style>
