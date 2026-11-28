import assert from "node:assert/strict";

export const NOT_REGENERATED =
  "strategy-jit.snapshot.json is not regenerated: rerun with UPDATE_SNAPSHOT=1";

/**
 * Fail with the regenerate hint unless *raw* is exactly what the writer would print.
 * SW-895: `merge=union` keeps both sides of a conflicting line; a duplicated key fails too, as the reparse keeps one (SW-1199).
 * SW-1224: both sides editing an array's last line drops a comma, so the parse itself fails: that gets the hint too.
 */
export function assertRegenerated(raw) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    assert.fail(`${NOT_REGENERATED} (${e.message})`);
  }
  assert.equal(raw, JSON.stringify(parsed, null, 2) + "\n", NOT_REGENERATED);
  return parsed;
}
