import { resolve } from "node:path";

const MESSAGE = "ended before reporting all its tests (SW-1742)";

let summed = false;
// Without isolation a test that calls process.exit() ends the whole run, often before node reads any reporter:
// so this is set up on load, and the trace is what names the file.
process.on("exit", () => {
  if (summed) return;
  console.trace(`the run ${MESSAGE}`);
  process.exitCode = 1;
});

/**
 * A `node --test` reporter that fails the run and names each file that ended before reporting all its tests: node
 * counts what it received and passes. A file that finishes sends its own `test:summary`, last of all.
 */
export default async function* completeFiles(source) {
  const unfinished = new Set();
  for await (const { type, data } of source) {
    // A file's own entry is named by its path as given on the command line.
    if (type === "test:enqueue" && data.file && resolve(data.name) === data.file)
      unfinished.add(data.file);
    else if (type === "test:summary" && data.file) unfinished.delete(data.file);
    else if (type === "test:summary") summed = true;
  }
  for (const file of unfinished) {
    process.exitCode = 1;
    yield `${file}: ${MESSAGE}\n`;
  }
}
