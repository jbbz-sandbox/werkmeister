/**
 * The Docker socket half of `werkmeister internal pr-guard` (SW-1794): refuses a `docker run` or `docker create` that
 * hands the new container the Docker socket. Read-only is no excuse: a `:ro` mount still accepts a connect.
 *
 * A steer, not a boundary: docs/guardrails.md lists the forms it can't see.
 */

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { childEnv, dockerBin } from "./child_env.js";

const SOCKET = "/var/run/docker.sock";

const GLOBAL_WITH_VALUE = /^(-D*[cHl]|--(config|context|host|log-level|tlscacert|tlscert|tlskey))$/;

// An option missing here is read as taking a value: a new docker switch left out would hide the word after it.
const NO_VALUE = new Set([
  "--detach",
  "--disable-content-trust",
  "--help",
  "--init",
  "--interactive",
  "--no-healthcheck",
  "--oom-kill-disable",
  "--privileged",
  "--publish-all",
  "--quiet",
  "--read-only",
  "--rm",
  "--sig-proxy",
  "--tty",
  "--use-api-socket",
]);

interface Option {
  name: string;
  value: string | undefined;
}

/** The options in *args*, up to the image: what follows it is the container's own command. */
function optionsOf(args: string[]): Option[] {
  const options: Option[] = [];
  for (let i = 0; i < args.length; i++) {
    const word = args[i];
    // An unknown variable may hold options (`docker run $OPTS -v …`), so it doesn't count as the image.
    if (word.startsWith("$")) continue;
    if (!/^-./.test(word) || word === "--") break;
    if (word.startsWith("--")) {
      const [, name, value] = /^([^=]+)(?:=([\s\S]*))?$/.exec(word) ?? [word, word];
      options.push({ name, value: value ?? (NO_VALUE.has(name) ? undefined : args[++i]) });
      continue;
    }
    const [, letter, attached] = /^-[diPqt]*(.?)([\s\S]*)$/.exec(word) ?? [];
    // `-it` has no letter left, and `-d=false` gives a switch its value.
    if (!letter || letter === "=") continue;
    options.push({ name: `-${letter}`, value: attached.replace(/^=/, "") || args[++i] });
  }
  return options;
}

const realPath = (p: string) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
};

/** Whether host path *source* is the Docker socket or a folder that holds it. *file* is its full path, if known. */
function reachesSocket(source: string, file: string | null): boolean {
  if (path.basename(source) === "docker.sock") return true;
  if (!file) return false;
  const real = realPath(path.resolve(file));
  // The socket may itself be a link into another folder: both folders reach it.
  const sockets = [path.join(realPath(path.dirname(SOCKET)), "docker.sock"), realPath(SOCKET)];
  return (
    path.basename(real) === "docker.sock" ||
    sockets.some((s) => `${s}/`.startsWith(real === "/" ? real : `${real}/`))
  );
}

/** The host paths or volume names that one option mounts from. */
function sourcesOf({ name, value = "" }: Option, fill: (word: string) => string): string[] {
  // `${NAME:-word}` is settled before the split: its own `:` would cut the source short.
  const settled = value.replace(/\$\{(\w+):?-([^}]*)\}/g, (_, variable, word) => {
    const known = fill(`$${variable}`);
    return known === `$${variable}` ? word : known;
  });
  const filled = fill(settled);
  if (name === "-v" || name === "--volume")
    return filled.includes(":") ? [filled.slice(0, filled.indexOf(":"))] : [];
  if (name !== "--mount") return [];
  return filled
    .replaceAll('"', "")
    .split(",")
    .flatMap((field) => /^(?:source|src)=([\s\S]*)$/i.exec(field)?.[1] ?? []);
}

/** For each of *names*, whether that container mounts the socket; null when Docker can't say. */
function containersWithSocket(names: string[]): boolean[] | null {
  try {
    const out = execFileSync(
      dockerBin(),
      ["container", "inspect", "--format", "{{json .Mounts}}", "--", ...names],
      {
        encoding: "utf8",
        timeout: 3_000,
        killSignal: "SIGKILL",
        stdio: ["ignore", "pipe", "ignore"],
        env: childEnv(),
      },
    );
    const lines = out.trim().split("\n");
    if (lines.length !== names.length) return null;
    return lines.map((line) => {
      const mounts: { Source?: string; Destination?: string }[] = JSON.parse(line) ?? [];
      return mounts.some(
        ({ Source = "", Destination = "" }) =>
          path.basename(Destination) === "docker.sock" || reachesSocket(Source, Source),
      );
    });
  } catch {
    return null;
  }
}

const socketReason = (command: string, option: string) =>
  `\`${command}\` is refused: \`${option}\` gives the new container the Docker socket, and with it control of every ` +
  "container and the host. Read-only doesn't prevent that. Mount only the folders the command needs, such as the " +
  "worktree, with `-v`.";

const unreadableReason = (command: string, names: string[]) =>
  `\`${command}\` is refused: the mounts of \`${names.join("`, `")}\` can't be read, so it may give the new container ` +
  "the Docker socket. Check the container's name and write it out in full, without other `docker` options before " +
  `\`${command.split(" ")[1]}\`, or mount only the folders the command needs with \`-v\`.`;

/** Why `docker` with *args* is refused, or null to allow it. *fill* fills in variables, *pathOf* also resolves. */
export function dockerDeny(
  args: string[],
  fill: (word: string) => string,
  pathOf: (word: string) => string | null,
): string | null {
  let i = 0;
  for (; args[i]?.startsWith("-"); i++) if (GLOBAL_WITH_VALUE.test(args[i])) i++;
  const hasGlobals = i > 0;
  if (args[i] === "container") i++;
  if (args[i] !== "run" && args[i] !== "create") return null;
  const command = `docker ${args[i]}`;
  const options = optionsOf(args.slice(i + 1));
  for (const option of options) {
    const { name, value } = option;
    if (name === "--use-api-socket" && !/^(0|f|F|false|False|FALSE)$/.test(value ?? ""))
      return socketReason(command, name);
    // Docker reads any other source, such as `run` or `cache`, as a volume's name, not as a path.
    const fileOf = (s: string) => (/^[./~$]/.test(s) ? pathOf(s) : null);
    if (sourcesOf(option, fill).some((s) => reachesSocket(fill(s), fileOf(s))))
      return socketReason(command, `${name} ${value}`);
  }
  const from = options.filter((o) => o.name === "--volumes-from").map((o) => fill(o.value ?? ""));
  if (!from.length) return null;
  const names = from.map((value) => value.split(":")[0]);
  // Global options can name another engine, or a config folder the agent wrote; this runs before the command is approved.
  // Docker puts the name in an API path unchecked: `../distribution/<host>/x` would make it contact that host.
  const readable = !hasGlobals && names.every((name) => /^[A-Za-z0-9][\w.-]*$/.test(name));
  const found = readable ? containersWithSocket(names) : null;
  if (!found) return unreadableReason(command, names);
  const n = found.indexOf(true);
  return n < 0 ? null : socketReason(command, `--volumes-from ${from[n]}`);
}
