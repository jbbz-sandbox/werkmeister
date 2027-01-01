const percentOf = (cents, percent) => Math.round((cents * (percent ?? 0)) / 100);

/** What the customer pays, in cents: the lines, less the discount, plus tax. */
export function orderTotal({ lines, discount, tax }) {
  const subtotal = lines.reduce((cents, line) => cents + line.cents * line.quantity, 0);
  const discounted = subtotal - percentOf(subtotal, discount);
  return discounted + percentOf(discounted, tax);
}
