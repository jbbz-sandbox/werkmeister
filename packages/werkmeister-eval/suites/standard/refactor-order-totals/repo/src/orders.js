/** An order's `lines` hold a price in cents and a quantity; `discount` and `tax` are percentages. */
export function summarizeOrder(order) {
  let subtotal = 0;
  for (const line of order.lines) subtotal += line.cents * line.quantity;
  const discounted = subtotal - Math.round((subtotal * (order.discount ?? 0)) / 100);
  const total = discounted + Math.round((discounted * (order.tax ?? 0)) / 100);
  return { id: order.id, items: order.lines.length, total };
}
