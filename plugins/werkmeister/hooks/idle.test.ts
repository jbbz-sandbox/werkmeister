import type { EngineInterface } from "claude-code";
import { expect, test } from "claude-code/testing";
import { active, due, IDLE_MS } from "./idle";

/** The two things the rule reads, set by hand. */
function session() {
  const s = { now: 1_000_000, turn: false };
  const $ = {
    clock: { now: async () => s.now },
    state: { get: async () => ({ value: s.turn }) },
  } as unknown as EngineInterface;
  return { s, $ };
}

test("a timer runs on every fire until 5 quiet minutes, then on each nth (SW-1305)", async () => {
  const { s, $ } = session();
  await active($);
  const timer = { skipped: 0 };
  const fires = async (n: number) => {
    const ran: boolean[] = [];
    for (let i = 0; i < n; i++) {
      s.now += 15_000;
      ran.push(await due($, timer, 4));
    }
    return ran;
  };
  expect(await fires(IDLE_MS / 15_000 - 1)).toEqual(Array(19).fill(true));
  expect(await fires(8)).toEqual([false, false, false, true, false, false, false, true]);
  expect(await active($)).toBe(true);
  expect(await active($)).toBe(false);
  expect(await fires(3)).toEqual([true, true, true]);
});

test("a running turn is never idle, however long it takes (SW-1305)", async () => {
  const { s, $ } = session();
  await active($);
  s.turn = true;
  s.now += 10 * IDLE_MS;
  expect(await due($, { skipped: 0 }, 4)).toBe(true);
  expect(await active($)).toBe(false);
});
