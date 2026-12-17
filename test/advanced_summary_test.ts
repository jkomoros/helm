import { assertEquals } from "@std/assert";
import {
  advancedChips,
  type AdvancedState,
} from "../src/client/advanced-summary.ts";
import type {
  ModelDescription,
  ProviderDescription,
} from "../src/host/types.ts";

function provider(
  id: "claude" | "codex",
  label: string,
  sandbox: boolean,
): ProviderDescription {
  return {
    id,
    label,
    agent: label,
    version: null,
    profiles: ["alice", "work"],
    defaultProfile: "alice",
    reserveProfiles: [],
    modes: [
      { id: "auto", label: "Auto", description: "" },
      { id: "plan", label: "Plan", description: "" },
    ],
    defaultMode: "auto",
    sandbox,
    resumesElsewhere: false,
    carriesTranscript: true,
  };
}

const claude = provider("claude", "Claude", true);
const codex = provider("codex", "Codex", false);

function model(id: string, label: string, isDefault = false): ModelDescription {
  return {
    id,
    resolved: null,
    label,
    description: "",
    secondary: false,
    default: isDefault,
  };
}

const models = [model("default", "Default", true), model("opus", "Opus")];

const defaults: AdvancedState = {
  template: null,
  provider: claude,
  profile: "alice",
  autoProfile: "alice",
  models,
  model: undefined,
  mode: undefined,
  sandbox: undefined,
  defaultSandbox: true,
  instructions: undefined,
};

const labels = (state: Partial<AdvancedState>) =>
  advancedChips({ ...defaults, ...state }).map((each) => each.label);

Deno.test("advancedChips: nothing extra when all is default", () => {
  assertEquals(labels({}), []);
  // Drafts that hold the defaults are defaults too.
  assertEquals(
    labels({
      model: "default",
      mode: "auto",
      sandbox: true,
      instructions: "  ",
    }),
    [],
  );
});

Deno.test("advancedChips: names each setting that is not its default", () => {
  assertEquals(
    labels({
      template: "Bug fix",
      profile: "work",
      model: "opus",
      mode: "plan",
      sandbox: false,
      instructions: "Be terse.",
    }),
    [
      "Template: Bug fix",
      "Profile: work",
      "Opus",
      "Permissions: Plan",
      "Sandbox off",
      "System prompt",
    ],
  );
  assertEquals(
    advancedChips({ ...defaults, template: "Bug fix" })[0].field,
    "template",
  );
});

Deno.test("advancedChips: another agent has no chip (its switch is always shown); its sandbox switch does not apply", () => {
  assertEquals(labels({ provider: codex, sandbox: false }), []);
});

Deno.test("advancedChips: a model the profile no longer offers is not shown", () => {
  assertEquals(labels({ model: "gone" }), []);
  // Until the profile's models are known, the draft is what is chosen.
  assertEquals(labels({ models: [], model: "opus" }), ["opus"]);
});
