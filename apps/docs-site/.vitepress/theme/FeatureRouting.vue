<!-- Home: which container answers a request. The reader picks the feature and the service (SW-1509). -->
<script setup>
import { withBase } from "vitepress";
import { computed, ref, shallowRef } from "vue";
import { FEATURES, route, SERVICES } from "../../home-sections.mjs";

// shallowRef: a ref's proxy is never === the plain object aria-pressed compares it with.
const feature = shallowRef(FEATURES[0]);
const service = ref(SERVICES[0]);
const to = computed(() => route(feature.value, service.value));
</script>

<template>
  <section class="feature-routing" aria-labelledby="feature-routing">
    <p class="w9r-kicker">Feature routing</p>
    <h2 id="feature-routing">Test one feature in isolation.</h2>
    <p class="lead">
      Every feature shares the same addresses. A cookie says which one you're testing, and only the services it changes
      need to run.
    </p>
    <div class="picks">
      <div role="group" aria-label="Feature">
        <span class="pick">Feature</span>
        <button v-for="f in FEATURES" :key="f.name" type="button" :aria-pressed="f === feature" @click="feature = f">
          {{ f.name }}
        </button>
      </div>
      <div role="group" aria-label="Service">
        <span class="pick">Service</span>
        <button v-for="s in SERVICES" :key="s" type="button" :aria-pressed="s === service" @click="service = s">
          {{ s }}
        </button>
      </div>
    </div>
    <ol class="path w9r-frame">
      <li>
        <span class="label">Request</span>
        <strong>{{ to.host }}</strong>
        <span class="detail">{{ to.cookie }}</span>
      </li>
      <li>
        <span class="label">Proxy</span>
        <strong>Caddy</strong>
        <span class="detail">reads the cookie</span>
      </li>
      <li :class="{ local: to.local }">
        <span class="label">{{ to.local ? "Feature container" : "Baseline" }}</span>
        <strong>{{ to.target }}</strong>
        <span class="detail">{{ to.where }}</span>
      </li>
    </ol>
    <p class="says" aria-live="polite">{{ to.says }}</p>
    <p class="note">
      Each running feature holds a slot with its own ports, so two never collide.
      <a :href="withBase('/docs/werkmeister-architecture#1-reverse-proxy-caddy')">How routing works</a>
    </p>
  </section>
</template>

<style scoped>
.feature-routing {
  max-width: 1152px;
  margin: 64px auto;
  padding: 0 64px;
}
h2 {
  font-size: 40px;
  font-weight: 700;
  letter-spacing: -0.05em;
  line-height: 1.1;
}
.lead {
  max-width: 640px;
  margin: 16px 0 24px;
  color: var(--vp-c-text-2);
  line-height: 1.6;
}
.picks {
  display: flex;
  flex-wrap: wrap;
  gap: 12px 48px;
  margin-bottom: 40px;
}
.picks > div {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.pick {
  margin-right: 8px;
  color: var(--vp-c-text-2);
  font-size: 14px;
}
.picks button {
  min-height: 44px;
  padding: 0 14px;
  border: 1px solid var(--vp-c-border);
  border-radius: 5px;
  color: var(--vp-c-text-1);
  font-family: var(--vp-font-family-mono);
  font-size: 14px;
}
.picks button:hover {
  background: var(--vp-c-bg-alt);
}
.picks button[aria-pressed="true"] {
  border-color: var(--vp-c-text-1);
  background: var(--vp-c-text-1);
  color: var(--vp-c-bg);
}
.path {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 48px;
  padding: 32px;
}
.path li {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 16px;
  border: 1px solid var(--w9r-ink-muted);
  background: var(--w9r-sheet);
  color: var(--w9r-ink);
  font-family: var(--vp-font-family-mono);
  font-size: 14px;
}
.path li + li::before {
  content: "→";
  position: absolute;
  top: 50%;
  left: -48px;
  width: 48px;
  color: var(--w9r-ink-muted);
  font-size: 22px;
  line-height: 0;
  text-align: center;
}
.path li.local {
  border: 2px solid var(--vp-c-brand-1);
  padding: 15px;
}
.path strong {
  font-weight: 500;
  overflow-wrap: anywhere;
}
.path .label,
.path .detail {
  color: var(--w9r-ink-muted);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.path .label {
  letter-spacing: 0.08em;
  text-transform: uppercase;
}
.says {
  margin-top: 40px;
  font-size: 18px;
  font-weight: 600;
}
.note {
  margin-top: 8px;
  color: var(--vp-c-text-2);
  font-size: 15px;
}
.note a {
  color: var(--vp-c-brand-1);
  text-decoration: underline;
}
@media (max-width: 760px) {
  .feature-routing {
    padding: 0 20px;
  }
  h2 {
    font-size: 32px;
  }
  .pick {
    flex-basis: 100%;
  }
  .path {
    grid-template-columns: minmax(0, 1fr);
    gap: 36px;
    padding: 20px;
  }
  .path li + li::before {
    content: "↓";
    top: -18px;
    left: 0;
    width: 100%;
  }
}
</style>
