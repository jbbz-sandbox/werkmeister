import assert from "node:assert/strict";
import { test } from "node:test";
import { renderInvoice } from "../src/invoice.js";

test("an invoice lists each line and the total", () => {
  const order = { id: "A1", lines: [{ name: "Mug", cents: 1250, quantity: 2 }] };
  assert.equal(renderInvoice(order), "Invoice A1\n2 x Mug: $25.00\nTotal: $25.00");
});
