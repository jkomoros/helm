/**
 * The messages on the one WebSocket between a page and the web server. The
 * page sends commands and asks for stretches of a session's log; the server
 * pushes everything else. Nothing polls.
 */

import {
  CLAIM_CLASSES,
  type ClaimAction,
  type ClaimClass,
  type ClaimLoad,
  type ClaimsSnapshot,
  type ClaimsSummary,
  type ContextNote,
  type Decision,
  type Effect,
  LINK_TYPES,
} from "../host/claims/types.ts";
import type { AllowRule } from "../host/allow-rules.ts";
import type { Dream } from "../host/dreams.ts";
import type { BurnReport } from "../host/spend-types.ts";
import type { Team } from "../host/teams.ts";
import type { SpareOffer } from "../host/spare-offer.ts";
import type { SpareRun } from "../host/spare-run.ts";
import { MAX_RELATED } from "../host/related-note.ts";
import type { OverviewDiff } from "./overview-diff.ts";
import {
  type AttachedFile,
  type CheckoutReport,
  type Command,
  type DirectoryInfo,
  type EventRecord,
  type FamilyLanding,
  type HeldAct,
  type HostDescription,
  type KeepAwakeStatus,
  type LoadStatus,
  type MachineDescription,
  type ModelDescription,
  type OpenPanel,
  PANEL_DATA_MAX,
  type ProfileAccount,
  type ProfileLimit,
  type PromptComment,
  PROVIDER_IDS,
  type ProviderId,
  type QuietStatus,
  type Receipt,
  type RedCiStatus,
  type RemoteCpuStatus,
  type SessionDetails,
  type SessionOverview,
  type SessionRecord,
  type SessionTemplate,
  type TemplateFields,
  type TemplateSuggestions,
} from "../host/types.ts";

/** A commit that failed the checks before a restart, and who has it. */
export interface UpdateFailure {
  commit: string;
  /** Its subject: a squash-merged pull request's title. */
  title: string | null;
  /** What the checks printed, the tail of it. */
  problem: string;
  /** When it failed, in ms. */
  at: number;
  /** The session it was handed to, to fix; null when none has it. */
  fixer: string | null;
  /** The commit helm is running. */
  running: string | null;
}

/** New code in the checkout that could be running instead. */
export interface UpdateStatus {
  /** The commit an answer to the banner names. */
  commit: string;
  /** How it failed its checks, so it will not be used. Null when it passed. */
  problem: string | null;
  /** Subjects of the commits it adds, newest first. */
  changes: string[];
  /**
   * It has been agreed to, and happens as soon as the orchestrator has no
   * sub-agent running. Other sessions are not waited for: the restart resumes
   * them.
   */
  approved: boolean;
  /** The orchestrator's running sub-agents it would wait for now. */
  waitingFor: string[];
  /**
   * Sessions a restart would cut off mid-turn, by provider: each is resumed
   * after it, re-reading its context. One waiting only for the user's
   * answer to a request is not counted: a restart keeps that open. Left
   * out when none is.
   */
  midTurn?: Record<string, number>;
  /** False when nothing would start helm again, so a human has to. */
  canRestart: boolean;
  /**
   * It was not tried because helm's checkout has changes outside a
   * worktree; `problem` lists them. Moving them clears it.
   */
  dirty?: boolean;
  /**
   * The checkout moved past what was offered, and this newer commit is being
   * checked. An answer to it stands once it passes.
   */
  checking?: boolean;
  /**
   * While `checking`, the commit that passed before it and is still on
   * offer (a deploy directory starts it if the user agrees meanwhile).
   */
  passed?: string;
  /**
   * A human pressed Now: the restart waits for no sub-agent, only for a
   * check under way.
   */
  now?: boolean;
  /** The restart waits until no session is mid-turn (`midTurn` empty). */
  whenIdle?: boolean;
  /**
   * helm holds every turn that would start by itself until the restart
   * (docs/deploy-dir.md, "Draining"): the titles of the sessions still
   * running, which it waits for.
   */
  draining?: string[];
  /** Those sessions' ids, in the same order. */
  drainingIds?: string[];
  /** When the drain began, in ms. */
  drainingSince?: number;
  /** The drain has gone on for a while: the pages say so, with Now. */
  stalled?: boolean;
  /** helm is stopping to restart onto it; the page reloads once it is back. */
  restarting?: boolean;
  /**
   * A commit that failed its checks: the one `problem` is about, or a newer
   * one, while what passed before it is still on offer.
   */
  failure?: UpdateFailure;
}

export type ServerMessage =
  | {
    type: "hello";
    version: string;
    user: string;
    /** The page is on helm's own Mac, so the Mac's dialogs open before it. */
    onThisMachine: boolean;
    description: HostDescription;
    sessions: SessionRecord[];
    held: HeldAct[];
    panels: OpenPanel[];
    limits: ProfileLimit[];
    update: UpdateStatus | null;
    claims: ClaimsSummary;
  }
  /** The claims changed. A page showing them asks for them again. */
  | { type: "claims"; summary: ClaimsSummary }
  /** The answer to `claims`. */
  | { type: "claims-snapshot"; snapshot: ClaimsSnapshot }
  | { type: "update"; update: UpdateStatus | null }
  /**
   * The server now serves a different page, without having restarted. A page
   * on another version reloads, as on a `hello` that names one.
   */
  | { type: "version"; version: string }
  | { type: "session"; session: SessionRecord }
  | { type: "held"; sessionId: string; held: HeldAct[] }
  | { type: "panels"; sessionId: string; panels: OpenPanel[] }
  | { type: "limits"; limits: ProfileLimit[] }
  | { type: "models"; profile: string; models: ModelDescription[] }
  | { type: "machines"; machines: MachineDescription[] }
  /** The saved templates changed; here they all are. */
  | { type: "templates"; templates: SessionTemplate[] }
  /** The dreams changed; here they all are. */
  | { type: "dreams"; dreams: Dream[] }
  /** The allow rules changed; here they all are. */
  | { type: "allow-rules"; rules: AllowRule[] }
  /** A spare-quota run started, moved on or ended; here are the latest. */
  | { type: "spare-runs"; runs: SpareRun[]; auto: boolean }
  | { type: "teams"; teams: Team[] }
  | { type: "spare-offers"; offers: SpareOffer[]; never: string[] }
  /** Suggested templates, or the look for them, changed. */
  | { type: "template-suggestions"; suggestions: TemplateSuggestions }
  | { type: "account"; profile: string; account: ProfileAccount }
  | { type: "login"; profile: string; signedIn: boolean }
  /** The profiles the user paused changed; here they all are. */
  | { type: "paused"; profiles: string[] }
  /** helm's checkout has things out of place, or (null) no longer has. */
  | { type: "checkout"; checkout: CheckoutReport | null }
  /** The red CI watch's cards changed. */
  | { type: "red-ci"; redCi: RedCiStatus }
  /** Quiet mode changed. */
  | { type: "quiet"; quiet: QuietStatus }
  /** Keep awake changed: switched, or began or stopped holding. */
  | { type: "keep-awake"; keepAwake: KeepAwakeStatus }
  /** What helm and its sessions use of the CPU changed. */
  | { type: "load"; load: LoadStatus }
  /** A remote machine's CPU moved (`cpu-watch.ts`). */
  | { type: "remote-cpu"; remotes: RemoteCpuStatus[] }
  /**
   * The answer to `directory`; `info` is null for no directory. The
   * suggestions are folders the typed path could go on to, or near matches
   * for one that is not there.
   */
  | {
    type: "directory";
    cwd: string;
    info: DirectoryInfo | null;
    suggestions: string[];
  }
  /** The answer to `choose-folder`: the folder chosen, or null for none. */
  | { type: "folder-chosen"; path: string | null }
  /** One live event of the session this socket has open. */
  | { type: "event"; event: EventRecord }
  /**
   * The answer to `open`. With `reset`, the events replace what the page
   * holds; without, they follow it.
   */
  | {
    type: "events";
    sessionId: string;
    events: EventRecord[];
    reset: boolean;
    hasMoreBefore?: boolean;
  }
  | {
    type: "older";
    sessionId: string;
    events: EventRecord[];
    hasMoreBefore: boolean;
  }
  | { type: "receipt"; receipt: Receipt }
  /** The answer to `details`. */
  | { type: "details"; details: SessionDetails }
  /**
   * The open session's overview: sent whole when it is opened or asked for,
   * then as `overview-diff`s whenever it or anything below it changes.
   * `version` counts the overviews sent on this socket.
   */
  | { type: "overview"; overview: SessionOverview; version: number }
  /**
   * The change from the overview of version `base` to `version`
   * (`overview-diff.ts`). A page that does not hold `base` asks for the
   * whole overview again.
   */
  | {
    type: "overview-diff";
    sessionId: string;
    base: number;
    version: number;
    diff: OverviewDiff;
  }
  /** The answer to `landing`. */
  | { type: "landing"; landing: FamilyLanding }
  /** The answer to `burn`. */
  | { type: "burn"; report: BurnReport }
  | { type: "error"; message: string };

/** A command as the page sends it: the server fills in who issued it. */
export type ClientCommand = Command extends infer C
  ? C extends Command ? Omit<C, "issuedBy"> : never
  : never;

export type ClientMessage =
  /** Follow a session. With `afterSeq`, send only what follows it. */
  | { type: "open"; sessionId: string; afterSeq?: number }
  | { type: "close" }
  | { type: "older"; sessionId: string; beforeSeq: number }
  /** The open session's whole overview again, after a diff that missed. */
  | { type: "overview"; sessionId: string }
  /**
   * What the details rail shows beyond the session's record. With `fresh`,
   * looked up again rather than reused.
   */
  | { type: "details"; sessionId: string; fresh?: boolean }
  /**
   * Where a session's family stands in git and on GitHub. With `fresh`,
   * looked up again rather than reused.
   */
  | { type: "landing"; sessionId: string; fresh?: boolean }
  /** Where each provider's quota went over the last day (docs/spend.md). */
  | { type: "burn" }
  /**
   * Agrees to an update, or takes that back. With `now`, sessions at work are
   * cut off and resumed rather than waited for.
   */
  | {
    type: "approve-update";
    commit: string;
    approved: boolean;
    now?: boolean;
    /** Wait until no session is mid-turn, then restart. */
    whenIdle?: boolean;
  }
  /**
   * Hands a commit that failed its checks to the orchestrator, or with none
   * to a new session in a worktree of helm's checkout, to fix.
   */
  | { type: "fix-update"; commit: string }
  /** Asks for the claims; with `claimId`, for that claim's whole record too. */
  | { type: "claims"; claimId?: string }
  /** Asks what the new-session form should know about a directory. */
  | { type: "directory"; cwd: string }
  /**
   * Opens the folder dialog on helm's Mac, at `near` when that is a folder:
   * only from a page on that Mac, when the user presses Choose.
   */
  | { type: "choose-folder"; near?: string }
  | { type: "command"; command: ClientCommand };

/** Events sent when a session is opened cold, and per older page. */
export const PAGE_SIZE = 300;
/**
 * A page that is further behind than this is sent a fresh tail instead of
 * the whole gap.
 */
export const MAX_CATCH_UP = 2000;
const MAX_TEXT = 1_000_000;
/** Sub-agents one command may clear. */
const MAX_CLEARED = 1000;
/** The longest park for a while: thirty days, in minutes. */
const MAX_PARK_MINUTES = 30 * 24 * 60;
/** What one piece of feedback may carry. The page checks before it sends. */
export const MAX_ATTACHED_FILES = 10;
export const MAX_ATTACHED_BYTES = 20 * 1024 * 1024;

/** More than a claim may be (the engine has the real limit and says so). */
const MAX_CLAIM = 4000;
const CLAIM_ACTIONS: ClaimAction[] = [
  "confirm",
  "reject",
  "restore",
  "edit",
  "supersede",
  "release-hold",
  "hold",
  "set-aside",
  "reclaim",
  "sent",
];
const CLAIM_LOADS: ClaimLoad[] = ["low", "medium", "high"];
const EFFECTS: Effect[] = ["keep", "withdraw", "narrow", "replace"];
const NOTE_TARGETS: ContextNote["target"]["kind"][] = [
  "claim",
  "link",
  "cluster",
  "question",
  "resolution",
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function reach(value: unknown): "inward" | "outward" | undefined {
  if (value === undefined || value === null) return undefined;
  if (value !== "inward" && value !== "outward") {
    throw new Error("reach must be inward or outward");
  }
  return value;
}

function claimClass(value: unknown): ClaimClass {
  const found = CLAIM_CLASSES.find((kind) => kind === value);
  if (!found) throw new Error("unknown class");
  return found;
}

function decisions(value: unknown): Decision[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.length > 20) {
    throw new Error("decisions must be a list of at most 20");
  }
  return value.map((item: unknown) => {
    if (!isRecord(item)) throw new Error("a decision must be an object");
    const effect = EFFECTS.find((effect) => effect === item.effect);
    if (!effect) throw new Error("unknown effect");
    return {
      claimId: text(item.claimId, "claimId", 200),
      effect,
      by: optionalText(item.by, "by", 200),
      text: optionalText(item.text, "text", MAX_CLAIM),
      scope: optionalText(item.scope, "scope", 2000),
      reach: reach(item.reach),
    };
  });
}

/** What the human changed on a resolution's card before applying it. */
function resolveEdits(value: unknown) {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.length > 20) {
    throw new Error("edits must be a list of at most 20");
  }
  return value.map((item: unknown) => {
    if (!isRecord(item)) throw new Error("an edit must be an object");
    return {
      index: seq(item.index, "index"),
      text: optionalText(item.text, "text", MAX_CLAIM),
      scope: optionalText(item.scope, "scope", 2000),
      reach: reach(item.reach),
    };
  });
}

function text(value: unknown, name: string, max = 1000): string {
  if (typeof value !== "string" || value.length > max) {
    throw new Error(`${name} must be a string of at most ${max} characters`);
  }
  return value;
}

/** What a panel sent: JSON text, of bounded size. */
function panelData(value: unknown): string {
  const data = text(value, "panelData", PANEL_DATA_MAX);
  try {
    JSON.parse(data);
  } catch {
    throw new Error("panelData must be JSON");
  }
  return data;
}

/** "Always allow…" with an allow: the rule's words and its directory. */
function allowRuleOf(
  value: unknown,
): { prefix: string; directory: string | null } {
  if (!isRecord(value)) throw new Error("allowRule must be an object");
  return {
    prefix: text(value.prefix, "allowRule.prefix", 500),
    directory: optionalText(value.directory, "allowRule.directory", 4096) ??
      null,
  };
}

function optionalText(
  value: unknown,
  name: string,
  max = 1000,
): string | undefined {
  return value === undefined || value === null
    ? undefined
    : text(value, name, max);
}

function seq(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new Error(`${name} must be a whole number`);
  }
  return value;
}

function attachedFiles(value: unknown): AttachedFile[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > MAX_ATTACHED_FILES) {
    throw new Error(`files must be a list of at most ${MAX_ATTACHED_FILES}`);
  }
  let bytes = 0;
  return value.map((file: unknown) => {
    if (!isRecord(file)) throw new Error("a file must be an object");
    const { data } = file;
    if (typeof data !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) {
      throw new Error("a file's data must be base64");
    }
    bytes += Math.floor(data.replace(/=+$/, "").length * 3 / 4);
    if (bytes > MAX_ATTACHED_BYTES) {
      throw new Error("the attached files are too large");
    }
    return { name: text(file.name, "file name"), data };
  });
}

const MAX_COMMENTS = 50;

/**
 * Passages of the session the user points at, each with what they wrote
 * about it if anything, as a `prompt` carries them.
 */
function promptComments(value: unknown): PromptComment[] {
  if (!Array.isArray(value) || value.length > MAX_COMMENTS) {
    throw new Error(`comments must be a list of at most ${MAX_COMMENTS}`);
  }
  return value.map((comment: unknown) => {
    if (!isRecord(comment)) throw new Error("a comment must be an object");
    const mark = comment.mark;
    if (
      mark !== undefined && (typeof mark !== "number" ||
        !Number.isInteger(mark) || mark < 1)
    ) {
      throw new Error("a comment's mark must be a seq");
    }
    const seq = comment.seq;
    if (
      seq !== undefined && (typeof seq !== "number" ||
        !Number.isInteger(seq) || seq < 1)
    ) {
      throw new Error("a quote's seq must be a seq");
    }
    return {
      ...(mark !== undefined ? { mark: mark as number } : {}),
      ...(seq !== undefined ? { seq: seq as number } : {}),
      quote: text(comment.quote, "quote", 4000),
      text: comment.text === undefined
        ? ""
        : text(comment.text, "comment", 8000),
    };
  });
}

function provider(value: unknown): ProviderId | undefined {
  if (value === undefined || value === null) return undefined;
  if (!PROVIDER_IDS.includes(value as ProviderId)) {
    throw new Error(`provider must be one of ${PROVIDER_IDS.join(", ")}`);
  }
  return value as ProviderId;
}

/**
 * A template's fields as sent, each only picked out: the host checks them
 * against the choices it offers.
 */
function templateFields(raw: unknown): TemplateFields {
  if (!isRecord(raw)) throw new Error("template must be an object");
  const fields: (keyof TemplateFields)[] = [
    "name",
    "description",
    "cwd",
    "provider",
    "profile",
    "model",
    "mode",
    "sandbox",
    "worktree",
    "instructions",
    "prompt",
  ];
  return Object.fromEntries(
    fields.map((field) => [field, raw[field]]),
  ) as unknown as TemplateFields;
}

/** Session ids a start names as related: a few at most. */
function relatedIds(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length > MAX_RELATED) {
    throw new Error(`related must be a list of at most ${MAX_RELATED} ids`);
  }
  return raw.map((each, i) => text(each, `related[${i}]`, 100));
}

function parseCommand(raw: unknown, issuedBy: string): Command {
  if (!isRecord(raw)) throw new Error("command must be an object");
  const id = text(raw.id, "command.id", 100);
  if (!id) throw new Error("command.id must not be empty");
  const base = { id, issuedBy };
  const sessionId = () => text(raw.sessionId, "sessionId", 100);
  switch (raw.kind) {
    case "start": {
      if (raw.sandbox !== undefined && typeof raw.sandbox !== "boolean") {
        throw new Error("sandbox must be true or false");
      }
      return {
        ...base,
        kind: "start",
        cwd: text(raw.cwd, "cwd", 4096),
        prompt: text(raw.prompt, "prompt", MAX_TEXT),
        provider: provider(raw.provider),
        profile: optionalText(raw.profile, "profile"),
        mode: optionalText(raw.mode, "mode", 50),
        model: optionalText(raw.model, "model", 200),
        sandbox: raw.sandbox,
        title: optionalText(raw.title, "title", 200),
        trustDirectory: raw.trustDirectory === true,
        useReserve: raw.useReserve === true,
        worktree: optionalText(raw.worktree, "worktree", 100),
        instructions: optionalText(raw.instructions, "instructions", MAX_TEXT),
        makesTemplates: raw.makesTemplates === true,
        templateId: optionalText(raw.templateId, "templateId", 100),
        files: attachedFiles(raw.files),
        ...(raw.related === undefined
          ? {}
          : { related: relatedIds(raw.related) }),
      };
    }
    case "save-template":
      return {
        ...base,
        kind: "save-template",
        templateId: optionalText(raw.templateId, "templateId", 100),
        template: templateFields(raw.template),
      };
    case "accept-suggestion":
      return {
        ...base,
        kind: "accept-suggestion",
        suggestionId: text(raw.suggestionId, "suggestionId", 100),
        ...(raw.template === undefined
          ? {}
          : { template: templateFields(raw.template) }),
      };
    case "dismiss-suggestion":
      return {
        ...base,
        kind: "dismiss-suggestion",
        suggestionId: text(raw.suggestionId, "suggestionId", 100),
      };
    case "suggest-templates":
      return { ...base, kind: "suggest-templates" };
    case "save-dream": {
      if (!isRecord(raw.fields)) throw new Error("fields must be an object");
      return {
        ...base,
        kind: "save-dream",
        ...(raw.dreamId === undefined
          ? {}
          : { dreamId: text(raw.dreamId, "dreamId", 100) }),
        fields: raw.fields,
        ...(raw.status === undefined
          ? {}
          : { status: text(raw.status, "status", 20) }),
      };
    }
    case "set-spare-auto":
      if (typeof raw.on !== "boolean") throw new Error("on must be a boolean");
      return { ...base, kind: "set-spare-auto", on: raw.on };
    case "spend-spare":
      return {
        ...base,
        kind: "spend-spare",
        profile: text(raw.profile, "profile", 500),
      };
    case "remove-allow-rule":
      return {
        ...base,
        kind: "remove-allow-rule",
        ruleId: text(raw.ruleId, "ruleId", 100),
      };
    case "route": {
      if (
        raw.files !== undefined &&
        (!Array.isArray(raw.files) || raw.files.length > 50)
      ) {
        throw new Error("files must be a list of names");
      }
      return {
        ...base,
        kind: "route",
        text: text(raw.text, "text", 20_000),
        ...(raw.files === undefined ? {} : {
          files: (raw.files as unknown[]).map((name, index) =>
            text(name, `files[${index}]`, 300)
          ),
        }),
      };
    }
    case "rank-dreams": {
      if (!Array.isArray(raw.order) || raw.order.length > 1000) {
        throw new Error("order must be a list of ids");
      }
      return {
        ...base,
        kind: "rank-dreams",
        order: raw.order.map((id, index) => text(id, `order[${index}]`, 100)),
      };
    }
    case "delete-template":
      return {
        ...base,
        kind: "delete-template",
        templateId: text(raw.templateId, "templateId", 100),
      };
    case "rescue-checkout":
      return { ...base, kind: "rescue-checkout" };
    case "check-profile":
      return {
        ...base,
        kind: "check-profile",
        profile: text(raw.profile, "profile", 4096),
      };
    case "set-profile-paused":
      if (typeof raw.paused !== "boolean") {
        throw new Error("paused must be true or false");
      }
      return {
        ...base,
        kind: "set-profile-paused",
        profile: text(raw.profile, "profile", 4096),
        paused: raw.paused,
      };
    case "set-repo-worktree":
      if (typeof raw.worktree !== "boolean") {
        throw new Error("worktree must be true or false");
      }
      return {
        ...base,
        kind: "set-repo-worktree",
        repoRoot: text(raw.repoRoot, "repoRoot", 4096),
        worktree: raw.worktree,
      };
    case "set-repo-kind":
      if (raw.repoKind !== "code" && raw.repoKind !== "notes") {
        throw new Error('repoKind must be "code" or "notes"');
      }
      return {
        ...base,
        kind: "set-repo-kind",
        repoRoot: text(raw.repoRoot, "repoRoot", 4096),
        repoKind: raw.repoKind,
      };
    case "set-session-kind":
      if (
        raw.sessionKind !== "code" && raw.sessionKind !== "notes" &&
        raw.sessionKind !== "question"
      ) {
        throw new Error('sessionKind must be "code", "notes" or "question"');
      }
      return {
        ...base,
        kind: "set-session-kind",
        sessionId: sessionId(),
        sessionKind: raw.sessionKind,
      };
    case "set-quiet": {
      const until = raw.until;
      if (
        until !== null &&
        (typeof until !== "number" || !Number.isFinite(until) || until <= 0)
      ) {
        throw new Error("until must be a time or null");
      }
      return { ...base, kind: "set-quiet", until };
    }
    case "set-keep-awake":
      if (typeof raw.on !== "boolean") {
        throw new Error("on must be true or false");
      }
      return { ...base, kind: "set-keep-awake", on: raw.on };
    case "red-ci": {
      const action = raw.action;
      if (
        action !== "fix" && action !== "not-now" && action !== "off" &&
        action !== "on"
      ) {
        throw new Error("action must be fix, not-now, off or on");
      }
      return {
        ...base,
        kind: "red-ci",
        repo: text(raw.repo, "repo", 200),
        action,
      };
    }
    case "prompt":
      return {
        ...base,
        kind: "prompt",
        sessionId: sessionId(),
        text: text(raw.text, "text", MAX_TEXT),
        files: attachedFiles(raw.files),
        ...(raw.rejects === undefined
          ? {}
          : { rejects: text(raw.rejects, "rejects", 20) }),
        ...(raw.comments === undefined
          ? {}
          : { comments: promptComments(raw.comments) }),
        ...(raw.quick === true ? { quick: true } : {}),
        ...(raw.flagged === true ? { flagged: true } : {}),
        ...(typeof raw.guessed === "boolean" ? { guessed: raw.guessed } : {}),
      };
    case "feedback":
      return {
        ...base,
        kind: "feedback",
        text: text(raw.text, "text", MAX_TEXT),
        page: optionalText(raw.page, "page", 500),
        files: attachedFiles(raw.files),
      };
    case "interrupt": {
      const said = optionalText(raw.text, "text", MAX_TEXT);
      return {
        ...base,
        kind: "interrupt",
        sessionId: sessionId(),
        ...(said?.trim() ? { text: said } : {}),
      };
    }
    case "rename":
      return {
        ...base,
        kind: "rename",
        sessionId: sessionId(),
        title: text(raw.title, "title", 200),
      };
    case "set-mode":
      return {
        ...base,
        kind: "set-mode",
        sessionId: sessionId(),
        mode: text(raw.mode, "mode", 50),
      };
    case "set-model":
      return {
        ...base,
        kind: "set-model",
        sessionId: sessionId(),
        model: text(raw.model, "model", 200),
      };
    case "archive":
      if (typeof raw.archived !== "boolean") {
        throw new Error("archived must be true or false");
      }
      if (
        raw.family !== undefined && raw.family !== "only" &&
        raw.family !== "all"
      ) {
        throw new Error('family must be "only" or "all"');
      }
      return {
        ...base,
        kind: "archive",
        sessionId: sessionId(),
        archived: raw.archived,
        ...(raw.family ? { family: raw.family } : {}),
      };
    case "dismiss-archive-request":
      return {
        ...base,
        kind: "dismiss-archive-request",
        sessionId: sessionId(),
      };
    case "handoff":
      return { ...base, kind: "handoff", sessionId: sessionId() };
    case "mark-message": {
      const op = raw.op === "unmark" ? "unmark" : "mark";
      return {
        ...base,
        kind: "mark-message",
        sessionId: sessionId(),
        label: text(raw.label, "label", 200),
        op,
        ...(op === "mark" ? { seq: seq(raw.seq, "seq") } : {}),
      };
    }
    case "keep":
      return {
        ...base,
        kind: "keep",
        sessionId: sessionId(),
        text: text(raw.text, "text", 20_000),
        ...(raw.seq === undefined ? {} : { seq: seq(raw.seq, "seq") }),
      };
    case "unkeep":
      return {
        ...base,
        kind: "unkeep",
        sessionId: sessionId(),
        keeper: seq(raw.keeper, "keeper"),
      };
    case "decide": {
      if (raw.verdict !== "approve" && raw.verdict !== "revise") {
        throw new Error("verdict must be approve or revise");
      }
      return {
        ...base,
        kind: "decide",
        sessionId: sessionId(),
        mark: seq(raw.mark, "mark"),
        verdict: raw.verdict,
        note: optionalText(raw.note, "note", 20_000),
      };
    }
    case "ack-answer":
      return {
        ...base,
        kind: "ack-answer",
        sessionId: sessionId(),
        answer: seq(raw.answer, "answer"),
      };
    case "dismiss-mark":
      if (typeof raw.dismissed !== "boolean") {
        throw new Error("dismissed must be true or false");
      }
      return {
        ...base,
        kind: "dismiss-mark",
        sessionId: sessionId(),
        mark: seq(raw.mark, "mark"),
        dismissed: raw.dismissed,
      };
    case "settle-assumption": {
      if (
        raw.verdict !== "lock" && raw.verdict !== "reject" &&
        raw.verdict !== "ack"
      ) {
        throw new Error("verdict must be lock, reject or ack");
      }
      return {
        ...base,
        kind: "settle-assumption",
        sessionId: sessionId(),
        assumption: text(raw.assumption, "assumption", 20),
        verdict: raw.verdict,
        note: optionalText(raw.note, "note", 20_000),
      };
    }
    case "set-goal":
      return {
        ...base,
        kind: "set-goal",
        sessionId: sessionId(),
        text: text(raw.text, "text", 2000),
      };
    case "answer-burn":
      if (typeof raw.throttle !== "boolean") {
        throw new Error("throttle must be true or false");
      }
      return {
        ...base,
        kind: "answer-burn",
        sessionId: sessionId(),
        throttle: raw.throttle,
      };
    case "redirect-burn":
      return { ...base, kind: "redirect-burn", sessionId: sessionId() };
    case "refill-bus-budget":
      return { ...base, kind: "refill-bus-budget", sessionId: sessionId() };
    case "vet-bus-message":
      if (typeof raw.allow !== "boolean") {
        throw new Error("allow must be true or false");
      }
      return {
        ...base,
        kind: "vet-bus-message",
        sessionId: sessionId(),
        messageId: text(raw.messageId, "messageId", 200),
        allow: raw.allow,
      };
    case "detach-session":
      return { ...base, kind: "detach-session", sessionId: sessionId() };
    case "move":
      return {
        ...base,
        kind: "move",
        sessionId: sessionId(),
        provider: provider(raw.provider),
        profile: optionalText(raw.profile, "profile"),
        cwd: optionalText(raw.cwd, "cwd", 4096),
        model: optionalText(raw.model, "model", 200),
        trustDirectory: raw.trustDirectory === true,
        useReserve: raw.useReserve === true,
      };
    case "set-group":
      return {
        ...base,
        kind: "set-group",
        sessionId: sessionId(),
        group: raw.group === null ? null : text(raw.group, "group", 4096),
      };
    case "set-read":
      if (
        raw.state !== "read" && raw.state !== "unread" && raw.state !== "done"
      ) {
        throw new Error("state must be read, unread or done");
      }
      return {
        ...base,
        kind: "set-read",
        sessionId: sessionId(),
        state: raw.state,
      };
    case "visit":
      return { ...base, kind: "visit", sessionId: sessionId() };
    case "wait":
      if (
        raw.action !== "check" && raw.action !== "wake" &&
        raw.action !== "stop" && raw.action !== "first" &&
        raw.action !== "up" && raw.action !== "down"
      ) {
        throw new Error("action must be check, wake, stop, first, up or down");
      }
      return {
        ...base,
        kind: "wait",
        sessionId: sessionId(),
        action: raw.action,
      };
    case "set-private":
      if (typeof raw.private !== "boolean") {
        throw new Error("private must be true or false");
      }
      return {
        ...base,
        kind: "set-private",
        sessionId: sessionId(),
        private: raw.private,
      };
    case "set-parked":
      if (typeof raw.parked !== "boolean") {
        throw new Error("parked must be true or false");
      }
      if (
        raw.minutes !== undefined &&
        (!raw.parked || typeof raw.minutes !== "number" ||
          !Number.isInteger(raw.minutes) || raw.minutes < 1 ||
          raw.minutes > MAX_PARK_MINUTES)
      ) {
        throw new Error(
          `minutes must be a whole number from 1 to ${MAX_PARK_MINUTES}, ` +
            "and only to park",
        );
      }
      return {
        ...base,
        kind: "set-parked",
        sessionId: sessionId(),
        parked: raw.parked,
        ...(raw.minutes !== undefined ? { minutes: raw.minutes } : {}),
      };
    case "clear-subagents": {
      if (!Array.isArray(raw.ids) || raw.ids.length > MAX_CLEARED) {
        throw new Error(`ids must be a list of at most ${MAX_CLEARED}`);
      }
      if (typeof raw.cleared !== "boolean") {
        throw new Error("cleared must be true or false");
      }
      return {
        ...base,
        kind: "clear-subagents",
        sessionId: sessionId(),
        ids: raw.ids.map((id: unknown) => text(id, "id", 200)),
        cleared: raw.cleared,
      };
    }
    case "message-subagent":
      return {
        ...base,
        kind: "message-subagent",
        sessionId: sessionId(),
        subagentId: text(raw.subagentId, "subagentId", 200),
        text: text(raw.text, "text", MAX_TEXT),
      };
    case "stop-subagent":
    case "promote-subagent":
      return {
        ...base,
        kind: raw.kind,
        sessionId: sessionId(),
        subagentId: text(raw.subagentId, "subagentId", 200),
      };
    case "set-browser":
      if (typeof raw.allowed !== "boolean") {
        throw new Error("allowed must be true or false");
      }
      return {
        ...base,
        kind: "set-browser",
        sessionId: sessionId(),
        allowed: raw.allowed,
      };
    case "set-machine":
      if (typeof raw.allowed !== "boolean") {
        throw new Error("allowed must be true or false");
      }
      return {
        ...base,
        kind: "set-machine",
        sessionId: sessionId(),
        machine: text(raw.machine, "machine", 100),
        allowed: raw.allowed,
      };
    case "answer-overage":
      if (raw.decision !== "allow" && raw.decision !== "deny") {
        throw new Error("decision must be allow or deny");
      }
      return {
        ...base,
        kind: "answer-overage",
        sessionId: sessionId(),
        decision: raw.decision,
      };
    case "answer-held-act": {
      if (raw.decision !== "allow" && raw.decision !== "deny") {
        throw new Error("decision must be allow or deny");
      }
      let answers: Record<string, string> | undefined;
      if (raw.answers !== undefined) {
        if (!isRecord(raw.answers)) throw new Error("answers must be a map");
        answers = {};
        for (const [question, answer] of Object.entries(raw.answers)) {
          answers[question] = text(answer, "answer", 10_000);
        }
      }
      return {
        ...base,
        kind: "answer-held-act",
        sessionId: sessionId(),
        heldActId: text(raw.heldActId, "heldActId", 100),
        digest: text(raw.digest, "digest", 64),
        decision: raw.decision,
        note: optionalText(raw.note, "note", 10_000),
        answers,
        ...(raw.panelData !== undefined
          ? { panelData: panelData(raw.panelData) }
          : {}),
        ...(raw.allowRule !== undefined
          ? { allowRule: allowRuleOf(raw.allowRule) }
          : {}),
      };
    }
    case "panel-send":
      return {
        ...base,
        kind: "panel-send",
        sessionId: sessionId(),
        panelId: text(raw.panelId, "panelId", 100),
        ...(raw.data !== undefined ? { data: panelData(raw.data) } : {}),
        note: optionalText(raw.note, "note", 10_000),
      };
    case "panel-close":
      return {
        ...base,
        kind: "panel-close",
        sessionId: sessionId(),
        panelId: text(raw.panelId, "panelId", 100),
      };
    case "claim-add":
      return {
        ...base,
        kind: "claim-add",
        text: text(raw.text, "text", MAX_CLAIM),
        scope: optionalText(raw.scope, "scope", 2000),
        reach: reach(raw.reach),
      };
    case "claim-update": {
      const action = CLAIM_ACTIONS.find((action) => action === raw.action);
      if (!action) throw new Error("unknown claim action");
      const load = raw.load === undefined || raw.load === null
        ? undefined
        : CLAIM_LOADS.find((load) => load === raw.load);
      if (raw.load != null && !load) throw new Error("unknown load");
      return {
        ...base,
        kind: "claim-update",
        claimId: text(raw.claimId, "claimId", 200),
        action,
        text: optionalText(raw.text, "text", MAX_CLAIM),
        scope: optionalText(raw.scope, "scope", 2000),
        load,
        supersededBy: optionalText(raw.supersededBy, "supersededBy", 200),
        note: optionalText(raw.note, "note", MAX_CLAIM),
        reach: reach(raw.reach),
        class: raw.class === undefined || raw.class === null
          ? undefined
          : claimClass(raw.class),
      };
    }
    case "claim-answer":
      return {
        ...base,
        kind: "claim-answer",
        questionId: text(raw.questionId, "questionId", 300),
        option: raw.option === undefined || raw.option === null
          ? undefined
          : seq(raw.option, "option"),
        decisions: decisions(raw.decisions),
        dismiss: raw.dismiss === true,
      };
    case "claim-reopen":
      return {
        ...base,
        kind: "claim-reopen",
        questionId: text(raw.questionId, "questionId", 300),
      };
    case "claim-link": {
      const add = raw.add;
      if (isRecord(add)) {
        const type = LINK_TYPES.find((type) => type === add.type);
        if (!type) throw new Error("unknown link type");
        return {
          ...base,
          kind: "claim-link",
          add: {
            from: text(add.from, "from", 200),
            type,
            target: text(add.target, "target", 200),
            why: optionalText(add.why, "why", 1000),
          },
        };
      }
      if (raw.state !== "confirmed" && raw.state !== "rejected") {
        throw new Error("state must be confirmed or rejected");
      }
      return {
        ...base,
        kind: "claim-link",
        linkId: seq(raw.linkId, "linkId"),
        state: raw.state,
      };
    }
    case "claim-context": {
      const target = isRecord(raw.target) ? raw.target : {};
      const kind = NOTE_TARGETS.find((kind) => kind === target.kind);
      if (!kind) throw new Error("unknown target");
      return {
        ...base,
        kind: "claim-context",
        target: { kind, id: text(target.id, "target.id", 300) },
        text: text(raw.text, "text", MAX_CLAIM),
      };
    }
    case "claim-wording":
      return {
        ...base,
        kind: "claim-wording",
        wordingId: seq(raw.wordingId, "wordingId"),
        approve: raw.approve === true,
      };
    case "claim-proposal":
      return {
        ...base,
        kind: "claim-proposal",
        proposalId: seq(raw.proposalId, "proposalId"),
        accept: raw.accept === true,
      };
    case "claim-resolve":
      return {
        ...base,
        kind: "claim-resolve",
        resolutionId: seq(raw.resolutionId, "resolutionId"),
        alternative: raw.alternative === undefined || raw.alternative === null
          ? undefined
          : seq(raw.alternative, "alternative"),
        edits: resolveEdits(raw.edits),
        quotes: raw.quotes !== false,
        dismiss: raw.dismiss === true,
      };
    case "claims-gardener":
      return { ...base, kind: "claims-gardener", on: raw.on === true };
    case "claims-import":
      return { ...base, kind: "claims-import" };
    case "claims-run":
      if (
        raw.run !== "extract" && raw.run !== "wording" && raw.run !== "garden"
      ) {
        throw new Error("run must be extract, wording or garden");
      }
      return { ...base, kind: "claims-run", run: raw.run };
    default:
      throw new Error("unknown command kind");
  }
}

export type ParsedClientMessage =
  | Exclude<ClientMessage, { type: "command" }>
  | { type: "command"; command: Command };

/**
 * Checks a message from a page. Throws on anything malformed. `issuedBy` is
 * the authenticated user, never something the page said.
 */
export function parseClientMessage(
  data: string,
  issuedBy: string,
): ParsedClientMessage {
  const raw: unknown = JSON.parse(data);
  if (!isRecord(raw)) throw new Error("message must be an object");
  switch (raw.type) {
    case "open":
      return {
        type: "open",
        sessionId: text(raw.sessionId, "sessionId", 100),
        afterSeq: raw.afterSeq === undefined
          ? undefined
          : seq(raw.afterSeq, "afterSeq"),
      };
    case "close":
      return { type: "close" };
    case "older":
      return {
        type: "older",
        sessionId: text(raw.sessionId, "sessionId", 100),
        beforeSeq: seq(raw.beforeSeq, "beforeSeq"),
      };
    case "details":
      return {
        type: "details",
        sessionId: text(raw.sessionId, "sessionId", 100),
        fresh: raw.fresh === true,
      };
    case "overview":
      return {
        type: "overview",
        sessionId: text(raw.sessionId, "sessionId", 100),
      };
    case "burn":
      return { type: "burn" };
    case "landing":
      return {
        type: "landing",
        sessionId: text(raw.sessionId, "sessionId", 100),
        fresh: raw.fresh === true,
      };
    case "approve-update":
      return {
        type: "approve-update",
        commit: text(raw.commit, "commit", 100),
        approved: raw.approved === true,
        now: raw.now === true,
        whenIdle: raw.whenIdle === true,
      };
    case "fix-update":
      return { type: "fix-update", commit: text(raw.commit, "commit", 100) };
    case "claims":
      return {
        type: "claims",
        claimId: optionalText(raw.claimId, "claimId", 200),
      };
    case "directory":
      return { type: "directory", cwd: text(raw.cwd, "cwd", 4096) };
    case "choose-folder":
      return {
        type: "choose-folder",
        near: optionalText(raw.near, "near", 4096),
      };
    case "command":
      return { type: "command", command: parseCommand(raw.command, issuedBy) };
    default:
      throw new Error("unknown message type");
  }
}
