import assert from "node:assert/strict";
import { test } from "node:test";
import { createAuth } from "../src/auth.js";
import { hashPassword } from "../src/passwords.js";

const setup = () => {
  const lines = [];
  const logger = Object.fromEntries(
    ["debug", "info", "warn", "error"].map((level) => [level, (...args) => lines.push(args)]),
  );
  const users = new Map([["ada", hashPassword("right")]]);
  return { lines, auth: createAuth({ users, logger, now: () => 1000 }) };
};

test("the right password logs in, and the login is logged", () => {
  const { auth, lines } = setup();
  assert.deepEqual(auth.login("ada", "right"), { ok: true });
  assert.equal(auth.lastLogin("ada"), 1000);
  assert.deepEqual(lines, [["login", { userId: "ada" }]]);
});

test("a wrong password or an unknown user is refused", () => {
  const { auth } = setup();
  assert.deepEqual(auth.login("ada", "wrong"), { ok: false, reason: "bad-credentials" });
  assert.deepEqual(auth.login("bob", "right"), { ok: false, reason: "bad-credentials" });
  assert.equal(auth.lastLogin("ada"), null);
});
