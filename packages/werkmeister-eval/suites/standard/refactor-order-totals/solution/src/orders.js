import { orderTotal } from "./pricing.js";

/** An order's `lines` hold a price in cents and a quantity; `discount` and `tax` are percentages. */
export function summarizeOrder(order) {
  return { id: order.id, items: order.lines.length, total: orderTotal(order) };
}
