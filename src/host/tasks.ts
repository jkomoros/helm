/**
 * What a session has running besides its turn, and the sub-agents it has
 * started, folded from its event log.
 *
 * A turn can leave work behind it: a background command, or a sub-agent
 * started with `run_in_background`. The provider reports that work in its own
 * events (Claude's `system.task_*`, Codex's collaboration calls and the
 * sub-agent threads they start), so the log alone says what is still running.
 * Folding the log rather than keeping a table means a restart rebuilds the
 * same answer, and the stored events stay exactly as they arrived.
 *
 * Work cannot outlive the provider process it ran in. When that process ends
 * with work still running, the host appends a `helm.tasks_stopped` event, and
 * the fold counts everything running at that point as stopped.
 */

import type { SubagentAddress } from "./driver.ts";
import {
  type EventRecord,
  MOVED_KIND,
  type ProviderId,
  SUBAGENT_PROMOTED_KIND,
  type SubagentState,
  type SubagentSummary,
} from "./types.ts";

/** helm's own record that a session's running work ended with its process. */
export const TASKS_STOPPED_KIND = "helm.tasks_stopped";

/** The tools a Claude agent starts a sub-agent with. */
const CLAUDE_AGENT_TOOLS = new Set(["Agent", "Task"]);

/** Codex's collaboration call that starts a sub-agent. */
const CODEX_SPAWN = "spawnAgent";

/** Codex's collaboration calls, any of which may report sub-agents' states. */
const CODEX_COLLAB_TOOLS = [
  CODEX_SPAWN,
  "sendInput",
  "resumeAgent",
  "wait",
  "closeAgent",
  "sendMessage",
  "followupTask",
  "interruptAgent",
  "listAgents",
];

/** The kinds that can change what the fold knows. */
export const ACTIVITY_KINDS = [
  "system.task_started",
  "system.task_notification",
  "system.task_updated",
  "system.background_tasks_changed",
  "result",
  "turn/started",
  "thread/status/changed",
  "thread/closed",
  TASKS_STOPPED_KIND,
  MOVED_KIND,
  SUBAGENT_PROMOTED_KIND,
];

/** Tool names whose calls and results the fold reads. */
export const ACTIVITY_TOOLS = [...CLAUDE_AGENT_TOOLS, ...CODEX_COLLAB_TOOLS];

/**
 * The newest top-level sub-agents a summary keeps, each with everything it
 * started. A long-lived session starts hundreds over its life; the page needs
 * the recent ones.
 */
const ROOTS_KEPT = 30;
const DESCRIPTION_LENGTH = 100;

export type ActivityEvent = Pick<
  EventRecord,
  "seq" | "kind" | "toolName" | "toolUseId" | "parentToolUseId" | "native"
>;

interface Task {
  id: string;
  toolUseId: string | null;
  description: string;
  /** Running apart from the turn that started it. */
  background: boolean;
  /** Started by a sub-agent rather than the session's own thread. */
  nested: boolean;
  state: SubagentState;
}

interface Agent {
  id: string;
  parentId: string | null;
  description: string;
  seq: number;
  background: boolean;
  /** From the call's own result or the provider's report, when no task says. */
  state: SubagentState;
  /** Whether a result to the call has arrived. */
  answered: boolean;
  /** Claude's id of it, which `SendMessage` and `stopTask` take. */
  agentId: string | null;
  /** Whether Claude said it can be continued once it has ended. */
  continuable: boolean;
  /** The session it was made into. */
  promotedTo: string | null;
}

/** One sub-agent, as the host needs it to act on it. */
export interface SubagentTarget {
  id: string;
  description: string;
  state: SubagentState;
  address: SubagentAddress;
  promotedTo: string | null;
  /** The task the session's agent gave it. */
  prompt: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function describe(text: unknown, fallback: string): string {
  const line = typeof text === "string"
    ? text.trim().split("\n")[0].trim()
    : "";
  if (!line) return fallback;
  return line.length > DESCRIPTION_LENGTH
    ? `${line.slice(0, DESCRIPTION_LENGTH)}…`
    : line;
}

/** A Claude task's reported status, as a state. */
function taskState(status: unknown): SubagentState | null {
  switch (status) {
    case "running":
    case "pending":
      return "running";
    case "completed":
      return "done";
    case "failed":
      return "failed";
    case undefined:
    case null:
      return null;
    default:
      // `killed`, `stopped` and whatever else ends a task without finishing.
      return "stopped";
  }
}

function contentBlocks(native: unknown): Record<string, unknown>[] {
  if (!isRecord(native) || !isRecord(native.message)) return [];
  const content = native.message.content;
  return Array.isArray(content) ? content.filter(isRecord) : [];
}

/** One session's running work and sub-agents. */
export class SessionActivity {
  #provider: ProviderId;
  #tasks = new Map<string, Task>();
  /** Claude tasks by the tool call that started them. */
  #taskByCall = new Map<string, Task>();
  #agents = new Map<string, Agent>();
  /** What each sub-agent was told to do, by the call that started it. */
  #prompts = new Map<string, string>();
  /** Codex sub-agent threads, by thread id, to the call that spawned each. */
  #threads = new Map<string, string>();
  #version = 0;

  constructor(provider: ProviderId) {
    this.#provider = provider;
  }

  /** Folds one event in. True when what the session reports has changed. */
  apply(event: ActivityEvent): boolean {
    const before = this.#version;
    // A move ends the process the session ran in, like any other end of it.
    if (event.kind === TASKS_STOPPED_KIND || event.kind === MOVED_KIND) {
      this.#stopAll();
    } else if (event.kind === SUBAGENT_PROMOTED_KIND) {
      const native = isRecord(event.native) ? event.native : {};
      const agent = this.#agents.get(String(native.subagentId ?? ""));
      if (agent && typeof native.sessionId === "string") {
        agent.promotedTo = native.sessionId;
        this.#version++;
      }
    } else if (this.#providerOf(event) === "codex") {
      this.#applyCodex(event);
    } else {
      this.#applyClaude(event);
    }
    return this.#version !== before;
  }

  /**
   * Whose event it is. A session that was moved has events of more than one
   * provider in its log, so the event's own shape says: Codex's notifications
   * have a `method`, Claude's messages a `type`.
   */
  #providerOf(event: ActivityEvent): ProviderId {
    if (isRecord(event.native)) {
      if (typeof event.native.method === "string") return "codex";
      if (typeof event.native.type === "string") return "claude";
    }
    return this.#provider;
  }

  #set(item: { state: SubagentState }, state: SubagentState): void {
    if (item.state === state) return;
    item.state = state;
    this.#version++;
  }

  #stopAll(): void {
    for (const task of this.#tasks.values()) {
      if (task.state === "running") this.#set(task, "stopped");
    }
    for (const agent of this.#agents.values()) {
      if (agent.state === "running") this.#set(agent, "stopped");
    }
  }

  #addAgent(
    agent: Omit<
      Agent,
      "state" | "answered" | "agentId" | "continuable" | "promotedTo"
    >,
  ): void {
    if (this.#agents.has(agent.id)) return;
    const parentId = agent.parentId && this.#agents.has(agent.parentId)
      ? agent.parentId
      : null;
    this.#agents.set(agent.id, {
      ...agent,
      parentId,
      state: "running",
      answered: false,
      agentId: null,
      continuable: true,
      promotedTo: null,
    });
    this.#version++;
  }

  // Claude

  #applyClaude(event: ActivityEvent): void {
    const native = isRecord(event.native) ? event.native : {};
    switch (event.kind) {
      case "assistant":
        for (const block of contentBlocks(native)) {
          if (
            block.type !== "tool_use" || typeof block.id !== "string" ||
            !CLAUDE_AGENT_TOOLS.has(String(block.name))
          ) continue;
          const input = isRecord(block.input) ? block.input : {};
          if (typeof input.prompt === "string") {
            this.#prompts.set(block.id, input.prompt);
          }
          this.#addAgent({
            id: block.id,
            parentId: event.parentToolUseId,
            description: describe(
              input.description,
              describe(input.prompt, "Sub-agent"),
            ),
            seq: event.seq,
            background: input.run_in_background === true,
          });
        }
        return;
      case "tool_result":
        for (const block of contentBlocks(native)) {
          if (block.type !== "tool_result") continue;
          const agent = this.#agents.get(String(block.tool_use_id));
          if (!agent || agent.answered) continue;
          agent.answered = true;
          this.#version++;
          // The structured result names the sub-agent, and says whether it
          // can be taken up again.
          const result = isRecord(native.tool_use_result)
            ? native.tool_use_result
            : {};
          if (typeof result.agentId === "string") {
            agent.agentId = result.agentId;
          }
          if (result.canContinueAgent === false) agent.continuable = false;
          // A sub-agent in the background answers at once that it started;
          // its task says when it ends.
          if (!agent.background) {
            this.#set(agent, block.is_error === true ? "failed" : "done");
          }
        }
        return;
      case "system.task_started": {
        const id = String(native.task_id ?? "");
        if (!id) return;
        const known = this.#tasks.get(id);
        const toolUseId = typeof native.tool_use_id === "string"
          ? native.tool_use_id
          : null;
        const task: Task = known ?? {
          id,
          toolUseId,
          description: "",
          background: false,
          nested: false,
          state: "running",
        };
        task.toolUseId = toolUseId ?? task.toolUseId;
        if (task.toolUseId && typeof native.prompt === "string") {
          this.#prompts.set(task.toolUseId, native.prompt);
        }
        task.description = describe(native.description, "Task");
        task.background ||= native.is_backgrounded === true;
        task.nested = typeof native.parent_task_id === "string" ||
          native.owned_by_subagent === true;
        if (!known) {
          this.#tasks.set(id, task);
          this.#version++;
        }
        if (task.toolUseId) this.#taskByCall.set(task.toolUseId, task);
        return;
      }
      case "system.task_notification": {
        const task = this.#tasks.get(String(native.task_id ?? ""));
        const state = taskState(native.status);
        if (task && state) this.#set(task, state);
        return;
      }
      case "system.task_updated": {
        const task = this.#tasks.get(String(native.task_id ?? ""));
        const patch = isRecord(native.patch) ? native.patch : {};
        const state = taskState(patch.status);
        if (task && state) this.#set(task, state);
        return;
      }
      case "system.background_tasks_changed": {
        // The provider's own list of what runs in the background now.
        const listed = new Set<string>();
        for (const entry of Array.isArray(native.tasks) ? native.tasks : []) {
          if (!isRecord(entry) || typeof entry.task_id !== "string") continue;
          listed.add(entry.task_id);
          const task = this.#tasks.get(entry.task_id);
          if (task) {
            task.background = true;
            // Listed is running, whatever was heard before.
            this.#set(task, "running");
          } else {
            // The list can come before the task's own start.
            this.#tasks.set(entry.task_id, {
              id: entry.task_id,
              toolUseId: null,
              description: describe(entry.description, "Task"),
              background: true,
              nested: false,
              state: "running",
            });
            this.#version++;
          }
        }
        // One that left the list without saying how it ended, ended.
        for (const task of this.#tasks.values()) {
          if (
            task.background && !task.nested && task.state === "running" &&
            !listed.has(task.id)
          ) this.#set(task, "done");
        }
        return;
      }
      case "result":
        if (event.parentToolUseId !== null) return;
        // The turn is over, so what ran in it is over too, whether or not
        // the provider said so (an interrupted command may not).
        for (const task of this.#tasks.values()) {
          if (task.state === "running" && !task.background && !task.nested) {
            this.#set(task, "stopped");
          }
        }
        for (const agent of this.#agents.values()) {
          if (
            agent.state === "running" && !agent.background &&
            !this.#taskByCall.has(agent.id) && agent.parentId === null
          ) this.#set(agent, "stopped");
        }
        return;
    }
  }

  // Codex

  /** The spawning call a Codex event belongs under, if any. */
  #codexParent(id: string | null): string | null {
    if (id === null) return null;
    return this.#agents.has(id) ? id : this.#threads.get(id) ?? null;
  }

  #applyCodex(event: ActivityEvent): void {
    const native = isRecord(event.native) ? event.native : {};
    const params = isRecord(native.params) ? native.params : {};
    const item = isRecord(params.item) ? params.item : null;
    if (item?.type === "collabAgentToolCall") {
      this.#codexCall(event, item);
      return;
    }
    const agent = this.#agents.get(
      this.#codexParent(event.parentToolUseId) ?? "",
    );
    if (!agent) return;
    switch (event.kind) {
      case "turn/started":
        this.#set(agent, "running");
        return;
      case "result": {
        const turn = isRecord(params.turn) ? params.turn : {};
        this.#set(
          agent,
          turn.status === "failed"
            ? "failed"
            : turn.status === "interrupted"
            ? "stopped"
            : "done",
        );
        return;
      }
      case "thread/status/changed": {
        const status = isRecord(params.status) ? params.status.type : null;
        if (status === "active") this.#set(agent, "running");
        else if (status === "systemError") this.#set(agent, "failed");
        else if (agent.state === "running") this.#set(agent, "done");
        return;
      }
      case "thread/closed":
        if (agent.state === "running") this.#set(agent, "stopped");
        return;
    }
  }

  #codexCall(event: ActivityEvent, item: Record<string, unknown>): void {
    const id = typeof item.id === "string" ? item.id : null;
    if (id && item.tool === CODEX_SPAWN) {
      if (typeof item.prompt === "string") this.#prompts.set(id, item.prompt);
      this.#addAgent({
        id,
        parentId: this.#codexParent(event.parentToolUseId),
        description: describe(item.prompt, "Sub-agent"),
        seq: event.seq,
        background: true,
      });
      for (
        const thread of Array.isArray(item.receiverThreadIds)
          ? item.receiverThreadIds
          : []
      ) {
        if (typeof thread === "string") this.#threads.set(thread, id);
      }
      if (item.status === "failed") this.#set(this.#agents.get(id)!, "failed");
    }
    // Any collaboration call may report how the sub-agents it names stand.
    const states = isRecord(item.agentsStates) ? item.agentsStates : {};
    for (const [thread, value] of Object.entries(states)) {
      const agent = this.#agents.get(this.#threads.get(thread) ?? "");
      if (!agent || !isRecord(value)) continue;
      switch (value.status) {
        case "pendingInit":
        case "running":
          this.#set(agent, "running");
          break;
        case "completed":
          this.#set(agent, "done");
          break;
        case "errored":
          this.#set(agent, "failed");
          break;
        default:
          if (agent.state === "running") this.#set(agent, "stopped");
      }
    }
  }

  // What the host reports

  #agentState(agent: Agent): SubagentState {
    return this.#taskByCall.get(agent.id)?.state ?? agent.state;
  }

  #address(agent: Agent): SubagentAddress {
    const taskId = this.#taskByCall.get(agent.id)?.id ?? agent.agentId;
    if (taskId) return { taskId };
    for (const [thread, call] of this.#threads) {
      if (call === agent.id) return { threadId: thread };
    }
    return {};
  }

  #messageable(agent: Agent): boolean {
    if (agent.promotedTo) return false;
    const address = this.#address(agent);
    if (address.threadId) return true;
    if (!address.taskId) return false;
    return this.#agentState(agent) === "running" || agent.continuable;
  }

  /** One sub-agent, by the id the page knows it by. */
  target(id: string): SubagentTarget | null {
    const agent = this.#agents.get(id);
    if (!agent) return null;
    return {
      id,
      description: agent.description,
      state: this.#agentState(agent),
      address: this.#address(agent),
      promotedTo: agent.promotedTo,
      prompt: this.#prompts.get(id) ?? "",
    };
  }

  /** Descriptions of the commands and sub-agents running now. */
  running(): string[] {
    const running = [...this.#tasks.values()]
      .filter((task) => task.state === "running")
      .map((task) => task.description);
    for (const agent of this.#agents.values()) {
      if (!this.#taskByCall.has(agent.id) && agent.state === "running") {
        running.push(agent.description);
      }
    }
    return running;
  }

  /** The sub-agents, oldest first; the newest trees when there are many. */
  subagents(): SubagentSummary[] {
    const all = [...this.#agents.values()];
    const roots = all.filter((agent) => agent.parentId === null);
    const kept = new Set(roots.slice(-ROOTS_KEPT).map((agent) => agent.id));
    const summaries: SubagentSummary[] = [];
    // Parents come before their children, so one pass finds each tree.
    for (const agent of all) {
      if (
        agent.parentId === null
          ? !kept.has(agent.id)
          : !kept.has(agent.parentId)
      ) {
        continue;
      }
      kept.add(agent.id);
      summaries.push({
        id: agent.id,
        parentId: agent.parentId,
        description: agent.description,
        state: this.#agentState(agent),
        seq: agent.seq,
        messageable: this.#messageable(agent),
        promotedTo: agent.promotedTo,
      });
    }
    return summaries;
  }
}

/** Folds a whole log, oldest first. */
export function foldActivity(
  provider: ProviderId,
  events: Iterable<ActivityEvent>,
): SessionActivity {
  const activity = new SessionActivity(provider);
  for (const event of events) activity.apply(event);
  return activity;
}
