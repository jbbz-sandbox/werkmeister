import { expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { buildTree } from "werkmeister-vscode/src/build-tree.ts";
import { App } from "./app.tsx";

const ws = (name: string) => ({
  name,
  path: `/features/${name}`,
  issueId: null,
  issueUrl: null,
  labels: [],
});
const status = (name: string, state: string) => ({
  name,
  project: `werkmeister-${name}`,
  state,
  running: state === "up" ? 1 : 0,
  total: 1,
  slot: 1,
  ports: null,
  services: [],
  // Past activity, so an up workspace offers Pause, not Start (sessionAction).
  lastActivity: "2026-11-30T00:00:00.000Z",
});

test("lists workspaces, moves the selection, and runs the selected card's action", async () => {
  const nodes = buildTree(
    [ws("alpha"), ws("beta")] as never,
    [status("alpha", "up"), status("beta", "paused")] as never,
    null,
    [],
  );
  const ran: string[] = [];
  const t = await testRender(
    <App
      load={async () => nodes}
      run={async (action, cwd) => {
        ran.push(`${action} ${cwd}`);
        return `${action} ok`;
      }}
      intervalMs={60_000}
    />,
    { width: 70, height: 24 },
  );

  const first = await t.waitForFrame((f) => f.includes("alpha") && f.includes("beta"));
  expect(first).toContain("▸ alpha");
  expect(first).toContain("enter pause");

  // renderOnce, not waitForFrame: in 0.9.9 waitForFrame never saw the frame after a key press.
  const frame = async () => {
    await t.renderOnce();
    return t.captureCharFrame();
  };

  t.mockInput.pressArrow("down");
  const moved = await frame();
  expect(moved).toContain("▸ beta");
  expect(moved).toContain("enter resume");

  t.mockInput.pressEnter();
  await Bun.sleep(10);
  expect(await frame()).toContain("resume ok");
  expect(ran).toEqual(["resume /features/beta"]);

  console.log(t.captureCharFrame());
  await t.dispose();
});
