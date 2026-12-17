/**
 * What the new-session form's Advanced section holds that is not its
 * default, said in a few words, so it shows while the section is folded.
 */

import type { ModelDescription, ProviderDescription } from "../host/types.ts";
import type { DraftValue } from "./drafts.ts";

/** A setting under Advanced that is not its default. */
export interface AdvancedChip {
  /** The form field it is, to open and focus: `template`, `model`, … */
  field: string;
  label: string;
}

export interface AdvancedState {
  /** The name of the template picked, if one is. */
  template: string | null;
  /** The agent the form starts, and the one it starts unasked. */
  provider: ProviderDescription;
  defaultProvider: ProviderDescription;
  /** The profile shown, and the one helm would pick unasked. */
  profile: string;
  autoProfile: string;
  /** The models the profile offers, and the model draft. */
  models: ModelDescription[];
  model: DraftValue | undefined;
  mode: DraftValue | undefined;
  sandbox: DraftValue | undefined;
  defaultSandbox: boolean;
  instructions: DraftValue | undefined;
}

/** The settings under Advanced that are not their defaults, in form order. */
export function advancedChips(state: AdvancedState): AdvancedChip[] {
  const chips: AdvancedChip[] = [];
  const { provider } = state;
  if (state.template) {
    chips.push({ field: "template", label: `Template: ${state.template}` });
  }
  if (provider.id !== state.defaultProvider.id) {
    chips.push({ field: "provider", label: provider.label });
  }
  if (state.profile !== state.autoProfile) {
    chips.push({ field: "profile", label: `Profile: ${state.profile}` });
  }
  const model = typeof state.model === "string" ? state.model : "";
  const fallback = state.models.find((each) => each.default)?.id ?? "";
  if (model && model !== fallback) {
    const offered = state.models.find((each) => each.id === model);
    // A model the profile does not offer is not what the form shows,
    // unless its models are not known yet.
    if (offered || state.models.length === 0) {
      chips.push({ field: "model", label: offered?.label ?? model });
    }
  }
  if (typeof state.mode === "string" && state.mode !== provider.defaultMode) {
    const mode = provider.modes.find((each) => each.id === state.mode);
    if (mode) {
      chips.push({ field: "mode", label: `Permissions: ${mode.label}` });
    }
  }
  if (
    provider.sandbox && typeof state.sandbox === "boolean" &&
    state.sandbox !== state.defaultSandbox
  ) {
    chips.push({
      field: "sandbox",
      label: state.sandbox ? "Sandbox on" : "Sandbox off",
    });
  }
  if (typeof state.instructions === "string" && state.instructions.trim()) {
    chips.push({ field: "instructions", label: "System prompt" });
  }
  return chips;
}
