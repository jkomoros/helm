/**
 * Panels: a page an agent writes, which helm shows the human and which sends
 * back what they did with it. See `docs/agent-panels.md`.
 *
 * The page's script is the agent's own, so what it sends is the panel's
 * report of what the human did, and the agent is told so. Only the text the
 * human types in helm's own box beside the panel is their verbatim words.
 */

import type { SessionTool, ToolOutcome } from "./driver.ts";
import { panelMediaRefs } from "./panel-refs.ts";
import {
  OPEN_PANELS_MAX,
  PANEL_DATA_MAX,
  PANEL_HTML_MAX,
  PANEL_TITLE_MAX,
} from "./types.ts";

export interface PanelInput {
  title: string;
  html: string;
  /**
   * The file `html` was read from, whole, when the agent gave a path: an
   * open panel then reads it again each time its page is served.
   */
  htmlPath?: string;
  /** Opened as the home of the repository the session works in. */
  home?: boolean;
  /**
   * The whole paths the page may read (`panel-files.ts`), as `declare`
   * gave them back.
   */
  files?: string[];
}

/** An opened panel; `home` says what being the home came to. */
export interface OpenedPanel {
  id: string;
  home?: { repo: string; replaced?: string };
}

/** How the human answered a panel; `null` if it was withdrawn unanswered. */
export type PanelAnswer =
  | {
    decision: "sent";
    /** JSON text the panel's script gave, if it gave any. */
    data?: string;
    /** What the human typed in helm's box beside the panel. */
    note?: string;
    /** helm's line on media the page could not show (`panelMediaMissing`). */
    missing?: string;
  }
  | { decision: "closed"; note?: string; missing?: string }
  | null;

/** A change the agent makes to an open panel. */
export interface PanelChange {
  html?: string;
  /** The file `html` was read from, when the agent gave a path. */
  htmlPath?: string;
  /** JSON text, pushed to the running page. */
  data?: string;
  /** The file `data` was read from, when the agent gave a path. */
  dataPath?: string;
  /** Replaces what the page may read. */
  files?: string[];
}

/**
 * The host's side. `open`, `update` and `close` throw an Error whose message
 * the agent reads when the call is refused.
 */
export interface PanelToolsOptions {
  /** Holds the panel for the human until they answer or the call ends. */
  hold(input: PanelInput, signal?: AbortSignal): Promise<PanelAnswer>;
  /** Opens a panel for steering. */
  open(input: PanelInput): OpenedPanel;
  update(panelId: string, change: PanelChange): void;
  close(panelId: string, reason?: string): void;
  /**
   * The text of a file the agent names in place of inline content, of at
   * most `maxBytes`, and its whole path; rejects with why not
   * (`panel-file.ts`).
   */
  read(path: string, maxBytes: number): Promise<{ text: string; path: string }>;
  /**
   * Checks the files the agent declares the page may read, and gives them
   * back whole; rejects with why not (`declarePanelFiles`).
   */
  declare(files: unknown): Promise<string[]>;
  /**
   * Why the media a page names by path would not load, for the agent, or
   * null (`panel-refs.ts`). `pagePath` is the page's file, where it is one.
   */
  checkMedia(html: string, pagePath?: string): Promise<string | null>;
}

/** The ready-made parts (`src/web/panel-kit.ts`), as the agent is told. */
const KIT = " Ready-made parts save you writing the common ones, and keep " +
  "what the user did across a reload by themselves: " +
  '<helm-rank name="order" items=\'["a","b"]\'> to put items in ' +
  "order, by drag (touch too) or buttons; add removable whenever the " +
  "user may also drop items (a queue): each row gets a ×, what is " +
  "removed waits in a closed Removed list to restore, and the value " +
  "leaves it out, so never add a separate checklist of what to keep; " +
  "a rank item may also carry image (a path), model (a path, " +
  "drawn as a still, live on a tap), preview (html) and meta (short " +
  "text such as a duration), and setting its `items` from " +
  'helm.on("data") keeps the user\'s order; <helm-choices name="pick" options=\'[{"label":"A", ' +
  '"description":"...", "preview":"<b>html</b>"}]\' multiple> ' +
  'for option cards, one or several; <helm-checklist name="keep" ' +
  "items='[...]' checked='[...]'> to tick items; and <helm-send " +
  'label="Use these">, which draws no button: it offers helm one object ' +
  "of every named part's and input's value, by name, as the user works, " +
  'and helm\'s own Send takes its label (add require="why" for names ' +
  "that must be filled in first; in a panel left open, see open_panel " +
  "on edits that send themselves). Items are strings or {id, label, " +
  "description}. " +
  '<helm-media name="cut" src="renders/cut.mp4"> plays a video, sound or ' +
  "image by path; its value is {t: seconds}, so a note sent beside it is a " +
  'comment at a timecode. An option of helm-choices takes "media": a path, ' +
  "to pick between takes. " +
  '<helm-model name="view" src="out/part.stl" up="z"> draws an ' +
  "interactive 3D model the user can orbit and zoom, by touch too: STL, " +
  "OBJ (with its MTL), PLY or PCD (points if it has no faces), GLB or " +
  "glTF, 3MF, or G-code, drawn as its toolpath with a slider over its " +
  'layers (layers="0-42" shows those; push the layer a print is on). ' +
  "Name the file or its directory in `files`, or the page cannot read it. " +
  "Its value is {camera, pick, layers}: a tap on the model sets " +
  "pick.point, in the file's own coordinates, so a note sent beside it is " +
  "a comment at a point on the model. Set `src` or `layers` from " +
  'helm.on("data") to show a new revision in the same view. An option of ' +
  'helm-choices takes "model": a path, to pick between variants. A page ' +
  'may also import * as THREE from "three" (and "three/addons/...") and ' +
  "fetch(helm.file(path)) a declared file itself. " +
  '<helm-live src="live/frame.jpg" stale="30s"> shows a feed your ' +
  "background process keeps writing (an image, or a .json file you " +
  "declared, read into its `data` with a data event) by its true age from " +
  'the file\'s mtime: LIVE while written within the last 3 s (live="10s" ' +
  "for a slower feed), Paused past that, then Stale past stale, dimmed. " +
  "Use it for any camera or " +
  'status feed, never a LIVE badge or a "now" of your own (a page knows ' +
  "only when it fetched, not when the file was written), and have the " +
  "writer rewrite or touch the file more often than live, so it stays " +
  "LIVE while it works and a writer that died shows as stale; " +
  "helm.fileInfo(path) gives {mtime, size, now} by " +
  "helm's clock. " +
  "Each part has `value` and fires `change`. A panel can be just these, " +
  "with a line of text.";

/** Where a page's media paths are taken from, as the agent is told. */
const MEDIA_PATHS = "A relative path is taken from your session's " +
  "directory, not from where your shell has cd'd to (a plain src in a " +
  "page given by html_path, from that page's directory): an absolute path " +
  "is surest. helm checks each path it can read in the page as you call, " +
  "and refuses a page whose pictures would not load, saying which; one " +
  "your script builds that fails is shown in words, and you are told.";

const DESCRIPTION = "Shows the user a page you write, and waits for what " +
  "they send back from it. Use it when a choice is richer than a few " +
  "options: ranking items, comparing layouts or mockups by sight, picking " +
  "lines of a diff, setting values. `html_path` names a file a tool wrote " +
  "the page to (read once, now), or `html` gives it inline: a whole page " +
  "with its own " +
  "inline <style> and <script>; it can load nothing from the network. " +
  "Inline a small image as a data: URL; a video, sound or image file in " +
  "your working directory or repository, of any size, loads by path " +
  '(no SVG): write it plainly, as <img src="renders/a.png"> or an ' +
  "option's `media` or `image`, or set a `src` from script to " +
  '`helm.media("renders/take_a.mp4")`. ' + MEDIA_PATHS + " The page " +
  "never sends, so draw no send button: each time the user's answer " +
  "changes, call `helm.offer(value, {label, missing})`, where value is " +
  `anything JSON can carry (${PANEL_DATA_MAX / 1024} KB at most). helm ` +
  "shows it below the page, and the user sends it with helm's own " +
  "button, named by `label`, in one click; `missing` says why it is not " +
  "ready yet. The page may be reloaded at any time (when the user's page " +
  "reloads, or the panel moves), so keep what the user did with " +
  '`helm.save(value)` and draw from `helm.on("state", (saved) => ...)`, ' +
  "which is called once at load with what was saved, or null. " +
  "Colours are given as CSS variables (--bg, --text, --muted, " +
  "--accent, --line, --raised) so the page can match helm. Beside the " +
  "panel the user also has a box of helm's own, so they may answer with " +
  "words instead, or ask what you mean: then reply, and show the panel " +
  "again if you still need it. For a few plain options, AskUserQuestion is " +
  "simpler. The wait ends with your turn, so use it when the answer is " +
  "expected now; when it may take days, use open_panel and park on it." +
  KIT;

const OPEN_DESCRIPTION = "Opens a page you write and leaves it open, so " +
  "the user can steer you with it while you work: each time they send from " +
  "it, it reaches you as a message, in your turn if you are working, else " +
  "starting one. Edits send themselves where every named value is a " +
  "<helm-rank>'s or a <helm-checklist>'s (or with <helm-send auto>, or " +
  "`helm.offer(value, {auto: true})`): no Send, but once the user's edits " +
  "settle (a few seconds), helm sends the newest value by itself, as one " +
  'message that begins "[helm panel] The user changed your panel"; a ' +
  "value superseded before it went is dropped, and one that only echoes " +
  "data you pushed is never sent. <helm-send manual> keeps them for Send. " +
  "A panel you park on as a question always waits for Send. " +
  "Returns at once with the panel's id. The page is the same " +
  "as for show_panel: `html_path` for a file a tool wrote, or `html`; " +
  "inline <style> and <script>, nothing from the " +
  "network, media by path (a plain <img src>, or `helm.media(path)` " +
  "from script), " +
  "`helm.offer(value)` for what helm's own Send would send (no send " +
  'button of your own), `helm.save()` and `helm.on("state")` to survive ' +
  "a reload, " +
  "and helm's colours as CSS variables. Your script can also " +
  'receive what you push with update_panel: `helm.on("data", (value) => ' +
  "...)`, and `helm.data` holds the newest. Use it for a board of " +
  "priorities, a dial, a live list the user prunes. Close it with " +
  `close_panel when it has done its work. At most ${OPEN_PANELS_MAX} open ` +
  "at once. To ask one thing and wait for the answer now, use show_panel. " +
  "To ask one thing whose answer may take days, open it here, call " +
  'park_until with {"kind": "helm", "action": "panel-sent", "panel": its ' +
  "id}, and end your turn: Needs you lists it, the answer reaches you as " +
  "a message even after a restart, and the panel then closes. With " +
  "`home: true` it is the home of the repository you work in: the page the " +
  "user opens from that repository in their sidebar to see the project as " +
  "a whole, say its plan and open decisions. One per repository (a new one " +
  "replaces the old), kept across restarts, and not counted in the " +
  `${OPEN_PANELS_MAX}. Only a session the user started may set one. Keep ` +
  "it current: update_panel when the project's state changes, as you end " +
  "a turn. A page given by `html_path` is live: helm reads the file again " +
  "each time the page loads, and loads an open page again within seconds " +
  "of its file changing (not under a user who is mid-answer in it, who is " +
  "offered a Reload instead; `helm.busy(true)` says they are), so a tool " +
  "that rewrites it refreshes the page " +
  "with no call of yours, and the user browses from it with no turn of " +
  'yours: `helm.go("docs/part-2.html?v=3")`, or a plain relative link, ' +
  "shows another .html file beside or below it in the same panel, with " +
  "helm's own Back, and a send says which page it came from." + KIT;

const UPDATE_DESCRIPTION = "Changes a panel you opened with open_panel: " +
  "`html_path` (a file a tool wrote, read again at each load) or `html` " +
  "replaces the page (it reloads); `data_path` (a JSON file, read again at " +
  "each load, and as it changes while the page is open) or `data` pushes " +
  "a JSON value to " +
  'the running page without reloading it, for its `helm.on("data")` ' +
  "handler. Give a page, data, or both.";

const CLOSE_DESCRIPTION = "Closes a panel you opened with open_panel, " +
  "taking it off the user's screen.";

function refused(text: string): ToolOutcome {
  return { text, isError: true };
}

/** Checks a panel's title and html; returns why not, or null. */
function invalidPage(title: string, html: string): string | null {
  if (!title) return "A panel needs a title.";
  if (title.length > PANEL_TITLE_MAX) {
    return `The title is longer than ${PANEL_TITLE_MAX} characters.`;
  }
  return invalidHtml(html);
}

function invalidHtml(html: string): string | null {
  if (!html.trim()) return "A panel needs html_path or html.";
  if (new TextEncoder().encode(html).length > PANEL_HTML_MAX) {
    return `The html is larger than ${PANEL_HTML_MAX / 1024} KB. Make it ` +
      "smaller: inline less, or show less at once.";
  }
  return null;
}

/** Runs one of the host's calls, turning its refusal into the agent's. */
function attempt(run: () => string): ToolOutcome {
  try {
    return { text: run() };
  } catch (error) {
    return refused(why(error));
  }
}

const TITLE = {
  type: "string" as const,
  description:
    `What the panel is for, in a few words (at most ${PANEL_TITLE_MAX} characters).`,
};
const HTML = {
  type: "string" as const,
  description: `The page: HTML with inline <style> and <script> (at most ${
    PANEL_HTML_MAX / 1024
  } KB).`,
};
const IN_PLACE = "A file in your working directory or repository, read " +
  "now, in place of";
const HTML_PATH = {
  type: "string" as const,
  description: `${IN_PLACE} \`html\`.`,
  optional: true,
};
const FILES = {
  type: "strings" as const,
  description: "Files or directories, in your working directory or " +
    "repository, the page may read: 3D models and their textures (what " +
    "<helm-model src> loads), and a viewer you bring: its modules " +
    "(await import(helm.file(path)); their relative imports work), " +
    "styles (a <link> to helm.file(path)), fonts, and data (JSON, CSV, " +
    "fetch(helm.file(path))). Nothing else is readable by the page.",
  optional: true,
};
const PANEL = {
  type: "string" as const,
  description: "The panel's id, as open_panel returned it.",
};

/**
 * The content given inline as `name` or by a file as `name_path`: one of
 * them, read as text, with the file's whole path. Undefined if neither;
 * throws with why not.
 */
async function given(
  args: Record<string, unknown>,
  name: "html" | "data",
  maxBytes: number,
  options: PanelToolsOptions,
): Promise<{ text: string; path?: string } | undefined> {
  const path = args[`${name}_path`];
  if (path === undefined) {
    return args[name] === undefined ? undefined : { text: String(args[name]) };
  }
  if (args[name] !== undefined) {
    throw new Error(`Give ${name}_path or ${name}, not both.`);
  }
  return await options.read(String(path), maxBytes);
}

const why = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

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
      text: [
        `The user closed the panel "${title}" without sending.`,
        note,
        answer.missing,
      ].filter(Boolean).join("\n"),
    };
  }
  const sent = answer.data === undefined
    ? `The user sent nothing from the panel "${title}".`
    : `The user sent from the panel "${title}". This was reported by the ` +
      `panel's own script, not typed by the user:\n${answer.data}`;
  return { text: [sent, note, answer.missing].filter(Boolean).join("\n") };
}

export function panelTools(options: PanelToolsOptions): SessionTool[] {
  return [{
    name: "show_panel",
    description: DESCRIPTION,
    parameters: {
      title: TITLE,
      html_path: HTML_PATH,
      html: { ...HTML, optional: true },
      files: FILES,
    },
    async run(args, signal) {
      const title = String(args.title ?? "").trim();
      let html: string;
      let pagePath: string | undefined;
      let files: string[] | undefined;
      try {
        // Read once: what waits on the user is what was shown.
        const page = await given(args, "html", PANEL_HTML_MAX, options);
        html = page?.text ?? "";
        pagePath = page?.path;
        if (args.files !== undefined) files = await options.declare(args.files);
      } catch (error) {
        return refused(why(error));
      }
      const invalid = invalidPage(title, html) ??
        (panelMediaRefs(html).length
          ? await options.checkMedia(html, pagePath)
          : null);
      if (invalid) return refused(invalid);
      if (signal?.aborted) return describeAnswer(title, null);
      return describeAnswer(
        title,
        await options.hold(
          {
            title,
            html,
            ...(pagePath ? { htmlPath: pagePath } : {}),
            ...(files ? { files } : {}),
          },
          signal,
        ),
      );
    },
  }, {
    name: "open_panel",
    description: OPEN_DESCRIPTION,
    parameters: {
      title: TITLE,
      html_path: HTML_PATH,
      html: { ...HTML, optional: true },
      home: {
        type: "boolean",
        description: "true: the home of the repository you work in.",
        optional: true,
      },
      files: FILES,
    },
    async run(args) {
      const title = String(args.title ?? "").trim();
      let page: { text: string; path?: string } | undefined;
      let files: string[] | undefined;
      try {
        page = await given(args, "html", PANEL_HTML_MAX, options);
        if (args.files !== undefined) files = await options.declare(args.files);
      } catch (error) {
        return refused(why(error));
      }
      const html = page?.text ?? "";
      const home = args.home === true || args.home === "true";
      const invalid = invalidPage(title, html) ??
        (panelMediaRefs(html).length
          ? await options.checkMedia(html, page?.path)
          : null);
      if (invalid) return refused(invalid);
      return attempt(() => {
        const { id, home: made } = options.open({
          title,
          html,
          ...(page?.path ? { htmlPath: page.path } : {}),
          home,
          ...(files ? { files } : {}),
        });
        const opened = `Opened the panel "${title}", id ${id}`;
        const rest = "What the user sends from it reaches you as a " +
          "message. Change it with update_panel, close it with close_panel." +
          (page?.path
            ? " helm reads the file again each time the page loads, and loads " +
              "an open page again when the file changes."
            : "");
        if (!made) return `${opened}. ${rest}`;
        return `${opened}, as the home of ${made.repo}${
          made.replaced ? `, in place of ${made.replaced}` : ""
        }: the user opens it from that repository in their sidebar. ${rest} ` +
          "Keep it current with update_panel when the project's state " +
          "changes, as you end a turn.";
      });
    },
  }, {
    name: "update_panel",
    description: UPDATE_DESCRIPTION,
    parameters: {
      panel: PANEL,
      html_path: HTML_PATH,
      html: { ...HTML, optional: true },
      data_path: {
        type: "string",
        description: `${IN_PLACE} \`data\`.`,
        optional: true,
      },
      data: {
        type: "string",
        description: "A JSON value, as text, for the running page " +
          `(${PANEL_DATA_MAX / 1024} KB at most).`,
        optional: true,
      },
      files: {
        ...FILES,
        description: `${FILES.description} Replaces the list.`,
      },
    },
    async run(args) {
      const panel = String(args.panel ?? "");
      const change: PanelChange = {};
      let pagePath: string | undefined;
      try {
        const html = await given(args, "html", PANEL_HTML_MAX, options);
        const data = await given(args, "data", PANEL_DATA_MAX, options);
        if (html) {
          change.html = html.text;
          if (html.path) change.htmlPath = pagePath = html.path;
        }
        if (data) {
          change.data = data.text;
          if (data.path) change.dataPath = data.path;
        }
        if (args.files !== undefined) {
          change.files = await options.declare(args.files);
        }
      } catch (error) {
        return refused(why(error));
      }
      if (change.html !== undefined) {
        const invalid = invalidHtml(change.html) ??
          (panelMediaRefs(change.html).length
            ? await options.checkMedia(change.html, pagePath)
            : null);
        if (invalid) return refused(invalid);
      }
      if (change.data !== undefined) {
        if (change.data.length > PANEL_DATA_MAX) {
          return refused(`data is larger than ${PANEL_DATA_MAX / 1024} KB.`);
        }
        try {
          JSON.parse(change.data);
        } catch {
          return refused("data must be JSON text.");
        }
      }
      if (
        change.html === undefined && change.data === undefined &&
        change.files === undefined
      ) {
        return refused(
          "Give a page (html_path or html), data, files, or " +
            "more than one.",
        );
      }
      return attempt(() => {
        options.update(panel, change);
        return change.html !== undefined
          ? "The panel's page is replaced."
          : change.data !== undefined
          ? "The data is pushed to the panel."
          : "The files the page may read are replaced, and the page is " +
            "loaded again.";
      });
    },
  }, {
    name: "close_panel",
    description: CLOSE_DESCRIPTION,
    parameters: {
      panel: PANEL,
      reason: {
        type: "string",
        description: "One line for the user on why, if it helps.",
        optional: true,
      },
    },
    run(args) {
      return Promise.resolve(attempt(() => {
        options.close(
          String(args.panel ?? ""),
          args.reason === undefined ? undefined : String(args.reason),
        );
        return "The panel is closed.";
      }));
    },
  }];
}
