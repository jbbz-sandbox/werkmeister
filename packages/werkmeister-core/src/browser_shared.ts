/**
 * What browser.ts and safari.ts share: the feature badge, the cookie domain, a free
 * port and the window handle. A leaf, so safari.ts need not import browser.ts, which
 * loads safari.ts lazily (SW-411). browser.ts re-exports every name here.
 */
import * as crypto from "node:crypto";
import * as net from "node:net";

import * as gc from "./global_config.js";

/** The X-Feature cookie's domain: every routed host under the configured local domain. */
export function cookieDomain(): string {
  return `.${gc.loadIngress().local_domain.replace(/^\.+/, "")}`;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function sha1Int(s: string): bigint {
  return BigInt("0x" + crypto.createHash("sha1").update(s).digest("hex"));
}

/** Deterministic, readable badge color derived from the feature name. */
export function featureColor(feature: string): string {
  const h = sha1Int(feature);
  const hue = Number(h % 360n);
  const s = 0.65;
  const lum = 0.42; // legible white text on top
  const c = (1 - Math.abs(2 * lum - 1)) * s;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = lum - c / 2;
  const table: [number, number, number][] = [
    [c, x, 0],
    [x, c, 0],
    [0, c, x],
    [0, x, c],
    [x, 0, c],
    [c, 0, x],
  ];
  const [r, g, b] = table[Math.floor(hue / 60)];
  const hex = (v: number) =>
    Math.trunc((v + m) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

export function badgeScript(feature: string, color: string): string {
  const f = JSON.stringify(feature);
  const c = JSON.stringify(color);
  return `
(function(){
  var FEATURE=${f}, COLOR=${c}, TAG="["+FEATURE+"] ";
  function pinTitle(){
    var t=document.title;
    while(t.indexOf(TAG)===0){ t=t.slice(TAG.length); }  // collapse any doubling
    if(!t) return;                                        // wait for a real page title
    var want=TAG+t;
    if(document.title!==want){ document.title=want; }
  }
  function paintBadge(){
    var root=document.documentElement; if(!root) return;
    var id="__sandbox_feature_badge__";
    if(document.getElementById(id)) return;
    var b=document.createElement("div");
    b.id=id; b.textContent="\\u25CF "+FEATURE;
    b.style.cssText="position:fixed;z-index:2147483647;bottom:12px;right:12px;"
      +"background:"+COLOR+";color:#fff;font:600 12px/1.4 -apple-system,system-ui,sans-serif;"
      +"padding:6px 10px;border-radius:6px;box-shadow:0 2px 8px rgba(0,0,0,.35);"
      +"pointer-events:none;letter-spacing:.02em;user-select:none;";
    root.appendChild(b);
  }
  function tick(){ try{pinTitle();paintBadge();}catch(e){} }
  document.addEventListener("DOMContentLoaded",tick);
  tick();
  setInterval(tick,1000);  // self-heal across SPA route changes
})();
`;
}

export function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const port = (srv.address() as net.AddressInfo).port;
      srv.close(() => resolve(port));
    });
  });
}

/**
 * A launched, tagged browser window, handed back once it is up.
 *
 * The split exists because the two callers want opposite things from the same
 * window: `werkmeister feature open` blocks on it and cleans up on Ctrl-C, while an
 * in-process caller (the MCP server's open-feature tool) must return
 * immediately and let the window outlive the call. Both still need
 * {@link supervise} to run for the window's life — that is what keeps tabs
 * opened later tagged — so the difference is only whether it is awaited.
 *
 * Signal handling is deliberately NOT in here. It used to be, which meant a
 * library call installed process-wide SIGINT/SIGTERM handlers on whoever
 * imported it; a caller that wants Ctrl-C to close the window wires its own
 * handler to {@link stop}.
 */
export interface FeatureWindow {
  /**
   * Keep tagging new tabs and navigations until the window closes or
   * {@link stop} is called, then close the browser and remove the throwaway
   * profile. Resolves 0 when the window closed on its own, 130 when stopped.
   *
   * Must be called (awaited or not) — it owns the cleanup.
   */
  supervise(): Promise<number>;
  /** Wind {@link supervise} down. Safe to call from a signal handler. */
  stop(): void;
}
