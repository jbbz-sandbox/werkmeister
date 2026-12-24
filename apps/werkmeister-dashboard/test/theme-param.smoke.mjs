// Smoke test for lib/theme-param: how ?theme= is read (SW-1253).
//   npm run build && node test/theme-param.smoke.mjs
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { themeParam } = await import(path.join(pkgRoot, "dist/lib/theme-param.js"));

assert.equal(themeParam("?theme=light"), "light");
assert.equal(themeParam("?theme=dark"), "dark");
assert.equal(themeParam("?x=1&theme=dark"), "dark");
assert.equal(themeParam(""), null);
assert.equal(themeParam("?theme="), null);
assert.equal(themeParam("?theme=blue"), null);
console.log("theme-param smoke OK");
