import { assertEquals } from "@std/assert";
import { serviceAndModel } from "../src/client/session-model.ts";
import type { ModelDescription } from "../src/host/types.ts";

const models: ModelDescription[] = [{
  id: "opus",
  resolved: "claude-opus-5-5",
  label: "Opus 5.5",
  description: "",
  secondary: false,
  default: true,
}];

const name = (model: string | null, offered = models) =>
  serviceAndModel({ provider: "claude", model }, offered);

Deno.test("a session is named by its service and full model id", () => {
  assertEquals(name("claude-opus-5-5"), "claude-opus-5-5");
  // Chosen in helm by the short name the provider lists.
  assertEquals(name("opus"), "claude-opus-5-5");
});

Deno.test("a session's service is named even when its model id is not", () => {
  assertEquals(name("opus", []), "claude opus");
  assertEquals(name(null), "claude");
});

Deno.test("a Codex session is named by its service and the model it reported", () => {
  const codex = (model: string | null) =>
    serviceAndModel({ provider: "codex", model }, []);
  assertEquals(codex("gpt-6-astra"), "codex gpt-6-astra");
  assertEquals(codex(null), "codex");
});
