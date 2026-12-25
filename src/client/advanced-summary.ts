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
  /**
   * The agent the form starts. It has no chip: its switch is always shown,
   * outside Advanced.
   */
  provider: ProviderDescription;
  /** The profile shown, and the one helm would pick unasked. */
  profile: string;
  autoProfile: string;
  /** The models the profile offers, and the one the form shows of them. */
  models: ModelDescription[];
  model: DraftValue | undefined;
  /** The model chosen that this profile does not offer (`formModel`). */
  missingModel?: string | null;
  mode: DraftValue | undefined;
  sandbox: DraftValue | undefined;
  defaultSandbox: boolean;
  instructions: DraftValue | undefined;
  /** "Pause when its account's quota resets" is ticked. */
  untilReset?: DraftValue | undefined;
}

/** The settings under Advanced that are not their defaults, in form order. */
export function advancedChips(state: AdvancedState): AdvancedChip[] {
  const chips: AdvancedChip[] = [];
  const { provider } = state;
  if (state.template) {
    chips.push({ field: "template", label: `Template: ${state.template}` });
  }
  if (state.profile !== state.autoProfile) {
    chips.push({ field: "profile", label: `Profile: ${state.profile}` });
  }
  const model = typeof state.model === "string" ? state.model : "";
  const fallback = state.models.find((each) => each.default)?.id ?? "";
  if (state.missingModel) {
    // Said even while Advanced is folded: the form is not on the choice.
    chips.push({
      field: "model",
      label: `${state.missingModel} isn't offered here`,
    });
  } else if (model && model !== fallback) {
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
  if (state.untilReset === true) {
    chips.push({ field: "untilReset", label: "Pauses at reset" });
  }
  if (typeof state.instructions === "string" && state.instructions.trim()) {
    chips.push({ field: "instructions", label: "System prompt" });
  }
  return chips;
}
