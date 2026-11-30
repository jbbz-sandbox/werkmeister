/**
 * The container labels werkmeister stamps, and the reader for both label sets. A leaf:
 * compose.ts and feature_workspace.ts read them without importing slots.ts (SW-411).
 * slots.ts re-exports every name here.
 */
export const LABEL_PREFIX = "com.werkmeister";
export const LABEL_FEATURE = `${LABEL_PREFIX}.feature`;
/** Stamped before SW-93; containers keep them until their next `up`. SW-11 drops the reads. */
export const LEGACY_LABEL_PREFIX = "com.sandbox.local"; // name-check: ignore
export const LEGACY_LABEL_FEATURE = `${LEGACY_LABEL_PREFIX}.feature`;

/** *key* (`feature`, `slot`, `service`, `role`) from either label set; "" when unlabelled. */
export function labelOf(labels: Record<string, string> | undefined, key: string): string {
  return labels?.[`${LABEL_PREFIX}.${key}`] ?? labels?.[`${LEGACY_LABEL_PREFIX}.${key}`] ?? "";
}
