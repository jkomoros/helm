/**
 * What helm knows of each provider that is not behaviour: what to call it,
 * where it keeps its logins, and what its permission modes mean. Behaviour is
 * in its driver, and what its events mean in `dialect.ts` and `normalize.ts`.
 */

import type { ModeDescription, ProviderId } from "./types.ts";

interface ProviderMode extends Omit<ModeDescription, "id"> {
  /**
   * How much the mode lets a session do unasked, comparable between
   * providers. 0: reads only. 1: asks before edits and commands. 2: edits
   * unasked. 3: what is judged or confined to be routine unasked. 4: asks for
   * nothing. The scale is the agent bus's (`docs/agent-bus.md`, "Authority").
   */
  width: 0 | 1 | 2 | 3 | 4;
  /**
   * Whether the provider itself runs the mode's commands in a sandbox, as
   * helm's sandbox switch does for a provider that has one.
   */
  confined?: true;
}

export interface ProviderFacts {
  /** How the page names it. */
  label: string;
  /** Its agent, as an agent or a human is told of it. */
  agent: string;
  /**
   * Other names an agent may give it when it asks for a sub-agent of this
   * provider: the model family or the company, as a person would say it.
   */
  aliases: string[];
  /**
   * The model family its sessions run on, where that is not the label: what
   * an agent is told the provider is.
   */
  family?: string;
  /** The directory it keeps its login in, which it finds without being told. */
  configDir: string;
  modes: Record<string, ProviderMode>;
  /** The mode of a new session, where helm's config does not say. */
  defaultMode: string;
  /**
   * The mode a session moved here starts in, by what it came from: one that
   * asked before edits (widths 0 and 1), one that let edits go ahead (2), or
   * a wider one.
   */
  arrival: { asking: string; edits: string; wide: string };
  /** What confines its commands, where helm's sandbox switch does not. */
  confinement?: string;
  /**
   * Its agent takes a message sent in mid-turn only between tool calls: one
   * that comes after the turn's last tool call waits, and is answered by a
   * turn of its own. Left out, a message in mid-turn steers the turn at once.
   */
  queuesAfterTools?: true;
  /**
   * The arguments of its CLI's own update command (`claude update`), which
   * helm runs when the CLI is too old, by itself or on the user's tap
   * (docs/cli-update.md).
   * Left out, helm knows of none, and the user updates it themselves.
   */
  update?: string[];
}

export const PROVIDERS: Record<ProviderId, ProviderFacts> = {
  claude: {
    label: "Claude",
    agent: "Claude Code",
    aliases: ["anthropic"],
    configDir: "~/.claude",
    queuesAfterTools: true,
    update: ["update"],
    defaultMode: "auto",
    arrival: { asking: "default", edits: "acceptEdits", wide: "auto" },
    modes: {
      auto: {
        label: "Auto",
        description:
          "A classifier approves routine acts and asks about the rest.",
        width: 3,
      },
      acceptEdits: {
        label: "Accept edits",
        description: "File edits go ahead; other acts ask first.",
        width: 2,
      },
      default: {
        label: "Ask",
        description:
          "Asks before edits and commands your settings don't allow.",
        width: 1,
      },
      plan: {
        label: "Plan",
        description:
          "Reads and plans; changes nothing until you approve a plan.",
        width: 0,
      },
      bypassPermissions: {
        label: "Bypass",
        description: "Asks for nothing. Enabled by this machine's helm config.",
        width: 4,
      },
    },
  },
  // Codex's own presets, under the names its CLI gives them.
  codex: {
    label: "Codex",
    agent: "Codex",
    aliases: ["openai", "gpt"],
    family: "GPT",
    configDir: "~/.codex",
    defaultMode: "auto",
    arrival: { asking: "read-only", edits: "auto", wide: "auto" },
    confinement:
      "Codex runs commands in its own sandbox, set by the permission mode.",
    modes: {
      "read-only": {
        label: "Read only",
        description:
          "Reads files; asks before any edit, and before a command leaves the read-only sandbox.",
        width: 0,
        confined: true,
      },
      auto: {
        label: "Auto",
        description:
          "Edits and runs commands inside the workspace sandbox; Codex's own auto-review allows or refuses going outside it, as Claude's classifier does.",
        width: 3,
        confined: true,
      },
      "full-access": {
        label: "Full access",
        description:
          "No sandbox, and asks for nothing. Enabled by this machine's helm config.",
        width: 4,
      },
    },
  },
  // The modes `agy acp` offers every session.
  antigravity: {
    label: "Antigravity",
    agent: "Antigravity",
    aliases: ["gemini", "google", "agy"],
    family: "Gemini",
    configDir: "~/.gemini",
    defaultMode: "auto",
    arrival: { asking: "default", edits: "accept-edits", wide: "auto" },
    confinement: "Antigravity runs commands unconfined, unless its own " +
      "settings turn its sandbox on.",
    modes: {
      auto: {
        label: "Auto",
        description:
          "Edits and safe commands go ahead; asks before irreversible acts.",
        width: 3,
      },
      "accept-edits": {
        label: "Accept edits",
        description: "File edits in the workspace go ahead; other acts ask.",
        width: 2,
      },
      default: {
        label: "Ask",
        description:
          "Asks before edits and commands your settings don't allow.",
        width: 1,
      },
      plan: {
        label: "Plan",
        description: "Plans before it executes a task.",
        width: 0,
      },
    },
  },
};

/**
 * The provider a name stands for: its id, its label, or one of its aliases,
 * in any case. Null for a name that is none of them.
 */
export function providerNamed(name: string): ProviderId | null {
  const wanted = name.trim().toLowerCase();
  const ids: ProviderId[] = ["claude", "codex", "antigravity"];
  return ids.find((id) =>
    [id, PROVIDERS[id].label, ...PROVIDERS[id].aliases].some((known) =>
      known.toLowerCase() === wanted
    )
  ) ?? null;
}
