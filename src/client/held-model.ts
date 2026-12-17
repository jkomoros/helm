/**
 * What a held act is, as the page shows it: which kind of request, what its
 * buttons say, the one-line label the rail gives it, and the pieces a card
 * is drawn from (line diffs, key/value trees). Pure, so it can be tested.
 *
 * A card must show the whole input. Each kind names the input keys it draws
 * itself; every other key goes into the card's "other input" tree, so a key
 * this file does not know about is still shown.
 */

import { BROWSER_ACT, type HeldAct, PANEL_ACT } from "../host/types.ts";

export type Input = Record<string, unknown>;

// Line diffs

export interface DiffLine {
  /** `=` in both, `-` only in the old text, `+` only in the new. */
  op: "=" | "-" | "+";
  text: string;
}

/** Past this many cells the diff is not worth an LCS table. */
const DIFF_CELLS = 4_000_000;

function splitLines(text: string): string[] {
  return text === "" ? [] : text.split("\n");
}

/**
 * Every line of `before` and of `after`, in order, each marked as kept,
 * removed or added: the longest common run of lines is kept. Nothing is
 * left out, so the diff is a complete account of both texts.
 */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = splitLines(before);
  const b = splitLines(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) {
    start++;
  }
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const head = a.slice(0, start).map((text) => ({ op: "=" as const, text }));
  const tail = a.slice(endA).map((text) => ({ op: "=" as const, text }));
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const middle: DiffLine[] = [];
  if (midA.length * midB.length > DIFF_CELLS) {
    for (const text of midA) middle.push({ op: "-", text });
    for (const text of midB) middle.push({ op: "+", text });
  } else {
    // lcs[i][j]: the longest common subsequence of midA[i:] and midB[j:].
    const width = midB.length + 1;
    const lcs = new Uint32Array((midA.length + 1) * width);
    for (let i = midA.length - 1; i >= 0; i--) {
      for (let j = midB.length - 1; j >= 0; j--) {
        lcs[i * width + j] = midA[i] === midB[j]
          ? lcs[(i + 1) * width + j + 1] + 1
          : Math.max(lcs[(i + 1) * width + j], lcs[i * width + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < midA.length || j < midB.length) {
      if (i < midA.length && j < midB.length && midA[i] === midB[j]) {
        middle.push({ op: "=", text: midA[i++] });
        j++;
      } else if (
        j >= midB.length ||
        (i < midA.length &&
          lcs[(i + 1) * width + j] >= lcs[i * width + j + 1])
      ) {
        middle.push({ op: "-", text: midA[i++] });
      } else {
        middle.push({ op: "+", text: midB[j++] });
      }
    }
  }
  return [...head, ...middle, ...tail];
}

export interface PatchLine {
  /** As in `DiffLine`, and `@` for a hunk header, `~` for any other line. */
  op: DiffLine["op"] | "@" | "~";
  text: string;
}

/**
 * A unified diff's lines, each marked by its leading character. Every line
 * of the text is kept: what is not a hunk line is shown as it is.
 */
export function patchLines(diff: string): PatchLine[] {
  const lines = diff.endsWith("\n") ? diff.slice(0, -1) : diff;
  return splitLines(lines).map((line): PatchLine => {
    if (line.startsWith("@@")) return { op: "@", text: line };
    if (line.startsWith("+++") || line.startsWith("---")) {
      return { op: "~", text: line };
    }
    if (line.startsWith("+")) return { op: "+", text: line.slice(1) };
    if (line.startsWith("-")) return { op: "-", text: line.slice(1) };
    if (line.startsWith(" ")) return { op: "=", text: line.slice(1) };
    return { op: "~", text: line };
  });
}

// Key/value trees

export type TreeNode =
  | { key: string; kind: "value"; text: string; multiline: boolean }
  | { key: string; kind: "group"; children: TreeNode[]; empty: string };

/**
 * A value as nested key/value rows. Strings are shown as they are, without
 * quotes; other scalars as JSON. Nothing is dropped.
 */
export function valueTree(key: string, value: unknown): TreeNode {
  if (Array.isArray(value)) {
    return {
      key,
      kind: "group",
      children: value.map((item, index) => valueTree(String(index + 1), item)),
      empty: "[]",
    };
  }
  if (value !== null && typeof value === "object") {
    return {
      key,
      kind: "group",
      children: Object.entries(value).map(([k, v]) => valueTree(k, v)),
      empty: "{}",
    };
  }
  const text = typeof value === "string"
    ? value
    : value === undefined
    ? "undefined"
    : JSON.stringify(value);
  return { key, kind: "value", text, multiline: text.includes("\n") };
}

/** The keys of `input` not in `shown`, as tree rows. */
export function otherInput(input: Input, shown: readonly string[]): TreeNode[] {
  return Object.entries(input)
    .filter(([key]) => !shown.includes(key))
    .map(([key, value]) => valueTree(key, value));
}

// Kinds of request

export interface FileDiff {
  path: string;
  /** Where an update moves the file to, if it does. */
  moveTo?: string;
  change: "update" | "add" | "delete";
  /** From an old and a new text. */
  lines?: DiffLine[];
  /** From a unified diff the provider gave. */
  patch?: PatchLine[];
  /** The rest of this change's own fields, as given. */
  extra: TreeNode[];
}

export interface Question {
  question: string;
  header?: string;
  multiSelect: boolean;
  options: { label: string; description?: string; extra: TreeNode[] }[];
  /** Any other fields of the question, as given. */
  extra: TreeNode[];
}

export type HeldView =
  | {
    kind: "command";
    command: string;
    cwd?: string;
    description?: string;
    /** A host the command wants to reach outside the sandbox. */
    network?: string;
    shown: string[];
  }
  | { kind: "edit"; files: FileDiff[]; shown: string[] }
  | { kind: "write"; path: string; content: string; shown: string[] }
  | {
    kind: "lookup";
    verb: string;
    target: string;
    shown: string[];
  }
  | { kind: "plan"; plan: string; shown: string[] }
  | { kind: "questions"; questions: Question[]; shown: string[] }
  | {
    kind: "permissions";
    cwd?: string;
    network: boolean | null;
    read: string[];
    write: string[];
    shown: string[];
  }
  | {
    kind: "elicitation";
    server: string;
    message: string;
    url?: string;
    shown: string[];
  }
  | { kind: "panel"; title: string; html: string; shown: string[] }
  | { kind: "tool"; server?: string; tool: string; shown: string[] };

const str = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

/** Those of `keys` whose value in `input` is a string, drawn as such. */
const drawn = (input: Input, keys: string[]): string[] =>
  keys.filter((key) => typeof input[key] === "string");

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.map(String) : [];

/** Claude's MCP tools are named `mcp__<server>__<tool>`. */
export function mcpName(
  toolName: string,
): { server: string; tool: string } | null {
  const match = /^mcp__(.+?)__(.+)$/.exec(toolName);
  return match ? { server: match[1], tool: match[2] } : null;
}

function claudeEdits(input: Input): FileDiff[] | null {
  const path = str(input.file_path);
  if (path === undefined) return null;
  const edits = Array.isArray(input.edits)
    ? input.edits as Input[]
    : [input as Input];
  if (
    !edits.every((edit) =>
      typeof edit?.old_string === "string" &&
      typeof edit?.new_string === "string"
    )
  ) return null;
  return edits.map((edit) => ({
    path,
    change: "update",
    lines: diffLines(edit.old_string as string, edit.new_string as string),
    // A single edit's other keys are the act's own, shown with the rest.
    extra: Array.isArray(input.edits)
      ? otherInput(edit, ["old_string", "new_string"])
      : [],
  }));
}

function changeKind(value: unknown): FileDiff["change"] {
  const type = (value as Input | null)?.type;
  return type === "add" || type === "delete" ? type : "update";
}

/** A whole file's text as lines: its final newline ends the last line. */
function fileText(text: string): string {
  return text.endsWith("\n") ? text.slice(0, -1) : text;
}

/** Codex's file change: the changes on the item it announced. */
function codexChanges(input: Input): FileDiff[] | null {
  if (!Array.isArray(input.changes)) return null;
  return (input.changes as Input[]).map((change) => {
    const kind = (change?.kind ?? null) as Input | null;
    const diff = str(change?.diff) ?? "";
    const type = changeKind(kind);
    const moveTo = str(kind?.move_path);
    const unified = /^@@/m.test(diff);
    return {
      path: String(change?.path ?? ""),
      ...(moveTo ? { moveTo } : {}),
      change: type,
      ...(unified ? { patch: patchLines(diff) } : {
        lines: type === "delete"
          ? diffLines(fileText(diff), "")
          : diffLines("", fileText(diff)),
      }),
      extra: otherInput(change ?? {}, ["path", "kind", "diff"]).concat(
        kind ? otherInput(kind, ["type", "move_path"]) : [],
      ),
    };
  });
}

/** Codex's first protocol: `fileChanges`, by path. */
function legacyChanges(input: Input): FileDiff[] | null {
  const changes = input.fileChanges;
  if (!changes || typeof changes !== "object") return null;
  return Object.entries(changes as Record<string, Input>).map(
    ([path, change]) => {
      const type = changeKind(change);
      const moveTo = str(change?.move_path);
      return {
        path,
        ...(moveTo ? { moveTo } : {}),
        change: type,
        ...(type === "update"
          ? { patch: patchLines(str(change?.unified_diff) ?? "") }
          : {
            lines: type === "add"
              ? diffLines("", fileText(str(change?.content) ?? ""))
              : diffLines(fileText(str(change?.content) ?? ""), ""),
          }),
        extra: otherInput(change ?? {}, [
          "type",
          "move_path",
          "unified_diff",
          "content",
        ]),
      };
    },
  );
}

function questions(input: Input): Question[] | null {
  if (!Array.isArray(input.questions)) return null;
  return (input.questions as Input[]).map((question) => ({
    question: String(question?.question ?? ""),
    header: str(question?.header),
    multiSelect: question?.multiSelect === true,
    options: (Array.isArray(question?.options) ? question.options : []).map(
      (option: Input) => ({
        label: String(option?.label ?? ""),
        description: str(option?.description),
        extra: otherInput(
          option ?? {},
          drawn(option ?? {}, [
            "label",
            "description",
          ]),
        ),
      }),
    ),
    extra: otherInput(
      question ?? {},
      [
        ...drawn(question ?? {}, ["question", "header"]),
        ...(typeof question?.multiSelect === "boolean" ? ["multiSelect"] : []),
        ...(Array.isArray(question?.options) ? ["options"] : []),
      ],
    ),
  }));
}

// Answering questions

/**
 * Where one question stands, from what the human has entered on its card:
 * the options picked, their own answer, and a question of theirs back.
 */
export interface QuestionDraft {
  picked: string[];
  other: string;
  ask: string;
}

export type QuestionState = "answered" | "asking" | "open";

/** The draft keys a question's fields are kept under, on an act's card. */
export const questionKey = {
  option: (actId: string, index: number, label: string) =>
    `held:${actId}:${index}:option:${label}`,
  other: (actId: string, index: number) => `held:${actId}:${index}:other`,
  ask: (actId: string, index: number) => `held:${actId}:${index}:ask`,
  step: (actId: string) => `held:${actId}:step`,
};

/** What the human has entered for each question, read from their drafts. */
export function questionDrafts(
  actId: string,
  asked: Question[],
  draft: (key: string) => string | boolean | undefined,
): QuestionDraft[] {
  const text = (key: string) => {
    const value = draft(key);
    return typeof value === "string" ? value.trim() : "";
  };
  return asked.map((question, index) => ({
    picked: question.options
      .filter((option) =>
        draft(questionKey.option(actId, index, option.label)) === true
      )
      .map((option) => option.label),
    other: text(questionKey.other(actId, index)),
    ask: text(questionKey.ask(actId, index)),
  }));
}

export function questionState(entered: QuestionDraft): QuestionState {
  if (entered.ask) return "asking";
  return entered.picked.length > 0 || entered.other ? "answered" : "open";
}

/**
 * The answers sent back, one text per question, as the agent reads them. A
 * question can be answered, asked about, or left: the human need not settle
 * every question to settle some, and a question back is how they ask what
 * one means. The agent's call ends either way, so a question it still needs
 * it must ask again; the text says so.
 */
export function questionAnswers(
  asked: Question[],
  entered: QuestionDraft[],
): Record<string, string> {
  const answers: Record<string, string> = {};
  asked.forEach((question, index) => {
    const { picked, other, ask } = entered[index] ??
      { picked: [], other: "", ask: "" };
    const answer = [...picked, ...(other ? [other] : [])].join(", ");
    answers[question.question] = ask
      ? `${
        answer ? `Not settled; leaning toward: ${answer}. ` : "Not answered. "
      }The user asks about this question: "${ask}". Answer them, then ask ` +
        "this question again if you still need it."
      : answer ||
        "Not answered. Ask again later if it matters; otherwise use your " +
          "judgment.";
  });
  return answers;
}

/** "2 answered, 1 asked about, 1 left", for over the Send button. */
export function questionSummary(entered: QuestionDraft[]): string {
  const count = { answered: 0, asking: 0, open: 0 };
  for (const each of entered) count[questionState(each)]++;
  if (count.answered === entered.length) {
    return entered.length > 1 ? "All answered." : "";
  }
  return [
    count.answered ? `${count.answered} answered` : "",
    count.asking ? `${count.asking} asked about` : "",
    count.open
      ? `${count.open} left unanswered${
        count.asking ? "" : " (the agent will use its judgment)"
      }`
      : "",
  ].filter(Boolean).join(", ") + ".";
}

/** How the card draws an act. */
export function heldView(act: Pick<HeldAct, "toolName" | "input">): HeldView {
  const { toolName, input } = act;
  if (toolName === PANEL_ACT) {
    return {
      kind: "panel",
      title: str(input.title) ?? "Panel",
      html: str(input.html) ?? "",
      shown: drawn(input, ["title", "html"]),
    };
  }
  const command = str(input.command);
  if ((toolName === "Bash" || toolName === "Shell") && command !== undefined) {
    const context = input.networkApprovalContext as Input | null | undefined;
    const network = context && typeof context.host === "string"
      ? `${context.host}${context.protocol ? ` (${context.protocol})` : ""}`
      : undefined;
    return {
      kind: "command",
      command,
      cwd: str(input.cwd),
      description: str(input.description) ?? str(input.reason),
      network,
      shown: [
        ...drawn(input, ["command", "cwd", "description"]),
        ...(str(input.description) === undefined
          ? drawn(input, ["reason"])
          : []),
        ...(network ? ["networkApprovalContext"] : []),
      ],
    };
  }
  if (toolName === "Edit" || toolName === "MultiEdit") {
    const claude = claudeEdits(input);
    if (claude) {
      return {
        kind: "edit",
        files: claude,
        shown: ["file_path", "old_string", "new_string", "edits"].filter((
          key,
        ) => key !== "edits" || Array.isArray(input.edits)),
      };
    }
    const codex = codexChanges(input) ?? legacyChanges(input);
    if (codex) {
      return {
        kind: "edit",
        files: codex,
        shown: [Array.isArray(input.changes) ? "changes" : "fileChanges"],
      };
    }
  }
  if (
    toolName === "Write" && typeof input.file_path === "string" &&
    typeof input.content === "string"
  ) {
    return {
      kind: "write",
      path: input.file_path,
      content: input.content,
      shown: ["file_path", "content"],
    };
  }
  const lookup = LOOKUPS[toolName];
  if (lookup && typeof input[lookup.key] === "string") {
    return {
      kind: "lookup",
      verb: lookup.verb,
      target: input[lookup.key] as string,
      shown: [lookup.key],
    };
  }
  if (toolName === "ExitPlanMode" && typeof input.plan === "string") {
    return { kind: "plan", plan: input.plan, shown: ["plan"] };
  }
  if (toolName === "AskUserQuestion") {
    const asked = questions(input);
    if (asked) {
      return { kind: "questions", questions: asked, shown: ["questions"] };
    }
  }
  if (toolName === "Permissions") {
    const permissions = (input.permissions ?? {}) as Input;
    const network = (permissions.network ?? null) as Input | null;
    const files = (permissions.fileSystem ?? null) as Input | null;
    const known = (group: Input | null, keys: string[]) =>
      group === null || Object.keys(group).every((key) => keys.includes(key));
    // Shown in its own words only when every part of it is drawn here.
    const drawn = known(permissions, ["network", "fileSystem"]) &&
      known(network, ["enabled"]) && known(files, ["read", "write"]);
    return {
      kind: "permissions",
      cwd: str(input.cwd),
      network: typeof network?.enabled === "boolean" ? network.enabled : null,
      read: strings(files?.read),
      write: strings(files?.write),
      shown: ["cwd", ...(drawn ? ["permissions"] : [])],
    };
  }
  if (toolName.startsWith("MCP ") && typeof input.message === "string") {
    return {
      kind: "elicitation",
      server: str(input.serverName) ?? toolName.slice(4),
      message: input.message,
      url: str(input.url),
      shown: drawn(input, ["serverName", "message", "url"]),
    };
  }
  const mcp = mcpName(toolName);
  return mcp
    ? { kind: "tool", server: mcp.server, tool: mcp.tool, shown: [] }
    : { kind: "tool", tool: toolName, shown: [] };
}

/** Tools that only look something up: the verb, and the key it is about. */
const LOOKUPS: Record<string, { verb: string; key: string }> = {
  Read: { verb: "Read", key: "file_path" },
  Glob: { verb: "Find files matching", key: "pattern" },
  Grep: { verb: "Search for", key: "pattern" },
  WebFetch: { verb: "Fetch", key: "url" },
  WebSearch: { verb: "Search the web for", key: "query" },
  LS: { verb: "List", key: "path" },
};

/** What the card's heading says. */
export function heldTitle(act: Pick<HeldAct, "toolName" | "input">): string {
  if (act.toolName === BROWSER_ACT) return "Use your browser";
  const view = heldView(act);
  switch (view.kind) {
    case "command":
      return "Run a command";
    case "edit":
      return view.files.length > 1
        ? `Edit ${view.files.length} files`
        : view.files[0]?.change === "add"
        ? "Create a file"
        : view.files[0]?.change === "delete"
        ? "Delete a file"
        : "Edit a file";
    case "write":
      return "Write a file";
    case "lookup":
      return act.toolName === "WebFetch" || act.toolName === "WebSearch"
        ? "Use the web"
        : "Read files";
    case "plan":
      return "Plan ready for approval";
    case "questions":
      return view.questions.length > 1
        ? `${view.questions.length} questions for you`
        : "A question for you";
    case "permissions":
      return "Extra permissions for this turn";
    case "panel":
      return view.title;
    case "elicitation":
      return `${view.server} asks`;
    case "tool":
      return view.server
        ? `Use ${view.tool} from ${view.server}`
        : `Permission needed: ${view.tool}`;
  }
}

/** What the allow and deny buttons say. */
export function heldButtons(
  act: Pick<HeldAct, "toolName" | "input">,
): { allow: string; deny: string } {
  if (act.toolName === BROWSER_ACT) {
    return { allow: "Allow on these sites", deny: "Don't allow" };
  }
  const view = heldView(act);
  switch (view.kind) {
    case "command":
      return { allow: "Run command", deny: "Deny" };
    case "edit":
      return {
        allow: view.files.length > 1 ? "Apply edits" : "Apply edit",
        deny: "Deny",
      };
    case "write":
      return { allow: "Write file", deny: "Deny" };
    case "lookup":
      return {
        allow: act.toolName === "WebFetch"
          ? "Fetch"
          : act.toolName === "WebSearch"
          ? "Search"
          : act.toolName === "Read" || act.toolName === "LS"
          ? "Read"
          : "Search",
        deny: "Deny",
      };
    case "plan":
      return { allow: "Approve plan", deny: "Keep planning" };
    case "questions":
      return { allow: "Send", deny: "Skip all" };
    case "permissions":
      return { allow: "Grant for this turn", deny: "Deny" };
    case "panel":
      return { allow: "Send", deny: "Close" };
    case "elicitation":
      return { allow: "Accept", deny: "Decline" };
    case "tool":
      return { allow: view.server ? "Run tool" : "Allow once", deny: "Deny" };
  }
}

// The rail

/** What a session wants, in a few words: `text`, then `code` if any. */
export interface NeedsLabel {
  text: string;
  code?: string;
  /**
   * A change's notice (a lifecycle event), not something to answer: read
   * as it is, a failure in red, a success quiet.
   */
  lifecycle?: "failed" | "done";
}

const RAIL_CODE = 60;

function short(text: string): string {
  const line = text.trim().split("\n")[0];
  const more = line.length > RAIL_CODE || text.trim().includes("\n");
  return more ? `${line.slice(0, RAIL_CODE).trimEnd()}…` : line;
}

function baseName(path: string): string {
  return path.replace(/\/+$/, "").split("/").pop() || path;
}

/** The few words the rail and header give one act. */
export function needsLabel(
  act: Pick<HeldAct, "toolName" | "input">,
): NeedsLabel {
  if (act.toolName === BROWSER_ACT) {
    const sites = Array.isArray(act.input.sites) ? act.input.sites : [];
    return { text: "use the browser", code: short(sites.join(", ")) };
  }
  const view = heldView(act);
  switch (view.kind) {
    case "command":
      return { text: "run", code: short(view.command) };
    case "edit":
      return view.files.length === 1
        ? { text: "edit", code: baseName(view.files[0].path) }
        : { text: `edit ${view.files.length} files` };
    case "write":
      return { text: "write", code: baseName(view.path) };
    case "lookup":
      return {
        text: view.verb.toLowerCase(),
        code: act.toolName === "Read"
          ? baseName(view.target)
          : short(view.target),
      };
    case "plan":
      return { text: "approve plan" };
    case "questions":
      return {
        text: view.questions.length > 1
          ? `answer ${view.questions.length} questions`
          : "answer a question",
      };
    case "permissions":
      return { text: "grant permissions" };
    case "panel":
      return { text: "use panel", code: short(view.title) };
    case "elicitation":
      return { text: `answer ${view.server}` };
    case "tool":
      return view.server
        ? { text: "use", code: `${view.server} ${view.tool}` }
        : { text: "allow", code: view.tool };
  }
}

/**
 * What a session needs, from its pending acts, oldest first. Null when it
 * needs nothing.
 */
export function sessionNeeds(
  acts: readonly Pick<HeldAct, "toolName" | "input">[],
): (NeedsLabel & { more: number }) | null {
  if (acts.length === 0) return null;
  return { ...needsLabel(acts[0]), more: acts.length - 1 };
}

/** The same as one line of text, for a tooltip or a page title. */
export function needsText(needs: NeedsLabel & { more?: number }): string {
  if (needs.lifecycle) return needs.text;
  return `Needs you: ${needs.text}${needs.code ? ` ${needs.code}` : ""}${
    needs.more ? ` (+${needs.more} more)` : ""
  }`;
}

/** Inputs longer than this many lines start collapsed. */
export const COLLAPSE_LINES = 16;

export function lineCount(text: string): number {
  return text === "" ? 0 : text.split("\n").length;
}
