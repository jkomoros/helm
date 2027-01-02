/**
 * The messages on the one WebSocket between a page and the web server. The
 * page sends commands and asks for stretches of a session's log; the server
 * pushes everything else. Nothing polls.
 */

import {
  CLAIM_CLASSES,
  type ClaimAction,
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
import type { IndicatorKey } from "../shared/indicator-key.ts";
import type { Team } from "../host/teams.ts";
import type { SpareOffer } from "../host/spare-offer.ts";
import type { SpareRun } from "../host/spare-run.ts";
import { MAX_RELATED } from "../host/related-note.ts";
import type { OverviewDiff } from "./overview-diff.ts";
import {
  anyRecord,
  bool,
  dict,
  flag,
  int,
  isRecord,
  lenient,
  list,
  notFromSender,
  nullable,
  object,
  oneOf,
  optional,
  positive,
  refine,
  refuse,
  type Schema,
  SchemaError,
  type Shape,
  text,
  trueOrAbsent,
  undefinedOr,
  unknownValue,
} from "../schema.ts";
import {
  type AnswerPage,
  type AttachedFile,
  type BrowserHold,
  type CheckoutReport,
  type CliAlert,
  type Command,
  type DirectoryInfo,
  type EventRecord,
  type FamilyLanding,
  type HeldAct,
  type HostDescription,
  type IdleSweepStatus,
  type KeepAwakeStatus,
  type LoadStatus,
  type MachineDescription,
  type ModelDescription,
  type OpenPanel,
  PANEL_DATA_MAX,
  type ProfileAccount,
  type ProfileLimit,
  type ProfileResets,
  type PromptComment,
  type PromptDecides,
  PROVIDER_IDS,
  type QuietStatus,
  type Receipt,
  type RedCiStatus,
  type RemoteCpuStatus,
  type SessionArtifacts,
  type SessionDetails,
  type SessionOverview,
  type SessionRecord,
  type SessionTemplate,
  type TemplateFields,
  type TemplateSuggestions,
} from "../host/types.ts";

import type { UpdateStatus } from "../shared/update.ts";
import type { InstanceIdentity } from "../shared/instance.ts";
export type { UpdateFailure, UpdateStatus } from "../shared/update.ts";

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
  /** The user took helm's browser over, or it ended. */
  | { type: "browser-hold"; hold: BrowserHold | null }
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
  | { type: "resets"; profile: string; resets: ProfileResets | null }
  /** The profiles the user paused changed; here they all are. */
  | { type: "paused"; profiles: string[] }
  /** helm's checkout has things out of place, or (null) no longer has. */
  | { type: "checkout"; checkout: CheckoutReport | null }
  /** The providers whose CLI sessions wait on being updated changed. */
  | { type: "cli"; cli: CliAlert[] }
  /** The red CI watch's cards changed. */
  | { type: "red-ci"; redCi: RedCiStatus }
  /** The idle sweep's item changed, or a sweep started or ended. */
  | { type: "idle-sweep"; idleSweep: IdleSweepStatus }
  /** Quiet mode changed. */
  | { type: "quiet"; quiet: QuietStatus }
  /** Keep awake changed: switched, or began or stopped holding. */
  | { type: "keep-awake"; keepAwake: KeepAwakeStatus }
  /** This helm's name, mark or colour changed; `{}` for none. */
  | { type: "instance"; instance: InstanceIdentity }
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
  /**
   * The answer to `panel-check`: the tag of what the panel's page would be
   * served as now (`pageTag`), or none if it would not be served.
   */
  | { type: "panel-tag"; panelId: string; page?: string; tag?: string }
  /** The answer to `details`. */
  | { type: "details"; details: SessionDetails }
  /** The answer to `artifacts`. */
  | { type: "artifacts"; artifacts: SessionArtifacts }
  /** The answer to `answers`. */
  | { type: "answers"; page: AnswerPage }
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
  /** The answer to `indicator-key`: the key, or why there is none. */
  | { type: "indicator-key"; key: IndicatorKey }
  | { type: "indicator-key"; error: string }
  /** The answer to `ping`. */
  | { type: "pong" }
  | { type: "error"; message: string };

/** A command as the page sends it: the server fills in who issued it. */
export type ClientCommand = Command extends infer C
  ? C extends Command ? Omit<C, "issuedBy" | "issuerName"> : never
  : never;

export type ClientMessage =
  /**
   * This helm's Home Screen icon as the page drew it, a PNG in base64, for
   * the identity `key` names (src/client/touch-icon.ts).
   */
  | { type: "touch-icon"; key: string; png: string }
  /** Follow a session. With `afterSeq`, send only what follows it. */
  | { type: "open"; sessionId: string; afterSeq?: number }
  | { type: "close" }
  | { type: "older"; sessionId: string; beforeSeq: number }
  /**
   * Asks what a live panel's page would be served as now, from a page that
   * shows it (`src/client/panel-refresh.ts`). `page` is a page under the
   * panel's root, less its query; left out, the entry page.
   */
  | { type: "panel-check"; panelId: string; page?: string }
  /** The open session's whole overview again, after a diff that missed. */
  | { type: "overview"; sessionId: string }
  /**
   * What the details rail shows beyond the session's record. With `fresh`,
   * looked up again rather than reused.
   */
  | { type: "details"; sessionId: string; fresh?: boolean }
  /** What a session's agent showed the user to look at. */
  | { type: "artifacts"; sessionId: string }
  /** A page of a session's past answers, older than the turn end `before`. */
  | { type: "answers"; sessionId: string; before?: number }
  /**
   * Where a session's family stands in git and on GitHub. With `fresh`,
   * looked up again rather than reused.
   */
  | { type: "landing"; sessionId: string; fresh?: boolean }
  /** Where each provider's quota went over the last day (docs/spend.md). */
  | { type: "burn" }
  /** The status light's key (src/shared/indicator-key.ts). */
  | { type: "indicator-key" }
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
  /**
   * The user's Restart helm: the update banner offers a restart onto the
   * code helm runs now, answered as an update is (`approve-update`).
   */
  | { type: "restart-helm" }
  /** Asks for the claims; with `claimId`, for that claim's whole record too. */
  | { type: "claims"; claimId?: string }
  /** Asks what the new-session form should know about a directory. */
  | { type: "directory"; cwd: string }
  /**
   * Opens the folder dialog on helm's Mac, at `near` when that is a folder:
   * only from a page on that Mac, when the user presses Choose.
   */
  | { type: "choose-folder"; near?: string }
  /**
   * Asks for a `pong`, so a page can tell a live socket from one a phone's
   * change of network left dead without either end noticing.
   */
  | { type: "ping" }
  /**
   * The page came to the front: helm looks at origin's main now (throttled),
   * so an update that landed elsewhere shows at once.
   */
  | { type: "front" }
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

const SESSION_ID = text(100);
/** A 180-pixel PNG is tens of kilobytes; this is room and a cap. */
const TOUCH_ICON_BASE64_MAX = 180_000;

/** `inward` or `outward`, or left out. */
const reach = optional(oneOf(["inward", "outward"]));

const decision = object<Decision>({
  claimId: text(200),
  effect: oneOf(EFFECTS),
  by: optional(text(200)),
  text: optional(text(MAX_CLAIM)),
  scope: optional(text(2000)),
  reach,
});

/** What the human changed on a resolution's card before applying it. */
const resolveEdit = object<ResolveEdit>({
  index: int(),
  text: optional(text(MAX_CLAIM)),
  scope: optional(text(2000)),
  reach,
});
type ResolveEdit = NonNullable<
  Extract<Command, { kind: "claim-resolve" }>["edits"]
>[number];

/** What a panel sent: JSON text, of bounded size. */
const panelData = refine(text(PANEL_DATA_MAX), (data, path) => {
  try {
    JSON.parse(data);
  } catch {
    refuse(path, "JSON");
  }
  return data;
});

/** "Always allow…" with an allow: the rule's words and its directory. */
const allowRule = refine(
  object<{ prefix: string; directory: string | undefined }>({
    prefix: text(500),
    directory: optional(text(4096)),
  }),
  ({ prefix, directory }) => ({ prefix, directory: directory ?? null }),
);

/** Attached files: base64, a few, and not too many bytes between them. */
const attachedFiles = refine(
  list(
    object<AttachedFile>({
      name: text(),
      data: refine(text(Infinity), (data, path) => {
        if (!/^[A-Za-z0-9+/]*={0,2}$/.test(data)) refuse(path, "base64");
        return data;
      }),
    }),
    MAX_ATTACHED_FILES,
  ),
  (files, path) => {
    const bytes = files.reduce(
      (sum, { data }) =>
        sum + Math.floor(data.replace(/=+$/, "").length * 3 / 4),
      0,
    );
    if (bytes > MAX_ATTACHED_BYTES) {
      refuse(path, `at most ${MAX_ATTACHED_BYTES} bytes between them`);
    }
    return files;
  },
);

const MAX_COMMENTS = 50;

/**
 * Passages of the session the user points at, each with what they wrote
 * about it if anything, as a `prompt` carries them.
 */
const promptComment = refine(
  object<Omit<PromptComment, "text"> & { text: string | undefined }>({
    mark: optional(int({ min: 1 })),
    seq: optional(int({ min: 1 })),
    quote: text(4000),
    text: optional(text(8000)),
  }),
  (comment): PromptComment => ({ ...comment, text: comment.text ?? "" }),
);

/**
 * A template's fields as sent, each only picked out: the host checks them
 * against the choices it offers.
 */
const templateFields = object<TemplateFields>({
  name: unknownValue as Schema<TemplateFields["name"]>,
  description: unknownValue as Schema<TemplateFields["description"]>,
  cwd: unknownValue as Schema<TemplateFields["cwd"]>,
  provider: unknownValue as Schema<TemplateFields["provider"]>,
  profile: unknownValue as Schema<TemplateFields["profile"]>,
  model: unknownValue as Schema<TemplateFields["model"]>,
  mode: unknownValue as Schema<TemplateFields["mode"]>,
  sandbox: unknownValue as Schema<TemplateFields["sandbox"]>,
  worktree: unknownValue as Schema<TemplateFields["worktree"]>,
  instructions: unknownValue as Schema<TemplateFields["instructions"]>,
  prompt: unknownValue as Schema<TemplateFields["prompt"]>,
});

const provider = optional(oneOf(PROVIDER_IDS));
/** Held at its account's next reset: of a window, or true for the soonest. */
const resetWindow: Schema<true | "five_hour" | "seven_day" | undefined> = {
  parse: (value, path) =>
    value === undefined || value === null || value === false
      ? undefined
      : value === true
      ? true
      : oneOf(["five_hour", "seven_day"]).parse(value, path),
};

type CommandKind = Command["kind"];
/** A command's own fields: what the page sends besides `id` and `kind`. */
type CommandBody<K extends CommandKind> = Extract<Command, { kind: K }> extends
  infer C
  ? C extends unknown ? Omit<C, "id" | "issuedBy" | "issuerName" | "kind">
  : never
  : never;
/**
 * A command checked field by field (a `Shape`), or, where fields depend on
 * each other, by a schema of its own.
 */
type CommandSchema<K extends CommandKind> =
  | Shape<CommandBody<K>>
  | { custom: Schema<CommandBody<K>> };

/**
 * Every command a page may send, and how it is checked. The type makes it
 * total: a command kind added to `Command` without an entry here, or a field
 * added to a command without its check, does not compile.
 */
export const COMMAND_SCHEMAS: { [K in CommandKind]: CommandSchema<K> } = {
  "start": {
    cwd: text(4096),
    prompt: text(MAX_TEXT),
    provider,
    profile: optional(text()),
    mode: optional(text(50)),
    model: optional(text(200)),
    sandbox: optional(bool),
    title: optional(text(200)),
    trustDirectory: flag,
    useReserve: flag,
    worktree: optional(text(100)),
    instructions: optional(text(MAX_TEXT)),
    makesTemplates: flag,
    templateId: optional(text(100)),
    files: optional(attachedFiles),
    related: optional(list(text(100), MAX_RELATED)),
    // A team's start sets these (`start-team`, `spare-offer`); a page does not.
    pin: notFromSender,
    deadline: notFromSender,
    untilReset: resetWindow,
    teamId: notFromSender,
    workspace: optional(text(64)),
  },
  // Only helm builds a team start (Start these on a spare-quota offer,
  // `spare-offer`); a page that sends one is refused.
  "start-team": { custom: notFromPage("start-team") },
  "spare-offer": {
    action: oneOf(["start", "snooze", "never", "allow"]),
    profile: text(500),
    window: optional(oneOf(["five_hour", "seven_day"])),
    items: optional(
      list(
        object<{ id: string; keepGoing?: boolean }>({
          id: text(100),
          keepGoing: optional(bool),
        }),
        1000,
      ),
    ),
  },
  "team": {
    teamId: text(100),
    action: oneOf(["stop", "resume", "archive-finished", "ungroup"]),
  },
  "set-pin": {
    sessionId: SESSION_ID,
    pinned: bool,
    until: optional(positive),
  },
  "set-deadline": {
    sessionId: SESSION_ID,
    at: nullable(positive),
    reset: resetWindow,
  },
  "save-template": {
    templateId: optional(text(100)),
    template: templateFields,
  },
  "accept-suggestion": {
    suggestionId: text(100),
    template: optional(templateFields),
  },
  "dismiss-suggestion": { suggestionId: text(100) },
  "suggest-templates": {},
  "save-dream": {
    dreamId: optional(text(100)),
    fields: anyRecord as Schema<CommandBody<"save-dream">["fields"]>,
    status: optional(text(20)) as Schema<CommandBody<"save-dream">["status"]>,
  },
  "set-spare-auto": { on: bool },
  "spend-spare": { profile: text(500) },
  "remove-allow-rule": { ruleId: text(100) },
  "route": { text: text(20_000), files: optional(list(text(300), 50)) },
  "rank-dreams": { order: list(text(100), 1000) },
  "delete-template": { templateId: text(100) },
  "rescue-checkout": {},
  "update-cli": { provider: oneOf(["claude", "codex", "antigravity"]) },
  "check-profile": { profile: text(4096) },
  "use-reset": {
    profile: text(4096),
    offerId: nullable(text(512)),
    key: text(128),
  },
  "resume-limit-queue": { profile: text(4096) },
  "set-profile-paused": { profile: text(4096), paused: bool },
  "set-repo-worktree": { repoRoot: text(4096), worktree: bool },
  "set-repo-kind": { repoRoot: text(4096), repoKind: oneOf(["code", "notes"]) },
  "set-session-kind": {
    sessionId: SESSION_ID,
    sessionKind: oneOf(["code", "notes", "question"]),
  },
  "set-quiet": { until: nullable(positive) },
  "set-keep-awake": { on: bool },
  "set-instance": {
    name: nullable(text(200)),
    mark: nullable(text(200)),
    color: nullable(text(200)),
  },
  "red-ci": {
    repo: text(200),
    action: oneOf(["fix", "not-now", "off", "on"]),
  },
  "idle-sweep": {
    action: oneOf(["run", "undo", "archive", "keep", "clear"]),
    target: optional(SESSION_ID),
  },
  "prompt": {
    sessionId: SESSION_ID,
    text: text(MAX_TEXT),
    files: optional(attachedFiles),
    rejects: optional(text(20)),
    comments: optional(list(promptComment, MAX_COMMENTS)),
    quick: trueOrAbsent,
    flagged: trueOrAbsent,
    guessed: lenient(bool),
    answersApproval: trueOrAbsent,
    approvalSeq: optional(int()),
    approvalSeqs: optional(list(int(), 8)),
    decides: optional(object<PromptDecides>({
      mark: int({ min: 1 }),
      verdict: oneOf(["approve", "revise"]),
    })),
  },
  "feedback": {
    text: text(MAX_TEXT),
    page: optional(text(500)),
    files: optional(attachedFiles),
  },
  "interrupt": {
    sessionId: SESSION_ID,
    // Only words worth passing on: blank is the same as none.
    text: refine(
      optional(text(MAX_TEXT)),
      (said) => said?.trim() ? said : undefined,
    ),
  },
  "rename": { sessionId: SESSION_ID, title: text(200) },
  "set-mode": { sessionId: SESSION_ID, mode: text(50) },
  "set-model": { sessionId: SESSION_ID, model: text(200) },
  "archive": {
    sessionId: SESSION_ID,
    archived: bool,
    family: optional(oneOf(["only", "all"])),
  },
  "dismiss-archive-request": { sessionId: SESSION_ID },
  "handoff": { sessionId: SESSION_ID },
  "apply-config": {
    sessionId: SESSION_ID,
    proposal: text(100),
    now: trueOrAbsent,
  },
  "mark-message": {
    // Only a mark names the message: an unmark takes the label off.
    custom: {
      parse(value, path) {
        const { sessionId, label, op } = object<
          { sessionId: string; label: string; op: "mark" | "unmark" }
        >({
          sessionId: SESSION_ID,
          label: text(200),
          op: { parse: (op) => op === "unmark" ? "unmark" : "mark" },
        }).parse(value, path);
        return op === "mark"
          ? {
            sessionId,
            label,
            op,
            seq: int().parse((value as Record<string, unknown>).seq, "seq"),
          }
          : { sessionId, label, op };
      },
    },
  },
  "keep": {
    sessionId: SESSION_ID,
    text: text(20_000),
    seq: optional(int()),
  },
  "unkeep": { sessionId: SESSION_ID, keeper: int() },
  "allow-land": {
    sessionId: SESSION_ID,
    repo: text(200),
    number: int(),
    allow: flag,
    sole: optional(flag),
  },
  "decide": {
    sessionId: SESSION_ID,
    mark: int(),
    verdict: oneOf(["approve", "revise"]),
    note: optional(text(20_000)),
  },
  "ack-answer": { sessionId: SESSION_ID, answer: int(), all: optional(bool) },
  "dismiss-mark": { sessionId: SESSION_ID, mark: int(), dismissed: bool },
  "settle-assumption": {
    sessionId: SESSION_ID,
    assumption: text(20),
    verdict: oneOf(["lock", "reject", "ack"]),
    note: optional(text(20_000)),
  },
  "set-goal": { sessionId: SESSION_ID, text: text(2000) },
  "answer-burn": { sessionId: SESSION_ID, throttle: bool },
  "redirect-burn": { sessionId: SESSION_ID },
  "refill-bus-budget": { sessionId: SESSION_ID },
  "vet-bus-message": {
    sessionId: SESSION_ID,
    messageId: text(200),
    allow: bool,
  },
  "detach-session": { sessionId: SESSION_ID },
  "move": {
    sessionId: SESSION_ID,
    provider,
    profile: optional(text()),
    cwd: optional(text(4096)),
    model: optional(text(200)),
    trustDirectory: flag,
    useReserve: flag,
  },
  "set-group": { sessionId: SESSION_ID, group: nullable(text(4096)) },
  "set-read": {
    sessionId: SESSION_ID,
    state: oneOf(["read", "unread", "done"]),
  },
  "awaiting-reply": {
    sessionId: SESSION_ID,
    seq: int({ min: 1 }),
    why: oneOf(["replied", "dismissed"]),
  },
  "visit": { sessionId: SESSION_ID },
  "wait": {
    sessionId: SESSION_ID,
    action: oneOf(["check", "wake", "stop", "first", "up", "down"]),
  },
  "set-private": { sessionId: SESSION_ID, private: bool },
  "set-parked": {
    custom: refine(
      object<CommandBody<"set-parked">>({
        sessionId: SESSION_ID,
        parked: bool,
        minutes: undefinedOr(int({ min: 1, max: MAX_PARK_MINUTES })),
      }),
      (fields, path) => {
        if (fields.minutes !== undefined && !fields.parked) {
          refuse(join(path, "minutes"), "left out, except to park");
        }
        return fields;
      },
    ),
  },
  "clear-subagents": {
    sessionId: SESSION_ID,
    ids: list(text(200), MAX_CLEARED),
    cleared: bool,
  },
  "message-subagent": {
    sessionId: SESSION_ID,
    subagentId: text(200),
    text: text(MAX_TEXT),
  },
  "stop-subagent": { sessionId: SESSION_ID, subagentId: text(200) },
  "promote-subagent": { sessionId: SESSION_ID, subagentId: text(200) },
  "set-browser": { sessionId: SESSION_ID, allowed: bool },
  "set-machine": {
    sessionId: SESSION_ID,
    machine: text(100),
    allowed: bool,
  },
  "answer-overage": {
    sessionId: SESSION_ID,
    decision: oneOf(["allow", "deny"]),
  },
  "answer-held-act": {
    sessionId: SESSION_ID,
    heldActId: text(100),
    digest: text(64),
    decision: oneOf(["allow", "deny"]),
    note: optional(text(10_000)),
    answers: optional(dict(text(10_000))),
    panelData: optional(panelData),
    allowRule: optional(allowRule),
  },
  "panel-send": {
    sessionId: SESSION_ID,
    panelId: text(100),
    data: optional(panelData),
    note: optional(text(10_000)),
    page: optional(text(2000)),
    auto: optional(bool),
  },
  "panel-close": { sessionId: SESSION_ID, panelId: text(100) },
  "home-reopen": { repo: text(2000) },
  "claim-add": {
    text: text(MAX_CLAIM),
    scope: optional(text(2000)),
    reach,
  },
  "claim-update": {
    claimId: text(200),
    action: oneOf(CLAIM_ACTIONS),
    text: optional(text(MAX_CLAIM)),
    scope: optional(text(2000)),
    load: optional(oneOf(CLAIM_LOADS)),
    supersededBy: optional(text(200)),
    note: optional(text(MAX_CLAIM)),
    reach,
    class: optional(oneOf(CLAIM_CLASSES)),
  },
  "claim-answer": {
    questionId: text(300),
    option: optional(int()),
    decisions: optional(list(decision, 20)),
    dismiss: flag,
  },
  "claim-reopen": { questionId: text(300) },
  "claim-link": {
    // A new link, or a verdict on one: which, by whether `add` is there.
    custom: {
      parse(value, path) {
        if (isRecord(value) && isRecord(value.add)) {
          return object<CommandBody<"claim-link">>({
            add: object<NonNullable<CommandBody<"claim-link">["add"]>>({
              from: text(200),
              type: oneOf(LINK_TYPES),
              target: text(200),
              why: optional(text(1000)),
            }),
            linkId: notFromSender,
            state: notFromSender,
          }).parse(value, path);
        }
        return object<CommandBody<"claim-link">>({
          add: notFromSender,
          linkId: int(),
          state: oneOf(["confirmed", "rejected"]),
        }).parse(value, path);
      },
    },
  },
  "claim-context": {
    target: object<ContextNote["target"]>({
      kind: oneOf(NOTE_TARGETS),
      id: text(300),
    }),
    text: text(MAX_CLAIM),
  },
  "claim-wording": { wordingId: int(), approve: flag },
  "claim-proposal": { proposalId: int(), accept: flag },
  "claim-resolve": {
    resolutionId: int(),
    alternative: optional(int()),
    edits: optional(list(resolveEdit, 20)),
    quotes: { parse: (quotes) => quotes !== false },
    dismiss: flag,
  },
  "claims-gardener": { on: flag },
  "claims-import": {},
  "claims-run": { run: oneOf(["extract", "wording", "garden"]) },
};

/** A command kind only helm itself issues: refused from a page. */
function notFromPage<K extends CommandKind>(
  kind: K,
): Schema<CommandBody<K>> {
  return {
    parse() {
      throw new SchemaError(`${kind} is not sent by a page`);
    },
  };
}

function join(path: string, key: string): string {
  return path ? `${path}.${key}` : key;
}

/** The command kinds `COMMAND_SCHEMAS` checks: every one there is. */
export const COMMAND_KINDS = Object.keys(COMMAND_SCHEMAS) as CommandKind[];

function parseCommand(raw: unknown, issuedBy: string): Command {
  if (!isRecord(raw)) throw new SchemaError("command must be an object");
  const id = text(100, { nonEmpty: true }).parse(raw.id, "command.id");
  const kind = raw.kind;
  if (typeof kind !== "string" || !Object.hasOwn(COMMAND_SCHEMAS, kind)) {
    throw new SchemaError("unknown command kind");
  }
  const schema: CommandSchema<CommandKind> =
    COMMAND_SCHEMAS[kind as CommandKind];
  const body = "custom" in schema
    ? schema.custom.parse(raw, "")
    : object(schema as Shape<Record<string, unknown>>).parse(raw, "");
  return { ...body, id, issuedBy, kind } as Command;
}

export type ParsedClientMessage =
  | Exclude<ClientMessage, { type: "command" }>
  | { type: "command"; command: Command };

type MessageType = Exclude<ClientMessage["type"], "command">;
type MessageBody<T extends MessageType> = Omit<
  Extract<ClientMessage, { type: T }>,
  "type"
>;

/** Every other message a page may send; as total as `COMMAND_SCHEMAS`. */
export const MESSAGE_SCHEMAS: { [T in MessageType]: Shape<MessageBody<T>> } = {
  "open": { sessionId: SESSION_ID, afterSeq: optional(int()) },
  "close": {},
  "older": { sessionId: SESSION_ID, beforeSeq: int() },
  "panel-check": { panelId: text(100), page: optional(text(2000)) },
  "overview": { sessionId: SESSION_ID },
  "details": { sessionId: SESSION_ID, fresh: flag },
  "artifacts": { sessionId: SESSION_ID },
  "answers": { sessionId: SESSION_ID, before: optional(int()) },
  "landing": { sessionId: SESSION_ID, fresh: flag },
  "burn": {},
  "indicator-key": {},
  "approve-update": {
    commit: text(100),
    approved: flag,
    now: flag,
    whenIdle: flag,
  },
  "fix-update": { commit: text(100) },
  "restart-helm": {},
  "claims": { claimId: optional(text(200)) },
  "directory": { cwd: text(4096) },
  "choose-folder": { near: optional(text(4096)) },
  "ping": {},
  "front": {},
  "touch-icon": { key: text(40), png: text(TOUCH_ICON_BASE64_MAX) },
};

/**
 * The id of a command the parser refused, if the message is a command that
 * names one, so the server can answer it with a failed receipt: without one
 * the page keeps the command pending and sends it again at every reconnect.
 */
export function refusedCommandId(data: string): string | null {
  try {
    const raw: unknown = JSON.parse(data);
    if (!isRecord(raw) || raw.type !== "command" || !isRecord(raw.command)) {
      return null;
    }
    const id = raw.command.id;
    return typeof id === "string" && id.length > 0 && id.length <= 100
      ? id
      : null;
  } catch {
    return null;
  }
}

/**
 * Checks a message from a page. Throws on anything malformed. `issuedBy` is
 * the authenticated user, never something the page said.
 */
export function parseClientMessage(
  data: string,
  issuedBy: string,
): ParsedClientMessage {
  const raw: unknown = JSON.parse(data);
  if (!isRecord(raw)) throw new SchemaError("message must be an object");
  const type = raw.type;
  if (type === "command") {
    return { type: "command", command: parseCommand(raw.command, issuedBy) };
  }
  if (typeof type !== "string" || !Object.hasOwn(MESSAGE_SCHEMAS, type)) {
    throw new SchemaError("unknown message type");
  }
  const shape = MESSAGE_SCHEMAS[type as MessageType] as Shape<
    Record<string, unknown>
  >;
  return { ...object(shape).parse(raw, ""), type } as ParsedClientMessage;
}
