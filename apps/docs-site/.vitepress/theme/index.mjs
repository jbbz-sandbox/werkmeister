import DefaultTheme from "vitepress/theme";
import { h } from "vue";
import hero from "../../../../docs/images/uis/dashboard.png";
import DictHero from "./DictHero.vue";
import FlowDiagram from "./FlowDiagram.vue";
import SurfaceTabs from "./SurfaceTabs.vue";
import "./custom.css";

// The dictionary entry lives on the Why page now (SW-1495); the home hero is the theme's own.
export default {
  extends: DefaultTheme,
  Layout: () =>
    h(DefaultTheme.Layout, null, {
      // Beside the hero text on a wide screen, under it below (custom.css).
      "home-hero-image": () =>
        h("img", {
          class: "home-hero-shot",
          src: hero,
          alt: "The werkmeister dashboard: one card per workspace with its agent state, containers, PRs and stage",
        }),
    }),
  enhanceApp({ app }) {
    app.component("DictHero", DictHero);
    app.component("FlowDiagram", FlowDiagram);
    app.component("SurfaceTabs", SurfaceTabs);
  },
};
