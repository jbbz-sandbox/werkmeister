// SW-1216: out of fixture.ts, which sits at the 500-line limit (SW-1474).
import * as fs from "node:fs";
import * as path from "node:path";
import type { Fixture } from "werkmeister-core/fixture_workspace";
import { inside } from "./fixture_paths.js";

/**
 * The wrapper is pre-approved, so an edit may reach only text nothing executes: the seeded workflow's
 * files, or markdown in the fixture workspace (never `.git`, where an appended config runs commands).
 */
export function appendable(target: string): boolean {
  if (target.startsWith("workflow:"))
    return /^(workflow\.yaml|stages\/[a-z0-9-]+\.md)$/.test(target.slice("workflow:".length));
  const parts = target.split(/[\\/]/);
  return (
    target.endsWith(".md") &&
    !path.isAbsolute(target) &&
    !target.startsWith("-") &&
    !parts.some((s) => s === ".." || s.toLowerCase() === ".git")
  );
}

/** A `--then-append` step: exit 2 when the target is missing or resolves out of the fixture. */
export function append(step: { append: string; text: string }, fx: Fixture): number {
  const inWorkflow = step.append.startsWith("workflow:");
  const rel = inWorkflow ? step.append.slice("workflow:".length) : step.append;
  const file = inside(inWorkflow ? (fx.workflowDir ?? null) : fx.workspace, rel);
  if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    console.error(`--then-append: ${step.append}: no such file in the fixture`);
    return 2;
  }
  fs.appendFileSync(file, `${step.text}\n`);
  return 0;
}

/** A `--then-write` step: creates or replaces a fixture .md; exit 2 when its folder is missing or it resolves out of the fixture. */
export function write(step: { write: string; text: string }, fx: Fixture): number {
  const root = fs.realpathSync(fx.workspace);
  const file = inside(root, step.write);
  const dir = file && path.dirname(file);
  const realDir = dir && fs.existsSync(dir) ? fs.realpathSync(dir) : null;
  // inside() realpaths only what exists: check the folder too, and refuse a dangling link, which the write would follow.
  const dangling = file && fs.lstatSync(file, { throwIfNoEntry: false }) && !fs.existsSync(file);
  if (
    !file ||
    !realDir ||
    (realDir !== root && !inside(root, realDir)) ||
    dangling ||
    (fs.existsSync(file) && !fs.statSync(file).isFile())
  ) {
    console.error(
      `--then-write: ${step.write}: no such folder in the fixture, or not a file in it`,
    );
    return 2;
  }
  fs.writeFileSync(file, `${step.text}\n`);
  return 0;
}

export function show(label: string, file: string): void {
  const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "(none)\n";
  process.stdout.write(`--- ${label}\n${text}${text.endsWith("\n") ? "" : "\n"}`);
}
