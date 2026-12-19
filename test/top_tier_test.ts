import { assertEquals } from "@std/assert";
import { resolveConfig } from "../src/config.ts";
import { choiceLabel, isTopTier } from "../src/shared/top-tier.ts";
import type { ModelDescription } from "../src/host/types.ts";

const listed = (
  id: string,
  resolved: string | null,
  label: string,
): ModelDescription => ({
  id,
  resolved,
  label,
  description: "",
  secondary: false,
  default: false,
});

// As each provider listed them on 2026-12-15.
const claude = [
  listed("opus", "claude-opus-5-5", "Opus 5.5"),
  listed("claude-fable-5-2", "claude-fable-5-2", "Fable 5.2"),
  listed("sonnet", "claude-sonnet-5-5", "Sonnet 5.5"),
];
const gemini = [
  listed("gemini-4-carbon-high", "gemini-4-carbon-high", "Gemini 4 Carbon"),
  listed("gemini-4-neon-high", "gemini-4-neon-high", "Gemini 4 Neon"),
  listed(
    "gemini-pro-orchestrator",
    "gemini-pro-orchestrator",
    "Orchestrator (Carbon)",
  ),
];

Deno.test("Claude's Fable and Gemini's Carbon are top tier by default", () => {
  assertEquals(isTopTier("claude-fable-5-2", claude), true);
  assertEquals(isTopTier("claude-fable-5-1"), true);
  assertEquals(isTopTier("claude-mythos-1"), true);
  assertEquals(isTopTier("gemini-4-carbon-high", gemini), true);
  assertEquals(isTopTier("claude-opus-5-5", claude), false);
  assertEquals(isTopTier("opus", claude), false);
  assertEquals(isTopTier("gemini-4-neon-high", gemini), false);
  // Codex lists none above the rest.
  assertEquals(isTopTier("gpt-6.1-terra"), false);
  assertEquals(isTopTier("gpt-6-astra"), false);
});

Deno.test("a model is known by the name and full id its profile lists", () => {
  // Named for its family only in its label.
  assertEquals(isTopTier("gemini-pro-orchestrator", gemini), true);
  const aliased = [listed("best", "claude-fable-5-2", "Best")];
  assertEquals(isTopTier("best", aliased), true);
  assertEquals(isTopTier("best"), false);
});

Deno.test("no model is not top tier", () => {
  assertEquals(isTopTier(null), false);
  assertEquals(isTopTier(undefined, claude), false);
  assertEquals(isTopTier(""), false);
});

Deno.test("the config's patterns replace the defaults", () => {
  const patterns = ["gpt-6-ASTRA", "claude-*-5-5"];
  assertEquals(isTopTier("gpt-6-astra", [], patterns), true);
  assertEquals(isTopTier("claude-opus-5-5", claude, patterns), true);
  assertEquals(isTopTier("opus", claude, patterns), true);
  assertEquals(isTopTier("claude-fable-5-2", claude, patterns), false);
  // A pattern is no regular expression.
  assertEquals(isTopTier("gpt-6xastra", [], ["gpt-6.astra"]), false);
  // An empty list marks none; a blank pattern marks nothing.
  assertEquals(isTopTier("claude-fable-5-2", claude, []), false);
  assertEquals(isTopTier("claude-fable-5-2", claude, [" "]), false);
});

Deno.test("a top-tier choice is marked in its label", () => {
  assertEquals(choiceLabel("Fable 5.2", true), "Fable 5.2 ✦");
  assertEquals(choiceLabel("Opus 5.5", false), "Opus 5.5");
});

Deno.test("topTierModels is read from the config, and null when left out", () => {
  const base = { profiles: ["~/.claude"] };
  assertEquals(resolveConfig(base, "/x").topTierModels, null);
  assertEquals(
    resolveConfig({ ...base, topTierModels: ["fable", "astra"] }, "/x")
      .topTierModels,
    ["fable", "astra"],
  );
});
