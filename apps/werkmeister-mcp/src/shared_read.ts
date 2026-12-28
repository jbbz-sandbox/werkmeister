/**
 * SW-1305: one costly read for everyone who polls it. A caller that can live with a result up to
 * *maxAgeMs* old gets the last one, or joins the read already running. A caller that names no age has
 * just changed something: it gets a read that began after it asked.
 */
export function sharedRead<T>(read: () => Promise<T>): (maxAgeMs?: number) => Promise<T> {
  let count = 0;
  /** The newest result, dated by when its read began. */
  let last: { n: number; at: number; value: T } | null = null;
  /** The newest read still running. */
  let running: Promise<T> | null = null;

  const start = (): Promise<T> => {
    const n = ++count;
    const at = Date.now();
    const mine = read()
      .then((value) => {
        // A slow older read must not put back what a newer one already replaced.
        if (!last || n > last.n) last = { n, at, value };
        return value;
      })
      .finally(() => {
        if (running === mine) running = null;
      });
    running = mine;
    return mine;
  };

  return (maxAgeMs) => {
    if (maxAgeMs === undefined) return start();
    if (last && Date.now() - last.at <= maxAgeMs) return Promise.resolve(last.value);
    return running ?? start();
  };
}
