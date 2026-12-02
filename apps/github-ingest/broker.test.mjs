// The broker is a stub until POST /session lands: it must hand out nothing.

import assert from "node:assert/strict";
import { test } from "node:test";
import { handler } from "./lambda/broker.mjs";

test("the stub broker answers 501 and returns no keys or queue", async () => {
  const r = await handler({ headers: { authorization: "Bearer ghu_x" } });
  assert.equal(r.statusCode, 501);
  assert.deepEqual(JSON.parse(r.body), { error: "not implemented" });
});
