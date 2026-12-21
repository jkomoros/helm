/**
 * `publish_artifact`: the agent says what it showed the user is, a new
 * artifact or a new version of one it published before, since only it knows
 * the intent (`docs/artifacts.md`, slice 2). helm keeps the bytes as they
 * are at the call, and the user sees the versions in the session's
 * Artifacts, each with the agent's note.
 */

import type { SessionTool, ToolOutcome } from "./driver.ts";

/** At most this long: a title, a note. */
export const ARTIFACT_TITLE_MAX = 120;
export const ARTIFACT_NOTE_MAX = 300;

/** What the agent asked to publish. */
export interface PublishInput {
  /** A file: a page, an image or a model, whole or from the working directory. */
  path?: string;
  /** Or one of its panels, open or closed: its page as it is now. */
  panel?: string;
  title?: string;
  /** The artifact this is a new version of. */
  of?: string;
  note?: string;
}

export interface Published {
  artifact: string;
  version: number;
  title: string;
}

export interface ArtifactToolsOptions {
  /** Publishes; rejects with why not, which the agent reads. */
  publish(input: PublishInput): Promise<Published>;
}

const DESCRIPTION =
  "Publishes something you showed the user to look at as an artifact, so " +
  "they find it again in the session's Artifacts, with its versions: an " +
  "HTML page, an image or a 3D model (`path`), or one of your panels " +
  "(`panel`). Without `of` it is a new artifact; with `of` (an id this tool " +
  "returned) it is a new version of that artifact, even under another file " +
  "name or format. helm keeps the bytes as they are now, so overwriting the " +
  "file later loses nothing. Call it when you show the user a result, and " +
  "pass `of` when it is a revision of one; `note` says what changed.";

function refused(text: string): ToolOutcome {
  return { text, isError: true };
}

function text(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  const trimmed = String(value).trim();
  return trimmed === "" ? undefined : trimmed;
}

export function artifactTools(options: ArtifactToolsOptions): SessionTool[] {
  return [{
    name: "publish_artifact",
    description: DESCRIPTION,
    parameters: {
      path: {
        type: "string",
        description: "The file: whole, or from your working directory.",
        optional: true,
      },
      panel: {
        type: "string",
        description: "Or a panel's id, as open_panel returned it.",
        optional: true,
      },
      title: {
        type: "string",
        description: "What it is, in a few words. Left out, the file's " +
          "name or the panel's title.",
        optional: true,
      },
      of: {
        type: "string",
        description: "The artifact this is a new version of, as this tool " +
          'returned it ("a3"). Left out, a new artifact.',
        optional: true,
      },
      note: {
        type: "string",
        description: "One line on what changed, or what it is.",
        optional: true,
      },
    },
    async run(args) {
      const input: PublishInput = {};
      const path = text(args.path);
      const panel = text(args.panel);
      if (!path === !panel) return refused("Give a path or a panel, one.");
      if (path) input.path = path;
      if (panel) input.panel = panel;
      const title = text(args.title);
      if (title && title.length > ARTIFACT_TITLE_MAX) {
        return refused(
          `The title is longer than ${ARTIFACT_TITLE_MAX} characters.`,
        );
      }
      if (title) input.title = title;
      const of = text(args.of);
      if (of) input.of = of;
      const note = text(args.note);
      if (note && note.length > ARTIFACT_NOTE_MAX) {
        return refused(
          `The note is longer than ${ARTIFACT_NOTE_MAX} characters.`,
        );
      }
      if (note) input.note = note;
      try {
        const done = await options.publish(input);
        return {
          text: `Published "${done.title}" as artifact ${done.artifact}, ` +
            `version ${done.version}. For a revision of it later, pass ` +
            `of: "${done.artifact}".`,
        };
      } catch (error) {
        return refused(error instanceof Error ? error.message : String(error));
      }
    },
  }];
}
