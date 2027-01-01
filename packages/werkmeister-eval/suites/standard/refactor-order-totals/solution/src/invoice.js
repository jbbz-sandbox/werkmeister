import { orderTotal } from "./pricing.js";

const money = (cents) => `$${(cents / 100).toFixed(2)}`;

export function renderInvoice(order) {
  const rows = order.lines.map(
    (line) => `${line.quantity} x ${line.name}: ${money(line.cents * line.quantity)}`,
  );
  return [`Invoice ${order.id}`, ...rows, `Total: ${money(orderTotal(order))}`].join("\n");
}
