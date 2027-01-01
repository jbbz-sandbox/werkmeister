import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { getStock, InventoryUnavailableError, UnknownSkuError } from "../src/clients/inventory.js";

const OK = [200, { quantity: 7 }];
const DOWN = [503, {}];
const DROPPED = "dropped";
// Ends a client that never gives up, so an unfixed one fails here instead of hanging.
const STOP_AFTER = 20;

/** Runs *fn* against a service that gives *answers* in order, the last one repeated. */
async function withInventory(answers, fn) {
  const calls = [];
  const server = createServer((req, res) => {
    calls.push(req.url);
    const answer = calls.length > STOP_AFTER ? OK : (answers[calls.length - 1] ?? answers.at(-1));
    if (answer === DROPPED) return req.socket.destroy();
    res.writeHead(answer[0], { "content-type": "application/json", connection: "close" });
    res.end(JSON.stringify(answer[1]));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    return await fn(`http://127.0.0.1:${server.address().port}`, calls);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

test("returns the quantity", () =>
  withInventory([OK], async (url, calls) => {
    assert.equal(await getStock(url, "mug-1"), 7);
    assert.deepEqual(calls, ["/stock/mug-1"]);
  }));

test("succeeds on the third call", () =>
  withInventory([DOWN, DROPPED, OK], async (url, calls) => {
    assert.equal(await getStock(url, "mug-1"), 7);
    assert.equal(calls.length, 3);
  }));

for (const [name, answer] of [
  ["5xx answers", DOWN],
  ["dropped connections", DROPPED],
])
  test(`${name}: three calls, then InventoryUnavailableError`, () =>
    withInventory([answer], async (url, calls) => {
      await assert.rejects(getStock(url, "mug-1"), InventoryUnavailableError);
      assert.equal(calls.length, 3);
    }));

test("a 404 is one call, then UnknownSkuError", () =>
  withInventory([[404, {}]], async (url, calls) => {
    await assert.rejects(getStock(url, "nope"), UnknownSkuError);
    assert.equal(calls.length, 1);
  }));
