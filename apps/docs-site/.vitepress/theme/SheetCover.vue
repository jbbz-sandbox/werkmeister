<!-- Blueprint sheet G-001 (SW-1500), drawn from the site tokens: ported from the ArchitectureCarousel board.
     Text sizes and classes come from SheetCarousel.vue: fewer labels than the board, each 11px or more at display size. -->
<template>
<svg viewBox="0 0 1280 800" role="img" aria-label="Blueprint cover sheet for one ticket: sheet index, general notes, a revision table mapping workflow stages, and an Approved for Construction stamp that stands for the human gate">
<defs>
<pattern id="g" width="24" height="24" patternUnits="userSpaceOnUse">
<path d="M24 0H0V24" fill="none" stroke="var(--w9r-grid)"/>
</pattern>
</defs>
<rect width="1280" height="800" fill="var(--w9r-sheet)"/>
<rect x="24" y="24" width="1232" height="752" fill="url(#g)" stroke="var(--w9r-ink)" stroke-width="1.5"/>
<text x="64" y="110" class="big">checkout-retry</text>
<text x="64" y="190" class="m">SHEET INDEX</text>
<text x="64" y="232">G-001</text>
<text x="170" y="232">Cover sheet</text>
<line x1="64" y1="246" x2="460" y2="246" stroke="var(--w9r-ink-muted)" opacity=".35"/>
<text x="64" y="272">A-101</text>
<text x="170" y="272">Floor plan</text>
<line x1="64" y1="286" x2="460" y2="286" stroke="var(--w9r-ink-muted)" opacity=".35"/>
<text x="64" y="312">A-301</text>
<text x="170" y="312">Building section</text>
<line x1="64" y1="326" x2="460" y2="326" stroke="var(--w9r-ink-muted)" opacity=".35"/>
<text x="64" y="420" class="m">GENERAL NOTES</text>
<text x="64" y="462">1. Stop at every gate.</text>
<text x="64" y="502">2. Ship after the PR gate.</text>
<text x="64" y="542">3. Close out, keep the record.</text>
<text x="540" y="190" class="m">REVISIONS</text>
<!-- Rows 34 apart: the rotated stamp's top corner reaches y 414 at x 890. -->
<rect x="540" y="206" width="420" height="190" fill="none" stroke="var(--w9r-ink)"/>
<text x="556" y="234" class="m">STAGE</text>
<text x="780" y="234" class="m">STATUS</text>
<line x1="540" y1="246" x2="960" y2="246" stroke="var(--w9r-ink-muted)" opacity=".35"/>
<text x="556" y="274">01_research</text>
<text x="780" y="274">done</text>
<line x1="540" y1="286" x2="960" y2="286" stroke="var(--w9r-ink-muted)" opacity=".35"/>
<text x="556" y="308">02_spec</text>
<text x="780" y="308">done</text>
<line x1="540" y1="320" x2="960" y2="320" stroke="var(--w9r-ink-muted)" opacity=".35"/>
<text x="556" y="342" class="hot">03_implement</text>
<text x="780" y="342" class="hot">needs you</text>
<line x1="540" y1="354" x2="960" y2="354" stroke="var(--w9r-ink-muted)" opacity=".35"/>
<text x="556" y="376">04_propose</text>
<text x="780" y="376">—</text>
<g transform="rotate(-6 740 520)" text-anchor="middle">
<rect x="580" y="430" width="320" height="170" rx="6" fill="none" stroke="var(--vp-c-brand-1)" stroke-width="3"/>
<rect x="590" y="440" width="300" height="150" rx="3" fill="none" stroke="var(--vp-c-brand-1)" stroke-width="1"/>
<text x="740" y="486" class="acc" letter-spacing="2">APPROVED FOR</text>
<text x="740" y="520" class="acc" letter-spacing="2">CONSTRUCTION</text>
<line x1="620" y1="544" x2="860" y2="544" stroke="var(--vp-c-brand-1)"/>
<text x="740" y="578" class="acc">SIGNED BY A PERSON</text>
</g>
<rect x="996" y="24" width="260" height="752" fill="none" stroke="var(--w9r-ink)" stroke-width="1.5"/>
<text x="1012" y="66" class="head">Werkmeister</text>
<line x1="996" y1="100" x2="1256" y2="100" stroke="var(--w9r-ink)"/>
<text x="1012" y="140" class="m">STATUS</text>
<text x="1012" y="178" class="hot">AWAITING</text>
<text x="1012" y="212" class="hot">APPROVAL</text>
<line x1="996" y1="560" x2="1256" y2="560" stroke="var(--w9r-ink)"/>
<text x="1012" y="594" class="m">PROJECT</text>
<text x="1012" y="628">checkout-retry</text>
<text x="1012" y="664" class="m">CHECKED</text>
<text x="1012" y="698" class="acc">you</text>
<line x1="996" y1="716" x2="1256" y2="716" stroke="var(--w9r-ink)"/>
<text x="1240" y="764" class="big" text-anchor="end">G-001</text>
</svg>
</template>
