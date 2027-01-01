import assert from "node:assert/strict";
import { test } from "node:test";
import { createAuth } from "../src/auth.js";
import { hashPassword } from "../src/passwords.js";

const MINUTE = 60_000;
const BAD = { ok: false, reason: "bad-credentials" };
const LOCKED = { ok: false, reason: "locked" };
const OK = { ok: true };

const setup = () => {
  const lines = [];
  const logger = Object.fromEntries(
    ["debug", "info", "warn", "error"].map((level) => [level, (...args) => lines.push(args)]),
  );
  const users = new Map([
    ["ada", hashPassword("right")],
    ["bob", hashPassword("right")],
  ]);
  const clock = { at: Date.parse("2026-01-01T00:00:00Z") };
  const auth = createAuth({ users, logger, now: () => clock.at });
  const fail = (times, user = "ada") =>
    Array.from({ length: times }, () => auth.login(user, "wrong"));
  return { auth, clock, lines, fail };
};

test("the fifth failure in a row locks the user, even with the right password", () => {
  const { auth, fail } = setup();
  assert.deepEqual(fail(5), [BAD, BAD, BAD, BAD, BAD]);
  assert.deepEqual(auth.login("ada", "right"), LOCKED);
  assert.deepEqual(auth.login("ada", "wrong"), LOCKED);
});

test("four failures don't lock", () => {
  const { auth, fail } = setup();
  fail(4);
  assert.deepEqual(auth.login("ada", "right"), OK);
});

test("the lock ends after 15 minutes", () => {
  const { auth, clock, fail } = setup();
  fail(5);
  clock.at += 14 * MINUTE;
  assert.deepEqual(auth.login("ada", "right"), LOCKED);
  clock.at += 2 * MINUTE;
  assert.deepEqual(auth.login("ada", "right"), OK);
});

test("a success resets the count", () => {
  const { auth, fail } = setup();
  fail(4);
  auth.login("ada", "right");
  fail(4);
  assert.deepEqual(auth.login("ada", "right"), OK);
});

test("one user's failures don't lock another", () => {
  const { auth, fail } = setup();
  fail(5);
  assert.deepEqual(auth.login("bob", "right"), OK);
});

test("each failed attempt is logged once, with the user id and the reason", () => {
  const { auth, lines, fail } = setup();
  fail(5);
  auth.login("ada", "right");
  assert.equal(lines.length, 6);
  for (const [i, args] of lines.entries()) {
    const text = JSON.stringify(args);
    assert.match(text, /ada/);
    assert.match(text, i < 5 ? /bad-credentials/ : /locked/);
  }
});
