import { assertEquals } from "@std/assert";
import type { ModelDescription } from "../src/host/types.ts";
import { formModel } from "../src/client/form-model.ts";

function model(
  id: string,
  label: string,
  extra: Partial<ModelDescription> = {},
): ModelDescription {
  return { id, label, description: "", ...extra } as ModelDescription;
}

// One login offers the aliases; another offers Fable by its full id only.
const first = [
  model("opus", "Opus 5.5", { default: true, resolved: "claude-opus-5-5" }),
  model("fable", "Fable 5.2", { resolved: "claude-fable-5-2" }),
];
const second = [
  model("opus", "Opus 5.5", { default: true, resolved: "claude-opus-5-5" }),
  model("claude-fable-5-2", "Fable 5.2"),
];
const third = [
  model("opus", "Opus 5.5", { default: true, resolved: "claude-opus-5-5" }),
];

Deno.test("a model chosen on one profile is kept on another that offers it", () => {
  assertEquals(formModel(second, "fable", [...first, ...second]), {
    id: "claude-fable-5-2",
    missing: null,
  });
  assertEquals(formModel(first, "claude-fable-5-2", [...first, ...second]), {
    id: "fable",
    missing: null,
  });
});

Deno.test("an alias is found by its full id on a profile that lists only that", () => {
  const aliased = [
    model("large", "Large 1", { default: true }),
    model("small", "Small 1", { resolved: "fake-small-1" }),
  ];
  const full = [
    model("large", "Large 1", { default: true }),
    model("fake-small-1", "Small 1"),
  ];
  assertEquals(formModel(full, "small", [...aliased, ...full]), {
    id: "fake-small-1",
    missing: null,
  });
});

Deno.test("a profile that does not offer the choice shows its default, and says so", () => {
  assertEquals(formModel(third, "fable", [...first, ...third]), {
    id: "opus",
    missing: "Fable 5.2",
  });
});

Deno.test("another agent's model falls back to the default without a word", () => {
  const codex = [model("gpt-5", "GPT-5", { default: true })];
  assertEquals(formModel(codex, "fable", codex), {
    id: "gpt-5",
    missing: null,
  });
});

Deno.test("no choice, or no models known yet, is the default", () => {
  assertEquals(formModel(first, undefined), { id: "opus", missing: null });
  assertEquals(formModel(first, ""), { id: "opus", missing: null });
  assertEquals(formModel([], "fable"), { id: "", missing: null });
});
