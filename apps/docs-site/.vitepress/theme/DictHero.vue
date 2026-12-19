<script setup>
import { useData } from "vitepress";

const { frontmatter } = useData();
// The entry is the Why page's `dict:` frontmatter, rendered in that page's body (SW-1495).
const hero = frontmatter.value.dict;
const headword = hero.name.split("|").join('<span class="bar">|</span>');
</script>

<template>
  <section class="dict" aria-label="Dictionary entry">
    <p class="w9r-kicker">Dictionary</p>
    <p class="heading">
      <span class="name" v-html="headword"></span>
      <span class="dict-head">{{ hero.ipa }} · {{ hero.said }} · <span v-html="hero.grammar"></span></span>
    </p>
    <p class="dict-senses">
      <template v-for="(sense, i) in hero.senses" :key="i">
        <b class="dict-n">{{ i + 1 }}</b> <span v-html="sense"></span>{{ " " }}
      </template>
      <small>[<span v-html="hero.etymology"></span>]</small>
    </p>
    <p v-if="hero.note" class="dict-note" v-html="hero.note"></p>
  </section>
</template>

<style scoped>
.dict {
  margin: 32px 0;
  padding: 24px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 4px;
  background: var(--vp-c-bg-alt);
}
.dict p {
  margin: 0;
}
.heading {
  display: flex;
  flex-direction: column;
}
.name {
  width: fit-content;
  font-size: 40px;
  font-weight: 700;
  line-height: 1;
  letter-spacing: -0.06em;
  color: var(--vp-c-text-1);
}
.name :deep(.bar) {
  color: var(--vp-c-brand-1);
}
.dict-head {
  padding-top: 8px;
  font-family: var(--vp-font-family-mono);
  font-size: 13px;
  line-height: 22px;
  color: var(--vp-c-text-2);
}
.dict-senses {
  padding-top: 16px;
  line-height: 28px;
  font-size: 18px;
  color: var(--vp-c-text-1);
}
.dict-senses small {
  display: block;
  padding-top: 8px;
  font-size: 14px;
  line-height: 22px;
  color: var(--vp-c-text-2);
}
.dict-note {
  padding-top: 12px;
  line-height: 26px;
  font-size: 16px;
  color: var(--vp-c-text-2);
}
.dict-n {
  display: inline-block;
  min-width: 1.6em;
  border: 1px solid var(--vp-c-border);
  border-radius: 3px;
  font-family: var(--vp-font-family-mono);
  font-size: 0.7em;
  font-weight: 500;
  line-height: 1.6;
  text-align: center;
}
@media (min-width: 640px) {
  .name {
    font-size: 52px;
  }
}
</style>
