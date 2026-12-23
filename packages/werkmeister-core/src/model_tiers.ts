/**
 * Model tiers (SW-577): werkmeister, not the harness, picks a workspace's model.
 * `--model` takes a tier or a model; a tier resolves through `models:` in
 * ~/.werkmeister/config.yaml, merged over {@link BUILTIN_MODELS} one tier at a time.
 */

import { type GlobalConfig, loadConfig } from "./config.js";
import { WorkspaceError } from "./errors.js";
import type { HarnessId } from "./harness/types.js";

export const MODEL_TIERS = ["small", "mid", "frontier", "advanced_frontier"] as const;
export type ModelTier = (typeof MODEL_TIERS)[number];

/**
 * Keyed by harness id: each harness takes its own value form (OpenCode only `provider/model`). Codex has none: set `models.codex`.
 * `null`: the harness takes no tier, so init records no model: the generic MCP adapter never passes one,
 * and Cursor leaves it to Grok's own default (no Grok model id confirmed on 1.0.116, SW-1533).
 */
export const BUILTIN_MODELS: Record<HarnessId, Partial<Record<ModelTier, string>> | null> = {
  claude: {
    small: "haiku",
    mid: "sonnet",
    frontier: "opus",
    // A full id: Claude Code may have no `fable` alias, and a bad value only fails on first use.
    advanced_frontier: "claude-fable-5-1",
  },
  opencode: {
    small: "anthropic/claude-haiku-5-5",
    mid: "anthropic/claude-sonnet-5-5",
    frontier: "anthropic/claude-opus-5-5",
    advanced_frontier: "anthropic/claude-fable-5-1",
  },
  codex: {},
  cursor: null,
  mcp: null,
};
const builtinFor = (harness: string) =>
  (BUILTIN_MODELS as Record<string, Partial<Record<ModelTier, string>> | null | undefined>)[
    harness
  ];

const isTier = (v: string): v is ModelTier => (MODEL_TIERS as readonly string[]).includes(v);
const isDict = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export type TierEntry = { model: string; origin: "YAML" | "default" } | undefined;

/** `default_tier` and each harness's merged map, every value tagged with where it came from. */
export function modelTiers(cfg: GlobalConfig = loadConfig()): {
  defaultTier: ModelTier;
  defaultOrigin: "YAML" | "default";
  byHarness: Record<string, Record<ModelTier, TierEntry>>;
} {
  const models = isDict(cfg.models) ? cfg.models : {};
  const rawDefault = models.default_tier;
  if (rawDefault !== undefined && !(typeof rawDefault === "string" && isTier(rawDefault)))
    throw new WorkspaceError(
      `models.default_tier must be one of ${MODEL_TIERS.join(", ")} (got ${String(rawDefault)})`,
    );
  const harnesses = new Set([
    ...Object.keys(BUILTIN_MODELS).filter((h) => builtinFor(h) !== null),
    ...Object.keys(models).filter((k) => k !== "default_tier" && isDict(models[k])),
  ]);
  const byHarness: Record<string, Record<ModelTier, TierEntry>> = {};
  for (const h of harnesses) {
    const mine = isDict(models[h]) ? models[h] : {};
    byHarness[h] = Object.fromEntries(
      MODEL_TIERS.map((t) => {
        const v = mine[t];
        if (typeof v === "string" && v.trim()) return [t, { model: v.trim(), origin: "YAML" }];
        const builtin = builtinFor(h)?.[t];
        return [t, builtin ? { model: builtin, origin: "default" } : undefined];
      }),
    ) as Record<ModelTier, TierEntry>;
  }
  return {
    defaultTier: (rawDefault as ModelTier | undefined) ?? "frontier",
    defaultOrigin: rawDefault === undefined ? "default" : "YAML",
    byHarness,
  };
}

/**
 * The model to record for *value* on *harness*: blank is the default tier, a tier
 * name its mapped model, anything else itself. Throws when a tier has no model for
 * the harness, never falling back to the harness's own default.
 */
export function resolveModel(
  value: string | null | undefined,
  harness: string,
  cfg?: GlobalConfig,
): { model: string | null; tier: ModelTier | null } {
  const given = (value ?? "").trim();
  if (builtinFor(harness) === null) return { model: given || null, tier: null };
  if (given && !isTier(given)) return { model: given, tier: null };
  const tiers = modelTiers(cfg ?? loadConfig());
  const tier = given ? (given as ModelTier) : tiers.defaultTier;
  const model = tiers.byHarness[harness]?.[tier]?.model;
  if (!model)
    throw new WorkspaceError(
      `No model for tier ${tier} on harness ${harness}: set models.${harness}.${tier} in ~/.werkmeister/config.yaml`,
    );
  return { model, tier };
}
