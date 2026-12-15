/**
 * The agent host: owns the provider driver and the event log, and is the only
 * thing that writes either. The web server reaches it through `HostApi` and
 * nothing else, so it can later move into its own process and keep sessions
 * alive while the web server restarts.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { expandHome } from "../config.ts";
import { saveAttachments } from "./attachments.ts";
import { actDigest } from "./digest.ts";
import type {
  AgentDriver,
  CommandExecutionResult,
  PermissionDecision,
  PermissionRequest,
  SessionContext,
} from "./driver.ts";
import { normalizeClaudeEvent } from "./normalize.ts";
import { feedbackPrompt, orchestratorInstructions } from "./orchestrator.ts";
import type { NewEvent, Store } from "./store.ts";
import type {
  AnswerHeldActCommand,
  Command,
  EventPage,
  EventRecord,
  FeedbackCommand,
  HeldAct,
  HostApi,
  HostDescription,
  HostNotification,
  ModeDescription,
  ModelDescription,
  ProfileLimit,
  Receipt,
  SessionRecord,
  SessionRole,
  SessionStatus,
  StartCommand,
} from "./types.ts";

export interface HostConfig {
  profiles: string[];
  defaultProfile: string;
  defaultMode: string;
  defaultSandbox: boolean;
  idleReleaseMinutes: number;
  /** Where files sent with feedback are kept. Without it they are refused. */
  dataDir?: string;
  /** helm's own checkout, where the orchestrator session works. */
  helmDir?: string;
  /**
   * Whether `start` continues the turns the previous process was cut off in.
   * Never on a copy of a database whose own helm is running: both would then
   * drive the same sessions.
   */
  resumeInterrupted?: boolean;
}

export interface RepoInfo {
  /** The primary checkout the directory belongs to, or the directory. */
  repoRoot: string;
  /** The repository's shared `.git` directory, when it is outside `cwd`. */
  externalGitDir: string | null;
}

export interface HostOptions {
  store: Store;
  driver: AgentDriver;
  config: HostConfig;
  newId?: () => string;
  resolveRepo?: (cwd: string) => RepoInfo;
}

const MODE_DESCRIPTIONS: Record<string, Omit<ModeDescription, "id">> = {
  auto: {
    label: "Auto",
    description: "A classifier approves routine acts and asks about the rest.",
  },
  acceptEdits: {
    label: "Accept edits",
    description: "File edits go ahead; other acts ask first.",
  },
  default: {
    label: "Ask",
    description: "Asks before edits and commands your settings don't allow.",
  },
  plan: {
    label: "Plan",
    description: "Reads and plans; changes nothing until you approve a plan.",
  },
  bypassPermissions: {
    label: "Bypass",
    description: "Asks for nothing. Enabled by this machine's helm config.",
  },
};

const TEXT_PREVIEW = 400;
const TITLE_LENGTH = 60;
const RECENT_DIRECTORIES = 12;
const ORCHESTRATOR_TITLE = "helm orchestrator";
/** Events looked back over to see how an interrupted turn stood. */
const RESUME_LOOKBACK = 200;
/** Resumes in a row with no word from the agent before helm leaves it be. */
const MAX_FRUITLESS_RESUMES = 2;

class CommandError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

function preview(text: string): string {
  return text.length > TEXT_PREVIEW ? `${text.slice(0, TEXT_PREVIEW)}…` : text;
}

function titleFrom(prompt: string): string {
  const line = prompt.trim().split("\n")[0].trim();
  if (!line) return "New session";
  return line.length > TITLE_LENGTH ? `${line.slice(0, TITLE_LENGTH)}…` : line;
}

/**
 * Whether `commonDir` is a repository that itself lists `toplevel` as one of
 * its linked worktrees. What git prints for a directory comes from files in
 * that directory, which a hostile checkout controls; only the primary
 * repository's own record of the worktree makes the link mutual.
 */
function ownsWorktree(commonDir: string, toplevel: string): boolean {
  if (basename(commonDir) !== ".git") return false;
  try {
    const worktrees = join(commonDir, "worktrees");
    return readdirSync(worktrees).some((name) => {
      try {
        return readFileSync(join(worktrees, name, "gitdir"), "utf8").trim() ===
          join(toplevel, ".git");
      } catch {
        return false;
      }
    });
  } catch {
    return false;
  }
}

/** Finds the checkout a directory belongs to by asking git. */
export function resolveRepoWithGit(cwd: string): RepoInfo {
  try {
    const { success, stdout } = new Deno.Command("git", {
      args: [
        "-C",
        cwd,
        "rev-parse",
        "--path-format=absolute",
        "--git-common-dir",
        "--show-toplevel",
      ],
      stdout: "piped",
      stderr: "null",
    }).outputSync();
    if (!success) return { repoRoot: cwd, externalGitDir: null };
    const [commonDir, toplevel] = new TextDecoder().decode(stdout).trim()
      .split("\n");
    if (!commonDir || !toplevel) return { repoRoot: cwd, externalGitDir: null };
    // In a linked worktree the common directory is the primary checkout's
    // `.git`, so its parent names the repository the worktree belongs to.
    const repoRoot = basename(commonDir) === ".git"
      ? dirname(commonDir)
      : toplevel;
    const inside = commonDir === toplevel ||
      commonDir.startsWith(`${toplevel}/`);
    // The external directory becomes writable inside the sandbox, so it is
    // named only when the link is confirmed from the other side.
    const external = !inside && ownsWorktree(commonDir, toplevel);
    return { repoRoot, externalGitDir: external ? commonDir : null };
  } catch {
    return { repoRoot: cwd, externalGitDir: null };
  }
}

function helmEvent(
  kind: string,
  role: EventRecord["role"],
  text: string | null,
  native: Record<string, unknown>,
  toolName: string | null = null,
  toolUseId: string | null = null,
): NewEvent {
  return {
    source: "helm",
    kind,
    role,
    text: text === null ? null : preview(text),
    toolName,
    toolUseId,
    parentToolUseId: null,
    native,
  };
}

/** What an agent is told when it is picked up in the middle of a turn. */
function resumeText(unanswered: string[]): string {
  const text = "[From helm, not the user] helm restarted while you were " +
    "working, and your process restarted with it. Commands, background " +
    "tasks and sub-agents that were running have stopped, and a permission " +
    "request that was open has been dropped. Check how far the last step " +
    "got before repeating it, then carry on from where you were.";
  return unanswered.length === 0 ? text : `${text}

The user's latest message may not have reached you:

${unanswered.join("\n\n")}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The answers a page may add to a held act's input: none unless the act is
 * the agent asking questions, and then only answers to those questions.
 */
function questionAnswers(
  act: HeldAct,
  answers: Record<string, string> | undefined,
): Record<string, string> | undefined {
  if (!answers || act.toolName !== "AskUserQuestion") return undefined;
  const questions = Array.isArray(act.input.questions)
    ? act.input.questions
    : [];
  const asked = new Set(
    questions.map((item) => isRecord(item) ? item.question : undefined),
  );
  const kept = Object.entries(answers).filter(([question]) =>
    asked.has(question)
  );
  return kept.length > 0 ? Object.fromEntries(kept) : undefined;
}

export class AgentHost implements HostApi {
  #store: Store;
  #driver: AgentDriver;
  #config: HostConfig;
  #newId: () => string;
  #resolveRepo: (cwd: string) => RepoInfo;
  #listeners = new Set<(notification: HostNotification) => void>();
  /** The provider's pending permission promises, by held act id. */
  #waiters = new Map<string, (decision: PermissionDecision) => void>();
  /** Per-session tails of the ordered command queue. */
  #chains = new Map<string, Promise<unknown>>();
  /** Commands being carried out now, by id, with their eventual receipts. */
  #running = new Map<string, Promise<Receipt>>();
  #idleTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Sessions whose provider reports turn state itself. */
  #reportsState = new Set<string>();
  #providerVersion: string | null = null;
  /** What each profile's provider last said it offers. */
  #models = new Map<string, ModelDescription[]>();
  #stopped = false;

  constructor(options: HostOptions) {
    this.#store = options.store;
    this.#driver = options.driver;
    this.#config = options.config;
    this.#newId = options.newId ?? (() => crypto.randomUUID());
    this.#resolveRepo = options.resolveRepo ?? resolveRepoWithGit;
  }

  /**
   * Settles what a previous process left open, then starts the driver.
   * Whatever was in flight then is unknowable now, and is recorded as such.
   */
  async start(): Promise<void> {
    this.#store.recoverInFlightReceipts();
    for (const act of this.#store.pendingHeldActs()) {
      this.#settleHeldAct(act.id, "orphaned", null, null);
    }
    const interrupted: string[] = [];
    for (const session of this.#store.listSessions()) {
      if (session.status === "working" || session.status === "waiting") {
        interrupted.push(session.id);
        this.#store.updateSession(session.id, {
          status: "idle",
          statusDetail: "helm restarted while this session was working. " +
            "Send a message to resume it.",
        }, { touch: false });
      }
    }
    await this.#driver.start({
      onEvent: (id, event) => this.#onProviderEvent(id, event),
      onPermissionRequest: (request, signal) =>
        this.#onPermissionRequest(request, signal),
      onSessionClosed: (id, error) => this.#onSessionClosed(id, error),
    });
    if (!this.#config.resumeInterrupted) return;
    for (const id of interrupted) {
      // In the session's queue, so a message from a page comes after it.
      this.#enqueue(id, () => this.#resumeInterrupted(id)).catch((error) =>
        console.error("helm: resuming a session failed", id, error)
      );
    }
    for (const profile of this.#config.profiles) this.#refreshModels(profile);
  }

  /** Continues a turn that the previous helm process was cut off in. */
  async #resumeInterrupted(sessionId: string): Promise<void> {
    const session = this.#requireSession(sessionId);
    const unanswered: string[] = [];
    let fruitless = 0;
    for (
      const event of this.#store.eventsTail(sessionId, RESUME_LOOKBACK).events
        .reverse()
    ) {
      // Anything the agent said shows that it had what came before.
      if (event.source === "provider" && event.kind === "assistant") break;
      if (event.kind === "helm.resumed") fruitless++;
      if (event.kind === "helm.prompt" && isRecord(event.native)) {
        unanswered.unshift(String(event.native.text ?? ""));
      }
    }
    // Something about this session may be what stops helm. Trying for ever
    // would spend quota on every restart.
    if (fruitless >= MAX_FRUITLESS_RESUMES) return;

    this.#append(
      sessionId,
      helmEvent("helm.resumed", "system", "helm restarted; continuing", {}),
    );
    this.#setStatus(sessionId, "working");
    const context = this.#context(session);
    const result = this.#store.sessionResumeState(sessionId)?.providerStarted
      ? await this.#driver.prompt(sessionId, { text: resumeText(unanswered) }, {
        resume: context,
      })
      : await this.#driver.startSession(sessionId, {
        ...context,
        text: unanswered.join("\n\n"),
      });
    if (result.status !== "succeeded") {
      this.#fail(sessionId, result.error?.message ?? "Could not resume.");
    }
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    for (const timer of this.#idleTimers.values()) clearTimeout(timer);
    this.#idleTimers.clear();
    await this.#driver.stop();
    this.#listeners.clear();
  }

  describe(): HostDescription {
    const modes = this.#driver.source.capabilities.modes;
    return {
      providers: [{ id: "claude", version: this.#providerVersion }],
      profiles: this.#config.profiles,
      defaultProfile: this.#config.defaultProfile,
      modes: modes.map((id) => ({
        id,
        ...(MODE_DESCRIPTIONS[id] ?? { label: id, description: "" }),
      })),
      defaultMode: modes.includes(this.#config.defaultMode)
        ? this.#config.defaultMode
        : modes[0],
      models: Object.fromEntries(this.#models),
      defaultSandbox: this.#config.defaultSandbox,
      recentDirectories: this.#store.recentDirectories(RECENT_DIRECTORIES),
    };
  }

  listSessions(): SessionRecord[] {
    return this.#store.listSessions();
  }

  eventsAfter(
    sessionId: string,
    afterSeq: number,
    limit?: number,
  ): EventRecord[] {
    return this.#store.eventsAfter(sessionId, afterSeq, limit);
  }

  eventsTail(sessionId: string, limit: number): EventPage {
    return this.#store.eventsTail(sessionId, limit);
  }

  eventsBefore(sessionId: string, beforeSeq: number, limit: number): EventPage {
    return this.#store.eventsBefore(sessionId, beforeSeq, limit);
  }

  pendingHeldActs(): HeldAct[] {
    return this.#store.pendingHeldActs();
  }

  limits(): ProfileLimit[] {
    return this.#store.limits();
  }

  subscribe(listener: (notification: HostNotification) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Puts a line of helm's own in a session's transcript. */
  note(sessionId: string, text: string): void {
    this.#append(sessionId, helmEvent("helm.note", "system", text, { text }));
  }

  #notify(notification: HostNotification): void {
    for (const listener of this.#listeners) {
      try {
        listener(notification);
      } catch (error) {
        console.error("helm: a host listener threw", error);
      }
    }
  }

  // Commands

  async execute(command: Command): Promise<Receipt> {
    const sessionId = command.kind === "start"
      ? this.#newId()
      : command.kind === "feedback"
      ? this.#store.orchestrator()?.id ?? this.#newId()
      : command.sessionId;
    // The files themselves are kept in the data directory, not in the log.
    const recorded = command.kind === "feedback" && command.files
      ? {
        ...command,
        files: command.files.map(({ name }) => ({ name, data: "" })),
      }
      : command;
    if (!this.#store.recordCommand(recorded, sessionId)) {
      // A command sent twice (a page resending after its connection
      // dropped) runs once; the second sending gets the first one's outcome.
      return await this.#running.get(command.id) ??
        this.#store.receipt(command.id) ?? this.#store.writeReceipt({
          commandId: command.id,
          sessionId,
          status: "unknown",
        });
    }
    const receipt = this.#execute(command, sessionId);
    this.#running.set(command.id, receipt);
    try {
      return await receipt;
    } finally {
      this.#running.delete(command.id);
    }
  }

  async #execute(command: Command, sessionId: string): Promise<Receipt> {
    // Written before the provider is touched: if helm dies during the call,
    // the next start finds this claim and marks it unknown.
    this.#store.writeReceipt({
      commandId: command.id,
      sessionId,
      status: "in-flight",
    });
    // Commands for one session run in the order they arrived. An interrupt
    // and an answer to a held act are for the turn that is running now, so
    // they do not wait behind it.
    const immediate = command.kind === "interrupt" ||
      command.kind === "answer-held-act" || command.kind === "start" ||
      // The feedback that starts the orchestrator creates its session before
      // anything else can run, so a second one finds it.
      (command.kind === "feedback" && !this.#store.session(sessionId));
    const run = async () => await this.#run(command, sessionId);
    const outcome = immediate ? run() : this.#enqueue(sessionId, run);
    try {
      const result = await outcome;
      return this.#store.writeReceipt({
        commandId: command.id,
        sessionId,
        status: "succeeded",
        result,
      });
    } catch (error) {
      const known = error instanceof CommandError;
      if (!known) console.error("helm: command failed", command.kind, error);
      return this.#store.writeReceipt({
        commandId: command.id,
        sessionId,
        status: "failed",
        error: {
          code: known ? error.code : "internal",
          message: error instanceof Error ? error.message : String(error),
        },
      });
    }
  }

  /** Runs `run` after everything already queued for the session. */
  #enqueue<T>(sessionId: string, run: () => Promise<T>): Promise<T> {
    const tail = this.#chains.get(sessionId) ?? Promise.resolve();
    const outcome = tail.then(run, run);
    const settled = outcome.then(() => {}, () => {});
    this.#chains.set(sessionId, settled);
    settled.then(() => {
      if (this.#chains.get(sessionId) === settled) {
        this.#chains.delete(sessionId);
      }
    });
    return outcome;
  }

  #run(
    command: Command,
    sessionId: string,
  ): Promise<Record<string, unknown>> {
    if (this.#stopped) throw new CommandError("stopped", "helm is stopping.");
    switch (command.kind) {
      case "start":
        return this.#startSession(command, sessionId);
      case "prompt":
        return this.#prompt(sessionId, command.text, command.issuedBy);
      case "feedback":
        return this.#feedback(command, sessionId);
      case "interrupt":
        return this.#interrupt(sessionId, command.issuedBy);
      case "rename":
        return this.#rename(sessionId, command.title);
      case "set-mode":
        return this.#setMode(sessionId, command.mode, command.issuedBy);
      case "set-model":
        return this.#setModel(sessionId, command.model, command.issuedBy);
      case "archive": {
        this.#requireSession(sessionId);
        this.#updateSession(sessionId, { archived: command.archived }, false);
        return Promise.resolve({});
      }
      case "answer-held-act":
        return this.#answerHeldAct(command);
    }
  }

  #requireSession(sessionId: string): SessionRecord {
    const session = this.#store.session(sessionId);
    if (!session) throw new CommandError("no-session", "No such session.");
    return session;
  }

  #requireMode(mode: string): void {
    if (!this.#driver.source.capabilities.modes.includes(mode)) {
      throw new CommandError(
        "mode-not-offered",
        `Permission mode ${mode} is not offered on this machine.`,
      );
    }
  }

  async #requireModel(
    profile: string,
    id: string,
  ): Promise<ModelDescription> {
    if (!this.#models.has(profile)) await this.#refreshModels(profile);
    const model = this.#models.get(profile)?.find((model) => model.id === id);
    if (!model) {
      throw new CommandError(
        "model-not-offered",
        `Model ${id} is not offered for ${profile}.`,
      );
    }
    return model;
  }

  #requireSucceeded(result: CommandExecutionResult): void {
    if (result.status === "succeeded") return;
    throw new CommandError(
      result.error?.code ?? result.status,
      result.error?.message ?? "The provider did not accept the command.",
    );
  }

  /**
   * The default profile is the provider's own default directory, which it
   * finds without being told; naming it changes how it stores state.
   */
  #configDir(profile: string): string | undefined {
    return profile === "~/.claude" ? undefined : expandHome(profile);
  }

  /**
   * Asks a profile's provider which models it offers: when helm starts, and
   * again with each new provider process, which may be a newer binary.
   */
  async #refreshModels(profile: string): Promise<void> {
    try {
      const models = await this.#driver.listModels(this.#configDir(profile));
      if (
        JSON.stringify(models) === JSON.stringify(this.#models.get(profile))
      ) return;
      this.#models.set(profile, models);
      this.#notify({ type: "models", profile, models });
    } catch (error) {
      if (this.#stopped) return;
      console.error(`helm: listing the models of ${profile} failed`, error);
    }
  }

  #context(session: SessionRecord): SessionContext {
    const resume = this.#store.sessionResumeState(session.id);
    return {
      cwd: session.cwd,
      configDir: this.#configDir(session.profile),
      mode: session.mode,
      ...(session.model ? { model: session.model } : {}),
      sandbox: session.sandbox,
      sandboxWritePaths: resume?.sandboxWritePaths ?? [],
      title: session.title,
      instructions: session.role === "orchestrator" && this.#config.helmDir
        ? orchestratorInstructions(this.#config.helmDir)
        : undefined,
    };
  }

  async #feedback(
    command: FeedbackCommand,
    sessionId: string,
  ): Promise<Record<string, unknown>> {
    const { helmDir } = this.#config;
    if (!helmDir) {
      throw new CommandError(
        "no-orchestrator",
        "This helm does not know its own checkout.",
      );
    }
    const files = command.files ?? [];
    if (!command.text.trim() && files.length === 0) {
      throw new CommandError("empty-prompt", "Write some feedback.");
    }
    const { dataDir } = this.#config;
    if (files.length > 0 && !dataDir) {
      throw new CommandError("no-attachments", "This helm cannot keep files.");
    }
    const attached = dataDir && files.length > 0
      ? saveAttachments(dataDir, files)
      : [];
    const prompt = feedbackPrompt(command.text.trim(), command.page, attached);
    if (this.#store.session(sessionId)) {
      return await this.#prompt(sessionId, prompt, command.issuedBy);
    }
    return await this.#startSession(
      {
        id: command.id,
        issuedBy: command.issuedBy,
        kind: "start",
        cwd: helmDir,
        prompt,
        title: ORCHESTRATOR_TITLE,
        // helm is already running this checkout's code.
        trustDirectory: true,
      },
      sessionId,
      "orchestrator",
    );
  }

  async #startSession(
    command: StartCommand,
    sessionId: string,
    role: SessionRole | null = null,
  ): Promise<Record<string, unknown>> {
    const prompt = command.prompt.trim();
    if (!prompt) throw new CommandError("empty-prompt", "Write a prompt.");
    const cwd = expandHome(command.cwd.trim());
    if (!isAbsolute(cwd)) {
      throw new CommandError("bad-directory", "Give an absolute directory.");
    }
    let real: string;
    try {
      real = Deno.realPathSync(cwd);
      if (!statSync(real).isDirectory()) throw new Error("not a directory");
    } catch {
      throw new CommandError("bad-directory", `${cwd} is not a directory.`);
    }
    const profile = command.profile ?? this.#config.defaultProfile;
    if (!this.#config.profiles.includes(profile)) {
      throw new CommandError("bad-profile", `Unknown profile ${profile}.`);
    }
    const mode = command.mode ?? this.describe().defaultMode;
    this.#requireMode(mode);
    const model = command.model
      ? (await this.#requireModel(profile, command.model)).id
      : null;
    const repo = this.#resolveRepo(real);
    // Claude Code asks before it first works in a directory, because the
    // directory's own settings, hooks and MCP servers run without asking.
    // The SDK has no such prompt, so helm asks in its place.
    if (!command.trustDirectory && !this.#store.repoKnown(repo.repoRoot)) {
      throw new CommandError(
        "untrusted-directory",
        `No session has run in ${repo.repoRoot} before.`,
      );
    }
    const session = this.#store.createSession({
      id: sessionId,
      provider: "claude",
      title: command.title?.trim() || titleFrom(prompt),
      cwd: real,
      repoRoot: repo.repoRoot,
      profile,
      mode,
      model,
      sandbox: command.sandbox ?? this.#config.defaultSandbox,
      // A worktree's commits land in the primary checkout's `.git`, outside
      // the session's directory, so the sandbox has to be told to allow it.
      sandboxWritePaths: repo.externalGitDir ? [repo.externalGitDir] : [],
      role,
    });
    this.#append(
      sessionId,
      helmEvent("helm.prompt", "user", prompt, {
        text: prompt,
        issuedBy: command.issuedBy,
      }),
    );
    this.#setStatus(sessionId, "working");
    const result = await this.#driver.startSession(sessionId, {
      ...this.#context(session),
      text: prompt,
    });
    if (result.status !== "succeeded") {
      this.#fail(sessionId, result.error?.message ?? "Could not start.");
    }
    this.#requireSucceeded(result);
    this.#refreshModels(profile);
    return { sessionId };
  }

  async #prompt(
    sessionId: string,
    text: string,
    issuedBy: string,
  ): Promise<Record<string, unknown>> {
    const session = this.#requireSession(sessionId);
    if (!text.trim()) throw new CommandError("empty-prompt", "Write a prompt.");
    this.#append(
      sessionId,
      helmEvent("helm.prompt", "user", text, { text, issuedBy }),
    );
    if (session.archived) {
      this.#updateSession(sessionId, { archived: false }, false);
    }
    if (session.status !== "waiting") this.#setStatus(sessionId, "working");
    const context = this.#context(session);
    const live = this.#driver.isLive(sessionId);
    const known = live ||
      this.#store.sessionResumeState(sessionId)?.providerStarted;
    // A session the provider never reported has nothing to resume: its first
    // start failed, so this prompt starts it.
    const result = known
      ? await this.#driver.prompt(sessionId, { text }, { resume: context })
      : await this.#driver.startSession(sessionId, { ...context, text });
    if (result.status !== "succeeded") {
      this.#fail(sessionId, result.error?.message ?? "Could not deliver.");
    }
    this.#requireSucceeded(result);
    if (!live) this.#refreshModels(session.profile);
    return {};
  }

  async #interrupt(
    sessionId: string,
    issuedBy: string,
  ): Promise<Record<string, unknown>> {
    this.#requireSession(sessionId);
    this.#append(
      sessionId,
      helmEvent("helm.interrupt", "system", "Interrupted", { issuedBy }),
    );
    const result = await this.#driver.cancel(sessionId);
    this.#requireSucceeded(result);
    if (!this.#driver.isLive(sessionId)) this.#setStatus(sessionId, "idle");
    return result.result ?? {};
  }

  #rename(
    sessionId: string,
    title: string,
  ): Promise<Record<string, unknown>> {
    this.#requireSession(sessionId);
    const trimmed = title.trim().slice(0, 200);
    if (!trimmed) throw new CommandError("empty-title", "Give a title.");
    // helm's own title only. The provider keeps its own name for the
    // session, which v0 does not change.
    this.#updateSession(sessionId, { title: trimmed }, false);
    return Promise.resolve({});
  }

  async #setMode(
    sessionId: string,
    mode: string,
    issuedBy: string,
  ): Promise<Record<string, unknown>> {
    this.#requireSession(sessionId);
    this.#requireMode(mode);
    this.#requireSucceeded(await this.#driver.setMode(sessionId, mode));
    this.#updateSession(sessionId, { mode }, false);
    this.#append(
      sessionId,
      helmEvent("helm.mode", "system", `Permission mode: ${mode}`, {
        mode,
        issuedBy,
      }),
    );
    return {};
  }

  async #setModel(
    sessionId: string,
    id: string,
    issuedBy: string,
  ): Promise<Record<string, unknown>> {
    const { profile } = this.#requireSession(sessionId);
    const model = await this.#requireModel(profile, id);
    this.#requireSucceeded(await this.#driver.setModel(sessionId, id));
    this.#updateSession(sessionId, { model: id }, false);
    this.#append(
      sessionId,
      helmEvent("helm.model", "system", `Model: ${model.label}`, {
        model: id,
        issuedBy,
      }),
    );
    return {};
  }

  // Held acts

  #answerHeldAct(
    command: AnswerHeldActCommand,
  ): Promise<Record<string, unknown>> {
    const act = this.#store.heldAct(command.heldActId);
    if (!act || act.sessionId !== command.sessionId) {
      throw new CommandError("no-held-act", "No such held act.");
    }
    // The answer names the act the human saw. If it names anything else,
    // nothing is released.
    if (act.digest !== command.digest) {
      throw new CommandError(
        "digest-mismatch",
        "The answer is for a different act than the one being held.",
      );
    }
    if (act.status !== "pending") {
      throw new CommandError(
        "not-pending",
        `This act was already ${act.status}.`,
      );
    }
    const waiter = this.#waiters.get(act.id);
    if (!waiter) {
      this.#settleHeldAct(act.id, "orphaned", null, null);
      throw new CommandError(
        "orphaned",
        "The provider is no longer waiting for this answer.",
      );
    }
    const note = command.note?.trim() || null;
    const allowed = command.decision === "allow";
    this.#settleHeldAct(
      act.id,
      allowed ? "allowed" : "denied",
      command.issuedBy,
      note,
    );
    if (allowed) {
      // The stored input is what was digested and shown, so it is what runs.
      // The one addition is the human's answers to a question the agent
      // asked, and only to the questions it asked.
      const answers = questionAnswers(act, command.answers);
      waiter({
        outcome: "allow",
        native: {
          updatedInput: answers ? { ...act.input, answers } : act.input,
        },
      });
      // The provider's allow carries no message, so a note on an allow goes
      // to the agent as an ordinary message, in turn behind any already
      // queued. The act is released either way, so the note's fate is not
      // this command's.
      if (note) {
        this.#enqueue(act.sessionId, () =>
          this.#prompt(
            act.sessionId,
            `Note on the ${act.toolName} call I just approved: ${note}`,
            command.issuedBy,
          )).catch(() => {});
      }
    } else {
      waiter({
        outcome: "deny",
        message: note
          ? `The user denied this action and said: ${note}`
          : "The user denied this action.",
      });
    }
    return Promise.resolve({});
  }

  #onPermissionRequest(
    request: PermissionRequest,
    signal: AbortSignal,
  ): Promise<PermissionDecision> {
    const sessionId = request.nativeSessionId;
    const withdrawn: PermissionDecision = {
      outcome: "deny",
      message: "The request was withdrawn before it was answered.",
    };
    if (signal.aborted || !this.#store.session(sessionId)) {
      return Promise.resolve(withdrawn);
    }
    const act = this.#store.createHeldAct({
      id: this.#newId(),
      sessionId,
      toolName: request.tool,
      input: request.input,
      digest: actDigest(request.tool, request.input),
      toolUseId: request.id,
      agentId: request.agentId ?? null,
      reason: request.title ?? null,
    });
    this.#append(
      sessionId,
      helmEvent(
        "helm.held_act",
        "system",
        request.title ?? `Waiting for permission: ${request.tool}`,
        { heldAct: act },
        act.toolName,
        act.toolUseId,
      ),
    );
    return new Promise<PermissionDecision>((resolve) => {
      this.#waiters.set(act.id, resolve);
      this.#heldChanged(sessionId);
      signal.addEventListener("abort", () => {
        if (!this.#waiters.has(act.id)) return;
        this.#settleHeldAct(act.id, "cancelled", null, null);
        resolve(withdrawn);
      }, { once: true });
    });
  }

  /** Records a held act's outcome, in its row and in the event log. */
  #settleHeldAct(
    id: string,
    status: Exclude<HeldAct["status"], "pending">,
    resolvedBy: string | null,
    note: string | null,
  ): void {
    const act = this.#store.resolveHeldAct(id, status, resolvedBy, note);
    this.#waiters.delete(id);
    if (!act) return;
    this.#append(
      act.sessionId,
      helmEvent(
        "helm.held_act_resolved",
        "system",
        `${act.toolName}: ${status}${note ? ` (${note})` : ""}`,
        { heldAct: act },
        act.toolName,
        act.toolUseId,
      ),
    );
    this.#heldChanged(act.sessionId);
  }

  #heldChanged(sessionId: string): void {
    const held = this.#store.pendingHeldActs(sessionId);
    this.#notify({ type: "held", sessionId, held });
    const session = this.#store.session(sessionId);
    if (!session) return;
    if (held.length > 0) {
      this.#setStatus(sessionId, "waiting");
    } else if (session.status === "waiting") {
      this.#setStatus(
        sessionId,
        this.#driver.isLive(sessionId) ? "working" : "idle",
      );
    } else {
      // The count shown in the session list changed even if the status did
      // not.
      this.#notify({ type: "session", session });
    }
  }

  // Driver callbacks

  #onProviderEvent(sessionId: string, event: unknown): void {
    const session = this.#store.session(sessionId);
    if (!session) return;
    const view = normalizeClaudeEvent(event);
    this.#append(sessionId, { source: "provider", ...view, native: event });
    const resume = this.#store.sessionResumeState(sessionId);
    if (resume && !resume.providerStarted) {
      this.#store.updateSession(sessionId, { providerStarted: true }, {
        touch: false,
      });
    }
    if (!isRecord(event)) return;
    if (view.kind === "system.init") {
      if (typeof event.claude_code_version === "string") {
        this.#providerVersion = event.claude_code_version;
      }
      // The model this turn runs, which a `/model` in a prompt or the
      // provider's settings can change without helm being asked.
      if (typeof event.model === "string" && event.model !== session.model) {
        this.#updateSession(sessionId, { model: event.model }, false);
      }
    }
    // The provider says which mode it is really in, which can differ from
    // what was asked for (a plan approved, a mode its settings refuse).
    if (
      (view.kind === "system.init" || view.kind === "system.status") &&
      typeof event.permissionMode === "string" &&
      event.permissionMode !== session.mode &&
      // A mode helm does not offer (one the provider's own settings chose)
      // is not recorded: the session could not be resumed in it.
      this.#driver.source.capabilities.modes.includes(event.permissionMode)
    ) {
      this.#updateSession(sessionId, { mode: event.permissionMode }, false);
    }
    if (view.kind === "rate_limit") this.#recordLimits(session, event);
    this.#trackStatus(session, view.kind, event);
  }

  #trackStatus(
    session: SessionRecord,
    kind: string,
    event: Record<string, unknown>,
  ): void {
    const held = session.heldCount > 0;
    if (kind === "system.session_state_changed") {
      this.#reportsState.add(session.id);
      if (event.state === "idle") this.#setStatus(session.id, "idle");
      if (event.state === "running" && !held) {
        this.#setStatus(session.id, "working");
      }
      return;
    }
    if (this.#reportsState.has(session.id)) return;
    // Without the provider's own signal: a result ends the turn, and output
    // from the main thread means one is running.
    if (kind === "result") {
      this.#setStatus(session.id, "idle");
    } else if (
      !held && event.parent_tool_use_id == null &&
      (kind === "delta" || kind === "assistant" || kind === "system.init")
    ) {
      this.#setStatus(session.id, "working");
    }
  }

  #recordLimits(session: SessionRecord, event: Record<string, unknown>): void {
    const info = event.rate_limit_info;
    if (!isRecord(info)) return;
    const write = (window: string, data: Record<string, unknown>) => {
      this.#store.writeLimit({
        profile: session.profile,
        window,
        status: typeof data.status === "string" ? data.status : "unknown",
        utilization: typeof data.utilization === "number"
          ? data.utilization
          : null,
        resetsAt: typeof data.resetsAt === "number" ? data.resetsAt : null,
      });
    };
    if (typeof info.rateLimitType === "string") write(info.rateLimitType, info);
    // Newer binaries also report every window at once.
    if (isRecord(info.unifiedWindows)) {
      for (const [window, data] of Object.entries(info.unifiedWindows)) {
        if (isRecord(data)) write(window, data);
      }
    }
    this.#notify({ type: "limits", limits: this.#store.limits() });
  }

  #onSessionClosed(sessionId: string, error?: string): void {
    this.#reportsState.delete(sessionId);
    if (!this.#store.session(sessionId)) return;
    for (const act of this.#store.pendingHeldActs(sessionId)) {
      const waiter = this.#waiters.get(act.id);
      this.#settleHeldAct(act.id, "cancelled", null, null);
      waiter?.({ outcome: "deny", message: "The session ended." });
    }
    if (error) {
      this.#fail(sessionId, error);
    } else if (!this.#stopped) {
      this.#setStatus(sessionId, "idle");
    }
  }

  // Shared

  #append(sessionId: string, event: NewEvent): EventRecord {
    const record = this.#store.appendEvent(sessionId, event);
    this.#notify({ type: "event", event: record });
    return record;
  }

  #updateSession(
    sessionId: string,
    changes: Parameters<Store["updateSession"]>[1],
    touch: boolean,
  ): void {
    const session = this.#store.updateSession(sessionId, changes, { touch });
    if (session) this.#notify({ type: "session", session });
  }

  #fail(sessionId: string, message: string): void {
    this.#append(
      sessionId,
      helmEvent("helm.error", "system", message, { message }),
    );
    this.#setStatus(sessionId, "error", message);
  }

  #setStatus(
    sessionId: string,
    status: SessionStatus,
    detail: string | null = null,
  ): void {
    // While helm stops, sessions end because it is ending them. What they were
    // doing is left on record for the next start to pick up.
    if (this.#stopped) return;
    const session = this.#store.session(sessionId);
    if (!session) return;
    this.#scheduleRelease(sessionId, status);
    if (session.status === status && session.statusDetail === detail) return;
    this.#updateSession(sessionId, { status, statusDetail: detail }, true);
  }

  /**
   * An idle session keeps a provider process alive. After a while helm lets
   * it exit; the session is resumed by its next prompt.
   */
  #scheduleRelease(sessionId: string, status: SessionStatus): void {
    const existing = this.#idleTimers.get(sessionId);
    if (existing !== undefined) clearTimeout(existing);
    this.#idleTimers.delete(sessionId);
    const minutes = this.#config.idleReleaseMinutes;
    if (status !== "idle" || minutes <= 0 || this.#stopped) return;
    const timer = setTimeout(() => {
      this.#idleTimers.delete(sessionId);
      if (this.#store.session(sessionId)?.status !== "idle") return;
      this.#driver.release(sessionId).catch((error) =>
        console.error("helm: releasing an idle session failed", error)
      );
    }, minutes * 60_000);
    // An idle timer must not keep the process from exiting.
    if (typeof timer === "object") timer.unref();
    else Deno.unrefTimer(timer);
    this.#idleTimers.set(sessionId, timer);
  }
}
