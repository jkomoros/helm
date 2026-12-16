import { assertEquals, assertNotEquals, assertThrows } from "@std/assert";
import {
  modelSegments,
  modelTier,
  PROFILE_PALETTE_SIZE,
  profileClass,
  profileSlots,
  providerClass,
  tierClass,
} from "../src/client/identity-colors.ts";
import { resolveConfig } from "../src/config.ts";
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

const profiles = [
  "~/.claude",
  "~/.claude-fourth",
  "~/.claude-primary",
  "~/.claude-second",
  "~/.claude-third",
  "~/.codex",
  "~/.gemini",
];

Deno.test("every profile today has a colour of its own", () => {
  const slots = profileSlots(profiles);
  assertEquals(slots.size, profiles.length);
  assertEquals(new Set(slots.values()).size, profiles.length);
  for (const slot of slots.values()) {
    assertEquals(slot >= 0 && slot < PROFILE_PALETTE_SIZE, true);
  }
});

Deno.test("a profile's colour does not depend on the order it is listed in", () => {
  const forward = profileSlots(profiles);
  const backward = profileSlots([...profiles].reverse());
  assertEquals([...forward].sort(), [...backward].sort());
});

Deno.test("adding a profile leaves the others' colours alone", () => {
  const before = profileSlots(profiles);
  // Its name hashes to the one colour free; one that hashed onto another's,
  // and came first by name, would take it.
  const after = profileSlots([...profiles, "~/.claude-alt"]);
  for (const [name, slot] of before) assertEquals(after.get(name), slot);
  assertEquals(new Set(after.values()).size, profiles.length + 1);
});

Deno.test("profiles that hash alike take the next free colour", () => {
  const many = Array.from(
    { length: PROFILE_PALETTE_SIZE },
    (_, i) => `p${i}`,
  );
  const slots = profileSlots(many);
  assertEquals(new Set(slots.values()).size, PROFILE_PALETTE_SIZE);
  // Past the palette's size colours are shared, never missing.
  const more = profileSlots([...many, "one-more"]);
  assertEquals(more.size, PROFILE_PALETTE_SIZE + 1);
});

Deno.test("the config pins a profile's colour, and the rest keep clear", () => {
  const free = profileSlots(profiles);
  const codex = free.get("codex")!;
  const pinned = profileSlots(profiles, { "claude-second": codex });
  assertEquals(pinned.get("claude-second"), codex);
  assertNotEquals(pinned.get("codex"), codex);
  // Out of range is ignored.
  assertEquals(profileSlots(profiles, { codex: 99 }).get("codex"), codex);
});

Deno.test("a profile's class names its colour; a reserve one is muted", () => {
  const slots = profileSlots(profiles);
  assertEquals(
    profileClass("~/.codex", slots),
    `profile-c${slots.get("codex")}`,
  );
  assertEquals(
    profileClass("~/.claude-other", slots, true),
    "profile-reserve",
  );
  assertEquals(profileClass("~/.unknown", slots), "");
});

Deno.test("model tiers rise alike across providers", () => {
  // As each provider listed them on 2026-12-15.
  const claude = [
    listed("opus", "claude-opus-5-5", "Opus 5.5"),
    listed("claude-fable-5-2", "claude-fable-5-2", "Fable 5.2"),
    listed("sonnet", "claude-sonnet-5-5", "Sonnet 5.5"),
    listed("haiku", "claude-haiku-5-5", "Haiku 5.5"),
  ];
  assertEquals(modelTier("haiku", claude), 1);
  assertEquals(modelTier("sonnet", claude), 2);
  assertEquals(modelTier("claude-opus-5-5", claude), 3);
  assertEquals(modelTier("claude-fable-5-2", claude), 4);
  assertEquals(modelTier("claude-mythos-1"), 4);
  assertEquals(modelTier("gpt-6.1-terra"), 2);
  assertEquals(modelTier("gpt-6-astra"), 3);
  assertEquals(modelTier("gpt-6-mini"), 1);
  assertEquals(modelTier("gemini-4-neon-high"), 3);
  assertEquals(modelTier("gemini-4-carbon-high"), 4);
  assertEquals(modelTier("gemini-3-flash"), 1);
  // Named for its family only in its label.
  const gemini = [
    listed("gemini-pro-orchestrator", null, "Orchestrator (Carbon)"),
  ];
  assertEquals(modelTier("gemini-pro-orchestrator", gemini), 4);
  assertEquals(modelTier("mystery-7"), 0);
  assertEquals(modelTier(null), 0);
});

Deno.test("the top of the ramp is whatever the config calls top tier", () => {
  assertEquals(modelTier("gpt-6-astra", [], ["astra"]), 4);
  assertEquals(modelTier("claude-fable-5-2", [], []), 0);
  assertEquals(tierClass(0), "");
  assertEquals(tierClass(4), "tier-4");
});

Deno.test("a model's name splits into vendor, family and version", () => {
  const parts = (name: string) =>
    modelSegments(name).map((segment) => `${segment.part}:${segment.text}`);
  assertEquals(parts("claude-opus-5-5"), [
    "vendor:claude",
    "sep:-",
    "family:opus",
    "sep:-",
    "version:5-5",
  ]);
  assertEquals(parts("codex gpt-6.1-terra"), [
    "vendor:codex",
    "sep: ",
    "vendor:gpt",
    "sep:-",
    "version:6.1",
    "sep:-",
    "family:terra",
  ]);
  assertEquals(parts("antigravity gemini-4-carbon-high"), [
    "vendor:antigravity",
    "sep: ",
    "vendor:gemini",
    "sep:-",
    "version:4",
    "sep:-",
    "family:carbon-high",
  ]);
  assertEquals(parts("claude"), ["vendor:claude"]);
  // Nothing is lost.
  for (const name of ["claude-haiku-4-5-20251001", "codex o9", "x--y"]) {
    assertEquals(modelSegments(name).map((s) => s.text).join(""), name);
  }
});

Deno.test("a vendor word, or a provider, takes its provider's colour", () => {
  assertEquals(providerClass("claude"), "provider-claude");
  assertEquals(providerClass("Anthropic"), "provider-claude");
  assertEquals(providerClass("codex"), "provider-codex");
  assertEquals(providerClass("gpt"), "provider-codex");
  assertEquals(providerClass("antigravity"), "provider-antigravity");
  assertEquals(providerClass("gemini"), "provider-antigravity");
  assertEquals(providerClass("opus"), "");
  assertEquals(providerClass(null), "");
  // Every vendor segment of a model's name has one.
  for (const name of ["claude-opus-5-5", "codex gpt-6.1-terra"]) {
    for (const segment of modelSegments(name)) {
      if (segment.part === "vendor") {
        assertNotEquals(providerClass(segment.text), "");
      }
    }
  }
});

Deno.test("profileColors is read from the config, and checked", () => {
  const base = { dataDir: "/tmp/helm-test" };
  assertEquals(resolveConfig(base, "/x").profileColors, null);
  assertEquals(
    resolveConfig({ ...base, profileColors: { codex: 2 } }, "/x")
      .profileColors,
    { codex: 2 },
  );
  assertThrows(() =>
    resolveConfig({ ...base, profileColors: { codex: 8 } }, "/x")
  );
  assertThrows(() => resolveConfig({ ...base, profileColors: [1] }, "/x"));
});
