# Site theme: Site by day / Night shift

The design guide for werkmeister.io. It covers color, type, layout, components, states, drawings and theme switching. `tokens.css` holds the values (`tokens.json` has the same values as data).

**Decided:** 2026-12-18. **Direction:** B, "a construction site." The light mode is *Site by day* and the dark mode is *Night shift*.

**Reference boards** (design canvas, interactive where noted): https://claude.ai/artifact/S1crF2vgkc8b8UPzXfiG4K

| Board | What it shows |
| --- | --- |
| `#artboard-NightShift`, `#artboard-NightShiftLight` | Home page top: header, hero with the crane, gate strip, site notice, field manual |
| `#artboard-HomeSectionsB` | Rest of the home page: Follow a ticket, feature routing, field manual (interactive) |
| `#artboard-DocsPageB` | A docs page: sidebar, surface tabs, code block, callouts, table (interactive) |
| `#artboard-ArchitectureCarousel` | Architecture page hero: three-sheet blueprint carousel (interactive) |
| `#artboard-StatesB` | Hover, focus, selected and disabled states, night and day |

Where a board and this guide disagree, this guide wins. The boards use the earlier day accent `#b34700`; see Color.

## Principles

1. **It's a job site, not a brochure.** Concrete, asphalt, steel, caution tape and drawings. No gradients, glows or stock photography.
2. **Orange means a person.** The hot color marks only what needs a human: a gate, a waiting agent, the ticket in a drawing. Don't use it for decoration.
3. **Drawings are plans.** Diagrams look like construction drawings: linework, labels in mono, title blocks, grid bubbles.
4. **Nothing moves on its own.** No auto-advancing carousels and no looping animation. The reader drives.

## Color

Contrast is measured against the mode's ground (`--vp-c-bg`) unless noted. Body text needs 4.5:1; large text and control borders need 3:1.

| Token | Role | Site by day | Night shift |
| --- | --- | --- | --- |
| `--vp-c-bg` | Ground | `#f3f1ea` concrete | `#141413` asphalt |
| `--vp-c-bg-alt` | Panel: sidebar, cards, figure frames | `#ebe8de` | `#1d1d1a` |
| `--vp-c-bg-soft` | Code blocks, insets | `#e6e2d6` | `#0d0d0c` |
| `--vp-c-divider` | Hairlines, table rules (decorative) | `#cbc7ba` | `#3a3934` |
| `--vp-c-border` | Control borders | `#55524a` (6.9:1) | `#b1ada2` (8.2:1) |
| `--vp-c-text-1` | Text | `#141413` (16.3:1) | `#f2efe6` (16:1) |
| `--vp-c-text-2` | Muted text | `#55524a` (6.9:1; 6.4:1 on panel) | `#b1ada2` (8.2:1) |
| `--vp-c-brand-1` | Accent: links, current page | `#a64200` (5.5:1; 5.0:1 on panel; 4.8:1 on code) | `#ffb000` (10.1:1; 9.2:1 on panel) |
| `--w9r-hot` | Needs a person | `#a64200` | `#ff5a1f` (5.9:1) |
| `--w9r-button-bg` | Primary button | `#f5c400`, text `#141413` (11.2:1) | `#ffb000`, text `#141413` |
| `--w9r-caution-a` / `-b` | Caution tape | `#f5c400` / `#141413` | same |
| `--w9r-focus` | Focus ring | `#141413` | `#ffb000` |

**Day accent correction.** The boards use `#b34700`, which measures 4.49:1 on the panel, just under the minimum. Use `#a64200`, which passes on every day surface.

**Rules**

- Divider colors are for decoration only. Anything a reader must see to use a control takes `--vp-c-border` or stronger.
- In day mode the accent and the hot color are the same orange. Gates still read clearly because they always come with caution tape or a NEEDS YOU label, never color alone.
- Disabled controls are exempt from contrast, but must still look disabled: muted text on `--vp-c-divider`.

## Type

| Use | Family | Size / line height | Notes |
| --- | --- | --- | --- |
| Home hero heading | Space Grotesk 700 | 92px / 0.92 | Letter spacing −0.08em |
| Page heading (H1) | Space Grotesk 700 | 52px / 1.0 | −0.06em |
| Section heading on landing pages | Space Grotesk 700 | 48–56px / 0.95 | −0.06em |
| Doc H2 / H3 | Space Grotesk 700 | 26px / 20px | −0.04em |
| Lede | Space Grotesk 400 | 18px / 1.55 | Muted |
| Body | Space Grotesk 400 | 16px / 1.55 | |
| Labels, kickers | IBM Plex Mono 400–500 | 11–13px | Uppercase, +0.08em, muted |
| Code | IBM Plex Mono 400 | 14px / 1.7 | |

On phones, headings scale down. The home hero goes to 56px and page H1s to 40px.

## Layout

- **Spacing:** steps of 4px, mostly 8, 12, 16, 24, 32, 48 and 64.
- **Gutters:** 64px on landing pages and 48px on docs pages. 20px on phones.
- **Header:** 68px tall. Logo, the six sections, the mode toggle, GitHub.
- **Docs page:** sidebar 240px, content, then "On this page" at 200px. Gap 48px. The right column drops below 1100px wide, and the sidebar becomes a menu below 760px.
- **Corners:** 4px on panels and code, 5px on buttons. Nothing rounder.
- **Graph paper:** a 24px grid in `--w9r-grid`, only inside figure frames, never behind body text.
- **Footer:** a tape-measure ruler, with ticks every 16px and a major tick every 80px. It's decorative, not a scroll indicator.

## Components

| Component | Spec |
| --- | --- |
| Kicker | A 28×3px accent bar, then a mono label. It goes above section headings. |
| Primary button | `--w9r-button-bg`, dark text, 44px tall, 18px side padding, 5px corners, weight 600 |
| Secondary button | Transparent with a 1px `--vp-c-border` border and the same size as primary |
| Tabs (surface tabs, stage tabs) | 44px tall, with a 3px accent bar under the selected tab, and muted text on the others. Surface tabs remember the reader's pick across pages; if a page lacks that surface, the first tab opens. |
| Sidebar link | 14px. The current page gets the panel background, a 3px accent bar on the left and weight 600. |
| Code block | `--vp-c-bg-soft` with a 1px divider border and 4px corners. Prompts and output lines are muted. |
| Table | The header row has a 2px text-color rule and mono 12px labels. Rows have 1px dividers. Wide tables scroll in their own box. |
| Site notice | A callout for prerequisites and warnings: a 2px text-color border, with a SITE NOTICE label set in reverse (ground-colored text on a text-colored block). |
| Gate strip | A 10px caution-tape band over a panel row with a mono GATE label in `--w9r-hot`. Use only where an agent stops for a person. |
| NEEDS YOU badge | Mono 12px in `--w9r-hot` with a 1px border of the same color. It can sit with a hard-hat icon. |
| Sheet carousel | Sheet tabs show the sheet number in mono plus its name, then a counter, then 44×44 arrows. Each sheet is 16:10 inside a panel frame. It never auto-advances. Arrow keys move between sheets when the tabs have focus. |
| Field manual row | A 44px mono icon box in accent, a title and a muted line, with a divider on top |
| Mode toggle | Labelled with the current mode ("Night shift" / "Site by day") and an accent dot. 44px tall. |

## States

See `#artboard-StatesB`.

- **Hover:** primary buttons go to `--w9r-button-bg-hover`. Secondary buttons and arrows get the panel background and a text-color border. Tabs and sidebar links get text color and a divider-colored bar. Links switch to text color.
- **Focus:** every control gets one ring: a 2px `--w9r-focus` outline with a 3px offset. Never remove it.
- **Selected or current:** accent bar plus text color.
- **Disabled:** muted text on a divider-colored fill or border, with `cursor: not-allowed`.
- **Visited links:** same as unvisited.

## Drawings

- Drawings use `--w9r-ink` for linework, `--w9r-ink-muted` for labels and dimensions, `--w9r-sheet` and `--w9r-sheet-panel` for fills, and the accent for the current ticket only. Every drawing works in both modes from the same tokens, so draw it once.
- **Line weights:** 2–2.5px for structure, 1–1.5px for detail, dashed for future or planned work.
- **Labels:** IBM Plex Mono, 11px minimum at display size. If a drawing scales down, show fewer labels rather than smaller ones.
- **Home hero:** a crane on an active job site. Two floors are done, and a steel frame is going up on the third, tagged with the ticket. Workers in hard hats, scaffolding and a site fence with a notice board.
- **Architecture hero:** three sheets, G-001 Cover, A-101 Floor plan and A-301 Building section, each with a title block where "Checked" is the reader.
- **Accessibility:** every drawing has a text alternative that says what it shows. Decorative bits are hidden from screen readers.

## Pages

- **Home:** crane hero, then Follow a ticket, then feature routing, then the field manual, then the section list.
- **Why Werkmeister:** the German/English dictionary entry moves here, above the foreman paragraph.
- **Architecture:** the sheet carousel hero, then links to Topology, Routing and the gates.
- **Docs pages:** the docs layout above.

## Theme switching

- Follow the reader's system setting on the first visit. The toggle overrides it and the choice is remembered. VitePress's built-in appearance switch does this; keep it, and restyle and relabel the button.
- Day is `:root` and Night is `.dark`, which is the class VitePress sets.
- Fonts load from the site's own files, not a font CDN.

## Still open

- The Build, Review and Close copy on the Follow a ticket board was written as a placeholder. Check it against how the workflow really works.
- Hover colors are first picks.
- Phone layouts for the home sections and the carousel aren't drawn yet.
