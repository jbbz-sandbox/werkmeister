// SW-1657: the 1536 and 2560 MiB steps printed as 1G and 2G, so a recommended limit could sit just above
// the observed peak instead of 1.5 times it.

import assert from "node:assert/strict";
import { test } from "node:test";

import { recommendLimits } from "../dist/stats.js";

/** The limit recommended for a container that peaked at *maxMem* MiB. */
const limitFor = (maxMem) =>
  recommendLimits({ api: { samples: 1, maxCpu: 10, maxMem } })[0].recommended_memory;

test("every step prints as the size it stands for (SW-1657)", () => {
  const steps = {
    64: "64M",
    128: "128M",
    256: "256M",
    512: "512M",
    1024: "1G",
    1536: "1536M",
    2048: "2G",
    2560: "2560M",
    3072: "3G",
    4096: "4G",
    6144: "6G",
    8192: "8G",
    9000: "9G", // above the last step: the next whole GB
  };
  // The limit is 1.5 times the peak.
  for (const [mib, printed] of Object.entries(steps))
    assert.equal(limitFor(Number(mib) / 1.5), printed, `${mib} MiB`);
});

test("a 1000 MiB peak is recommended 1536M, not 1G", () => {
  assert.equal(limitFor(1000), "1536M");
});
