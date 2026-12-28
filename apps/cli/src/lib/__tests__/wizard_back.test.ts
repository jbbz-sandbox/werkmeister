/** SW-1532: Esc goes back one question. Inquirer is stubbed; Esc is a real `keypress` on stdin. */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const ESC = Symbol("Esc");
const CTRL_C = Symbol("Ctrl-C");
const ENTER = Symbol("Enter");

interface Asked {
  kind: string;
  message: string;
  /** The offered default: a value, or the ticked choices. */
  offered: unknown;
  hint: boolean;
}
const asked: Asked[] = [];
/** One key or answer per prompt, in order. */
let keys: unknown[] = [];

type Config = {
  message: string;
  default?: unknown;
  choices?: { value?: unknown; checked?: boolean }[];
  theme?: { style: { message: (text: string, status: string) => string } };
};

/** Answers from `keys`: Esc must reach the prompt as Inquirer's abort, through the signal it was given. */
const stub =
  (kind: string, empty: unknown = "") =>
  async (config: Config, context?: { signal?: AbortSignal }) => {
    const offered =
      kind === "checkbox"
        ? config.choices?.filter((c) => c.checked).map((c) => c.value)
        : config.default;
    const shown = config.theme?.style.message(config.message, "idle") ?? config.message;
    const done = config.theme?.style.message(config.message, "done") ?? config.message;
    expect(done).not.toContain("Esc");
    asked.push({ kind, message: config.message, offered, hint: shown.includes("(Esc: back)") });
    if (!keys.length) throw new Error(`no key left for: ${config.message}`);
    let key = keys.shift();
    if (key === ESC) {
      process.stdin.emit("keypress", undefined, { name: "escape" });
      if (context?.signal?.aborted)
        throw Object.assign(new Error("aborted"), { name: "AbortPromptError" });
      key = keys.shift(); // Nothing happened: the same prompt gets the next key.
    }
    if (key === CTRL_C) throw Object.assign(new Error("force closed"), { name: "ExitPromptError" });
    return key === ENTER ? (offered ?? empty) : key;
  };

vi.mock("@inquirer/prompts", () => ({
  Separator: class {},
  input: stub("input"),
  password: stub("password"),
  editor: stub("editor"),
  confirm: stub("confirm"),
  select: stub("select"),
  checkbox: stub("checkbox", []),
}));

const { confirm, prompt, promptOne, runFormWizard, runWizard } = await import("../wizard.js");
const { commit, remember, withBack } = await import("../wizard_back.js");
const { collectingReporter, withReporter } = await import("werkmeister-core/reporter");

const tty = process.stdin.isTTY;
beforeEach(() => {
  asked.length = 0;
  keys = [];
  vi.unstubAllEnvs();
  Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
});
afterAll(() => Object.defineProperty(process.stdin, "isTTY", { value: tty, configurable: true }));

const messages = () => asked.map((a) => a.message);
const text = (title: string) => ({ type: "string", title });
const bundle = (properties: Record<string, object>, uiSchema = {}) => ({
  schema: { type: "object", properties },
  uiSchema: { "ui:order": Object.keys(properties), ...uiSchema },
  formData: {},
});
const ABC = bundle({ a: text("A"), b: text("B"), c: text("C") });

describe("going back", () => {
  it("runFormWizard: offers the earlier answer, and the changed one is in the result", async () => {
    keys = ["one", "two", ESC, "TWO", "three"];
    expect(await runFormWizard(ABC, {})).toEqual({ a: "one", b: "TWO", c: "three" });
    expect(messages()).toEqual(["A", "B", "C", "B", "C"]);
    expect(asked[3].offered).toBe("two");
  });

  it("runWizard: works out a later default again from the changed answer", async () => {
    const specs = ["root", "ws"].map((key) => ({ key, label: key, help: "h", acceptEmpty: true }));
    const resolved: Record<string, string> = {};
    keys = ["/one", ESC, "/two", ENTER];
    await runWizard(specs, resolved, (s) => (s.key === "ws" ? `${resolved.root}/ws` : ""));
    expect(asked.map((a) => a.offered)).toEqual([undefined, "/one/ws", "/one", "/two/ws"]);
    expect(resolved).toEqual({ root: "/two", ws: "/two/ws" });
  });

  it("goes back several questions, and Enter walks forward over the kept answers", async () => {
    keys = ["one", "two", ESC, ESC, ENTER, ENTER, "three"];
    expect(await runFormWizard(ABC, {})).toEqual({ a: "one", b: "two", c: "three" });
    expect(asked.map((a) => [a.message, a.offered])).toEqual([
      ["A", undefined],
      ["B", undefined],
      ["C", undefined],
      ["B", "two"],
      ["A", "one"],
      ["B", "two"],
      ["C", undefined],
    ]);
  });

  it("every prompt type can be left with Esc and offers its earlier answer on return", async () => {
    vi.stubEnv("EDITOR", "ed");
    const choices = ["x", "y"];
    const wizard = () =>
      withBack(async () => [
        await prompt("first"),
        await prompt("input"),
        await promptOne({ key: "s", label: "select" }, "", choices),
        await promptOne({ key: "m", label: "checkbox", multi: true }, "", choices),
        await confirm("confirm", false),
        await prompt("password", "", { secret: true }),
        await prompt("editor", "", { multiline: true }),
        await prompt("last"),
      ]);
    const answers = ["f", "typed", "y", ["x", "y"], true, "s3cret", "prose"];
    keys = [...answers, ...Array(7).fill(ESC), ...Array(7).fill(ENTER), "end"];
    expect(await wizard()).toEqual(["f", "typed", "y", "x,y", true, "s3cret", "prose", "end"]);
    const back = asked.slice(8, 15);
    expect(back.map((a) => [a.kind, a.offered])).toEqual([
      ["editor", "prose"],
      ["password", undefined], // never shown; Enter kept it, as the result says
      ["confirm", true],
      ["checkbox", ["x", "y"]],
      ["select", "y"],
      ["input", "typed"],
      ["input", "f"],
    ]);
  });

  it("a changed answer runs afterField's lookup again; the same answer doesn't", async () => {
    const read: string[] = [];
    const afterField = async (
      key: string,
      r: Record<string, string>,
    ): Promise<Record<string, string>> => {
      if (key !== "a") return {};
      const title = await remember("issue", () => {
        read.push(r.a);
        return `title of ${r.a}`;
      });
      return { b: title };
    };
    keys = ["1", ESC, ENTER, ESC, "2", ENTER, "c"];
    const out = await runFormWizard(ABC, {}, { afterField });
    expect(out).toEqual({ a: "2", b: "title of 2", c: "c" });
    expect(read).toEqual(["1", "2"]);
  });

  it("a field set by a flag is skipped going back, and stays set", async () => {
    keys = ["one", ESC, "ONE", "three"];
    expect(await runFormWizard(ABC, { b: "flag" })).toEqual({ a: "ONE", b: "flag", c: "three" });
    expect(messages()).toEqual(["A", "C", "A", "C"]);
  });

  it("an optional answer dropped on the way back is gone from the result", async () => {
    keys = ["one", "two", ESC, "", "three"];
    expect(await runFormWizard(ABC, {})).toEqual({ a: "one", c: "three" });
  });

  it("an answer its pattern refused is not a stop on the way back", async () => {
    const field = { key: "n", label: "N", pattern: "\\d+$" };
    keys = ["first", "bad", "12", ESC, ENTER, "end"];
    const run = withBack(async () => [
      await prompt("first"),
      await promptOne(field, ""),
      await prompt("last"),
    ]);
    expect(await withReporter(collectingReporter(), () => run)).toEqual(["first", "12", "end"]);
    expect(messages()).toEqual(["first", "N", "N", "last", "N", "last"]);
    expect(asked[4].offered).toBe("12");
  });

  it("prints nothing again for the questions it passes over", async () => {
    const out: string[] = [];
    const write = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      out.push(String(chunk));
      return true;
    });
    keys = ["one", "two", ESC, "TWO", "three"];
    await withBack(async () => {
      for (const q of ["A", "B", "C"]) {
        process.stdout.write(`section ${q}`);
        await prompt(q);
      }
    });
    write.mockRestore();
    expect(out).toEqual(["section A", "section B", "section C", "section C"]);
  });
});

describe("where back stops", () => {
  it("the first question shows no hint and Esc does nothing; the next ones show it", async () => {
    keys = [ESC, "one", "two", "three"];
    expect(await runFormWizard(ABC, {})).toEqual({ a: "one", b: "two", c: "three" });
    expect(asked.map((a) => a.hint)).toEqual([false, true, true]);
  });

  it("a one-off question outside a wizard is as before", async () => {
    keys = [ESC, true];
    expect(await confirm("Delete?", false)).toBe(true);
    expect(asked).toEqual([{ kind: "confirm", message: "Delete?", offered: false, hint: false }]);
  });

  it("Ctrl-C exits 130 from a later question", async () => {
    const exit = vi.spyOn(process, "exit").mockImplementation(((code: number) => {
      throw new Error(`exit ${code}`);
    }) as never);
    keys = ["one", CTRL_C];
    await expect(runFormWizard(ABC, {})).rejects.toThrow("exit 130");
    exit.mockRestore();
  });

  it("commit: Esc stays after a step that took effect, says so, and never runs it twice", async () => {
    let runs = 0;
    const reporter = collectingReporter();
    keys = ["one", "inner", ESC, "two", ESC, "TWO", "three"];
    const out = await withReporter(reporter, () =>
      withBack(async () => [
        await prompt("A"),
        await commit("adding a project", async () => {
          runs++;
          return prompt("name");
        }),
        await prompt("B"),
        await prompt("C"),
      ]),
    );
    expect(out).toEqual(["one", "inner", "TWO", "three"]);
    expect(messages()).toEqual(["A", "name", "B", "B", "C", "B", "C"]);
    expect(reporter.text()).toContain("Can't go back past adding a project.");
    expect(runs).toBe(1);
  });

  it("commit: Esc works among its own questions, and past one that did nothing", async () => {
    keys = ["one", "x", ESC, ESC, ENTER, "", ESC, "y", "z", "end"];
    const out = await withBack(async () => [
      await prompt("A"),
      await commit("adding", async () => ((await prompt("name")) ? prompt("site") : null)),
      await prompt("last"),
    ]);
    expect(out).toEqual(["one", "z", "end"]);
    expect(messages()).toEqual([
      "A",
      "name",
      "site",
      "name",
      "A",
      "name",
      "last",
      "name",
      "site",
      "last",
    ]);
  });

  it("remember: a failure is kept, not tried again", async () => {
    let tries = 0;
    keys = ["one", "two", ESC, ENTER, "end"];
    const out = await withBack(async () => {
      await prompt("A");
      const failure = await remember("sign-in", () => {
        tries++;
        throw new Error("refused");
      }).catch((e: Error) => e.message);
      return [failure, await prompt("B"), await prompt("C")];
    });
    expect(out).toEqual(["refused", "two", "end"]);
    expect(tries).toBe(1);
  });
});
