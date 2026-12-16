/**
 * Session templates: saved starts for a new session, picked in the
 * new-session form, and the tools a session started to make them uses.
 */

import type { SessionTool, ToolOutcome } from "./driver.ts";
import {
  PROVIDER_IDS,
  type ProviderId,
  type SessionTemplate,
  type TemplateFields,
} from "./types.ts";

/** The longest a template's instructions or prompt may be. */
export const MAX_TEMPLATE_TEXT = 100_000;

/** Why a template cannot be saved as it is, in words for whoever saved it. */
export class TemplateError extends Error {}

/** What a template may choose among, as `template_options` gives it. */
export interface TemplateChoices {
  providers: {
    id: ProviderId;
    label: string;
    profiles: string[];
    defaultProfile: string;
    modes: { id: string; label: string; description: string }[];
    defaultMode: string;
    /** Whether `sandbox` applies to it. */
    sandbox: boolean;
  }[];
  /** The models each profile offers, once its provider has said. */
  models: Record<string, { id: string; label: string; description: string }[]>;
  recentDirectories: string[];
}

export interface TemplateToolsOptions {
  /** Who saves, for the record: `session:<id>`. */
  by: string;
  choices(): TemplateChoices;
  templates(): SessionTemplate[];
  /** Saves, over `id` when given; throws `TemplateError` for a bad one. */
  save(
    fields: TemplateFields,
    id: string | undefined,
    by: string,
  ): SessionTemplate;
}

/** Fields as a person or an agent gave them, made whole and checked. */
export function templateFields(
  raw: Partial<Record<keyof TemplateFields, unknown>>,
  choices: TemplateChoices,
): TemplateFields {
  const text = (value: unknown, name: string, max = 4096): string => {
    if (value === undefined || value === null) return "";
    if (typeof value !== "string") {
      throw new TemplateError(`${name} must be text.`);
    }
    if (value.length > max) {
      throw new TemplateError(`${name} is too long.`);
    }
    return value;
  };
  const chosen = (value: unknown, name: string) =>
    text(value, name, 4096).trim() || null;
  const flag = (value: unknown, name: string): boolean | null => {
    if (value === undefined || value === null) return null;
    if (typeof value !== "boolean") {
      throw new TemplateError(`${name} must be true or false.`);
    }
    return value;
  };
  const name = text(raw.name, "name", 100).trim();
  if (!name) throw new TemplateError("A template needs a name.");
  const providerId = chosen(raw.provider, "provider");
  if (providerId && !PROVIDER_IDS.includes(providerId as ProviderId)) {
    throw new TemplateError(
      `provider must be one of ${PROVIDER_IDS.join(", ")}.`,
    );
  }
  const provider = providerId
    ? choices.providers.find((each) => each.id === providerId)
    : undefined;
  if (providerId && !provider) {
    throw new TemplateError(`${providerId} is not available in this helm.`);
  }
  // Checked against the provider the session would start with.
  const startsWith = provider ?? choices.providers[0];
  const profile = chosen(raw.profile, "profile");
  if (profile && startsWith && !startsWith.profiles.includes(profile)) {
    throw new TemplateError(
      `${startsWith.label} has no profile ${profile}. It has: ` +
        `${startsWith.profiles.join(", ")}.`,
    );
  }
  const mode = chosen(raw.mode, "mode");
  if (mode && startsWith && !startsWith.modes.some((m) => m.id === mode)) {
    throw new TemplateError(
      `${startsWith.label} has no mode ${mode}. It has: ` +
        `${startsWith.modes.map((m) => m.id).join(", ")}.`,
    );
  }
  return {
    name,
    description: text(raw.description, "description", 500).trim(),
    cwd: chosen(raw.cwd, "cwd"),
    provider: (providerId as ProviderId | null) ?? null,
    profile,
    // Not checked: a profile's models are known only once it has run.
    model: chosen(raw.model, "model"),
    mode,
    sandbox: flag(raw.sandbox, "sandbox"),
    worktree: flag(raw.worktree, "worktree"),
    instructions: text(raw.instructions, "instructions", MAX_TEMPLATE_TEXT)
      .trim(),
    prompt: text(raw.prompt, "prompt", MAX_TEMPLATE_TEXT).trim(),
  };
}

/** The part of a template an agent reads, without the bookkeeping. */
function shown(template: SessionTemplate) {
  const { createdAt: _c, updatedBy: _b, ...rest } = template;
  return rest;
}

export function templateTools(options: TemplateToolsOptions): SessionTool[] {
  return [
    {
      name: "template_options",
      description:
        "Lists what a session template may choose among in this helm: " +
        "agents (providers) with their profiles, permission modes and " +
        "models, the directories sessions ran in lately, and the templates " +
        "saved already, with their ids. Read it before saving one.",
      parameters: {},
      run() {
        return Promise.resolve({
          text: JSON.stringify(
            {
              ...options.choices(),
              templates: options.templates().map(shown),
            },
            null,
            2,
          ),
        });
      },
    },
    {
      name: "save_template",
      // The user sees what it saves before it is saved, unless they chose
      // a mode that lets it through.
      asksPermission: true,
      description:
        "Saves a session template, which the user can then pick in helm's " +
        "new-session form: it fills in the form, and the user adds their " +
        "own first prompt. A field left out is the form's own default. " +
        "Give `id` to change a saved template; without it, a new one is " +
        "made.",
      parameters: {
        name: { type: "string", description: "A short name, shown in a list" },
        description: {
          type: "string",
          description: "What it is for, in one line",
          optional: true,
        },
        id: {
          type: "string",
          description: "The id of a saved template to change",
          optional: true,
        },
        cwd: {
          type: "string",
          description: "The directory sessions start in: absolute, or ~/…",
          optional: true,
        },
        provider: {
          type: "string",
          description: "The agent: an id from template_options",
          optional: true,
        },
        profile: {
          type: "string",
          description: "One of that provider's profiles",
          optional: true,
        },
        model: {
          type: "string",
          description: "A model id offered for that profile",
          optional: true,
        },
        mode: {
          type: "string",
          description: "One of that provider's permission modes, by id",
          optional: true,
        },
        sandbox: {
          type: "boolean",
          description: "Whether commands run in the sandbox, where it applies",
          optional: true,
        },
        worktree: {
          type: "boolean",
          description:
            "Whether a session starts in a new linked worktree, when the " +
            "directory is a repository's primary checkout",
          optional: true,
        },
        instructions: {
          type: "string",
          description:
            "Added to the agent's system prompt, for the whole session. " +
            "Write it to the agent, in the second person",
          optional: true,
        },
        prompt: {
          type: "string",
          description:
            "Text put in the first-prompt box, which the user adds to " +
            "before starting. Usually left out",
          optional: true,
        },
      },
      run(args): Promise<ToolOutcome> {
        const { id, ...rest } = args;
        try {
          const fields = templateFields(rest, options.choices());
          if (
            id !== undefined &&
            !options.templates().some((each) => each.id === id)
          ) {
            throw new TemplateError(
              `No template has the id ${id}. Leave id out to make a new one.`,
            );
          }
          const saved = options.save(
            fields,
            id === undefined ? undefined : String(id),
            options.by,
          );
          return Promise.resolve({
            text: `Saved “${saved.name}” (id ${saved.id}). The user can ` +
              "pick it in the new-session form now.",
          });
        } catch (error) {
          if (!(error instanceof TemplateError)) throw error;
          return Promise.resolve({
            text: `Not saved. ${error.message}`,
            isError: true,
          });
        }
      },
    },
  ];
}

/** What a session started to make templates is told, beside its prompt. */
export function templateMakerInstructions(): string {
  return `# Making session templates

The user started this session to make a session template with you. A
template is a saved start for a new session in helm, the page where the user
runs agent sessions: picked in the new-session form, it fills in the
directory, the agent, its profile, model and permission mode, the sandbox
switch, whether it starts in a new worktree, and instructions added to the
agent's system prompt. The user then types their own first prompt and starts
it.

Work out with the user what the template is for. Ask about what matters and
is unclear, a question or two at a time; take sensible defaults for the rest
and leave a field out to keep the form's own default. Call template_options
for the choices that exist here before proposing any. You may read the
directory it is for, to write instructions that fit the project.

The instructions are the heart of most templates: write them to the agent
that will run, in the second person, short and concrete. Do not repeat what
the project's own CLAUDE.md or AGENTS.md already says.

Show the user what you mean to save, then save it with save_template. To
change one already saved, give its id. Once it is saved, tell the user its
name and that they can pick it in the new-session form.`;
}
