import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { productPage } from "../src/products.js";

test("the product page shows the stock", async () => {
  const server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json", connection: "close" });
    res.end(JSON.stringify({ quantity: 3 }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const url = `http://127.0.0.1:${server.address().port}`;
    assert.equal(await productPage(url, { sku: "mug-1", name: "Mug" }), "Mug: 3 in stock");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
