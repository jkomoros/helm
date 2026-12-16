/**
 * Panels: a page an agent writes, which helm shows the human and which sends
 * back what they did with it. See `docs/agent-panels.md`.
 *
 * The page's script is the agent's own, so what it sends is the panel's
 * report of what the human did, and the agent is told so. Only the text the
 * human types in helm's own box beside the panel is their verbatim words.
 */

import type { SessionTool, ToolOutcome } from "./driver.ts";
import { PANEL_DATA_MAX, PANEL_HTML_MAX, PANEL_TITLE_MAX } from "./types.ts";

export interface PanelInput {
  title: string;
  html: string;
}

/** How the human answered a panel; `null` if it was withdrawn unanswered. */
export type PanelAnswer =
  | {
    decision: "sent";
    /** JSON text the panel's script gave, if it gave any. */
    data?: string;
    /** What the human typed in helm's box beside the panel. */
    note?: string;
  }
  | { decision: "closed"; note?: string }
  | null;

export interface PanelToolsOptions {
  /** Holds the panel for the human until they answer or the call ends. */
  hold(input: PanelInput, signal?: AbortSignal): Promise<PanelAnswer>;
}

const DESCRIPTION = "Shows the user a page you write, and waits for what " +
  "they send back from it. Use it when a choice is richer than a few " +
  "options: ranking items, comparing layouts or mockups by sight, picking " +
  "lines of a diff, setting values. `html` is a whole page with its own " +
  "inline <style> and <script>; it can load nothing from the network, so " +
  "inline any image as a data: URL. Your script sends with " +
  "`helm.send(value)`, where value is anything JSON can carry " +
  `(${PANEL_DATA_MAX / 1024} KB at most); the user then confirms it in ` +
  "helm. Colours are given as CSS variables (--bg, --text, --muted, " +
  "--accent, --line, --raised) so the page can match helm. Beside the " +
  "panel the user also has a box of helm's own, so they may answer with " +
  "words instead, or ask what you mean: then reply, and show the panel " +
  "again if you still need it. For a few plain options, AskUserQuestion is " +
  "simpler.";

function refused(text: string): ToolOutcome {
  return { text, isError: true };
}

function quoted(note: string): string {
  return `"${note}"`;
}

/** The tool result, as the agent reads it. */
export function describeAnswer(
  title: string,
  answer: PanelAnswer,
): ToolOutcome {
  if (answer === null) {
    return refused(
      `The panel "${title}" was withdrawn before the user answered.`,
    );
  }
  const note = answer.note
    ? `The user wrote in helm's own box beside the panel (their own words): ${
      quoted(answer.note)
    }`
    : "";
  if (answer.decision === "closed") {
    return {
      text: [`The user closed the panel "${title}" without sending.`, note]
        .filter(Boolean).join("\n"),
    };
  }
  const sent = answer.data === undefined
    ? `The user sent nothing from the panel "${title}".`
    : `The user sent from the panel "${title}". This was reported by the ` +
      `panel's own script, not typed by the user:\n${answer.data}`;
  return { text: [sent, note].filter(Boolean).join("\n") };
}

export function panelTools(options: PanelToolsOptions): SessionTool[] {
  return [{
    name: "show_panel",
    description: DESCRIPTION,
    parameters: {
      title: {
        type: "string",
        description:
          `What the panel is for, in a few words (at most ${PANEL_TITLE_MAX} characters).`,
      },
      html: {
        type: "string",
        description:
          `The page: HTML with inline <style> and <script> (at most ${
            PANEL_HTML_MAX / 1024
          } KB).`,
      },
    },
    async run(args, signal) {
      const title = String(args.title ?? "").trim();
      const html = String(args.html ?? "");
      if (!title) return refused("A panel needs a title.");
      if (title.length > PANEL_TITLE_MAX) {
        return refused(
          `The title is longer than ${PANEL_TITLE_MAX} characters.`,
        );
      }
      if (!html.trim()) return refused("A panel needs some html.");
      if (new TextEncoder().encode(html).length > PANEL_HTML_MAX) {
        return refused(
          `The html is larger than ${PANEL_HTML_MAX / 1024} KB. Make it ` +
            "smaller: inline less, or show less at once.",
        );
      }
      if (signal?.aborted) return describeAnswer(title, null);
      return describeAnswer(title, await options.hold({ title, html }, signal));
    },
  }];
}
