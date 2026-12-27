// SW-1587: Reconcile on a PR card shows the tmux attach command `pr-reconcile` returns off macOS,
// and nothing when the result has none. Renders the real PrsTab in happy-dom with a stub bridge.
//   node test/reconcile-attach.smoke.mjs
import assert from "node:assert";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Window } from "happy-dom";
import { register } from "tsx/esm/api";

const win = new Window({ url: "http://localhost/" });
for (const k of ["window", "document", "navigator", "HTMLElement", "Node"]) {
  Object.defineProperty(globalThis, k, {
    value: k === "window" ? win : win[k],
    configurable: true,
  });
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

register();
// werkmeister-ui's theme.js imports tokens.css, which node can't load; serve it empty.
registerHooks({
  load: (url, ctx, next) =>
    url.endsWith(".css")
      ? { format: "module", source: "export default ''", shortCircuit: true }
      : next(url, ctx),
});
const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { PrsTab } = await import(path.join(pkgRoot, "src/prs-ui.tsx"));
const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");

const pr = {
  url: "https://github.com/acme/api/pull/42",
  repo: "api",
  number: 42,
  title: "Fix it",
  author: "someone",
  body: "",
  labels: [],
  reviewStatus: "PENDING",
  failingChecks: 0,
  outOfDate: false,
  hasApprovalLabel: true,
  issueId: null,
  issueUrl: null,
  isDraft: false,
};

/** Presses Reconcile on the one PR card, with `opened` in the tool's result; returns the tab. */
async function reconcile(opened) {
  const bridge = {
    callTool: async (name) => {
      if (name === "open-prs") return { me: "me", mine: [], others: [pr] };
      if (name === "pr-reconcile")
        return { sessionKey: "reconcile:api-42", slug: "api-42", issue: { ref: "" }, ...opened };
      return {};
    },
    openLink: () => undefined,
  };
  const el = document.body.appendChild(document.createElement("div"));
  const root = createRoot(el);
  await act(async () => root.render(createElement(PrsTab, { bridge })));
  const btn = [...el.querySelectorAll("button")].find((b) => b.textContent.startsWith("Reconcile"));
  assert.ok(btn, "Reconcile button");
  await act(async () => btn.click());
  assert.match(el.querySelector(".act-msg").textContent, /^Reconcile session started/);
  return { el, unmount: () => act(async () => root.unmount()) };
}

const command = "tmux attach -t '=reconcile-api-42'";
const linux = await reconcile({ launcher: "terminal", attach: command });
const hint = linux.el.querySelector(".attach-hint");
assert.ok(hint, "the attach command shows");
assert.equal(hint.querySelector("code").textContent, command);
await act(async () => hint.querySelector("button").click());
assert.equal(await win.navigator.clipboard.readText(), command, "Copy copies it");
await linux.unmount();

const mac = await reconcile({ launcher: "terminal" });
assert.equal(mac.el.querySelector(".attach-hint"), null, "no attach, no hint");
await mac.unmount();

await win.happyDOM.close();
console.log("reconcile-attach.smoke: ok");
