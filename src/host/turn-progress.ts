/**
 * How far a working session has got in the turn it is running: its own plan
 * (a provider's todo list), the last few things it did, condensed to a line
 * each, and counts of what it committed, changed and opened. Read for the
 * overview's Progress section, which a long run otherwise left blank: the
 * status line said what it was doing this second, and nothing of the hour
 * before.
 *
 * Derived, never stored: `TurnProgress` is fed the same tool events the
 * overview fold already reads since the newest turn end, and starts over at
 * each turn end. Deterministic, no model. Every provider's shape is read
 * here, so the overview draws one thing for all: Claude's `TodoWrite`,
 * Codex's `turn/plan/updated`, Antigravity's `update_steps` and ACP's
 * `plan` update; Claude's content blocks, Codex's items and ACP's tool calls.
 */

import { basename } from "node:path";
import type { EventRecord, OverviewTurn, PlanItem } from "./types.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The kinds that carry a plan but are no tool call. */
export const PLAN_KINDS = ["turn/plan/updated", "acp.plan"];

/** Steps kept in memory per turn; the overview shows the newest few. */
const KEPT_STEPS = 40;
/** Steps the overview shows. */
export const SHOWN_STEPS = 6;

/** A tool call as the overview fold opened it. */
export interface CalledTool {
  name: string;
  input: Record<string, unknown>;
  text: string | null;
}

/** What a finished call gave back. */
export interface ToolOutcome {
  output: string;
  /** False when the provider said it failed (an error, a non-zero exit). */
  ok: boolean;
}

/** One condensed step, newest last while kept. */
interface Step {
  seq: number;
  at: string;
  text: string;
  failed: boolean;
  /** Steps of the same sort fold into one line: "edited a.ts, b.ts". */
  sort: string;
  files?: string[];
}

function clip(text: string, max: number): string {
  const line = text.split("\n").find((each) => each.trim())?.trim() ?? "";
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

const PLAN_STATE: Record<string, PlanItem["state"]> = {
  completed: "done",
  done: "done",
  in_progress: "doing",
  inProgress: "doing",
  pending: "todo",
};

function planItems(
  entries: unknown,
  textKeys: string[],
): PlanItem[] | null {
  if (!Array.isArray(entries)) return null;
  const items = entries.filter(isRecord).flatMap((entry) => {
    const key = textKeys.find((each) => typeof entry[each] === "string");
    const text = key ? String(entry[key]).trim() : "";
    if (!text) return [];
    return [{ text, state: PLAN_STATE[String(entry.status)] ?? "todo" }];
  });
  return items.length > 0 ? items : null;
}

/**
 * A plan a tool call sets: Claude's `TodoWrite` and Antigravity's
 * `update_steps`, whose input replaces the whole list.
 */
export function planOfTool(tool: CalledTool): PlanItem[] | null {
  if (tool.name === "TodoWrite") {
    return planItems(tool.input.todos, ["content", "activeForm"]);
  }
  if (tool.name === "update_steps") {
    return planItems(tool.input.steps, ["title", "content", "step"]);
  }
  return null;
}

/** A plan an event that is no tool call sets: Codex's, ACP's own. */
export function planOfEvent(event: EventRecord): PlanItem[] | null {
  const native = isRecord(event.native) ? event.native : {};
  if (event.kind === "turn/plan/updated") {
    const params = isRecord(native.params) ? native.params : {};
    return planItems(params.plan, ["step", "content"]);
  }
  if (event.kind === "acp.plan") {
    const update = isRecord(native.update) ? native.update : {};
    return planItems(update.entries, ["content", "step"]);
  }
  return null;
}

/** The value of the first of `keys` that `input` has as text. */
function pick(input: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const value = input[key];
    if (typeof value === "string" && value.trim()) return value;
  }
  return "";
}

/** The files a call edits, by name: one, or Codex's list of changes. */
function editedFiles(tool: CalledTool): string[] {
  const path = pick(
    tool.input,
    "file_path",
    "notebook_path",
    "path",
    "Path",
    "TargetFile",
  );
  if (path) return [basename(path)];
  const changes = tool.input.changes;
  if (Array.isArray(changes)) {
    return changes.filter(isRecord)
      .map((change) => typeof change.path === "string" ? change.path : "")
      .filter(Boolean).map((each) => basename(each));
  }
  const title = tool.text?.match(/^File (.+)$/)?.[1];
  return title ? [basename(title.trim())] : [];
}

const EDIT_TOOLS = new Set([
  "Edit",
  "Write",
  "MultiEdit",
  "NotebookEdit",
  "edit_file",
  "write_file",
]);
const SHELL_TOOLS = new Set(["Bash", "Shell", "run_command"]);
/** Calls that look rather than act, and plan updates: not steps. */
const QUIET_TOOLS = new Set([
  "Read",
  "read_file",
  "Grep",
  "Glob",
  "LS",
  "TodoWrite",
  "update_steps",
  "manage_task",
  "ToolSearch",
  "BashOutput",
  "TaskOutput",
]);
const QUIET_HELM =
  /(?:list_sessions|read_session|owner_messages|helm_status|check_machines|find_archived_sessions|mark_progress)$/;

/** The message of a `git commit -m`, if the command has one. */
function commitMessage(command: string): string | null {
  const match = command.match(
    /\bgit\b[^|;&\n]*?\bcommit\b[^|;&\n]*?\s-[a-zA-Z]*m\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+))/,
  );
  if (!match) return null;
  return (match[1] ?? match[2] ?? match[3] ?? "").replace(/\\(.)/g, "$1");
}

/** The pull request numbers a command's output links. */
function pullsIn(output: string): number[] {
  return [...output.matchAll(/github\.com\/[^/\s]+\/[^/\s]+\/pull\/(\d+)/g)]
    .map((match) => Number(match[1]));
}

/** "1806 passed, 2 failed", from a test run's output; null when none. */
function testTally(output: string): string | null {
  const passed = [...output.matchAll(/(\d+) passed/g)].at(-1)?.[1];
  const failed = [...output.matchAll(/(\d+) failed/g)].at(-1)?.[1];
  if (!passed && !failed) return null;
  const parts = [];
  if (passed) parts.push(`${passed} passed`);
  if (failed && failed !== "0") parts.push(`${failed} failed`);
  return parts.join(", ");
}

/** The numbers of commits git said it made: "[branch abc1234] message". */
function commitsIn(output: string): number {
  return [...output.matchAll(/^\[[^\]\n]+ [0-9a-f]{7,40}\] /gm)].length;
}

/** What one finished call amounts to, and what it adds to the counts. */
export interface StepOutcome {
  text: string;
  sort: string;
  files?: string[];
  commits?: number;
  opened?: number[];
  merged?: number[];
}

/** A shell command, condensed: commit, push, pull request, test, or run. */
function shellStep(command: string, outcome: ToolOutcome): StepOutcome {
  const { output, ok } = outcome;
  const said: string[] = [];
  const result: StepOutcome = { text: "", sort: "run" };
  const message = commitMessage(command);
  const made = commitsIn(output);
  // A commit that git confirmed, else one whose whole command succeeded.
  if (message !== null && (made > 0 || ok)) {
    result.commits = Math.max(made, 1);
    said.push(`committed "${clip(message, 60)}"`);
  }
  if (/\bgh\s+pr\s+create\b/.test(command)) {
    const opened = pullsIn(output);
    if (opened.length > 0) {
      result.opened = opened;
      said.push(`opened PR #${opened.join(", #")}`);
    } else if (!ok) said.push("tried to open a PR");
  }
  const merging = command.match(/\bgh\s+pr\s+merge\b\s*(\d+)?/);
  if (merging && ok) {
    const number = merging[1] ? Number(merging[1]) : pullsIn(output)[0];
    result.merged = number ? [number] : [];
    said.push(number ? `merged PR #${number}` : "merged its PR");
  }
  if (said.length === 0 && /\bgit\s+push\b/.test(command) && ok) {
    said.push("pushed");
  }
  if (said.length === 0) {
    const tally = /\btest\b/.test(command) ? testTally(output) : null;
    const short = clip(command, 48);
    said.push(tally ? `ran ${short}: ${tally}` : `ran ${short}`);
  } else result.sort = "git";
  result.text = said.join(", ");
  return result;
}

/**
 * The step a finished call makes, or null for one that only looked: a
 * read, a search, a plan update, a question to helm about the family.
 */
export function stepOf(
  tool: CalledTool,
  outcome: ToolOutcome,
): StepOutcome | null {
  const { name, input } = tool;
  if (QUIET_TOOLS.has(name) || QUIET_HELM.test(name)) return null;
  if (EDIT_TOOLS.has(name)) {
    const files = editedFiles(tool);
    return {
      text: files.length ? `edited ${files.join(", ")}` : "edited files",
      sort: "edit",
      files,
    };
  }
  if (SHELL_TOOLS.has(name)) {
    const command = pick(input, "command", "CommandLine") || tool.text || "";
    return command ? shellStep(command, outcome) : null;
  }
  const short = name.replace(/^mcp_+helm_+/, "").replace(/^helm\./, "");
  switch (short) {
    case "Agent":
    case "Task":
      return {
        text: `ran a sub-agent: ${
          clip(pick(input, "description", "prompt"), 50)
        }`,
        sort: "agent",
      };
    case "spawn_session":
      return {
        text: `started a sub-agent${
          pick(input, "name") ? ` "${clip(pick(input, "name"), 40)}"` : ""
        }`,
        sort: "agent",
      };
    case "send_message":
      return { text: "messaged a session", sort: "bus" };
    case "wait_for_session":
      return { text: "waited for a sub-agent", sort: "bus" };
    case "mark_message":
      return {
        text: `marked its ${pick(input, "label") || "message"}`,
        sort: "mark",
      };
    case "set_goal":
      return { text: "set its goal", sort: "goal" };
    case "pause_at_reset":
      return { text: "marked itself to pause at the reset", sort: "mark" };
    case "note_assumption":
      return { text: "noted an assumption", sort: "mark" };
    case "set_status_board":
      return { text: "updated its status board", sort: "mark" };
    case "WebSearch":
    case "webSearch":
      return {
        text: pick(input, "query")
          ? `searched the web for ${clip(pick(input, "query"), 40)}`
          : "searched the web",
        sort: "web",
      };
    case "WebFetch":
      return { text: "read a web page", sort: "web" };
    case "AskUserQuestion":
      return { text: "asked you", sort: "ask" };
  }
  const detail = tool.text ? clip(tool.text, 48) : "";
  return { text: detail ? `${short}: ${detail}` : short, sort: short };
}

/**
 * One turn's progress, kept event by event. The overview fold calls
 * `start` with each event of the turn, `plan` and `finished` as calls
 * close, and `reset` at the turn's end.
 */
export class TurnProgress {
  startedAt: string | null = null;
  plan: PlanItem[] | null = null;
  #steps: Step[] = [];
  #count = 0;
  commits = 0;
  #files = new Set<string>();
  #opened = new Set<number>();
  #merged = new Set<number>();

  reset(): void {
    this.startedAt = null;
    this.plan = null;
    this.#steps = [];
    this.#count = 0;
    this.commits = 0;
    this.#files.clear();
    this.#opened.clear();
    this.#merged.clear();
  }

  /** Notes an event of the turn, for when it started. */
  saw(event: EventRecord): void {
    if (!this.startedAt || event.ts < this.startedAt) {
      this.startedAt = event.ts;
    }
  }

  /** A call opened: one that sets a plan sets it now. */
  opened(tool: CalledTool, failed = false): boolean {
    const plan = failed ? null : planOfTool(tool);
    if (!plan) return false;
    this.plan = plan;
    return true;
  }

  /** An event that sets a plan without a call. */
  planned(event: EventRecord): boolean {
    const plan = planOfEvent(event);
    if (!plan) return false;
    this.plan = plan;
    return true;
  }

  /** A call finished: its step, folded into the one before if alike. */
  finished(
    event: EventRecord,
    tool: CalledTool,
    outcome: ToolOutcome,
  ): boolean {
    const step = stepOf(tool, outcome);
    if (!step) return false;
    this.commits += step.commits ?? 0;
    for (const file of step.files ?? []) this.#files.add(file);
    for (const number of step.opened ?? []) this.#opened.add(number);
    for (const number of step.merged ?? []) this.#merged.add(number);
    const last = this.#steps.at(-1);
    if (
      last?.sort === "edit" && !last.failed && step.sort === "edit" &&
      outcome.ok
    ) {
      const files = [...new Set([...(last.files ?? []), ...step.files!])];
      last.files = files;
      last.text = files.length > 3
        ? `edited ${files.slice(-3).join(", ")} and ${files.length - 3} more`
        : `edited ${files.join(", ")}`;
      last.seq = event.seq;
      last.at = event.ts;
      return true;
    }
    this.#count++;
    this.#steps.push({
      seq: event.seq,
      at: event.ts,
      text: step.text,
      failed: !outcome.ok,
      sort: step.sort,
      ...(step.files ? { files: step.files } : {}),
    });
    if (this.#steps.length > KEPT_STEPS) this.#steps.shift();
    return true;
  }

  /** What the overview shows; null when the turn has shown nothing yet. */
  view(): OverviewTurn | null {
    if (!this.startedAt && !this.plan && this.#steps.length === 0) return null;
    const shown = this.#steps.slice(-SHOWN_STEPS).reverse();
    return {
      startedAt: this.startedAt,
      plan: this.plan,
      steps: shown.map((step) => ({
        seq: step.seq,
        at: step.at,
        text: step.text,
        ...(step.failed ? { failed: true } : {}),
      })),
      more: this.#count - shown.length,
      commits: this.commits,
      files: this.#files.size,
      opened: [...this.#opened],
      merged: [...this.#merged],
    };
  }
}

/** The text a tool result carries, whichever provider sent it. */
function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.filter(isRecord).map((part) =>
      typeof part.text === "string"
        ? part.text
        : isRecord(part.content) && typeof part.content.text === "string"
        ? part.content.text
        : ""
    ).join("\n");
  }
  return "";
}

/**
 * The input of a call a provider event opens, for the providers whose
 * events are not Claude's content blocks: an ACP tool call's raw input, a
 * Codex item.
 */
export function providerInput(event: EventRecord): Record<string, unknown> {
  const native = isRecord(event.native) ? event.native : {};
  const update = isRecord(native.update) ? native.update : null;
  if (update) {
    return isRecord(update.rawInput)
      ? update.rawInput
      : isRecord(update.args)
      ? update.args
      : {};
  }
  const params = isRecord(native.params) ? native.params : null;
  if (params && isRecord(params.item)) return params.item;
  return {};
}

/** Whether a provider event that opens a call says it failed already. */
export function openedFailed(event: EventRecord): boolean {
  const native = isRecord(event.native) ? event.native : {};
  const update = isRecord(native.update) ? native.update : null;
  return update?.status === "failed";
}

/**
 * The calls a provider event closes, each with what it gave back: Claude's
 * tool_result blocks, an ACP tool call's update, a Codex item completed.
 */
export function closedWith(event: EventRecord): [string, ToolOutcome][] {
  const native = isRecord(event.native) ? event.native : {};
  const message = isRecord(native.message) ? native.message : {};
  if (native.type === "user" && Array.isArray(message.content)) {
    return message.content.filter(isRecord)
      .filter((block) =>
        block.type === "tool_result" && typeof block.tool_use_id === "string"
      )
      .map((block) => [block.tool_use_id as string, {
        output: resultText(block.content),
        ok: block.is_error !== true,
      }]);
  }
  if (event.kind !== "tool_result" || !event.toolUseId) return [];
  const update = isRecord(native.update) ? native.update : null;
  if (update) {
    const raw = isRecord(update.rawOutput) ? update.rawOutput : {};
    const output = typeof raw.output === "string"
      ? raw.output
      : typeof update.rawOutput === "string"
      ? update.rawOutput
      : resultText(update.content);
    const exit = typeof raw.exit_code === "number" ? raw.exit_code : 0;
    return [[event.toolUseId, {
      output,
      ok: update.status !== "failed" && exit === 0,
    }]];
  }
  const params = isRecord(native.params) ? native.params : {};
  const item = isRecord(params.item) ? params.item : {};
  const exit = typeof item.exitCode === "number" ? item.exitCode : 0;
  return [[event.toolUseId, {
    output: typeof item.aggregatedOutput === "string"
      ? item.aggregatedOutput
      : event.text ?? "",
    ok: item.status !== "failed" && item.status !== "declined" && exit === 0,
  }]];
}
