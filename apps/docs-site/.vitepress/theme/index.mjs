// Without VitePress's Inter: the site sets its own fonts (fonts.css).
import DefaultTheme from "vitepress/theme-without-fonts";
import { h } from "vue";
import "../../../../docs/design/site-theme/tokens.css";
import CraneHero from "./CraneHero.vue";
import DictHero from "./DictHero.vue";
import FeatureRouting from "./FeatureRouting.vue";
import FieldManual from "./FieldManual.vue";
import FlowDiagram from "./FlowDiagram.vue";
import FollowTicket from "./FollowTicket.vue";
import GateStrip from "./GateStrip.vue";
import SheetCarousel from "./SheetCarousel.vue";
import SurfaceTabs from "./SurfaceTabs.vue";
import TapeMeasure from "./TapeMeasure.vue";
import UnderConstruction from "./UnderConstruction.vue";
import "./fonts.css";
import "./custom.css";

// The site theme (SW-1500): tokens come straight from docs/design/site-theme, never copied here.
export default {
  extends: DefaultTheme,
  Layout: () =>
    h(DefaultTheme.Layout, null, {
      "home-hero-image": () => h(CraneHero),
      "home-hero-after": () => h(GateStrip),
      "home-features-before": () => [h(FollowTicket), h(FeatureRouting)],
      "home-features-after": () => h(FieldManual),
      "layout-bottom": () => [h(TapeMeasure), h(UnderConstruction)],
    }),
  enhanceApp({ app }) {
    app.component("DictHero", DictHero);
    app.component("FlowDiagram", FlowDiagram);
    app.component("SheetCarousel", SheetCarousel);
    app.component("SurfaceTabs", SurfaceTabs);
  },
};
