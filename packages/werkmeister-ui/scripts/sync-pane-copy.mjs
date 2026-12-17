// SW-1475: writes the pane plugin's copy of src/display-model.ts (its loader refuses imports from
// outside the plugin folder, SW-49). Keeps the copy's own header above the marker; the build runs this.
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const MARKER = "/** `needs` is the solid-amber chip";
const source = fileURLToPath(new URL("../src/display-model.ts", import.meta.url));
const copy = fileURLToPath(
  new URL("../../../plugins/werkmeister/hooks/display-model.ts", import.meta.url),
);

const read = (path) => {
  const text = fs.readFileSync(path, "utf8");
  const at = text.indexOf(MARKER);
  if (at === -1) {
    console.error(`${path} has no "${MARKER}" line`);
    process.exit(1);
  }
  return { text, at };
};

const src = read(source);
const dst = read(copy);
const next = dst.text.slice(0, dst.at) + src.text.slice(src.at);
if (next !== dst.text) {
  fs.writeFileSync(copy, next);
  console.log(`sync-pane-copy: wrote ${copy}`);
}
