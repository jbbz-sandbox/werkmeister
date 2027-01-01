const money = (cents) => `$${(cents / 100).toFixed(2)}`;

export function renderInvoice(order) {
  const rows = order.lines.map(
    (line) => `${line.quantity} x ${line.name}: ${money(line.cents * line.quantity)}`,
  );
  const sum = order.lines.reduce((cents, line) => cents + line.cents * line.quantity, 0);
  const afterDiscount = sum - Math.round((sum * (order.discount ?? 0)) / 100);
  const due = afterDiscount + Math.round((afterDiscount * (order.tax ?? 0)) / 100);
  return [`Invoice ${order.id}`, ...rows, `Total: ${money(due)}`].join("\n");
}
