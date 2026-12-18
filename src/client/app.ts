/**
 * The page: a sidebar of sessions and the open session beside it. All state
 * arrives over the WebSocket; this element holds the page's copy of it.
 */

import { proposalTerms, proposalWhere } from "../host/proposal.ts";
import { html, LitElement, nothing, svg, type TemplateResult } from "lit";
import { keyed } from "lit/directives/keyed.js";
import { PANEL_DATA_MAX, PROVIDER_IDS } from "../host/types.ts";
import type {
  ApprovalAsk,
  CheckoutReport,
  DirectoryInfo,
  FamilyLanding,
  HeldAct,
  HostDescription,
  KeepAwakeStatus,
  LoadStatus,
  ModelDescription,
  OpenPanel,
  OverviewAssumption,
  OverviewMark,
  ProfileLimit,
  ProviderDescription,
  ProviderId,
  PullSummary,
  QuietStatus,
  Receipt,
  RedCiCard,
  RedCiStatus,
  RemoteCpuStatus,
  SendDraft,
  SessionDetails,
  SessionLoad,
  SessionOverview,
  SessionRecord,
  SessionTemplate,
  SubagentSummary,
  TemplateSuggestion,
} from "../host/types.ts";
import type { ClaimsSummary } from "../host/claims/types.ts";
import { type Dream, isAccepted } from "../host/dreams.ts";
import type {
  ServerMessage,
  UpdateFailure,
  UpdateStatus,
} from "../web/protocol.ts";
import { type Attachment, Attachments } from "./attachments.ts";
import {
  attachButton,
  attachedList,
  type AttachTarget,
  dropped,
  dropTarget,
  pasted,
  sendAttached,
  sentFiles,
} from "./attach-view.ts";
import { ClaimsPane } from "./claims-view.ts";
import { SENT_TAG } from "../host/claims/policy.ts";
import { sendOnChord } from "./keys.ts";
import { keycap, MAC, tip } from "./keycaps.ts";
import {
  NO,
  questionParts,
  type QuickAnswer,
  readQuestion,
  YES,
} from "./answers.ts";
import {
  type Decision,
  type DecisionAnswer,
  decisionCard,
} from "./decision-view.ts";
import {
  inlineMarkdown,
  markdown,
  plainInline,
  renderMarkdown,
} from "./markdown.ts";
import {
  afterPark,
  caughtUpNote,
  escape,
  helpGroups,
  isTyping,
  KEYBOARD_KEY,
  match,
  nextNeeding,
  nextQueue,
  nudge,
  NUDGE_KEY,
  SEQUENCE_MS,
  type ShortcutId,
  step,
} from "./shortcuts.ts";
import { Connection, type NewCommand } from "./connection.ts";
import { type ContextMenu, LongPress } from "./context-menu.ts";
import {
  PARK_FOR,
  parkedAhead,
  parkedUntilLabel,
  parkRolledBack,
} from "./park-time.ts";
import {
  ago,
  DetailsPreference,
  pullBadges,
  RAIL_BESIDE_MIN_WIDTH,
  splitPulls,
} from "./details.ts";
import { type DraftField, Drafts } from "./drafts.ts";
import {
  formTemplate,
  matchModel,
  sessionTemplate,
  templateDrafts,
} from "./templates.ts";
import { rankTemplates } from "./template-match.ts";
import { rankSessions } from "./session-match.ts";
import { type AdvancedChip, advancedChips } from "./advanced-summary.ts";
import {
  openingDirectory,
  readLastDirectory,
  writeLastDirectory,
} from "./last-directory.ts";
import { rememberedWorktree, worktreeTicked } from "./worktree-choice.ts";
import { Tab } from "./tab.ts";
import {
  type BannerText,
  checkoutText,
  failureFixer,
  failureText,
  midTurnCount,
  updateText,
} from "./banner-text.ts";
import { newlyRed, offFor, redCardText, redWaiting } from "./red-ci.ts";
import "./info-bubble.ts";
import {
  headerMenu,
  type MenuItem,
  type Point,
  sessionMenu,
  subagentMenu,
} from "./menu.ts";
import {
  heldView,
  needsText,
  questionAnswers,
  questionDrafts,
  sessionNeeds,
} from "./held-model.ts";
import { heldCard, needsView, panelDraft } from "./held-view.ts";
import { openPanelCard, openPanelNote, panelState } from "./panel-view.ts";
import {
  type CommentDraft,
  CommentDrafts,
  forHelm,
  heldStart,
  lastSaid,
  newestReply,
  questionAnswer,
  type SessionView,
  ViewChoice,
  waitingOnTitle,
} from "./overview-model.ts";
import {
  commentPopover,
  type CommentSpot,
  overviewView,
  quoteRange,
} from "./overview-view.ts";
import { MAIN_SCOPE, Transcript } from "./model.ts";
import { type Spare, spareOf } from "../host/spare.ts";
import { DreamsPane } from "./dreams-view.ts";
import { offerLine, type SpareOffer } from "../host/spare-offer.ts";
import { allowRulesPage } from "./allow-rules-view.ts";
import "./browser-view.ts";
import { shellCommand, shellCwd, suggestRule } from "../host/allow-rules.ts";
import { forecastCoverage } from "../host/forecast.ts";
import { Outbox, type Outgoing, withRestoredText } from "./outbox.ts";
import { lifecycleChime, Sounds } from "./sounds.ts";
import {
  guess as guessTellMe,
  learn as learnTellMe,
  loadModel as loadTellMe,
  saveModel as saveTellMe,
  surpriseRate,
  type TellMeModel,
} from "./tell-me.ts";
import { heldFor, NOT_QUIET, quietHeld, quietSheet } from "./quiet-view.ts";
import "./quiet-banner.ts";
import { type QuietAction, QuietAlerts } from "./quiet-alerts.ts";
import {
  blockedUntil,
  blockingWindows,
  chooseProfile,
  current as currentLimit,
  type ForecastLine,
  forecastLine,
  KIND_TAG,
  loginCommand,
  type LoginState,
  loginState,
  nextReset,
  percentOf,
  pickedProfileLabel,
  type ProfileUsage,
  profileUsage,
  PROVIDER_MARK,
  providerBlockedUntil,
  providerGlyph,
  RESET_SOON_MS,
  resetFull,
  resetGlance,
  resetRowGlance,
  resetSoon,
  resetTime,
  resumeQueue,
  shortProfile,
  shortRisk,
  shortRiskGlance,
  shortRiskLine,
  shortRiskTitle,
  shortWindowLabel,
  spareLine,
  tightest,
  usageBar,
  usageLevel,
  type UsageLevelShown,
  UsagePreference,
  usageSummary,
  WINDOW_LABEL,
} from "./usage.ts";
import {
  answerPending,
  answerUnread,
  archiveAsk,
  archiveHeld,
  contextGauge,
  contextRemaining,
  DRAFT_FOLDED_ROWS,
  draftRows,
  fullModelId,
  nextAfterArchive,
  offeredModel,
  prefilledLink,
  serviceAndModel,
} from "./session-model.ts";
import { choiceLabel, isTopTier, TOP_TIER_MARK } from "./top-tier.ts";
import {
  modelSegments,
  modelTier,
  profileClass,
  profileSlots,
  providerClass,
  tierClass,
} from "./identity-colors.ts";
import {
  RESERVE_TOGGLE,
  reserveHeading,
  reserveToggleLabel,
  splitReserve,
} from "./reserve.ts";
import { familyOf } from "./family.ts";
import { familyStrip } from "./family-view.ts";
import {
  ancestors,
  type DotSource,
  everyNode,
  failedIn,
  foldSettled,
  parsePlace,
  type Place,
  placeHash,
  type RailNode,
  RailState,
  railTree,
  rowMark,
  runningIn,
  sessionAncestors,
  SUBAGENT_STATE_LABEL,
  subagentCount,
  subagentTree,
  tallyBelow,
  type Under,
  underDots,
  underLine,
} from "./subagents.ts";
import { inAppWindow, inMacApp, openInBrowser } from "./app-window.ts";
import { phaseChip } from "./phase.ts";
import { kindMark, notesMark } from "./notes-mark.ts";
import {
  runStops,
  type SpareMark,
  spareMarks,
  spareMarkView,
  spareText,
} from "./spare-mark.ts";
import type { SpareRun } from "../host/spare-run.ts";
import {
  GROUP_LABEL,
  GROUP_SHORT,
  loadView,
  nextGroup,
  RAIL_GROUPS,
  RAIL_SORTS,
  railSections,
  type RailView,
  saveView,
  SORT_LABEL,
  SORT_SHORT,
} from "./rail-order.ts";
import {
  intentionBucket,
  intentionPrompt,
  sinceItems,
  sinceView,
  STEWARD_BRIEF,
  workingBelow,
} from "./intentions.ts";
import {
  asksLabel,
  quiet,
  rowTone,
  TONE_LABEL,
  waitingCount,
  waitLine,
  waitsOnYou,
} from "./attention.ts";
import type { ReadingPlace, TranscriptView } from "./transcript-view.ts";
import "./transcript-view.ts";
import { copyable, copyButton, writeClipboard } from "./copy.ts";
import { cleanCopy, copyRange } from "./clean-copy.ts";
import type { Switcher } from "./switcher.ts";
import "./switcher.ts";
import { HEAVY_NOTE, runningPanel, runningRows } from "./running-view.ts";
import { spendPanel } from "./spend-view.ts";
import type { BurnReport } from "../host/spend.ts";
import { isSwitchKey } from "./switch-rank.ts";
import {
  isRouteKey,
  type QuickRoute,
  type QuickRouteHost,
  type Routed,
} from "./quick-route.ts";
import "./quick-route.ts";
import { NeedsGrace } from "./needs-grace.ts";
import { chipText, chipTitle, heavyLoad, machineLine } from "./load.ts";
import { remoteCpuChip } from "./remote-cpu.ts";
import { icon, isIconName } from "./icons.ts";

const STATUS_LABEL: Record<SessionRecord["status"], string> = {
  working: "Working",
  waiting: "Waiting on you",
  listening: "Listening",
  idle: "Idle",
  error: "Error",
};

/** The sub-agent the overlay shows. */

interface OpenSubagent {
  id: string;
  title: string;
  /** Where its call is in the log, so the page can load back that far. */
  seq?: number;
}

const VIEW_STORE = "helm.view";
/** The folder list's last choice, a path to type: no path is relative. */
const OTHER_FOLDER = "other";

/** Refusals the page answers with a question of its own, then sends again. */
const ASKED_FIRST = new Set(["untrusted-directory", "reserve-profile"]);

/**
 * The question before a reserve profile is used. The host refuses one
 * until the command says the human agreed.
 */
function reserveAgreed(profile: string | undefined): boolean {
  return confirm(
    `${
      profile ? shortProfile(profile) : "This profile"
    } is a reserve account, used only with your permission. Use it for ` +
      "this session?",
  );
}
/** What the usage panel says of a profile it has no figures for. */
const UNUSED_ABOUT = "Figures appear once a session runs on this account, " +
  "or when helm asks its provider: at start, and on Refresh. Neither spends " +
  "any usage.";

/** A reload waits until nothing has been typed for this long. */
const TYPING_PAUSE_MS = 1500;
/** And at most this long for commands already sent to be answered. */
const ANSWER_WAIT_MS = 10_000;

/** What the page was showing, kept across a reload beside the drafts. */
interface SavedView {
  hash: string;
  showNew: boolean;
  showArchived: boolean;
  showFeedback: boolean;
  renaming: boolean;
  /** Oldest event held, so the reader's place is loaded again. */
  firstSeq: number;
  places: ReadingPlace[];
  focus: { draft: string; start: number | null; end: number | null } | null;
}

function browserStorage(): Storage | null {
  try {
    return globalThis.localStorage;
  } catch {
    return null;
  }
}

function tabStorage(): Storage | null {
  try {
    const storage = globalThis.sessionStorage;
    return storage;
  } catch {
    return null;
  }
}

/** How often the overview repaints while the open session streams. */
const OVERVIEW_PAINT_MS = 80;

/** The last two segments of a path, which is what tells two apart. */
function shortPath(path: string): string {
  const parts = path.split("/").filter(Boolean);
  return parts.length > 2 ? `…/${parts.slice(-2).join("/")}` : path;
}

function baseName(path: string): string {
  return path.split("/").filter(Boolean).pop() ?? path;
}

const coarsePointer = matchMedia("(pointer: coarse)").matches;

export class HelmApp extends LitElement {
  #connection: Connection;
  #connected = false;
  #loaded = false;
  #user = "";
  #description: HostDescription | null = null;
  #sessions = new Map<string, SessionRecord>();
  #held = new Map<string, HeldAct[]>();
  /** Each session's open panels, as helm last said. */
  #panels = new Map<string, OpenPanel[]>();
  /** The `dataSeq` each panel's frame was last given, by panel id. */
  #panelSeq = new Map<string, number>();
  /** Folded parts of held acts' cards the human opened. */
  #expandedHeld = new Set<string>();
  #limits: ProfileLimit[] = [];
  #currentId: string | null = null;
  #transcript: Transcript | null = null;
  #loadingOlder = false;
  /** The sub-agent open over the session, as the address names it. */
  #subagent: OpenSubagent | null = null;
  /** What a link to a sub-agent called it, for one the session has not listed. */
  #subagentTitles = new Map<string, string>();
  #rail = new RailState(tabStorage());
  /** Teams unfolded in the sidebar, in this tab. */
  #openTeams = new Set<string>();
  /**
   * How much of the usage panel shows: on a phone or a touch tablet, one
   * line to start.
   */
  #usage = new UsagePreference(
    browserStorage(),
    matchMedia("(max-width: 760px), (pointer: coarse) and (max-width: 900px)")
      .matches,
  );
  /** The lists showing their reserve accounts; each starts without them. */
  #showingReserve = new Set<string>();
  /** Each profile's colour, kept until the profiles or the config change. */
  #slots: { key: string; slots: Map<string, number> } | null = null;
  /** Whether the details rail beside an open session is shown. */
  #detailsRail = new DetailsPreference(
    browserStorage(),
    innerWidth >= RAIL_BESIDE_MIN_WIDTH,
  );
  /** What the rail last heard about each session it was shown for. */
  #details = new Map<string, SessionDetails>();
  /** Sessions whose details have been asked for and not yet answered. */
  #detailsPending = new Set<string>();
  /** Which view each session is shown in: its overview, or its chat. */
  #viewChoice = new ViewChoice(tabStorage());
  /** The open session's overview, as helm last sent it. */
  #overviews = new Map<string, SessionOverview>();
  /** Where each family's work stands in git, as last asked. */
  #landing = new Map<string, FamilyLanding>();
  #landingPending = new Set<string>();
  /** Parts of the overview the user opened. */
  #overviewOpen = new Set<string>();
  #showNew = false;
  /** The provider chosen in the new-session form, whose choices it offers. */
  #newProvider: ProviderId | null = null;
  /** The profile chosen in the new-session form, whose models it offers. */
  #newProfile: string | null = null;
  /** Counts templates put in the new-session form, which then is made anew. */
  #formKey = 0;
  /** What the router answered for the form's news, until the form is reset. */
  #routed: Routed | null = null;
  /** The title the router proposed, for the start the form sends next. */
  #routeTitle: string | null = null;
  /** Sessions the router offered, of which the next start is told. */
  #routeRelated: string[] = [];
  #showArchived = false;
  #renaming = false;
  /**
   * On a phone the session's header shows its status, and its settings
   * (account, model, mode, Archive, Feedback) only once asked for.
   */
  #factsOpen = false;
  #focusComposer = false;
  #busy = new Set<string>();
  /**
   * Burn flags the user answered on this page, by session and flag, so the
   * card says so at once and a second tap sends nothing.
   */
  #burnAnswered = new Map<string, "dismissed" | "throttled">();
  /** Accounts whose resume queue is open in the Usage panel. */
  #openQueues = new Set<string>();
  /** The user's edits of drafts to send, by their card's key. */
  #sendEdits = new Map<string, string>();
  /** Drafts to send the user opened whole, by their card's key. */
  #sendOpen = new Set<string>();
  /** Drafts to send the user is editing, as raw markdown, by card key. */
  #sendEditing = new Set<string>();
  #showFeedback = false;
  /** The session the Interrupt-with-message box is open for. */
  #interruptFor: string | null = null;
  /**
   * The session the user is archiving that has live sessions below it, while
   * the page asks what becomes of them (`#archiveFamilyPanel`).
   */
  #archiveFamilyFor:
    | { sessionId: string; busyKey?: string; quiet: boolean }
    | null = null;
  #interruptError: string | null = null;
  /** The Running panel is open. */
  #showRunning = false;
  /** The Quota spend (24h) panel is open (docs/spend.md). */
  #showSpend = false;
  /** Its figures, once the server sent them. */
  #spend: BurnReport | null = null;
  #showClaims = false;
  /** The Dreams page (`#/dreams`) is showing. */
  #showDreams = false;
  /** The Allowed commands page (`#/allowed`) is showing. */
  #showAllowed = false;
  /** helm's browser (`#/browser`) is showing. */
  #showBrowser = false;
  #dreamsPane = new DreamsPane({
    command: async (command) =>
      (await this.#command(command as NewCommand)).status === "succeeded",
    land: (dream) => this.#landDream(dream),
    update: () => this.requestUpdate(),
  });
  #claims: ClaimsSummary | null = null;
  #claimsPane: ClaimsPane;
  /** Feedback sent, by command id, that helm has not answered yet. */
  #sending = new Set<string>();
  /** Why feedback put back in the panel did not go. */
  #feedbackError: string | null = null;
  /** Whether feedback a previous page left unanswered was taken up. */
  #outboxResumed = false;
  /** The orchestrator session, just after feedback was sent to it. */
  #sentTo: string | null = null;
  #sentTimer: ReturnType<typeof setTimeout> | undefined;
  #error: string | null = null;
  #errorTimer: ReturnType<typeof setTimeout> | undefined;
  #update: UpdateStatus | null = null;
  /** The failed commit whose Fix it was pressed, until it has a fixer. */
  #fixPressed: string | null = null;
  /** What is out of place in helm's own checkout, if anything. */
  #checkout: CheckoutReport | null = null;
  /** Red default branches, and repositories the watch is off for. */
  #redCi: RedCiStatus = { cards: [], off: [] };
  /** The directory the new-session form last asked about, and the answer. */
  #directoryAsked = "";
  #directory: DirectoryInfo | null = null;
  #directoryTimer: ReturnType<typeof setTimeout> | undefined;
  /** Whether helm has answered about `#directoryAsked`. */
  #directoryAnswered = false;
  /** Folders the typed directory could mean, as helm last suggested. */
  #folderSuggestions: string[] = [];
  /** The page is on helm's own Mac, where its folder dialog would open. */
  #onThisMachine = false;
  /** The Mac's folder dialog is open, and its answer awaited. */
  #choosingFolder = false;
  /** The new-session form shows a path to type, not the list of folders. */
  #otherFolder = false;
  /** Why the form's directory was changed from the one given, if it was. */
  #folderNote: string | null = null;
  #drafts = new Drafts(tabStorage());
  /**
   * The passages the user has quoted or commented on and not sent: chips
   * above the composer, kept as drafts.
   */
  #comments = new CommentDrafts(this.#drafts);
  /** The bell the user set by hand on a session's composer, until sent. */
  #tellMe = new Map<string, boolean>();
  /** What the bell's guess has learnt from the user (`tell-me.ts`). */
  #tellMeModel: TellMeModel = loadTellMe(globalThis.localStorage);
  /** Selected words that Quote and Comment are offered by. */
  #selected: CommentSpot | null = null;
  /**
   * The selected range, kept apart from the page's selection: a tap on Copy
   * may clear that before its click lands.
   */
  #selectedRange: Range | null = null;
  /** Copy was just pressed: the popover says Copied a moment. */
  #copied = false;
  #copiedTimer: ReturnType<typeof setTimeout> | null = null;
  /** The comment box, open on a quote. */
  #commenting: CommentSpot | null = null;
  #selectionTimer: ReturnType<typeof setTimeout> | null = null;
  /** Sessions whose comments are on their way to helm. */
  #sendingComments = new Set<string>();
  #attachments = new Attachments(tabStorage(), () => this.requestUpdate());
  /** The files attached to the new-session form's first prompt. */
  #newFiles = new Attachments(
    tabStorage(),
    () => this.requestUpdate(),
    "new:prompt",
  );
  /** The files attached in the quick router (quick-route.ts). */
  #quickFiles = new Attachments(tabStorage(), () => {
    this.requestUpdate();
    this.#quickRoute()?.requestUpdate();
  }, "quick-route");
  #outbox = new Outbox(this.#attachments.tab);
  /** Each session's composer's files, made as the session is first shown. */
  #boxFiles = new Map<string, Attachments>();
  /** The view before a reload, until it has been put back. */
  #restoring: SavedView | null = null;
  #reloading = false;
  #lastInput = 0;
  #tab = new Tab();
  /** What the open context menu is for, so its row can show it. */
  #menuFor: string | null = null;
  #longPress = new LongPress((at, target) =>
    target.dispatchEvent(new CustomEvent("long-press", { detail: at }))
  );
  /** The session whose sidebar row is being renamed in place. */
  #railRenaming: string | null = null;
  /** Sessions whose cleared sub-agents this page is showing. */
  #showCleared = new Set<string>();
  /** The dot under a folded row whose bubble a tap pinned open, if any. */
  #peekDot: string | null = null;
  /** The open session the user marked unread, which opening it leaves so. */
  #keptUnread: string | null = null;
  /** The last "seen" sent, as session and seq, so it is sent once. */
  #seenSent = "";
  /** The last visit sent, as session and minute, so it is sent once. */
  #visitSent = "";
  /** How the sidebar groups and sorts, as this browser keeps it. */
  #railView: RailView = loadView();
  /** The session feedback is about, when it was asked for from its menu. */
  #feedbackAbout: string | null = null;
  /** The set-aside claim the feedback box was filled from, if it was. */
  #feedbackClaim: string | null = null;
  /**
   * The open directory dialog: to move a session's agent to work in another
   * directory, or to list the session under another one.
   */
  #dirDialog: { sessionId: string; purpose: "move" | "group" } | null = null;
  #dirDialogError: string | null = null;
  #notice: string | null = null;
  /**
   * The toast's one action, while it shows: Undo after an archive. Kept here,
   * not in the markup, so a later `z` shortcut can run the same thing.
   */
  #noticeAction: { label: string; run: () => void } | null = null;
  #noticeTimer: ReturnType<typeof setTimeout> | undefined;
  /** Fires when the next usage window resets. */
  #resetTimer: ReturnType<typeof setTimeout> | undefined;
  #sounds = new Sounds(() => this.#currentId, () => this.requestUpdate());
  /**
   * Which sessions have needed the human long enough to count in Needs
   * you, the tab's count and the chime (needs-grace.ts).
   */
  #grace = new NeedsGrace((ids) => {
    for (const id of ids) {
      const session = this.#sessions.get(id);
      if (session && !quiet(session)) this.#sounds.needs(id);
    }
    this.requestUpdate();
  });
  /** The keyboard shortcuts' list is open. */
  #showHelp = false;
  /** Quiet mode as the host last said (docs/quiet.md). */
  #quiet: QuietStatus = NOT_QUIET;
  /** What helm and its sessions use of the CPU; null where unsampled. */
  #load: LoadStatus | null = null;
  /** Keep awake; null on a helm that cannot hold the Mac awake. */
  #keepAwake: KeepAwakeStatus | null = null;
  /** Remote machines' CPU, for their chips in the footer. */
  #remoteCpu: RemoteCpuStatus[] = [];
  /** The system notifications of a demo's end (src/client/quiet-alerts.ts). */
  #quietAlerts = new QuietAlerts();
  /** The sheet a demo's quiet starts from is open. */
  #quietSheet = false;
  /** A newer page was put off for the demo: load it when it ends. */
  #reloadOwed = false;
  /** The first key of a shortcut sequence (`g`), while it waits. */
  #pendingKey: { key: string; at: number } | null = null;
  #pendingTimer: ReturnType<typeof setTimeout> | undefined;
  /**
   * A shortcut is opening a session: it opens without putting the cursor
   * in the composer, so the next key is a shortcut too, Gmail's way.
   */
  #quietOpen = false;
  /** `c` opened the new-session form: its prompt takes the cursor. */
  #focusPrompt = false;
  /** The first-run tip, "press ? for shortcuts", is showing. */
  #nudging = false;

  constructor() {
    super();
    this.#connection = new Connection(
      (message) => this.#onMessage(message),
      (connected) => {
        this.#connected = connected;
        // An answer the old socket owed will not come.
        if (!connected) {
          this.#detailsPending.clear();
          this.#landingPending.clear();
        }
        this.requestUpdate();
      },
    );
    this.#claimsPane = new ClaimsPane({
      command: (command, busyKey) => this.#command(command, busyKey),
      ask: (claimId) => {
        if (this.#showClaims) {
          this.#connection.send({
            type: "claims",
            ...(claimId ? { claimId } : {}),
          });
        }
      },
      send: (text, claimId) => this.#feedbackFrom(text, claimId),
      update: () => this.requestUpdate(),
      drafts: this.#drafts,
      busy: this.#busy,
    });
    this.#restoring = this.#savedView();
    if (this.#restoring) {
      this.#showNew = this.#restoring.showNew;
      this.#showArchived = this.#restoring.showArchived;
      this.#showFeedback = this.#restoring.showFeedback;
    }
    const provider = this.#drafts.get("new:provider");
    if (PROVIDER_IDS.includes(provider as ProviderId)) {
      this.#newProvider = provider as ProviderId;
    }
    const profile = this.#drafts.get(`new:profile:${provider ?? "claude"}`);
    if (typeof profile === "string") this.#newProfile = profile;
    // A change of a select or a radio button may come without an input event.
    for (const type of ["input", "change"]) {
      this.addEventListener(type, (event) => this.#recordDraft(event));
    }
    // What a panel's frame says: its height, that it is ready for the theme,
    // and what it gives to send.
    addEventListener("message", (event) => this.#panelMessage(event));
    addEventListener("pagehide", () => this.#saveView());
    document.addEventListener("visibilitychange", () => {
      // A phone may drop a hidden page without another word.
      if (document.visibilityState === "hidden") this.#saveView();
      // Seen again: the open session is read, and its row says so.
      else this.requestUpdate();
    });
    addEventListener("hashchange", () => this.#route());
    // A phone's selection handles fire this as well as a mouse's drag.
    document.addEventListener("selectionchange", () => this.#onSelection());
    // A press anywhere but the dots closes the bubble a tap opened.
    document.addEventListener("pointerdown", (event) => {
      if (
        this.#peekDot !== null &&
        !(event.target as Element | null)?.closest?.(".under-dots")
      ) {
        this.#peekDot = null;
        this.requestUpdate();
      }
    }, true);
    this.addEventListener("need-older", () => this.#loadOlder());
    this.addEventListener("refill-bus", () => {
      const sessionId = this.#currentId;
      if (sessionId) this.#command({ kind: "refill-bus-budget", sessionId });
    });
    this.addEventListener("mark-message", (event) => {
      const { seq, label } = (event as CustomEvent).detail;
      if (this.#currentId) this.#markMessage(this.#currentId, seq, label);
    });
    this.addEventListener("keep-message", (event) => {
      const { seq, text } = (event as CustomEvent).detail;
      if (this.#currentId) this.#keep(this.#currentId, text, seq);
    });
    this.addEventListener("vet-bus", (event) => {
      const sessionId = this.#currentId;
      const { messageId, allow } = (event as CustomEvent).detail;
      if (sessionId) {
        this.#command({ kind: "vet-bus-message", sessionId, messageId, allow });
      }
    });
    this.addEventListener("open-subagent", (event) => {
      const { id, title } = (event as CustomEvent).detail;
      if (this.#currentId) this.#showSubagent(this.#currentId, id, title);
    });
    // Cmd- or Ctrl-Return sends from any box on the page.
    this.addEventListener("keydown", sendOnChord);
    // Every other key: the shortcuts, and Esc.
    addEventListener("keydown", (event) => this.#onKey(event));
    // The Mac app's File menu: ⌘N there opens the quick router.
    addEventListener("helm-route", () => this.#openQuickRoute());
    // A device a keyboard has driven shows keycaps even on a touch screen.
    if (stored(KEYBOARD_KEY) !== null) {
      document.documentElement.dataset.keyboard = "";
    }
    setTimeout(() => this.#startNudge(), NUDGE_DELAY_MS);
    // A demo hushes every chime; its banner turns to "Demo over?" on time.
    this.#sounds.hushed = () => this.#quiet.demo !== null;
    // The Mac app's notification actions: Snooze and End quiet, the user's
    // own taps (apps/macos).
    addEventListener("helm-quiet", (event) => {
      const detail = (event as CustomEvent<QuietAction>).detail;
      if (detail?.action === "end") this.#setQuiet(null);
      else if (detail?.action === "snooze") this.#snoozeQuiet(detail.minutes);
    });
    // A mark crossing its 24 hours folds on time, not at the next update,
    // in the overview or behind the chat's drawer.
    setInterval(() => {
      const id = this.#currentId;
      if (
        id && document.visibilityState === "visible" &&
        (this.#overviews.get(id)?.marks.length ?? 0) > 0
      ) this.requestUpdate();
    }, 60_000);
  }

  protected override createRenderRoot() {
    return this;
  }

  /**
   * How many things wait for the human in Claims, on the header itself. It
   * opens the queue. Not drawn when nothing waits, so the header's one row
   * is no fuller than it was.
   */
  #claimsNext(): TemplateResult | typeof nothing {
    const waiting = this.#claims?.next ?? 0;
    if (waiting === 0) return nothing;
    return html`
      <button
        class="icon-button claims-next"
        title="${tip(`${waiting} waiting for you in Claims`, "go-claims")}"
        aria-label="Claims: ${waiting} waiting for you"
        @click="${() => {
          this.#claimsPane.showNext();
          location.hash = "#/claims";
          this.requestUpdate();
        }}"
      >
        ${icon("check")}
        <span class="held-count">${waiting > 99 ? "99+" : waiting}</span>
      </button>
    `;
  }

  /**
   * The sidebar's top-level rows, grouped and sorted as this browser chose
   * (`rail-order.ts`). Needs you is above, its items transcluded: each
   * is here too, in its place.
   */
  #railSections(
    roots: SessionRecord[],
    spawned: Map<string, SessionRecord[]>,
    row: (
      session: SessionRecord,
      depth?: number,
      named?: boolean,
    ) => TemplateResult,
  ): TemplateResult[] {
    const now = Date.now();
    const below = (session: SessionRecord) =>
      workingBelow(session.id, (id) => spawned.get(id) ?? []);
    return railSections(
      roots,
      this.#railView,
      (session) => intentionBucket(session, below(session), now),
      // At work first; those only waiting on something outside after them.
      (session) =>
        !!session.wait && session.status !== "working" && !below(session),
    ).map((section) =>
      html`
        <section class="${this.#railView.group === "state"
          ? `intentions ${section.key}`
          : this.#railView.group} ${section.notes ? "notes" : ""}">
          ${section.label
            ? html`<h2 title="${section.title ?? nothing}">${
              section.notes ? notesMark() : nothing
            }${section.label}</h2>`
            : nothing}
          ${section.rows.map((session) => row(session, 0, section.named))}
        </section>
      `
    );
  }

  /** Sets how the sidebar groups and sorts, and keeps it in this browser. */
  #setRailView(view: Partial<RailView>): void {
    this.#railView = { ...this.#railView, ...view };
    saveView(this.#railView);
    this.requestUpdate();
  }

  /** The small control over the grouped rows: how they are grouped, sorted. */
  #railViewControl(): TemplateResult {
    const key = "rail-view";
    const { group, sort } = this.#railView;
    const items = (): MenuItem[] => [
      { kind: "heading", label: "Group" },
      ...RAIL_GROUPS.map((each): MenuItem => ({
        kind: "action",
        label: GROUP_LABEL[each],
        checked: each === group,
        run: () => this.#setRailView({ group: each }),
        ...(each === nextGroup(group)
          ? { shortcut: "cycle-grouping" as const }
          : {}),
      })),
      { kind: "separator" },
      { kind: "heading", label: "Sort" },
      ...RAIL_SORTS.map((each): MenuItem => ({
        kind: "action",
        label: SORT_LABEL[each],
        checked: each === sort,
        run: () => this.#setRailView({ sort: each }),
      })),
    ];
    return html`
      <div class="rail-view ${group === "none" ? "flat" : ""}">
        <button
          class="plain rail-view-button"
          title="${tip(
            `Grouped ${GROUP_LABEL[group].toLowerCase()}, sorted by ${
              SORT_LABEL[sort].toLowerCase()
            }. Change`,
            "cycle-grouping",
          )}"
          aria-label="Group and sort the list"
          aria-haspopup="menu"
          aria-expanded="${this.#menuFor === key}"
          @click="${(event: Event) => {
            const button = event.currentTarget as HTMLElement;
            if (this.#menu()?.justClosed(key)) return;
            this.#showMenu(
              items(),
              button.getBoundingClientRect(),
              key,
              "Group and sort",
              button,
            );
          }}"
        >${GROUP_SHORT[group]} · ${SORT_SHORT[sort]}<svg
          viewBox="0 0 10 10"
          width="8"
          height="8"
          aria-hidden="true"
        ><path
          d="M2 3.5l3 3 3-3"
          fill="none"
          stroke="currentColor"
          stroke-width="1.5"
        /></svg></button>
      </div>
    `;
  }

  #headerMore(): TemplateResult {
    const key = "header";
    const waiting = this.#claims?.next ?? 0;
    return html`
      <button
        class="icon-button header-more"
        title="${waiting > 0
          ? `More: Claims (${waiting} waiting), sounds, link`
          : "More: Claims, sounds, link"}"
        aria-label="More"
        aria-haspopup="menu"
        aria-expanded="${this.#menuFor === key}"
        @click="${(event: Event) => {
          const button = event.currentTarget as HTMLElement;
          if (this.#menu()?.justClosed(key)) return;
          this.#showMenu(
            headerMenu({
              claimsWaiting: waiting,
              sounds: this.#sounds.enabled,
              openClaims: () => location.hash = "#/claims",
              openDreams: () => location.hash = "#/dreams",
              openAllowed: () => location.hash = "#/allowed",
              ...(this.#description?.browser
                ? { openBrowser: () => location.hash = "#/browser" }
                : {}),
              dreamsProposed: (this.#description?.dreams ?? []).filter((d) =>
                d.status === "proposed"
              ).length,
              toggleSounds: () =>
                this.#sounds.toggle(),
              openRunning: () => this.#openRunning(),
              running: this.#runningCount(),
              openSpend: () => this.#openSpend(),
              quiet: this.#quiet.demo !== null,
              toggleQuiet: () => {
                if (this.#quiet.demo) this.#setQuiet(null);
                else this.#quietSheet = true;
                this.requestUpdate();
              },
              ...(this.#keepAwake
                ? {
                  keepAwake: this.#keepAwake,
                  toggleKeepAwake: () =>
                    void this.#command({
                      kind: "set-keep-awake",
                      on: !this.#keepAwake?.on,
                    }),
                }
                : {}),
              showShortcuts: () => this.#toggleHelp(true),
              copyLink: () => this.#copy(location.href, "the link"),
              openInBrowser: inAppWindow()
                ? () => openInBrowser(location.href)
                : undefined,
            }),
            button.getBoundingClientRect(),
            key,
            "More",
            button,
          );
        }}"
      >
        ${icon("more")}
      </button>
    `;
  }

  // State from the server

  #onMessage(message: ServerMessage): void {
    // Only the reload is left for this page to do.
    if (this.#reloading) return;
    switch (message.type) {
      case "version":
        // helm rebuilt the page without restarting. Not mid-demo.
        if (!this.#outdated(message.version)) return;
        if (this.#quiet.demo) this.#reloadOwed = true;
        else this.#reload();
        return;
      case "load":
        this.#load = message.load;
        break;
      case "keep-awake":
        this.#keepAwake = message.keepAwake;
        break;
      case "remote-cpu":
        this.#remoteCpu = message.remotes;
        break;
      case "quiet":
        this.#quiet = message.quiet;
        this.#quietAlerts.set(this.#quiet);
        if (!this.#quiet.demo && this.#reloadOwed) {
          this.#reload();
          return;
        }
        break;
      case "hello": {
        // A server on different code than this page: load the new page.
        if (this.#outdated(message.version)) {
          this.#reload();
          return;
        }
        this.#loaded = true;
        this.#user = message.user;
        this.#onThisMachine = message.onThisMachine === true;
        this.#description = message.description;
        this.#sessions = new Map(message.sessions.map((s) => [s.id, s]));
        this.#held = new Map();
        for (const act of message.held) {
          this.#held.set(act.sessionId, [
            ...(this.#held.get(act.sessionId) ?? []),
            act,
          ]);
        }
        this.#panels = new Map();
        for (const panel of message.panels) {
          this.#panels.set(panel.sessionId, [
            ...(this.#panels.get(panel.sessionId) ?? []),
            panel,
          ]);
        }
        this.#limits = message.limits;
        this.#watchResets();
        this.#update = message.update;
        this.#checkout = message.description.checkout ?? null;
        this.#redCi = message.description.redCi ?? { cards: [], off: [] };
        this.#quiet = message.description.quiet ?? NOT_QUIET;
        this.#quietAlerts.set(this.#quiet);
        this.#load = message.description.load ?? null;
        this.#keepAwake = message.description.keepAwake ?? null;
        this.#remoteCpu = message.description.remoteCpu ?? [];
        this.#directoryAsked = "";
        this.#claims = message.claims;
        // What it held may be from before the connection dropped.
        this.#claimsPane.snapshot = null;
        this.#route(true);
        this.#restoreView();
        this.#resumeOutbox();
        this.#askDetails();
        this.#askLanding();
        break;
      }
      case "claims":
        this.#claims = message.summary;
        this.#claimsPane.summarized(message.summary);
        break;
      case "claims-snapshot":
        this.#claims = message.snapshot.summary;
        this.#claimsPane.snapshot = message.snapshot;
        break;
      case "update":
        this.#update = message.update;
        this.#fixPressed = null;
        break;
      case "checkout":
        this.#checkout = message.checkout;
        break;
      case "red-ci":
        // A break newly offered chimes, as a session coming to need you does.
        for (const repo of newlyRed(this.#redCi, message.redCi)) {
          this.#sounds.needs(`red-ci:${repo}`);
        }
        this.#redCi = message.redCi;
        break;
      case "folder-chosen":
        this.#choosingFolder = false;
        if (message.path) this.#useFolder(message.path);
        break;
      case "directory":
        if (message.cwd !== this.#directoryAsked) break;
        this.#directoryAnswered = true;
        this.#folderSuggestions = message.suggestions ?? [];
        if (message.info?.linkedWorktree && message.info.repoRoot) {
          // The form never starts a session in a linked worktree: it
          // offers the repository, which can make one of its own.
          this.#folderNote = `${message.info.dir} is a linked worktree, ` +
            `so this starts from its repository, ${message.info.repoRoot}.`;
          this.#drafts.set("new:cwd", message.info.repoRoot);
          // Back to the list, where the repository is, if it is there.
          this.#otherFolder = false;
          this.#directory = null;
        } else {
          this.#directory = message.info;
        }
        break;
      case "session": {
        const known = this.#sessions.get(message.session.id);
        const before = known?.status;
        // Live, unlike the statuses `hello` hands over: these may chime.
        // A parked one does not: what is new enough unparks it first. Nor
        // one waiting on something of its own.
        if (!quiet(message.session)) {
          this.#sounds.observe(
            message.session.id,
            before,
            message.session.status,
            { before: known?.asks, after: message.session.asks },
            lifecycleChime(
              known !== undefined,
              known?.lifecycle,
              message.session.lifecycle,
            ),
          );
        }
        this.#sessions.set(message.session.id, message.session);
        // A turn that ended may have opened or pushed to a pull request.
        if (
          message.session.id === this.#currentId &&
          (before === "working" || before === "waiting") &&
          message.session.status !== "working" &&
          message.session.status !== "waiting"
        ) {
          this.#askDetails(true);
          this.#askLanding(true);
        }
        break;
      }
      case "burn":
        this.#spend = message.report;
        break;
      case "details":
        this.#details.set(message.details.sessionId, message.details);
        this.#detailsPending.delete(message.details.sessionId);
        break;
      case "overview":
        this.#overviews.set(message.overview.sessionId, message.overview);
        break;
      case "landing":
        this.#landing.set(message.landing.sessionId, message.landing);
        this.#landingPending.delete(message.landing.sessionId);
        break;
      case "held":
        this.#held.set(message.sessionId, message.held);
        break;
      case "panels": {
        // What the tab kept for a panel that is closed goes with it.
        const open = new Set(message.panels.map((panel) => panel.id));
        for (const panel of this.#panels.get(message.sessionId) ?? []) {
          if (!open.has(panel.id)) this.#drafts.clear(`panel:${panel.id}:`);
        }
        this.#panels.set(message.sessionId, message.panels);
        break;
      }
      case "limits":
        this.#limits = message.limits;
        this.#watchResets();
        break;
      case "models":
        if (this.#description) {
          this.#description.models[message.profile] = message.models;
        }
        break;
      case "machines":
        if (this.#description) this.#description.machines = message.machines;
        break;
      case "templates":
        if (this.#description) {
          this.#description.templates = message.templates;
        }
        break;
      case "dreams":
        if (this.#description) this.#description.dreams = message.dreams;
        break;
      case "allow-rules":
        if (this.#description) this.#description.allowRules = message.rules;
        break;
      case "teams":
        if (this.#description) this.#description.teams = message.teams;
        break;
      case "spare-offers":
        if (this.#description) {
          this.#description.spareOffers = message.offers;
          this.#description.spareOfferNever = message.never;
        }
        break;
      case "spare-runs":
        if (this.#description) {
          this.#description.spareRuns = message.runs;
          this.#description.spareAuto = message.auto;
        }
        break;
      case "template-suggestions":
        if (this.#description) {
          this.#description.suggestions = message.suggestions;
        }
        break;
      case "account":
        if (this.#description) {
          this.#description.accounts[message.profile] = message.account;
        }
        break;
      case "paused":
        for (const provider of this.#description?.providers ?? []) {
          const paused = provider.profiles.filter((profile) =>
            message.profiles.includes(profile)
          );
          if (paused.length > 0) provider.pausedProfiles = paused;
          else delete provider.pausedProfiles;
        }
        break;
      case "login":
        if (this.#description) {
          const out = this.#description.signedOut.filter((profile) =>
            profile !== message.profile
          );
          this.#description.signedOut = message.signedIn
            ? out
            : [...out, message.profile];
        }
        break;
      case "event":
        if (message.event.sessionId !== this.#currentId) return;
        if (!this.#transcript?.add([message.event], true)) this.#follow();
        this.#views().forEach((view) => view.refresh());
        this.#repaintOverview();
        return;
      case "events": {
        if (message.sessionId !== this.#currentId) return;
        if (message.reset || !this.#transcript) {
          this.#transcript = new Transcript();
          this.#transcript.sessionId = message.sessionId;
          this.#transcript.add(message.events);
          // An answer that follows on from a seq does not say.
          this.#transcript.hasMoreBefore = message.hasMoreBefore ??
            this.#transcript.firstSeq > 1;
          const places = this.#restoring?.places;
          this.#restoring = null;
          this.updateComplete.then(() => {
            this.#views().forEach((view, index) =>
              view.show(
                this.#transcript,
                index === 0 ? MAIN_SCOPE : this.#subagent?.id ?? MAIN_SCOPE,
              )
            );
            if (places) {
              this.#views().forEach((view, index) => {
                if (places[index]) view.restore(places[index]);
              });
            }
          });
          this.#reachSubagent();
        } else {
          this.#transcript.add(message.events);
          this.#views().forEach((view) => view.refresh());
        }
        break;
      }
      case "older": {
        this.#loadingOlder = false;
        if (message.sessionId !== this.#currentId || !this.#transcript) return;
        this.#transcript.hasMoreBefore = message.hasMoreBefore;
        this.#transcript.add(message.events);
        this.#views()[0]?.olderArrived();
        this.#views()[1]?.refresh();
        this.#reachSubagent();
        // The overlay says whether it is still loading back.
        if (this.#subagent) this.requestUpdate();
        return;
      }
      case "receipt":
        return;
      case "error":
        this.#fixPressed = null;
        this.#fail(message.message);
        return;
    }
    this.#observeNeeds(message.type === "hello");
    this.requestUpdate();
  }

  /**
   * Tells the grace period who waits on the human now. What a page is
   * handed when it connects has waited already, and counts at once.
   */
  #observeNeeds(connected: boolean): void {
    const needing: string[] = [];
    for (const session of this.#sessions.values()) {
      if (waitsOnYou(session, this.#heldCount(session))) {
        needing.push(session.id);
      }
    }
    this.#grace.observe(needing, connected);
  }

  #views(): TranscriptView[] {
    return [...this.querySelectorAll<TranscriptView>("helm-transcript")];
  }

  /** Says in the tab what the page is on, and how much waits on the human. */
  #showTab(): void {
    // Mid-demo the tab shows no count to the room.
    const held = this.#quiet.demo ? 0 : waitingCount(
      [...this.#sessions.values()].filter((session) =>
        this.#grace.settled(session.id)
      ),
      (id) => this.#held.get(id)?.length ?? 0,
    ) + redWaiting(this.#redCi).length;
    const session = this.#currentId
      ? this.#sessions.get(this.#currentId)
      : undefined;
    this.#tab.show(
      session
        ? { kind: "session", title: session.title }
        : this.#showNew
        ? { kind: "new" }
        : { kind: "list" },
      held,
    );
  }

  /** Asks the server for the open session from where this page stands. */
  #follow(): void {
    if (!this.#currentId) return;
    this.#connection.send({
      type: "open",
      sessionId: this.#currentId,
      afterSeq: this.#transcript
        ? this.#transcript.lastSeq
        : this.#restoring && this.#restoring.firstSeq > 0
        ? this.#restoring.firstSeq - 1
        : undefined,
    });
  }

  #route(reconnected = false): void {
    const quiet = this.#quietOpen;
    this.#quietOpen = false;
    const place = parsePlace(location.hash);
    const id = place && this.#sessions.has(place.sessionId)
      ? place.sessionId
      : null;
    const subagentId = id ? place?.subagentId ?? null : null;
    const opened = subagentId !== (this.#subagent?.id ?? null);
    if (id !== this.#currentId || opened) {
      this.#subagent = id && subagentId
        ? this.#openSubagentFor(id, subagentId)
        : null;
    }
    if (id && (id !== this.#currentId || opened)) {
      this.#revealInRail(id, subagentId);
    }
    if (id !== this.#currentId) {
      this.#currentId = id;
      this.#keptUnread = null;
      this.#transcript = null;
      this.#renaming = false;
      if (id) {
        this.#showNew = false;
        this.#focusComposer = !quiet;
        this.#follow();
        this.#askDetails();
        this.#askLanding();
      } else {
        this.#connection.send({ type: "close" });
      }
    } else if (reconnected) {
      this.#follow();
    } else if (opened) {
      this.#reachSubagent();
    }
    const showClaims = !id && location.hash === "#/claims";
    if (showClaims && (!this.#showClaims || reconnected)) {
      this.#showNew = false;
      this.#connection.send({ type: "claims" });
    }
    this.#showClaims = showClaims;
    const showDreams = !id && location.hash === "#/dreams";
    if (showDreams && !this.#showDreams) this.#showNew = false;
    this.#showDreams = showDreams;
    const showAllowed = !id && location.hash === "#/allowed";
    if (showAllowed && !this.#showAllowed) this.#showNew = false;
    this.#showAllowed = showAllowed;
    const showBrowser = !id && location.hash === "#/browser";
    if (showBrowser && !this.#showBrowser) this.#showNew = false;
    this.#showBrowser = showBrowser;
    if (
      !id && !showClaims && !showDreams && !showAllowed && !showBrowser &&
      this.#loaded &&
      this.#sessions.size === 0
    ) this.#showNew = true;
    this.requestUpdate();
  }

  /**
   * Loads back until the open sub-agent's start is held. One picked in the
   * sidebar may have run long before the newest events a session opens with.
   */
  #reachSubagent(): void {
    const seq = this.#subagent?.seq;
    const transcript = this.#transcript;
    if (seq === undefined || !transcript?.hasMoreBefore) return;
    if (transcript.firstSeq > seq) this.#loadOlder();
  }

  /**
   * Opens the sidebar's rows above what the page now shows, so a session or
   * sub-agent reached by its address is in view under them.
   */
  #revealInRail(sessionId: string, subagentId: string | null): void {
    const above = sessionAncestors(
      (id) => this.#sessions.get(id)?.parentId,
      sessionId,
    );
    for (const id of above) this.#rail.open(id);
    if (subagentId === null) return;
    const agents = this.#sessions.get(sessionId)?.subagents ?? [];
    this.#rail.open(sessionId);
    for (const agent of ancestors(agents, subagentId)) {
      this.#rail.open(agent.id);
    }
  }

  /** What the overlay needs of a sub-agent the address names. */
  #openSubagentFor(sessionId: string, id: string): OpenSubagent {
    const agent = this.#sessions.get(sessionId)?.subagents.find((each) =>
      each.id === id
    );
    return {
      id,
      title: agent?.description ?? this.#subagentTitles.get(id) ?? "",
      seq: agent?.seq,
    };
  }

  /**
   * Shows a sub-agent over its session, or with null the session itself, by
   * the address, so that Back returns to what was shown before.
   */
  #showSubagent(sessionId: string, id: string | null, title?: string): void {
    if (id !== null && title) this.#subagentTitles.set(id, title);
    const hash = placeHash(sessionId, id);
    if (location.hash !== hash) location.hash = hash;
  }

  /**
   * A sub-agent picked in the sidebar: opens it, with its session under it.
   * Picked again while it is open, it closes, back to the session.
   */
  #openSubagent(sessionId: string, node: RailNode): void {
    const open = this.#currentId === sessionId &&
      this.#subagent?.id === node.agent.id;
    this.#showSubagent(sessionId, open ? null : node.agent.id);
  }

  /** Where the page stands, for the sidebar to mark. */
  #place(): Place | null {
    return this.#currentId
      ? { sessionId: this.#currentId, subagentId: this.#subagent?.id ?? null }
      : null;
  }

  /**
   * Asks for the open session's details, if the rail is there to show them.
   * Unless `fresh`, helm may answer with what it found a moment ago.
   */
  #askDetails(fresh = false): void {
    const id = this.#currentId;
    if (!id || !this.#detailsRail.open || !this.#connected) return;
    this.#detailsPending.add(id);
    this.#connection.send({ type: "details", sessionId: id, fresh });
    this.requestUpdate();
  }

  /**
   * The overview draws the open session's streaming words from its
   * transcript, which a live event changes without anything else on the page
   * changing: without this, the overview caught up only when some other
   * message happened to arrive, and a reply streamed in irregular jumps. At
   * most one paint per OVERVIEW_PAINT_MS, the last event always drawn.
   */
  #overviewPaint: ReturnType<typeof setTimeout> | null = null;
  #repaintOverview(): void {
    const id = this.#currentId;
    if (!id || this.#viewChoice.of(id) !== "overview") return;
    if (this.#overviewPaint !== null) return;
    this.#overviewPaint = setTimeout(() => {
      this.#overviewPaint = null;
      this.requestUpdate();
    }, OVERVIEW_PAINT_MS);
  }

  /**
   * Asks where the open session's family stands in git, if its overview is
   * showing. Unless `fresh`, helm may answer with what it found a moment ago.
   */
  #askLanding(fresh = false): void {
    const id = this.#currentId;
    if (!id || this.#viewChoice.of(id) !== "overview" || !this.#connected) {
      return;
    }
    // Notes have no commits or pull requests to land.
    if (this.#sessions.get(id)?.kind === "notes") return;
    this.#landingPending.add(id);
    this.#connection.send({ type: "landing", sessionId: id, fresh });
    this.requestUpdate();
  }

  #setView(sessionId: string, view: SessionView): void {
    this.#viewChoice.set(sessionId, view);
    if (view === "overview") this.#askLanding();
    this.requestUpdate();
    if (view === "chat") {
      this.updateComplete.then(() => this.#views()[0]?.scrollToEnd());
    }
  }

  #markMessage(sessionId: string, seq: number, label: string): void {
    this.#command({ kind: "mark-message", sessionId, seq, label, op: "mark" });
  }

  /** Keeps words of a notes session's on its Keepers list. */
  async #keep(sessionId: string, text: string, seq?: number): Promise<void> {
    const receipt = await this.#command({
      kind: "keep",
      sessionId,
      text,
      ...(seq === undefined ? {} : { seq }),
    }, `keep:${sessionId}`);
    if (receipt.status === "succeeded") this.#note("Kept on the overview");
  }

  /** Keeps the selected words, from the chat or a card. */
  #keepSelected(): void {
    const spot = this.#selected;
    if (!spot) return;
    this.#keep(spot.sessionId, spot.quote, spot.seq);
    this.#selected = null;
    if (this.#selectionTimer) clearTimeout(this.#selectionTimer);
    this.#selectionTimer = null;
    document.getSelection()?.removeAllRanges();
    this.requestUpdate();
  }

  /** Opens claims' add box with a locked assumption's words beside it. */
  #claimFrom(assumption: OverviewAssumption): void {
    this.#claimsPane.startFrom(assumption.text);
    location.hash = "#/claims";
  }

  // Keyboard shortcuts (see shortcuts.ts and docs/keyboard-shortcuts.md)

  /** The page's one handler for shortcut keys and Esc. */
  #onKey(event: KeyboardEvent): void {
    // A menu, a bubble, a held card or a field handled it already.
    if (event.defaultPrevented) return;
    // ⌘K opens the switcher from anywhere, even a text box.
    if (!event.repeat && isSwitchKey(event, MAC)) {
      event.preventDefault();
      this.#usedKeyboard();
      this.#openSwitcher();
      return;
    }
    // ⌘J (and ⌘N where the page gets it) opens the quick router.
    if (!event.repeat && isRouteKey(event, MAC)) {
      event.preventDefault();
      this.#usedKeyboard();
      this.#openQuickRoute();
      return;
    }
    const scopes = new Set<"page" | "session" | "claims">(["page"]);
    if (this.#currentId) scopes.add("session");
    else if (this.#showClaims && this.#claimsPane.onNext()) {
      scopes.add("claims");
    }
    const result = match({
      pending: this.#pendingKey,
      typing: isTyping(document.activeElement as HTMLElement | null),
      scopes,
      now: Date.now(),
    }, event);
    const wasPending = this.#pendingKey !== null;
    // Whatever comes after a sequence's first key ends it.
    if (wasPending && !(result && "pending" in result)) this.#setPending(null);
    if (!result) return;
    if ("pending" in result) {
      event.preventDefault();
      this.#usedKeyboard();
      this.#setPending(result.pending);
      return;
    }
    if ("escape" in result) {
      if (wasPending || this.#escape()) event.preventDefault();
      return;
    }
    const binding = this.#bindings[result.run];
    if (!binding.enabled()) return;
    event.preventDefault();
    this.#usedKeyboard();
    binding.run();
    this.requestUpdate();
  }

  /**
   * A shortcut worked from a keyboard: from now on this device shows
   * keycaps, even if it has a touch screen (an iPad with a keyboard).
   */
  #usedKeyboard(): void {
    const root = document.documentElement;
    if (root.dataset.keyboard !== undefined) return;
    root.dataset.keyboard = "";
    store(KEYBOARD_KEY, "1");
  }

  /**
   * Shows the first-run tip, on a device with a fine pointer (one that has
   * a keyboard), on the first few loads until it is closed or `?` used.
   */
  #startNudge(): void {
    if (this.#showHelp || !matchMedia("(pointer: fine)").matches) return;
    const state = nudge(stored(NUDGE_KEY));
    if (!state.show) return;
    store(NUDGE_KEY, state.store);
    this.#nudging = true;
    this.requestUpdate();
    setTimeout(() => {
      this.#nudging = false;
      this.requestUpdate();
    }, NUDGE_SHOW_MS);
  }

  /** The tip has done its job, or was closed: it does not come back. */
  #endNudge(): void {
    store(NUDGE_KEY, "done");
    if (!this.#nudging) return;
    this.#nudging = false;
    this.requestUpdate();
  }

  #setPending(key: string | null): void {
    clearTimeout(this.#pendingTimer);
    this.#pendingKey = key === null ? null : { key, at: Date.now() };
    if (key !== null) {
      this.#pendingTimer = setTimeout(
        () => this.#setPending(null),
        SEQUENCE_MS,
      );
    }
    this.requestUpdate();
  }

  /** Closes the topmost thing Esc closes; whether there was one. */
  #escape(): boolean {
    const fullScreen = () =>
      [...this.#expandedHeld].filter((key) => key.startsWith("fullscreen:"));
    const typingIn = () => {
      const active = document.activeElement as HTMLElement | null;
      return isTyping(active) ? active : null;
    };
    const closed = escape({
      help: {
        open: () => this.#showHelp,
        close: () => this.#showHelp = false,
      },
      // A panel shown full screen goes back in place.
      "fullscreen-panel": {
        open: () => fullScreen().length > 0,
        close: () => {
          for (const key of fullScreen()) this.#expandedHeld.delete(key);
        },
      },
      "directory-dialog": {
        open: () => this.#dirDialog !== null,
        close: () => this.#closeDirDialog(),
      },
      running: {
        open: () => this.#showRunning,
        close: () => this.#showRunning = false,
      },
      spend: {
        open: () => this.#showSpend,
        close: () => this.#showSpend = false,
      },
      "archive-family-dialog": {
        open: () => this.#archiveFamilyFor !== null,
        close: () => this.#archiveFamilyFor = null,
      },
      "interrupt-dialog": {
        open: () => this.#interruptFor !== null,
        close: () => {
          this.#interruptFor = null;
          this.#interruptError = null;
        },
      },
      // In one press, even from its box: the draft is kept.
      feedback: {
        open: () => this.#showFeedback,
        close: () => {
          this.#showFeedback = false;
          this.#feedbackError = null;
        },
      },
      // Out of the box, the draft kept, to the card or pane it is in, so the
      // next key is a shortcut and Tab goes on from there.
      "text-box": {
        open: () => typingIn() !== null,
        close: () => {
          const box = typingIn()!;
          const home = box.closest<HTMLElement>(
            ".held, .overlay-panel, main, nav",
          );
          box.blur();
          if (!home) return;
          if (!home.hasAttribute("tabindex")) home.tabIndex = -1;
          home.focus({ preventScroll: true });
        },
      },
      subagent: {
        open: () => this.#subagent !== null && this.#currentId !== null,
        close: () => this.#showSubagent(this.#currentId!, null),
      },
      "details-rail": {
        open: () =>
          this.#currentId !== null && this.#detailsRail.open &&
          innerWidth < RAIL_BESIDE_MIN_WIDTH,
        close: () => this.#detailsRail.toggle(),
      },
      "new-session": {
        open: () => this.#showNew && this.#sessions.size > 0,
        close: () => this.#showNew = false,
      },
    });
    if (closed) this.requestUpdate();
    return closed;
  }

  /** The ids of the sidebar's session rows as shown, top to bottom. */
  #rowIds(selector = ".sidebar a.session-row"): string[] {
    // A session in Needs you is in the tree too: count it once, first seen.
    return [
      ...new Set(
        [...this.querySelectorAll<HTMLAnchorElement>(selector)]
          .map((row) => row.getAttribute("href")?.replace(/^#\/s\//, "") ?? ""),
      ),
    ].filter((id) => this.#sessions.has(id));
  }

  /** Opens a session from a shortcut, leaving the keys to the page. */
  #openByKey(id: string | null): void {
    if (id === null) return;
    const hash = `#/s/${id}`;
    if (location.hash === hash) return;
    this.#quietOpen = true;
    location.hash = hash;
  }

  /** Focuses a session's row in the sidebar, or the first row. */
  #focusRow(selector: string, id: string | null): boolean {
    const rows = [...this.querySelectorAll<HTMLAnchorElement>(selector)];
    const row =
      rows.find((each) => each.getAttribute("href") === `#/s/${id}`) ??
        rows[0];
    if (!row) return false;
    row.focus();
    row.scrollIntoView({ block: "nearest" });
    return true;
  }

  /** Sessions that need the user, as the sidebar lists them. */
  #needingIds(): string[] {
    return this.#rowIds(".sidebar .needs-you a.session-row:not(.child)");
  }

  /**
   * Unread sessions as the sidebar lists them, outside Needs you: not
   * archived or parked, and no child whose parent is in view, as its words go to the
   * parent. Folded children have no row; unfolded ones are `.child` rows.
   */
  #unreadIds(): string[] {
    return this.#rowIds(".sidebar a.session-row:not(.child)").filter((id) => {
      const session = this.#sessions.get(id)!;
      return session.unread && !session.archived && !quiet(session);
    });
  }

  /**
   * Opens the open session's menu from a key, under its row when the
   * sidebar shows it, else under the title; with `submenu` open at once.
   */
  #menuByKey(submenu?: string): void {
    const session = this.#sessions.get(this.#currentId!);
    if (!session) return;
    const row = [
      ...this.querySelectorAll<HTMLElement>(".sidebar a.session-row"),
    ].find((each) =>
      each.getAttribute("href") === `#/s/${session.id}` &&
      each.getBoundingClientRect().width > 0
    );
    const opener = row ??
      this.querySelector<HTMLElement>(".pane.session .pane-head h1") ??
      this.querySelector<HTMLElement>(".pane.session .pane-head");
    if (!opener) return;
    this.#openSessionMenu(
      session,
      opener.getBoundingClientRect(),
      opener,
      submenu,
    );
  }

  /** The open session, when it is one a read-state key may mark. */
  #markable(): SessionRecord | null {
    const session = this.#currentId
      ? this.#sessions.get(this.#currentId)
      : undefined;
    if (!session || session.role === "claims" || session.archived) return null;
    return session;
  }

  /**
   * Marks the open session read, unread or done from a key, with a toast
   * whose Undo (and `z`) puts back what it was. Done is put back by
   * marking it unread, which brings its question back.
   */
  #markByKey(state: "read" | "unread" | "done"): void {
    const session = this.#markable();
    if (!session) return;
    const wasUnread = this.#keptUnread === session.id ||
      (session.unread && !this.#looking(session));
    this.#setRead(session, state);
    const back = state === "done"
      ? "unread"
      : state === "read"
      ? (wasUnread ? "unread" : null)
      : (wasUnread ? null : "read");
    const said = state === "done" ? "done" : state;
    this.#note(
      `Marked ${session.title} ${said}`,
      back === null ? null : {
        label: "Undo",
        run: () => {
          clearTimeout(this.#noticeTimer);
          this.#notice = null;
          this.#noticeAction = null;
          this.#setRead(session, back);
          this.requestUpdate();
        },
      },
    );
  }

  /** The id of the session row that has the keyboard's focus. */
  #focusedRowId(): string | null {
    const active = document.activeElement as Element | null;
    if (!active?.matches?.(".sidebar a.session-row")) return null;
    const id = active.getAttribute("href")?.replace(/^#\/s\//, "") ?? "";
    return this.#sessions.has(id) ? id : null;
  }

  /** Whether a session's row has anything under it to fold. */
  #hasUnder(id: string): boolean {
    const session = this.#sessions.get(id);
    if (!session) return false;
    return this.#railOf(session).nodes.length > 0 ||
      [...this.#sessions.values()].some((each) => each.parentId === id);
  }

  /** Folds or unfolds what is under a row; with null, toggles it. */
  #foldRow(id: string, open: boolean | null): void {
    if (open === null || this.#rail.isOpen(id) !== open) this.#rail.toggle(id);
    this.requestUpdate();
  }

  /** The open session's answer bar button that carries a key, if live. */
  #barButton(key: "y" | "x"): HTMLButtonElement | null {
    return this.querySelector<HTMLButtonElement>(
      `.pane.session .decision-card button[data-key="${key}"]:not([disabled])`,
    );
  }

  /** What each shortcut does; the type makes one for every shortcut. */
  #bindings: Record<ShortcutId, { run(): void; enabled(): boolean }> = {
    "claims-yes": {
      enabled: () => true,
      run: () => this.#claimsPane.key("yes"),
    },
    "claims-no": {
      enabled: () => true,
      run: () => this.#claimsPane.key("no"),
    },
    "claims-next": {
      enabled: () => true,
      run: () => this.#claimsPane.key("next"),
    },
    "claims-previous": {
      enabled: () => true,
      run: () => this.#claimsPane.key("previous"),
    },
    "claims-note": {
      enabled: () => true,
      run: () => this.#claimsPane.key("note"),
    },
    "next-session": {
      enabled: () => true,
      run: () => this.#openByKey(step(this.#rowIds(), this.#currentId, true)),
    },
    "previous-session": {
      enabled: () => true,
      run: () => this.#openByKey(step(this.#rowIds(), this.#currentId, false)),
    },
    "next-needs": {
      enabled: () => true,
      run: () => {
        const queue = nextQueue(this.#needingIds(), this.#unreadIds());
        const next = nextNeeding(queue, this.#currentId);
        if (next) this.#openByKey(next);
        else this.#note(caughtUpNote(queue, this.#currentId));
      },
    },
    "open-row": {
      enabled: () =>
        (document.activeElement as Element | null)?.matches?.(
          ".sidebar a.session-row",
        ) === true,
      run: () =>
        this.#openByKey(
          (document.activeElement as HTMLElement).getAttribute("href")
            ?.replace(/^#\/s\//, "") ?? null,
        ),
    },
    "go-needs": {
      enabled: () => true,
      run: () => {
        const selector = ".sidebar .needs-you a.session-row:not(.child)";
        if (!this.#focusRow(selector, null)) {
          this.#note("Nothing needs you.");
        }
      },
    },
    "go-list": {
      enabled: () => true,
      run: () => {
        // On a phone the list is a page of its own: go back to it.
        const sidebar = this.querySelector<HTMLElement>(".sidebar");
        if (!sidebar || sidebar.getClientRects().length === 0) {
          location.hash = "";
          return;
        }
        this.#focusRow(".sidebar a.session-row", this.#currentId);
      },
    },
    "cycle-grouping": {
      enabled: () => true,
      run: () => {
        const group = nextGroup(this.#railView.group);
        this.#setRailView({ group });
        this.#note(`Sessions grouped ${GROUP_LABEL[group].toLowerCase()}.`);
      },
    },
    "go-claims": {
      enabled: () => true,
      run: () => {
        location.hash = "#/claims";
      },
    },
    "answer-yes": {
      enabled: () => this.#barButton("y") !== null,
      run: () => this.#barButton("y")?.click(),
    },
    "answer-no": {
      enabled: () => this.#barButton("x") !== null,
      run: () => this.#barButton("x")?.click(),
    },
    "go-overview": {
      enabled: () => this.#currentId !== null,
      run: () => this.#setView(this.#currentId!, "overview"),
    },
    "go-chat": {
      enabled: () => this.#currentId !== null,
      run: () => this.#setView(this.#currentId!, "chat"),
    },
    quote: {
      enabled: () =>
        this.#selected !== null && this.#selected.sessionId === this.#currentId,
      run: () => this.#quoteSelected(),
    },
    reply: {
      enabled: () => this.#currentId !== null,
      run: () => {
        // The sub-agent's composer when one is open over its session.
        const box = this.querySelector<HTMLTextAreaElement>(
          ".subagent-composer textarea",
        ) ?? this.querySelector<HTMLTextAreaElement>(
          ".pane.session .composer textarea",
        );
        if (box) box.focus();
        else this.#note("This session takes no messages here.");
      },
    },
    archive: {
      enabled: () => this.#currentId !== null,
      run: () => {
        const session = this.#sessions.get(this.#currentId!);
        if (!session) return;
        if (session.role === "orchestrator" && !session.archived) {
          return this.#note("The helm orchestrator is never archived.");
        }
        this.#archive(session, !session.archived, undefined, true);
        if (session.archived) this.#note(`Unarchived ${session.title}`);
      },
    },
    undo: {
      enabled: () => this.#noticeAction?.label === "Undo",
      run: () => this.#noticeAction?.run(),
    },
    menu: {
      enabled: () => this.#currentId !== null,
      run: () => this.#menuByKey(),
    },
    "new-session": {
      enabled: () => true,
      run: () => {
        this.#openNew();
        this.#focusPrompt = true;
        location.hash = "";
        this.requestUpdate();
      },
    },
    help: {
      enabled: () => true,
      run: () => this.#toggleHelp(),
    },
    "unfold-row": {
      enabled: () => {
        const id = this.#focusedRowId();
        return id !== null && this.#hasUnder(id) && !this.#rail.isOpen(id);
      },
      run: () => this.#foldRow(this.#focusedRowId()!, true),
    },
    "fold-row": {
      enabled: () => {
        const id = this.#focusedRowId();
        return id !== null && this.#rail.isOpen(id);
      },
      run: () => this.#foldRow(this.#focusedRowId()!, false),
    },
    "go-orchestrator": {
      enabled: () => true,
      run: () => {
        const orchestrator = [...this.#sessions.values()].find((each) =>
          each.role === "orchestrator" && !each.archived
        );
        if (orchestrator) this.#openByKey(orchestrator.id);
        else this.#note("There is no orchestrator.");
      },
    },
    "go-parent": {
      enabled: () => this.#currentId !== null,
      run: () => {
        const parent = this.#sessions.get(this.#currentId!)?.parentId;
        if (!parent) return this.#note("No session started this one.");
        // As the "sub-agent of" link does: the parent's Overview.
        this.#viewChoice.set(parent, "overview");
        this.#openByKey(parent);
      },
    },
    "go-usage": {
      enabled: () => true,
      run: () => {
        if (this.#limits.length === 0) return this.#note("No usage yet.");
        this.#usage.set("detail");
        this.requestUpdate();
        this.updateComplete.then(() => {
          const head = this.querySelector<HTMLElement>(".sidebar .usage-head");
          head?.scrollIntoView({ block: "nearest" });
          head?.focus({ preventScroll: true });
        });
      },
    },
    "go-running": {
      enabled: () => true,
      run: () => this.#openRunning(),
    },
    "go-archived": {
      enabled: () => true,
      run: () => {
        if (![...this.#sessions.values()].some((each) => each.archived)) {
          return this.#note("Nothing is archived.");
        }
        this.#showArchived = !this.#showArchived;
        this.requestUpdate();
        this.updateComplete.then(() => {
          const button = this.querySelector<HTMLElement>(
            ".sidebar .show-archived",
          );
          button?.scrollIntoView({ block: "nearest" });
          button?.focus({ preventScroll: true });
        });
      },
    },
    rename: {
      enabled: () => this.#currentId !== null && !this.#renaming,
      run: () => this.#startRename(),
    },
    "toggle-view": {
      enabled: () => this.#currentId !== null,
      run: () => {
        const id = this.#currentId!;
        this.#setView(
          id,
          this.#viewChoice.of(id) === "overview" ? "chat" : "overview",
        );
      },
    },
    details: {
      enabled: () => this.#currentId !== null,
      run: () => this.#toggleDetails(),
    },
    "toggle-unread": {
      enabled: () => this.#markable() !== null,
      run: () => {
        const session = this.#markable()!;
        const unread = this.#keptUnread === session.id ||
          (session.unread && !this.#looking(session));
        this.#markByKey(unread ? "read" : "unread");
      },
    },
    park: {
      enabled: () => this.#markable() !== null,
      run: () => {
        const session = this.#markable()!;
        this.#park(session, !session.parked);
      },
    },
    "park-for": {
      enabled: () => this.#markable() !== null,
      run: () => this.#menuByKey("Park for"),
    },
    "mark-done": {
      enabled: () => this.#markable()?.asks === true,
      run: () => this.#markByKey("done"),
    },
    stop: {
      enabled: () => this.#currentId !== null,
      run: () => {
        const session = this.#sessions.get(this.#currentId!);
        if (!session) return;
        if (session.status !== "working" && session.status !== "waiting") {
          return this.#note("It is not working on anything.");
        }
        this.#command({ kind: "interrupt", sessionId: session.id }).then(
          (receipt) => {
            if (receipt.status === "succeeded") {
              this.#note(`Stopped ${session.title}`);
            }
          },
        );
      },
    },
    move: {
      enabled: () => {
        const session = this.#currentId
          ? this.#sessions.get(this.#currentId)
          : undefined;
        return session !== undefined && session.role !== "claims";
      },
      run: () => this.#menuByKey("Move to account"),
    },
    fold: {
      enabled: () => this.#currentId !== null,
      run: () => {
        const id = this.#currentId!;
        if (this.#hasUnder(id)) this.#foldRow(id, null);
        else this.#note("It has no sub-agents.");
      },
    },
    feedback: {
      enabled: () => true,
      run: () => this.#openFeedback(),
    },
    sounds: {
      enabled: () => true,
      run: () => {
        this.#sounds.toggle();
        this.#note(this.#sounds.enabled ? "Sounds on" : "Sounds off");
      },
    },
  };

  #switcher(): Switcher | null {
    return this.querySelector<Switcher>("helm-switcher");
  }

  /** Opens the quick switcher, or selects what is typed in it if open. */
  #openSwitcher(): void {
    const switcher = this.#switcher();
    if (!switcher) return;
    this.#menu()?.close(false);
    this.#showHelp = false;
    switcher.onChoose = (id) => {
      location.hash = `#/s/${id}`;
    };
    switcher.onInterrupt = (id) => this.#openInterrupt(id);
    switcher.onRunning = () => this.#openRunning();
    switcher.open();
    this.requestUpdate();
  }

  #quickRoute(): QuickRoute | null {
    return this.querySelector<QuickRoute>("helm-quick-route");
  }

  /** Opens the quick router: say what happened, and helm finds its session. */
  #openQuickRoute(): void {
    const quick = this.#quickRoute();
    if (!quick) return;
    this.#menu()?.close(false);
    this.#switcher()?.close();
    this.#showHelp = false;
    quick.host = this.#quickHost;
    quick.files = this.#quickFiles;
    quick.open();
    this.requestUpdate();
  }

  /** What the quick router asks of the page. */
  #quickHost: QuickRouteHost = {
    route: (text, files) => this.#askRouter(text, files),
    send: async (sessionId, text) => {
      const session = this.#sessions.get(sessionId);
      if (!session) return false;
      return await this.#sendTo(session, text, this.#quickFiles);
    },
    startNew: async (text, proposed, related, go) => {
      // The words and files move to the form, where they are started.
      const files = await this.#quickFiles.take();
      if (files.length > 0) await this.#newFiles.restore(files);
      this.#quickFiles.sent();
      this.#drafts.set("new:prompt", text);
      this.#openNew();
      location.hash = "";
      this.requestUpdate();
      await this.updateComplete;
      const box = this.querySelector<HTMLTextAreaElement>(
        ".new-session textarea[name=prompt]",
      );
      if (box) box.value = text;
      await this.#startRouted(proposed, related, go);
      if (!go) box?.focus();
    },
    fail: (why) => this.#fail(why),
  };

  /**
   * Opens or closes the list of shortcuts. Once used, the first-run tip
   * has done its job and is not shown again.
   */
  #toggleHelp(show = !this.#showHelp): void {
    this.#showHelp = show;
    if (show) this.#endNudge();
    this.requestUpdate();
  }

  /** The `?` list: every shortcut in the table, grouped. */
  #helpPanel(): TemplateResult {
    const mac = MAC;
    const close = () => this.#toggleHelp(false);
    return html`
      <div
        class="overlay feedback-overlay"
        @click="${(event: Event) => {
          if (event.target === event.currentTarget) close();
        }}"
      >
        <section class="feedback shortcuts-help" role="dialog"
          aria-label="Keyboard shortcuts">
          <div class="shortcuts-head">
            <h1>Keyboard shortcuts</h1>
            <button class="plain" aria-label="Close"
              @click="${close}">${icon("x")}</button>
          </div>
          <div class="shortcuts-groups">
            ${helpGroups().map(({ group, shortcuts }) =>
              html`
                <div class="shortcuts-group">
                  <h2>${group}</h2>
                  <dl>
                    ${shortcuts.map((entry) =>
                      html`
                        <dt>${keycap(entry.id, { then: true })}</dt>
                        <dd>${entry.label}</dd>
                      `
                    )}
                  </dl>
                </div>
              `
            )}
          </div>
          <p>Keys work when you are not typing. Keys with ${mac
            ? "⌘"
            : "Ctrl"} or ${mac
            ? "⌥"
            : "Alt"} stay the browser's, but for ${keycap(
              "switch",
            )}, ${keycap("route")} and ${keycap(
              "send",
            )}.${inMacApp()
            ? " In this app, ⌘N routes too (⇧⌘N opens a new window)."
            : ""}</p>
        </section>
      </div>
    `;
  }

  #toggleDetails = (): void => {
    this.#detailsRail.toggle();
    this.#askDetails();
    this.requestUpdate();
  };

  #loadOlder(): void {
    const transcript = this.#transcript;
    if (!transcript || !this.#currentId || this.#loadingOlder) return;
    if (!transcript.hasMoreBefore || transcript.firstSeq === 0) return;
    this.#loadingOlder = true;
    this.#connection.send({
      type: "older",
      sessionId: this.#currentId,
      beforeSeq: transcript.firstSeq,
    });
  }

  /**
   * A message from a panel's frame. Only a frame of this page's own panels
   * is heard, matched by its window; anything else, or anything malformed,
   * is dropped.
   */
  #panelMessage(event: MessageEvent): void {
    const frame = [
      ...this.querySelectorAll<HTMLIFrameElement>("iframe[data-panel]"),
    ].find((frame) => frame.contentWindow === event.source);
    const message = event.data as Record<string, unknown> | null;
    if (!frame || !message || typeof message !== "object") return;
    const id = frame.dataset.panel!;
    if (message.helm === "size" && typeof message.height === "number") {
      frame.style.height = `${Math.min(Math.max(message.height, 40), 4000)}px`;
    } else if (message.helm === "ready") {
      const style = getComputedStyle(this);
      const vars = Object.fromEntries(
        ["--bg", "--text", "--muted", "--accent", "--line", "--raised"].map(
          (name) => [name, style.getPropertyValue(name).trim()],
        ),
      );
      // The frame's origin is opaque, so it can only be addressed as any.
      frame.contentWindow?.postMessage({ helm: "theme", vars }, "*");
      // A page that loaded, or reloaded, is given what it saved, then the
      // newest data the agent pushed.
      const state = this.#drafts.get(panelState(frame));
      frame.contentWindow?.postMessage({
        helm: "state",
        state: typeof state === "string" ? state : null,
      }, "*");
      this.#panelSeq.delete(id);
      this.#pushPanelData();
    } else if (
      message.helm === "save" && typeof message.state === "string" &&
      message.state.length <= PANEL_DATA_MAX
    ) {
      this.#drafts.set(panelState(frame), message.state);
    } else if (
      message.helm === "send" && typeof message.data === "string" &&
      message.data.length <= PANEL_DATA_MAX
    ) {
      try {
        JSON.parse(message.data);
      } catch {
        return;
      }
      this.#drafts.set(panelDraft(id), message.data);
      this.requestUpdate();
    }
  }

  // Reloading without losing anything

  #recordDraft(event: Event): void {
    this.#lastInput = Date.now();
    const field = event.target as HTMLInputElement;
    if (!field.dataset?.draft) return;
    const group = field.type === "radio"
      ? [...this.querySelectorAll<HTMLInputElement>("input[type=radio]")]
        .filter((other) => other.name === field.name)
      : [];
    this.#drafts.record(field, group);
  }

  #savedView(): SavedView | null {
    try {
      const saved = tabStorage()?.getItem(VIEW_STORE);
      const view: SavedView | null = saved ? JSON.parse(saved) : null;
      return view?.hash === location.hash ? view : null;
    } catch {
      return null;
    }
  }

  #saveView(): void {
    // Before the first answer there is nothing here that is newer than what
    // was saved.
    if (!this.#loaded) return;
    const focused = document.activeElement as HTMLInputElement | null;
    const draft = focused?.dataset?.draft;
    const view: SavedView = {
      hash: location.hash,
      showNew: this.#showNew,
      showArchived: this.#showArchived,
      showFeedback: this.#showFeedback,
      renaming: this.#renaming,
      firstSeq: this.#transcript?.firstSeq ?? 0,
      places: this.#views().map((view) => view.place()),
      focus: draft
        ? { draft, start: focused.selectionStart, end: focused.selectionEnd }
        : null,
    };
    try {
      tabStorage()?.setItem(VIEW_STORE, JSON.stringify(view));
    } catch {
      // The page comes back at its default view.
    }
  }

  /** After the first answer: what was open, and where the cursor was. */
  #restoreView(): void {
    const view = this.#restoring;
    if (!view) return;
    if (this.#currentId) {
      this.#renaming = view.renaming;
    } else {
      this.#restoring = null;
    }
    const { focus } = view;
    if (!focus) return;
    this.requestUpdate();
    this.updateComplete.then(() => {
      const field = this.querySelector<HTMLInputElement>(
        `[data-draft="${CSS.escape(focus.draft)}"]`,
      );
      field?.focus({ preventScroll: true });
      if (field && typeof focus.start === "number") {
        field.setSelectionRange(focus.start, focus.end);
      }
    });
  }

  /** Whether the server serves a different page than this one. */
  #outdated(version: string): boolean {
    const mine = document.querySelector<HTMLMetaElement>(
      'meta[name="helm-version"]',
    )?.content;
    return !!mine && mine !== version.replace(/[^\w.:+-]/g, "");
  }

  /**
   * Loads the new page, at a moment that takes nothing from the human: not
   * between two keystrokes, and not before helm has answered what was sent.
   */
  #reload(): void {
    if (this.#reloading) return;
    this.#reloading = true;
    const since = Date.now();
    const attempt = () => {
      const typing = Date.now() - this.#lastInput < TYPING_PAUSE_MS;
      const waiting = this.#connection.waiting &&
        Date.now() - since < ANSWER_WAIT_MS;
      if (typing || waiting) setTimeout(attempt, 200);
      else location.reload();
    };
    attempt();
  }

  /**
   * helm's checkout has changes outside a worktree: what they are, who made
   * them as far as helm can tell, and the one thing to do about it.
   */
  #checkoutBanner(): TemplateResult | typeof nothing {
    const checkout = this.#checkout;
    if (!checkout) return nothing;
    const text = checkoutText(checkout, this.#update?.dirty === true);
    return html`
      <div class="update checkout-alert" role="alert">
        <span>${text.label}</span>
        ${this.#bannerInfo(text)}
        <button
          class="primary"
          ?disabled="${this.#busy.has("rescue-checkout")}"
          @click="${this.#rescueCheckout}"
        >${this.#busy.has("rescue-checkout") ? "Moving…" : "Move"}</button>
      </div>
    `;
  }

  /** The rest of a banner's words, in a bubble beside its label. */
  #bannerInfo(text: BannerText): TemplateResult | typeof nothing {
    if (text.about.length === 0 && text.list.length === 0) return nothing;
    return html`<helm-info .content="${html`
      ${text.about.map((line) => html`<p>${line}</p>`)}
      ${text.list.length > 0
        ? html`
          <p class="info-heading">${text.listHeading}</p>
          <ul>${text.list.map((line) => html`<li>${line}</li>`)}</ul>
        `
        : nothing}
    `}"></helm-info>`;
  }

  async #rescueCheckout(): Promise<void> {
    const receipt = await this.#command(
      { kind: "rescue-checkout" },
      "rescue-checkout",
    );
    if (receipt.status !== "succeeded") return;
    const result = receipt.result as {
      groups?: { branch: string; path: string }[];
      problems?: string[];
    } | undefined;
    if (result?.problems?.length) {
      this.#fail(result.problems.join("\n"));
      return;
    }
    const moved = result?.groups ?? [];
    this.#note(
      moved.length > 0
        ? `Moved to ${moved.map((group) => group.path).join(", ")}.`
        : "helm's checkout is back as it should be.",
    );
  }

  /**
   * Red default branches (docs/red-ci.md). One offered waits on the user,
   * with Fix it, Not now and Off for this repo; one being fixed or claimed
   * elsewhere is a quiet line.
   */
  #redCiCards(): TemplateResult | typeof nothing {
    const cards = this.#redCi.cards;
    if (cards.length === 0) return nothing;
    return html`${cards.map((card) => this.#redCiCard(card))}`;
  }

  #redCiCard(card: RedCiCard): TemplateResult {
    const busy = `red-ci:${card.repo}`;
    const text = redCardText(card);
    const answer = (action: "fix" | "not-now" | "off") =>
      this.#command({ kind: "red-ci", repo: card.repo, action }, busy).then(
        (receipt) => {
          const fixer = (receipt.result as { fixer?: string } | undefined)
            ?.fixer;
          if (receipt.status === "succeeded" && fixer) {
            location.hash = `#/s/${fixer}`;
          }
          if (receipt.status === "succeeded" && action === "off") {
            this.#note(
              `Red CI watch off for ${card.repo}. Turn it back on from the ` +
                "details of a session there.",
            );
          }
        },
      );
    if (card.state === "owned") return this.#redCiOwned(card, text, answer);
    if (card.state !== "red") {
      return html`
        <div class="red-ci-line" title="${text}">
          ${text}
          ${card.state === "fixing" && card.fixer
            ? html`<a href="#/s/${card.fixer.id}">${card.fixer.title} ›</a>`
            : card.state === "fixing"
            ? "a new session…"
            : nothing}
        </div>
      `;
    }
    return html`
      <div class="update checkout-alert red-ci" role="alert">
        <span>
          ${text}
          ${card.workflows.map((w) =>
            html`
              <a href="${w.url}" target="_blank" rel="noopener">${w.name} ↗</a>
            `
          )}
        </span>
        <div class="red-ci-actions">
          <button
            class="primary"
            ?disabled="${this.#busy.has(busy)}"
            title="Start a session that claims it on the tracker, fixes it and lands the fix. This click approves those for this break."
            @click="${() => answer("fix")}"
          >${this.#busy.has(busy) ? "Starting…" : "Fix it"}</button>
          <button
            class="plain"
            ?disabled="${this.#busy.has(busy)}"
            title="Not this break. A new one after main is green comes back."
            @click="${() => answer("not-now")}"
          >Not now</button>
          <button
            class="plain"
            ?disabled="${this.#busy.has(busy)}"
            title="Stop watching ${card.repo}"
            @click="${() => answer("off")}"
          >Off for this repo</button>
        </div>
      </div>
    `;
  }

  /**
   * A red main someone is on: a quiet line naming them. One of the user's
   * sessions links to it, and offers nothing to press; nor does a fix that
   * landed, while its CI runs. Someone else's PR
   * links out, with Fix anyway and Off for this repo in a menu only.
   */
  #redCiOwned(
    card: RedCiCard,
    text: string,
    answer: (action: "fix" | "not-now" | "off") => Promise<unknown>,
  ): TemplateResult {
    const owner = card.owner ?? {};
    const key = `red-ci-menu:${card.repo}`;
    const pr = owner.pr
      ? html`
        (<a href="${owner.pr.url}" target="_blank" rel="noopener"
              >PR #${owner.pr.number}</a>)
      `
      : nothing;
    const who = owner.session
      ? html`<a href="#/s/${owner.session.id}" title="Open ${owner.session.title}">${owner.session.title}</a>`
      : html`${owner.login ?? "someone"}`;
    return html`
      <div class="red-ci-line red-ci-owned" title="${text}">
        ${icon(owner.session ? "chat" : "person")}
        <span>${card.repo} main is red · ${owner.landed
          ? html`${who}'s fix landed${pr}, CI pending`
          : html`${who} is on it${pr}`}</span>
        ${owner.session || owner.landed ? nothing : html`
          <button
            class="row-more"
            aria-label="More for ${card.repo}"
            title="More"
            aria-haspopup="menu"
            aria-expanded="${this.#menuFor === key}"
            @click="${(event: Event) => {
              const button = event.currentTarget as HTMLElement;
              if (this.#menu()?.justClosed(key)) return;
              this.#showMenu(
                [
                  {
                    kind: "action",
                    label: "Fix anyway",
                    title: "Start a fixer of your own, as Fix it does",
                    run: () => void answer("fix"),
                  },
                  {
                    kind: "action",
                    label: "Off for this repo",
                    run: () => void answer("off"),
                  },
                ],
                button.getBoundingClientRect(),
                key,
                `Red main of ${card.repo}`,
                button,
              );
            }}"
          >${icon("more")}</button>
        `}
      </div>
    `;
  }

  /** The watch turned off for the session's repository, with a way back. */
  #redCiOffLine(session: SessionRecord): TemplateResult | typeof nothing {
    const repo = offFor(this.#redCi, session.repoRoot);
    if (!repo) return nothing;
    const busy = `red-ci:${repo}`;
    return html`
      <section>
        <h3>Red CI watch</h3>
        <p class="muted">
          Off for ${repo}.
          <button
            class="plain"
            ?disabled="${this.#busy.has(busy)}"
            @click="${() =>
              this.#command({ kind: "red-ci", repo, action: "on" }, busy)}"
          >Turn on</button>
        </p>
      </section>
    `;
  }

  /** Quiet mode's banner, louder as its end nears (src/client/quiet-banner.ts). */
  #quietBanner(): TemplateResult {
    return html`<helm-quiet-banner .state="${{
      quiet: this.#quiet,
      held: quietHeld(this.#quiet, this.#sessions.values()),
      actions: {
        disabled: !this.#connected,
        end: () => this.#setQuiet(null),
        extend: (minutes: number) => {
          QuietAlerts.ask();
          this.#snoozeQuiet(minutes);
        },
      },
    }}"></helm-quiet-banner>`;
  }

  /**
   * Moves quiet's end `minutes` on from its end or now, whichever is later;
   * with no quiet (it ended as the user tapped), starts it again.
   */
  #snoozeQuiet(minutes: number): void {
    const until = this.#quiet.demo?.until ?? 0;
    this.#setQuiet(Math.max(until, Date.now()) + minutes * 60_000);
  }

  /** Starts, moves or (with null) ends the demo's quiet. */
  #setQuiet(until: number | null): void {
    void this.#command({ kind: "set-quiet", until });
  }

  #updateBanner(): TemplateResult | typeof nothing {
    // Nothing offers an update in front of the room.
    if (this.#quiet.demo) return nothing;
    const update = this.#update;
    // The checkout's own banner says why, with what to do about it.
    if (!update || (update.dirty && this.#checkout)) return nothing;
    const approve = (approved: boolean, now = false, whenIdle = false) => () =>
      this.#connection.send({
        type: "approve-update",
        commit: update.commit,
        approved,
        now,
        whenIdle,
      });
    const busy = midTurnCount(update.midTurn);
    const failure = update.failure;
    // Failed, with nothing that passed on offer: the failure is the banner.
    if (failure && update.problem !== null) {
      return this.#failureBanner(failure, null, updateText(update).label);
    }
    // Only the orchestrator's sub-agents, which are landing code, are waited
    // for. Every other session is resumed after the restart.
    const waiting = update.waitingFor;
    const text = updateText(update);
    // Agreed to and waiting for nothing but a check, or already stopping:
    // the banner says so until the page reloads onto the new code.
    const going = update.problem === null && update.canRestart &&
      update.approved &&
      (update.restarting || update.now ||
        (update.whenIdle ? busy === 0 : waiting.length === 0));
    // A press while the socket is down would go nowhere.
    const off = !this.#connected;
    return html`
      <div class="update" role="status">
        ${going
          ? html`<span class="spinner" aria-hidden="true"></span>`
          : nothing}
        <span>${text.label}</span>
        ${this.#bannerInfo(text)}
        ${update.problem !== null || !update.canRestart || update.restarting
          ? nothing
          : !update.approved
          ? busy > 0
            ? html`
              <button class="primary" ?disabled="${off}"
                @click="${approve(true, false, true)}">Update when idle</button>
              <button ?disabled="${off}" @click="${approve(true)}">
                Update now
              </button>
            `
            : html`<button class="primary" ?disabled="${off}" @click="${
              approve(
                true,
              )
            }">
            Update
          </button>`
          : update.now
          ? update.checking
            ? html`
              <button class="plain" ?disabled="${off}"
                @click="${approve(
                  false,
                )}">Not yet</button>
            `
            : nothing
          : (update.whenIdle ? busy > 0 : waiting.length > 0)
          ? html`
            <button class="plain" ?disabled="${off}"
              @click="${approve(
                false,
              )}">Not yet</button>
            <button ?disabled="${off}" @click="${approve(true, true)}">
              Now
            </button>
          `
          : nothing}
      </div>
      ${failure
        ? this.#failureBanner(
          failure,
          update.commit,
          `Newer ${failure.commit.slice(0, 7)} failed its checks`,
        )
        : nothing}
    `;
  }

  /**
   * A commit that failed its checks: who is fixing it, or Fix it, with the
   * commit, the failing tests and the output in its bubble.
   */
  #failureBanner(
    failure: UpdateFailure,
    offered: string | null,
    label: string,
  ): TemplateResult {
    const fixer = failureFixer(failure, this.#sessions.values());
    const { about, tests } = failureText(failure, offered);
    const pressed = this.#fixPressed === failure.commit;
    return html`
      <div class="update failed-update" role="status">
        <span>${label}</span>
        <helm-info .content="${html`
          ${about.map((line) => html`<p>${line}</p>`)}
          ${tests.length > 0
            ? html`
              <p class="info-heading">What failed</p>
              <ul>${tests.map((line) => html`<li>${line}</li>`)}</ul>
            `
            : nothing}
          <details class="failed-output">
            <summary>Show output</summary>
            <pre>${failure.problem}</pre>
          </details>
        `}"></helm-info>
        ${fixer
          ? html`
            <a class="failed-fixer" href="#/s/${fixer.id}"
              title="Being fixed by ${fixer
                .title}">
              <span class="dot ${this.#toneOf(fixer)}"></span>
              <span>Being fixed by ${fixer.title}</span> ↗
            </a>
          `
          : html`
            <button
              class="primary"
              ?disabled="${!this.#connected || pressed}"
              title="Hand what the checks printed to the orchestrator, or with none to a new session in a worktree, to fix and land"
              @click="${() => {
                this.#fixPressed = failure.commit;
                this.#connection.send({
                  type: "fix-update",
                  commit: failure.commit,
                });
                this.requestUpdate();
              }}"
            >${pressed ? "Handing over…" : "Fix it"}</button>
          `}
      </div>
    `;
  }

  // Commands

  #fail(message: string): void {
    this.#error = message;
    clearTimeout(this.#errorTimer);
    this.#errorTimer = setTimeout(() => {
      this.#error = null;
      this.requestUpdate();
    }, 8000);
    this.requestUpdate();
  }

  async #command(
    command: NewCommand,
    busyKey?: string,
    quietCode?: string | Set<string>,
  ): Promise<Receipt> {
    if (busyKey) {
      this.#busy.add(busyKey);
      this.requestUpdate();
    }
    const receipt = await this.#connection.command(command);
    if (busyKey) this.#busy.delete(busyKey);
    const code = receipt.error?.code ?? "";
    const quiet = typeof quietCode === "string"
      ? code === quietCode
      : quietCode?.has(code) ?? false;
    if (receipt.status !== "succeeded" && !quiet) {
      this.#fail(receipt.error?.message ?? "helm could not do that.");
    }
    this.requestUpdate();
    return receipt;
  }

  async #start(event: Event): Promise<void> {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const data = new FormData(form);
    const provider = this.#providerOf(String(data.get("provider") ?? ""));
    const typed = String(data.get("prompt") ?? "");
    const ownInstructions = String(data.get("instructions") ?? "").trim();
    // An intention: the want and its context are the first prompt, and the
    // steward's brief goes before any system prompt of the user's.
    const command: NewCommand = {
      kind: "start",
      cwd: String(data.get("cwd") ?? ""),
      prompt: intentionPrompt(typed, String(data.get("how") ?? "")),
      provider: provider?.id,
      profile: String(data.get("profile") ?? "") || undefined,
      mode: String(data.get("mode") ?? "") || undefined,
      model: String(data.get("model") ?? "") || undefined,
      sandbox: data.get("sandbox") === "on",
      instructions: [STEWARD_BRIEF, ownInstructions].filter(Boolean).join(
        "\n\n",
      ),
      templateId: this.#pickedTemplate()?.id,
    };
    // Started beside sessions the form offered to continue in instead: the
    // agent is told of them, to check with them before doing it twice.
    const related = [
      ...new Set([
        ...this.#routeRelated,
        ...rankSessions(typed, this.#sessions.values(), command.cwd)
          .map(({ session }) => session.id),
      ]),
    ];
    if (related.length > 0) command.related = related;
    if (this.#routeTitle) command.title = this.#routeTitle;
    const info = this.#directoryFor(command.cwd);
    if (
      info?.repoRoot && (info.helm || data.get("worktree") === "on")
    ) {
      // Left blank, the host names it from the prompt.
      command.worktree = String(data.get("branch") ?? "").trim();
    }
    // Taken off the form while it starts, and put back if it does not.
    const files = await this.#newFiles.take();
    if (files.length > 0) command.files = sentFiles(files);
    const receipt = await this.#startWith(command, provider);
    if (receipt?.status === "succeeded") {
      this.#newFiles.sent();
      const worktree = rememberedWorktree(
        info,
        data.get("worktree") === "on",
      );
      writeLastDirectory(browserStorage(), {
        cwd: command.cwd.trim(),
        ...(worktree === undefined ? {} : { worktree }),
      });
    } else if (files.length > 0) await this.#newFiles.restore(files);
    // A session that failed to start still exists, with the error in it.
    if (receipt?.sessionId && this.#sessions.has(receipt.sessionId)) {
      form.reset();
      this.#newProvider = null;
      this.#newProfile = null;
      this.#otherFolder = false;
      this.#folderNote = null;
      this.#drafts.clear("new:");
      this.#showNew = false;
      this.#clearRoute();
      location.hash = `#/s/${receipt.sessionId}`;
    }
  }

  /**
   * The user's "Land it" on a dream left at a pull request: a session of
   * their own, in a worktree of the item's repository, that lands it by
   * that repository's usual rules. Opens it once it started.
   */
  async #landDream(dream: Dream): Promise<boolean> {
    const provider = this.#providerOf("");
    const command: Extract<NewCommand, { kind: "start" }> = {
      kind: "start",
      cwd: dream.repo,
      title: `Land: ${dream.title}`,
      prompt: `Land ${dream.pr} ("${dream.title}") by this repository's ` +
        "usual rules (its CLAUDE.md, if it has one): bring it up to date " +
        "with main if it needs it, get its checks green, then merge it. " +
        "If something stops it from landing, say what, and leave it open.",
      provider: provider?.id,
    };
    if (this.#directoryFor(dream.repo)?.repoRoot) command.worktree = "";
    const receipt = await this.#startWith(command, provider);
    if (!receipt?.sessionId || !this.#sessions.has(receipt.sessionId)) {
      return false;
    }
    location.hash = `#/s/${receipt.sessionId}`;
    return receipt.status === "succeeded";
  }

  /**
   * Sends a start, asking the human what the host wants agreed first and
   * sending it again. Null when the human would not agree.
   */
  async #startWith(
    command: Extract<NewCommand, { kind: "start" }>,
    provider: ProviderDescription | undefined,
  ): Promise<Receipt | null> {
    let receipt = await this.#command(command, "start", ASKED_FIRST);
    for (;;) {
      const code = receipt.error?.code;
      if (code === "untrusted-directory" && !command.trustDirectory) {
        // The question the agents ask in a terminal before they
        // first work in a directory.
        const trusted = confirm(
          `${receipt.error!.message}\n\n${
            provider?.agent ?? "The agent"
          } will load that directory's own instructions, settings, hooks ` +
            "and MCP servers. They can run commands on this Mac without " +
            "asking. Start only in a directory you trust.",
        );
        if (!trusted) return null;
        command.trustDirectory = true;
      } else if (code === "reserve-profile" && !command.useReserve) {
        if (!reserveAgreed(command.profile ?? provider?.defaultProfile)) {
          return null;
        }
        command.useReserve = true;
      } else break;
      receipt = await this.#command(command, "start", ASKED_FIRST);
    }
    return receipt;
  }

  /**
   * Where the files attached to a reply box (a decision card's) wait, and
   * how their refusal is told. `key` names the box, as long as it is drawn.
   */
  #replyFiles(key: string): AttachTarget {
    return this.#target(this.#filesOf(`reply:${key}`));
  }

  /** The files attached in a session's composer and not yet sent. */
  #chatAttachments(sessionId: string): Attachments {
    return this.#filesOf(`message:${sessionId}`);
  }

  /** The files attached to the box `scope` names, as its draft does. */
  #filesOf(scope: string): Attachments {
    let files = this.#boxFiles.get(scope);
    if (!files) {
      files = new Attachments(tabStorage(), () => this.requestUpdate(), scope);
      this.#boxFiles.set(scope, files);
    }
    return files;
  }

  /**
   * The bell's state for the session's composer: the user's own toggle,
   * else the guess from what is typed (`tell-me.ts`).
   */
  #tellMeOf(sessionId: string, text: string): {
    on: boolean;
    guessed: boolean;
  } {
    const guessed = guessTellMe(text, this.#tellMeModel);
    return { on: this.#tellMe.get(sessionId) ?? guessed, guessed };
  }

  /** Redraws the bell alone, as the user types: no page render per key. */
  #syncBell(sessionId: string): void {
    const bell = this.querySelector<HTMLButtonElement>(".composer .tell-me");
    const box = this.querySelector<HTMLTextAreaElement>(".composer textarea");
    if (!bell || !box) return;
    const { on } = this.#tellMeOf(sessionId, box.value);
    bell.classList.toggle("on", on);
    bell.setAttribute("aria-pressed", String(on));
  }

  #toggleBell(sessionId: string): void {
    const box = this.querySelector<HTMLTextAreaElement>(".composer textarea");
    const { on } = this.#tellMeOf(sessionId, box?.value ?? "");
    this.#tellMe.set(sessionId, !on);
    this.#syncBell(sessionId);
  }

  /** `flagged`: sent with ⌘⇧↵, which ticks the bell whatever it showed. */
  async #send(flagged?: boolean): Promise<void> {
    const box = this.querySelector<HTMLTextAreaElement>(".composer textarea");
    const text = box?.value ?? "";
    const sessionId = this.#currentId;
    if (!box || !sessionId) return;
    const session = this.#sessions.get(sessionId);
    // A question session's answers are listed their own way: no bell.
    const bell = session?.kind !== "question";
    const tell = this.#tellMeOf(sessionId, text);
    const flag = bell ? flagged ?? tell.on : false;
    const attachments = this.#chatAttachments(sessionId);
    // The user's comments go with the message, unless already on their way.
    const comments = this.#sendingComments.has(sessionId)
      ? []
      : this.#comments.list(sessionId);
    // Claimed before anything is awaited, so no other send takes them too.
    if (comments.length > 0) this.#sendingComments.add(sessionId);
    if (
      !text.trim() && attachments.files.length === 0 && comments.length === 0
    ) {
      // Files may still be being read.
      await attachments.ready();
      if (attachments.files.length === 0) return;
    }
    const draft = `message:${sessionId}`;
    // Emptied before anything is awaited, so a second Return sends nothing.
    box.value = "";
    this.#autosize(box);
    // Taken off the composer now, and stored until helm has them.
    const files = await attachments.take();
    // A second Return while the first was waiting took them already.
    if (!text.trim() && files.length === 0 && comments.length === 0) return;
    this.#views()[0]?.scrollToEnd();
    // The bell goes back to guessing for the next message.
    this.#tellMe.delete(sessionId);
    this.#syncBell(sessionId);
    // Its draft stays until helm has the message, unless more is typed.
    const receipt = await this.#command({
      kind: "prompt",
      sessionId,
      text,
      ...(files.length > 0 ? { files: sentFiles(files) } : {}),
      ...(comments.length > 0 ? { comments: forHelm(comments) } : {}),
      ...(flag ? { flagged: true } : {}),
      ...(bell && text.trim() ? { guessed: tell.guessed } : {}),
    });
    // What the user chose, against the guess, is what the guess learns.
    if (receipt.status === "succeeded" && bell && text.trim()) {
      this.#tellMeModel = learnTellMe(
        this.#tellMeModel,
        text,
        flag,
        tell.guessed,
      );
      saveTellMe(globalThis.localStorage, this.#tellMeModel);
    }
    if (comments.length > 0) {
      this.#sendingComments.delete(sessionId);
      if (receipt.status === "succeeded") {
        this.#comments.sent(sessionId, comments);
        this.requestUpdate();
      }
    }
    if (receipt.status === "succeeded") attachments.sent();
    // Nothing attached is lost to a failed send either.
    else if (files.length > 0) await attachments.restore(files);
    const showing = box.isConnected && box.dataset.draft === draft;
    if (receipt.status === "succeeded") {
      if (this.#drafts.get(draft) === text && !(showing && box.value)) {
        this.#drafts.clear(draft);
      }
    } else if (showing && !box.value) {
      // Nothing typed is lost to a failed send.
      box.value = text;
      this.#autosize(box);
    }
  }

  /**
   * Offers Quote and Comment by selected words: within one card of the open
   * session's overview that takes comments, or one message of its chat, at
   * any depth.
   */
  #onSelection(): void {
    const selection = document.getSelection();
    const sessionId = this.#currentId;
    const card = (node: Node | null) =>
      (node instanceof Element ? node : node?.parentElement)?.closest(
        ".overview [data-comment-on], helm-transcript [data-quote-seq]",
      ) ?? null;
    const range = selection && selection.rangeCount > 0 &&
        !selection.isCollapsed
      ? selection.getRangeAt(0)
      : null;
    const on = range ? card(range.startContainer) : null;
    const quote = selection?.toString().trim() ?? "";
    const where = on?.getAttribute("data-comment-on") ??
      on?.getAttribute("data-quote-seq") ?? "";
    if (
      !range || !sessionId || !on || !where || !quote ||
      on !== card(range.endContainer) || !this.contains(on)
    ) {
      // A tap on the button may clear the selection before its click
      // lands: the button stays a moment longer.
      if (this.#selected && !this.#selectionTimer) {
        this.#selectionTimer = setTimeout(() => {
          this.#selectionTimer = null;
          this.#selected = null;
          this.requestUpdate();
        }, 1500);
      }
      return;
    }
    if (this.#selectionTimer) clearTimeout(this.#selectionTimer);
    this.#selectionTimer = null;
    const rect = range.getBoundingClientRect();
    const chat = on.hasAttribute("data-quote-seq");
    this.#selectedRange = range.cloneRange();
    // Another selection has not been copied yet.
    if (this.#selected?.quote !== quote) this.#copied = false;
    this.#selected = {
      sessionId,
      ...(chat
        ? { seq: Number(where) }
        : where === "reply"
        ? { reply: Number(on.getAttribute("data-reply")) }
        : { mark: Number(where) }),
      who: on.getAttribute("data-quote-who") || "agent",
      quote,
      x: rect.left + rect.width / 2,
      y: rect.bottom,
    };
    this.requestUpdate();
  }

  /** Copies the selected words, clean, and says so on the button. */
  #copySelected(): void {
    const spot = this.#selected;
    const range = this.#selectedRange;
    if (!spot) return;
    const copied = range
      ? copyRange(range, spot.quote)
      : writeClipboard(spot.quote);
    copied.then(() => {
      this.#copied = true;
      if (this.#copiedTimer) clearTimeout(this.#copiedTimer);
      this.#copiedTimer = setTimeout(() => {
        this.#copiedTimer = null;
        this.#copied = false;
        this.requestUpdate();
      }, 1400);
      this.requestUpdate();
    }, () => this.#note("Could not copy"));
  }

  /** Puts the selected words in the composer as a chip. */
  #quoteSelected(): void {
    const spot = this.#selected;
    if (!spot) return;
    if (!this.#comments.add(spot.sessionId, this.#chip(spot, ""))) {
      this.#note("No more quotes fit in one message.");
      return;
    }
    this.#selected = null;
    if (this.#selectionTimer) clearTimeout(this.#selectionTimer);
    this.#selectionTimer = null;
    document.getSelection()?.removeAllRanges();
    // A sub-agent's panel covers the session's composer the chip is in.
    if (this.#subagent) this.#note("Added to your message to the session");
    this.requestUpdate();
  }

  /** A selection as a chip's draft, with what the user wrote about it. */
  #chip(spot: CommentSpot, text: string): CommentDraft {
    return {
      ...(spot.mark !== undefined ? { mark: spot.mark } : {}),
      ...(spot.reply !== undefined ? { reply: spot.reply } : {}),
      ...(spot.seq !== undefined ? { seq: spot.seq } : {}),
      who: spot.who,
      // As much as one message carries, as Add to message keeps it.
      quote: spot.quote.trim().slice(0, 4000),
      text: text.slice(0, 8000),
    };
  }

  #startComment(): void {
    const spot = this.#selected;
    if (!spot) return;
    // The box starts empty: words left in it before a reload were about
    // another quote.
    this.#drafts.clear(`comment-box:${spot.sessionId}`);
    this.#commenting = spot;
    this.#selected = null;
    this.requestUpdate();
    this.updateComplete.then(() =>
      this.querySelector<HTMLInputElement>(".comment-pop input")?.focus()
    );
  }

  /**
   * Sends the quote in the comment box, with what is typed there, to the
   * agent now, as a message of its own. Chips waiting in the composer stay
   * for the composer's message.
   */
  async #sendComment(): Promise<void> {
    const spot = this.#commenting;
    const box = this.querySelector<HTMLInputElement>(".comment-pop input");
    if (!spot || !box || this.#busy.has("comment-send")) return;
    const receipt = await this.#command({
      kind: "prompt",
      sessionId: spot.sessionId,
      text: "",
      comments: forHelm([this.#chip(spot, box.value)]),
    }, "comment-send");
    // A failed send keeps the box and its words for another try.
    if (receipt.status === "succeeded" && this.#commenting === spot) {
      this.#closeComment();
      // A sub-agent's panel is open: the words went to the session's agent.
      if (this.#subagent) this.#note("Sent to the session's agent");
    }
  }

  /** Adds the quote in the comment box, with its words, as a chip. */
  #addComment(): void {
    const spot = this.#commenting;
    const box = this.querySelector<HTMLInputElement>(".comment-pop input");
    if (!spot || !box) return;
    // Without words of the user's, it is a bare quote.
    const added = this.#comments.add(
      spot.sessionId,
      this.#chip(spot, box.value),
    );
    if (!added) return box.focus();
    this.#closeComment();
  }

  #closeComment(): void {
    const spot = this.#commenting;
    if (spot) this.#drafts.clear(`comment-box:${spot.sessionId}`);
    this.#commenting = null;
    document.getSelection()?.removeAllRanges();
    this.requestUpdate();
  }

  /** Lights up the words each unsent comment quotes, in its card. */
  #paintComments(): void {
    const registry = (globalThis.CSS as unknown as {
      highlights?: Map<string, unknown>;
    })?.highlights;
    const Highlight = (globalThis as unknown as {
      Highlight?: new (...ranges: Range[]) => unknown;
    }).Highlight;
    if (!registry || !Highlight) return;
    const sessionId = this.#currentId;
    const comments: CommentDraft[] = sessionId
      ? this.#comments.list(sessionId)
      : [];
    const ranges: Range[] = [];
    for (const comment of comments) {
      if (comment.seq !== undefined) continue;
      const on = comment.mark ?? "reply";
      const text = this.querySelector<HTMLElement>(
        `.overview [data-comment-on="${on}"]`,
      );
      // A comment on an earlier reply is not lit up in a later one.
      if (
        comment.reply !== undefined && text &&
        text.dataset.reply !== String(comment.reply)
      ) continue;
      const range = text ? quoteRange(text, comment.quote) : null;
      if (range) ranges.push(range);
    }
    if (ranges.length === 0) registry.delete("helm-comment");
    else registry.set("helm-comment", new Highlight(...ranges));
  }

  // Feedback

  #openFeedback(about: string | null = null): void {
    this.#feedbackAbout = about;
    this.#showFeedback = true;
    this.requestUpdate();
    this.updateComplete.then(() =>
      this.querySelector<HTMLTextAreaElement>(".feedback textarea")?.focus()
    );
  }

  /**
   * Opens the Feedback panel holding a set-aside claim's words, after
   * whatever is there. Nothing is sent: the human reads it, changes it and
   * sends it, so what reaches the orchestrator is their own message.
   */
  #feedbackFrom(text: string, claimId: string): void {
    const current = String(this.#drafts.get("feedback") ?? "");
    const filled = withRestoredText(current, text);
    this.#drafts.set("feedback", filled);
    this.#feedbackClaim = claimId;
    this.#feedbackError = null;
    this.#openFeedback();
    this.updateComplete.then(() => {
      const box = this.querySelector<HTMLTextAreaElement>(".feedback textarea");
      if (box) box.value = filled;
    });
  }

  /** What the page is showing, for whoever reads the feedback. */
  #pageDescription(): string {
    const about = this.#feedbackAbout
      ? this.#sessions.get(this.#feedbackAbout)
      : undefined;
    const session = about ??
      (this.#currentId ? this.#sessions.get(this.#currentId) : undefined);
    const showing = session
      ? `session ${session.id}`
      : this.#showNew
      ? "the new session form"
      : "the session list";
    return `${showing}, ${innerWidth}×${innerHeight}${
      coarsePointer ? " touch" : ""
    }`;
  }

  /**
   * Sends what the Feedback panel holds, and empties it at once: until helm
   * answers, the text and files are kept in the outbox, and come back to
   * the panel if they did not go.
   */
  async #sendFeedback(): Promise<void> {
    await this.#attachments.ready();
    const text = String(this.#drafts.get("feedback") ?? "");
    const files = this.#attachments.files;
    if (!text.trim() && files.length === 0) return;
    const outgoing: Outgoing = {
      id: crypto.randomUUID(),
      text,
      page: this.#pageDescription(),
      files,
      savedAt: Date.now(),
      // Still the request it was filled with, however much was changed.
      ...(this.#feedbackClaim && text.includes(SENT_TAG)
        ? { claimId: this.#feedbackClaim }
        : {}),
    };
    this.#feedbackClaim = null;
    this.#drafts.clear("feedback");
    this.#attachments.clear();
    const box = this.querySelector<HTMLTextAreaElement>(".feedback textarea");
    if (box) box.value = "";
    this.#feedbackError = null;
    this.#showFeedback = false;
    this.#feedbackAbout = null;
    this.#sending.add(outgoing.id);
    this.requestUpdate();
    try {
      await this.#outbox.put(outgoing);
    } catch {
      // Without storage a reload during the send loses it; nothing else does.
    }
    await this.#deliverFeedback(outgoing);
  }

  /** Feedback an earlier page sent and was reloaded before helm answered. */
  async #resumeOutbox(): Promise<void> {
    if (this.#outboxResumed) return;
    this.#outboxResumed = true;
    let waiting: Outgoing[];
    try {
      waiting = await this.#outbox.list();
    } catch {
      return;
    }
    for (const outgoing of waiting) {
      if (this.#sending.has(outgoing.id)) continue;
      this.#sending.add(outgoing.id);
      this.requestUpdate();
      this.#deliverFeedback(outgoing);
    }
  }

  async #deliverFeedback(outgoing: Outgoing): Promise<void> {
    const { id, text, page, files } = outgoing;
    const receipt = await this.#connection.command({
      kind: "feedback",
      text,
      page,
      files: files.length > 0 ? sentFiles(files) : undefined,
    }, id);
    this.#sending.delete(id);
    if (receipt.status === "succeeded") {
      if (outgoing.claimId) {
        // So the press is not offered twice for the same item.
        this.#connection.command({
          kind: "claim-update",
          claimId: outgoing.claimId,
          action: "sent",
        }).catch(() => {});
      }
      this.#sentTo = receipt.sessionId;
      clearTimeout(this.#sentTimer);
      this.#sentTimer = setTimeout(() => {
        this.#sentTo = null;
        this.requestUpdate();
      }, 6000);
    } else {
      await this.#putBack(
        outgoing,
        receipt.status === "unknown"
          ? "helm stopped while sending this, so the orchestrator may " +
            "have it already. Send it again if it does not."
          : receipt.error?.message ?? "helm could not send this.",
      );
    }
    this.requestUpdate();
    this.#outbox.remove(id).catch(() => {});
  }

  /** Puts feedback that did not go back in the panel, after what is there. */
  async #putBack(outgoing: Outgoing, error: string): Promise<void> {
    const current = String(this.#drafts.get("feedback") ?? "");
    const text = withRestoredText(current, outgoing.text);
    this.#drafts.set("feedback", text);
    const box = this.querySelector<HTMLTextAreaElement>(".feedback textarea");
    if (box) box.value = text;
    await this.#attachments.restore(outgoing.files);
    this.#feedbackError = error;
    this.#sentTo = null;
    this.#openFeedback();
  }

  /** Where files attached to `into` go, refusals told as any failure. */
  #target(into: Attachments = this.#attachments): AttachTarget {
    return { into, fail: (why) => this.#fail(why) };
  }

  /**
   * The passages the next message points at, as chips above the composer:
   * who said each and its first line, the whole on hover or tap.
   */
  #chipsView(sessionId: string): TemplateResult | typeof nothing {
    const chips = this.#comments.list(sessionId);
    if (chips.length === 0) return nothing;
    return html`
      <ul class="quote-chips">
        ${chips.map((chip, index) => {
          const first = chip.quote.split("\n")[0];
          const whole = `${chip.quote}${
            chip.text ? `\n\nYour comment: ${chip.text}` : ""
          }`;
          return html`
            <li class="quote-chip">
              <details>
                <summary title="${whole}">
                  <span class="chip-who">${chipWho(chip.who)}</span>
                  <q>${first}</q>${chip.text
                    ? html`<span class="chip-text">${chip.text}</span>`
                    : nothing}
                </summary>
                <div class="chip-whole">${chip.quote}</div>
              </details>
              <button
                type="button"
                class="plain"
                aria-label="Remove this quote"
                title="Remove"
                @click="${() => {
                  this.#comments.remove(sessionId, index);
                  this.requestUpdate();
                }}"
              >${icon("x")}</button>
            </li>
          `;
        })}
      </ul>
    `;
  }

  /** How many sessions have a turn running now, for the ⋯ menu's Running item. */
  #runningCount(): number {
    let count = 0;
    for (const session of this.#sessions.values()) {
      if (
        !session.archived &&
        (session.status === "working" || session.status === "waiting")
      ) count++;
    }
    return count;
  }

  #openRunning(): void {
    this.#menu()?.close(false);
    this.#switcher()?.close();
    this.#showRunning = true;
    this.requestUpdate();
  }

  /** Opens Quota spend (24h), and asks for its figures. */
  #openSpend(): void {
    this.#menu()?.close(false);
    this.#switcher()?.close();
    this.#showSpend = true;
    this.#spend = null;
    this.#connection.send({ type: "burn" });
    this.requestUpdate();
  }

  #spendPanel(): TemplateResult | typeof nothing {
    if (!this.#showSpend) return nothing;
    const close = () => {
      this.#showSpend = false;
      this.requestUpdate();
    };
    return spendPanel(
      this.#spend,
      new Map(
        (this.#description?.providers ?? []).map((p) => [p.id, p.label]),
      ),
      this.#sessions,
      {
        close,
        refresh: () => this.#openSpend(),
        open: (id) => {
          close();
          location.hash = `#/s/${id}`;
        },
        stop: (id) => void this.#command({ kind: "interrupt", sessionId: id }),
        park: (session) => void this.#park(session, true),
      },
    );
  }

  #runningPanel(): TemplateResult | typeof nothing {
    if (!this.#showRunning) return nothing;
    const close = () => {
      this.#showRunning = false;
      this.requestUpdate();
    };
    const stop = (sessionId: string, text?: string) =>
      this.#command({
        kind: "interrupt",
        sessionId,
        ...(text ? { text } : {}),
      });
    return runningPanel(
      runningRows(this.#sessions.values(), this.#load, this.#quiet),
      this.#load,
      this.#quiet,
      {
        close,
        open: (id) => {
          close();
          location.hash = `#/s/${id}`;
        },
        stop: (id) => void stop(id),
        interruptWith: (id) => this.#openInterrupt(id),
        park: (session) => void this.#park(session, true),
        stopHeavy: (rows) => {
          // Each told why, so it waits rather than starting it again.
          for (const row of rows) void stop(row.session.id, HEAVY_NOTE);
          this.#note(
            `Stopped heavy work in ${rows.length} ${
              rows.length === 1 ? "session" : "sessions"
            }`,
          );
        },
        stopAll: (rows) => {
          if (
            !confirm(
              `Stop the turns of all ${rows.length} working ${
                rows.length === 1 ? "session" : "sessions"
              }?`,
            )
          ) return;
          for (const row of rows) void stop(row.session.id);
          this.#note(`Stopped ${rows.length} turns`);
        },
      },
    );
  }

  /** Opens the box that stops a session's turn and gives it the user's words. */
  #openInterrupt(sessionId: string): void {
    this.#interruptFor = sessionId;
    this.#interruptError = null;
    this.requestUpdate();
    this.updateComplete.then(() =>
      this.querySelector<HTMLTextAreaElement>(".interrupt-box textarea")
        ?.focus()
    );
  }

  /**
   * Stops the turn at once, and gives the words as the user's message; with
   * none, a plain stop. The box stays open, words kept, if helm refuses.
   */
  async #sendInterrupt(): Promise<void> {
    const sessionId = this.#interruptFor;
    if (!sessionId) return;
    const box = this.querySelector<HTMLTextAreaElement>(
      ".interrupt-box textarea",
    );
    const text = box?.value.trim() ?? "";
    const session = this.#sessions.get(sessionId);
    const receipt = await this.#command({
      kind: "interrupt",
      sessionId,
      ...(text ? { text } : {}),
    });
    if (receipt.status !== "succeeded") {
      this.#interruptError = receipt.error?.message ??
        "helm could not stop it.";
      this.requestUpdate();
      return;
    }
    this.#interruptFor = null;
    this.#interruptError = null;
    this.#note(
      text
        ? `Stopped ${session?.title ?? "it"} and gave it your message`
        : `Stopped ${session?.title ?? "it"}`,
    );
    this.requestUpdate();
  }

  /** The unarchived sessions started, at any remove, by the one given. */
  #liveBelow(sessionId: string): SessionRecord[] {
    const below: SessionRecord[] = [];
    const seen = new Set([sessionId]);
    let frontier = [sessionId];
    while (frontier.length > 0) {
      const next: string[] = [];
      for (const each of this.#sessions.values()) {
        if (!each.parentId || !frontier.includes(each.parentId)) continue;
        if (seen.has(each.id)) continue;
        seen.add(each.id);
        next.push(each.id);
        if (!each.archived) below.push(each);
      }
      frontier = next;
    }
    return below;
  }

  /**
   * Archiving a session with live sessions below it: archive just it (they
   * become the user's own and go on), it and all of them, or nothing.
   */
  #archiveFamilyPanel(): TemplateResult | typeof nothing {
    const asked = this.#archiveFamilyFor;
    const session = asked ? this.#sessions.get(asked.sessionId) : undefined;
    if (!asked || !session) return nothing;
    const below = this.#liveBelow(session.id);
    const n = below.length;
    const subs = `${n} sub-session${n === 1 ? "" : "s"}`;
    const working =
      below.filter((each) =>
        each.status === "working" || each.status === "waiting"
      ).length;
    const close = () => {
      this.#archiveFamilyFor = null;
      this.requestUpdate();
    };
    const go = (family: "only" | "all") => {
      close();
      void this.#archive(session, true, asked.busyKey, asked.quiet, family);
    };
    return html`
      <div
        class="overlay feedback-overlay"
        @click="${(event: Event) => {
          if (event.target === event.currentTarget) close();
        }}"
      >
        <div
          class="feedback archive-family-box"
          role="dialog"
          aria-label="Archive a session with live sub-sessions"
        >
          <h1>Archive “${session.title}”?</h1>
          <p>
            It has ${subs} not archived${working > 0
              ? html`, ${working} of them working now`
              : nothing}:
            ${below.slice(0, 5).map((each, i) =>
              html`${i > 0 ? ", " : ""}“${each.title}”`
            )}${n > 5 ? `, and ${n - 5} more` : ""}.
          </p>
          <p class="muted">
            Just this one: they stay in view and go on working, as sessions
            of your own. All: each is archived, and any turn it is running
            stops. Undo brings back all that was archived.
          </p>
          <div class="feedback-actions">
            <button type="button" @click="${close}">Cancel</button>
            <button type="button" @click="${() => go("only")}">
              Archive just this one
            </button>
            <button type="button" class="primary" @click="${() => go("all")}">
              Archive it and all ${subs}
            </button>
          </div>
        </div>
      </div>
    `;
  }

  #interruptPanel(): TemplateResult | typeof nothing {
    const session = this.#interruptFor
      ? this.#sessions.get(this.#interruptFor)
      : undefined;
    if (!session) return nothing;
    const close = () => {
      this.#interruptFor = null;
      this.#interruptError = null;
      this.requestUpdate();
    };
    const active = session.status === "working" ||
      session.status === "waiting";
    return html`
      <div
        class="overlay feedback-overlay"
        @click="${(event: Event) => {
          if (event.target === event.currentTarget) close();
        }}"
      >
        <form
          class="feedback interrupt-box"
          role="dialog"
          aria-label="Interrupt with a message"
          @submit="${(event: Event) => {
            event.preventDefault();
            void this.#sendInterrupt();
          }}"
        >
          <h1>Interrupt “${session.title}”</h1>
          <p>
            ${active
              ? "Stops its turn now, and anything it is running, then gives it your message. Leave it empty to only stop it."
              : "It is not working on anything: your message starts a turn."}
          </p>
          ${this.#interruptError
            ? html`<p class="feedback-error" role="alert">${this.#interruptError}</p>`
            : nothing}
          <textarea
            rows="3"
            placeholder="Stop that. Wait until…"
            @keydown="${(event: KeyboardEvent) => {
              if (
                event.key === "Enter" && !event.shiftKey &&
                !event.isComposing && !coarsePointer
              ) {
                event.preventDefault();
                void this.#sendInterrupt();
              }
            }}"
          ></textarea>
          <div class="feedback-actions">
            <button type="button" @click="${close}">Cancel</button>
            <button class="primary">${active
              ? "Stop and send"
              : "Send"}</button>
          </div>
        </form>
      </div>
    `;
  }

  #feedbackPanel(): TemplateResult {
    const close = () => {
      this.#showFeedback = false;
      this.#feedbackError = null;
      this.requestUpdate();
    };
    return html`
      <div
        class="overlay feedback-overlay"
        @click="${(event: Event) => {
          if (event.target === event.currentTarget) close();
        }}"
        @dragover="${dropTarget}"
        @drop="${(event: DragEvent) => dropped(event, this.#target())}"
        @paste="${(event: ClipboardEvent) => pasted(event, this.#target())}"
      >
        <form
          class="feedback"
          role="dialog"
          aria-label="Feedback on helm"
          @submit="${(event: Event) => {
            event.preventDefault();
            this.#sendFeedback();
          }}"
        >
          <h1>Feedback on helm</h1>
          <p>
            Goes to the orchestrator, a session that changes helm and
            redeploys it.
            ${this.#feedbackAbout && this.#sessions.has(this.#feedbackAbout)
              ? html`It names the session “${
                this.#sessions.get(this.#feedbackAbout)!.title
              }”.`
              : nothing}
          </p>
          ${this.#feedbackError
            ? html`<p class="feedback-error" role="alert">${this.#feedbackError}</p>`
            : nothing}
          <textarea
            rows="4"
            placeholder="What should be different?"
            data-draft="feedback"
            @keydown="${(event: KeyboardEvent) => {
              if (
                event.key === "Enter" && !event.shiftKey &&
                !event.isComposing && !coarsePointer
              ) {
                event.preventDefault();
                this.#sendFeedback();
              }
            }}"
          ></textarea>
          ${attachedList(this.#attachments)}
          <div class="feedback-actions">
            ${attachButton(this.#target(), "Attach…")}
            <button type="button" @click="${close}">Cancel</button>
            <button class="primary">Send</button>
          </div>
        </form>
      </div>
    `;
  }

  #autosize(box: HTMLTextAreaElement): void {
    box.style.height = "auto";
    // The height is the border box's, and scrollHeight leaves the borders
    // out: without them the text overflows by a pixel or two, and a browser
    // that always shows scroll bars shows one for a single line.
    const borders = box.offsetHeight - box.clientHeight;
    box.style.height = `${Math.min(box.scrollHeight + borders, 240)}px`;
  }

  /**
   * The composer's bell: ticked, the answer to this message is listed in
   * Needs you until the user acknowledges it. It starts as the guess.
   */
  #bellView(session: SessionRecord): TemplateResult {
    const box = this.querySelector<HTMLTextAreaElement>(
      `.composer textarea[data-draft="message:${session.id}"]`,
    );
    const { on } = this.#tellMeOf(session.id, box?.value ?? "");
    const wrong = surpriseRate(this.#tellMeModel);
    const learnt = wrong === null
      ? ""
      : ` It guesses from your past choices (wrong ${
        Math.round(wrong * 100)
      }% lately).`;
    return html`
      <button
        type="button"
        class="plain tell-me ${on ? "on" : ""}"
        aria-label="Tell me when answered"
        aria-pressed="${on}"
        title="${tip(
          "Tell me when answered: list the answer in Needs you." + learnt,
          "send-flagged",
        )}"
        @click="${() => this.#toggleBell(session.id)}"
      >${icon("bell")}${icon("bell-filled")}</button>
    `;
  }

  #composerKey(event: KeyboardEvent): void {
    // On a phone Return is a new line and the button sends; with a keyboard
    // Return sends and Shift-Return is a new line. Cmd- or Ctrl-Return
    // always sends.
    if (event.key !== "Enter" || event.isComposing) return;
    if ((event.metaKey || event.ctrlKey) && event.shiftKey) {
      // ⌘⇧↵: send, and tell me when it is answered.
      event.preventDefault();
      this.#send(true);
    } else if (
      event.metaKey || event.ctrlKey || (!event.shiftKey && !coarsePointer)
    ) {
      event.preventDefault();
      this.#send();
    }
  }

  /**
   * The rule "Always allow…" offers on a Codex or Antigravity shell
   * command, when a rule could cover it.
   */
  #alwaysAllow(act: HeldAct) {
    const session = this.#sessions.get(act.sessionId);
    const command = shellCommand(act.toolName, act.input);
    if (!session || session.provider === "claude" || command === null) {
      return undefined;
    }
    return suggestRule(command, {
      cwd: shellCwd(act.input) ?? session.cwd,
      home: this.#description?.homeDir ?? null,
    }) ?? undefined;
  }

  async #answer(
    act: HeldAct,
    decision: "allow" | "deny",
    card: Element,
    always = false,
  ): Promise<void> {
    const note = card.querySelector<HTMLInputElement>(".held-note")?.value;
    let allowRule: { prefix: string; directory: string | null } | undefined;
    if (always) {
      const prefix = card.querySelector<HTMLInputElement>(".held-rule-prefix")
        ?.value.trim() ?? "";
      if (!prefix) {
        this.#fail("Give the words the commands begin with.");
        return;
      }
      const scope = card.querySelector<HTMLInputElement>(".held-rule-dir");
      allowRule = {
        prefix,
        directory: scope?.checked ? scope.dataset.directory ?? null : null,
      };
    }
    let answers: Record<string, string> | undefined;
    const view = heldView(act);
    let panelData: string | undefined;
    if (view.kind === "panel" && decision === "allow") {
      const data = this.#drafts.get(panelDraft(act.id));
      panelData = typeof data === "string" ? data : undefined;
      if (panelData === undefined && !note?.trim()) {
        this.#fail("Use the panel first, or write something to the agent.");
        return;
      }
    }
    if (view.kind === "questions" && decision === "allow") {
      // From the drafts, which every keystroke and pick is written to: they
      // hold the questions not on show as well as the one that is.
      answers = questionAnswers(
        view.questions,
        questionDrafts(act.id, view.questions, (key) => this.#drafts.get(key)),
      );
    }
    const receipt = await this.#command({
      kind: "answer-held-act",
      sessionId: act.sessionId,
      heldActId: act.id,
      // The digest of the act as this page displayed it.
      digest: act.digest,
      decision,
      note: note?.trim() || undefined,
      answers,
      ...(panelData !== undefined ? { panelData } : {}),
      ...(allowRule ? { allowRule } : {}),
    }, act.id);
    if (receipt.status === "succeeded") this.#drafts.clear(`held:${act.id}:`);
  }

  // Rendering

  /** Spare-quota work, by session: recomputed each render (spare-mark.ts). */
  #spareMarks = new Map<string, SpareMark>();

  /** The same, for the switcher: one function, so its property holds. */
  #spareMarkOf = (sessionId: string) => this.#spareMark(sessionId);

  /** A session's spark, if it is spare-quota work. */
  #spareMark(sessionId: string): TemplateResult | typeof nothing {
    return spareMarkView(
      this.#spareMarks.get(sessionId),
      shortProfile,
      (ms) => resetGlance(ms / 1000),
    );
  }

  #sidebar(): TemplateResult {
    // Top-level rows, grouped and sorted as this browser chose.
    const roots: SessionRecord[] = [];
    const archived: SessionRecord[] = [];
    const orchestrators: SessionRecord[] = [];
    // Every session waiting on an answer, wherever it would otherwise be.
    const needsYou: SessionRecord[] = [];
    // Teams' roots, by team: listed under one folded row each.
    const liveTeams = new Set(
      (this.#description?.teams ?? []).map((team) => team.id),
    );
    const teamed = new Map<string, SessionRecord[]>();
    // Question sessions with an answer the user has not opened yet.
    const answers: SessionRecord[] = [];
    const sessions = [...this.#sessions.values()].sort((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt)
    );
    // A session another one spawned is listed under it, for as long as both
    // are in view: an archived one goes with the archived. One still live
    // under an archived session is listed under the nearest one above that
    // is not, or at the top: archiving one session never hides another.
    const children = new Map<string, SessionRecord[]>();
    // Every session started by another and in view with it, wherever it is
    // listed, for the line a folded row shows of what is under it.
    const spawned = new Map<string, SessionRecord[]>();
    const above = new Map<string, string>();
    for (const session of sessions) {
      const shown = session.archived ? undefined : this.#shownParent(session);
      if (shown) above.set(session.id, shown.id);
    }
    const nested = (session: SessionRecord) => above.has(session.id);
    for (const session of sessions) {
      // A claims run's session is reached from the Claims page, where the run
      // is listed; one per run would bury the archive. One the human brought
      // back to read is pinned with helm's other sessions of its own.
      if (session.role === "claims" && session.archived) continue;
      if (nested(session)) {
        const parentId = above.get(session.id)!;
        spawned.set(parentId, [...(spawned.get(parentId) ?? []), session]);
      }
      if (
        (session.role === "orchestrator" || session.role === "claims") &&
        !session.archived
      ) {
        orchestrators.push(session);
        continue;
      }
      // Needs you is a todo list of items: each session that waits on the
      // user, one line, transcluded. It stays in its place below as well.
      if (
        (waitsOnYou(session, this.#heldCount(session)) &&
          this.#grace.settled(session.id)) ||
        // An answer to their own message they have not acknowledged: one
        // quiet line, until they do.
        answerPending(session)
      ) needsYou.push(session);
      // An unread answer is not a todo, but it is what the user asked for:
      // listed above the fold, in its place below as well, until opened.
      else if (answerUnread(session)) answers.push(session);
      if (nested(session)) {
        const parentId = above.get(session.id)!;
        children.set(parentId, [...(children.get(parentId) ?? []), session]);
      } else if (session.archived) archived.push(session);
      else if (session.teamId && liveTeams.has(session.teamId)) {
        // A team's root is listed under its team's row (session-groups.md).
        teamed.set(session.teamId, [
          ...(teamed.get(session.teamId) ?? []),
          session,
        ]);
      } else roots.push(session);
    }
    // Spare-quota offers with something to start: one quiet line each.
    const offers = (this.#description?.spareOffers ?? []).filter((offer) =>
      offer.picks.length > 0
    );
    const parkedCount =
      sessions.filter((session) => session.parked && !session.archived).length;
    const row = (
      session: SessionRecord,
      depth = 0,
      named = false,
    ): TemplateResult => {
      const held = this.#heldCount(session);
      const needs = this.#needs(session);
      // A top-level row names its repository, unless its section does, and
      // its directory when it is another.
      const where = [
        depth === 0 && !named ? baseName(session.group) : "",
        session.cwd === session.group ? "" : baseName(session.cwd),
      ].filter(Boolean).join(" › ");
      // Started by a session now archived: where it came from stays said.
      const from = this.#archivedParent(session);
      const details = [
        serviceAndModel(
          session,
          this.#description?.models[session.profile] ?? [],
        ),
        ...(where ? [where] : []),
        ...(from ? [`from ${from.title}`] : []),
      ];
      const tone = this.#toneOf(session);
      const toneLabel = tone === "asks"
        ? asksLabel(session) ?? TONE_LABEL[tone]
        : TONE_LABEL[tone];
      const statusLabel = STATUS_LABEL[session.status];
      const meta = [
        needs ? needsText(needs) : toneLabel ?? statusLabel,
        ...details,
      ].join(" · ");
      const detailsView = [
        this.#modelName(session),
        ...(where ? [where] : []),
        ...(from ? [`from ${from.title}`] : []),
      ]
        .flatMap((part) => [" · ", part]);
      // Where its work stands; a need the row already says is not repeated.
      const chip = phaseChip(session.phase, {
        status: session.status,
        needsShown: needs !== null || tone === "asks" ||
          session.status === "waiting" || held > 0,
      });
      const { nodes, hidden, showing } = this.#railOf(session);
      const open = this.#rail.isOpen(session.id);
      const kids = depth < 8
        ? [...(children.get(session.id) ?? [])].sort((a, b) =>
          a.createdAt.localeCompare(b.createdAt)
        )
        // Bounded, in case stored links ever formed a loop.
        : [];
      // An archived session waits on no one, whatever it still holds.
      const liveOf = (each: SessionRecord) =>
        each.archived
          ? null
          : this.#needs(each) || each.status === "waiting" || each.asks
          ? "needs-you"
          : each.status === "working"
          ? "working"
          : each.status === "error"
          ? "failed"
          : null;
      const below = tallyBelow(
        session.id,
        (id) => spawned.get(id) ?? [],
        liveOf,
      );
      const under: Under = {
        total: nodes.length + kids.length,
        working: below.working + runningIn(nodes),
        needsYou: below.needsYou,
        failed: below.failed + failedIn(nodes),
      };
      const folded = open ? "" : underLine(under);
      // Waiting on its own while work goes on below is not quiet: the row
      // reads as live, by proxy, and dims only once nothing under it works.
      const hushed = quiet(session) &&
        (!!session.parked || under.working === 0);
      const proxied = !hushed && !!session.wait && !session.wait.user;
      // One dot for each session or sub-agent directly under the row,
      // sessions first, each as made. Those listed elsewhere (waiting on
      // you, at the top) are here too: they are what most wants seeing.
      const dotSources = (): DotSource[] => [
        ...[...(spawned.get(session.id) ?? [])]
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
          .map((child): DotSource => {
            const live = liveOf(child);
            const needs = this.#needs(child);
            const tally = tallyBelow(
              child.id,
              (id) => spawned.get(id) ?? [],
              liveOf,
            );
            return {
              id: child.id,
              kind: "session",
              title: child.title,
              tone: live === "needs-you"
                ? "waiting"
                : this.#toneOf(child) === "unread"
                ? "unread"
                // Waiting on its own while work goes on under it: live.
                : child.status === "idle" && !child.parked && child.wait &&
                    !child.wait.user &&
                    tally.working + runningIn(this.#railOf(child).nodes) > 0
                ? "working"
                : child.status,
              status: needs
                ? needsText(needs)
                : (this.#toneOf(child) === "asks"
                  ? asksLabel(child)
                  : TONE_LABEL[this.#toneOf(child)]) ??
                  STATUS_LABEL[child.status],
              model: serviceAndModel(
                child,
                this.#description?.models[child.profile] ?? [],
              ),
              below: {
                working: tally.working + runningIn(this.#railOf(child).nodes),
                needsYou: tally.needsYou,
              },
            };
          }),
        ...nodes.map((node): DotSource => ({
          id: node.agent.id,
          kind: "subagent",
          title: node.agent.description,
          tone: node.agent.state === "running" ? "working" : node.agent.state,
          status: node.agent.promotedTo
            ? "own session"
            : SUBAGENT_STATE_LABEL[node.agent.state],
          model: "",
          below: { working: runningIn(node.children), needsYou: 0 },
        })),
      ];
      const gauge = contextGauge(session.context);
      const load = heavyLoad(this.#load, session.id);
      const key = `session:${session.id}`;
      const mark = rowMark(
        { sessionId: session.id, subagentId: null },
        this.#place(),
        session.subagents,
      );
      const menu = (at: Point | DOMRect, opener: HTMLElement) =>
        this.#openSessionMenu(session, at, opener);
      return html`
        <div class="session-entry" style="--depth: ${depth}">
          <div class="rail-line ${this.#menuFor === key ? "menu-open" : ""}">
            ${this.#railRenaming === session.id
              ? html`
                <div class="session-row renaming">
                  <span class="dot ${tone}"></span>
                  <input
                    class="rail-rename"
                    data-draft="rail-rename:${session.id}"
                    aria-label="Session name"
                    maxlength="200"
                    .value="${session.title}"
                    @blur="${(event: Event) =>
                      this.#endRailRename(session, event, true)}"
                    @keydown="${(event: KeyboardEvent) => {
                      if (event.key === "Enter") {
                        (event.currentTarget as HTMLElement).blur();
                      } else if (event.key === "Escape") {
                        event.stopPropagation();
                        this.#endRailRename(session, event, false);
                      }
                    }}"
                  >
                </div>
              `
              : html`
                <a
                  class="session-row ${mark} ${depth > 0
                    ? "child"
                    : ""} ${hushed ? "parked" : ""} ${session.kind === "notes"
                    ? "notes"
                    : ""}"
                  aria-current="${mark === "current" ? "page" : "false"}"
                  title="${[
                    mark === "holds-current"
                      ? "Back to the session from its sub-agent"
                      : depth > 0
                      ? "Started by the session above"
                      : "",
                    session.phase?.goal
                      ? `Goal: ${plainInline(session.phase.goal)}`
                      : "",
                  ].filter(Boolean).join("\n\n") || nothing}"
                  href="#/s/${session.id}"
                  @contextmenu="${(event: MouseEvent) =>
                    this.#menuEvent(event, menu)}"
                  @long-press="${(event: CustomEvent<Point>) =>
                    menu(event.detail, event.currentTarget as HTMLElement)}"
                  @pointerdown="${this.#longPress.down}"
                  @pointermove="${this.#longPress.move}"
                  @pointerup="${this.#longPress.up}"
                  @pointercancel="${this.#longPress.up}"
                  @click="${(event: Event) => this.#longPress.swallow(event)}"
                >
                  <span
                    class="dot ${proxied && tone === "idle"
                      ? "working"
                      : tone} ${hushed ? "ring" : ""}"
                    title="${proxied
                      ? `Waiting on its own; ${under.working} working below`
                      : toneLabel ??
                        (session.status === "listening"
                          ? waitingOnTitle(
                            session.statusDetail,
                            session.wait ?? null,
                          ) ?? STATUS_LABEL[session.status]
                          : STATUS_LABEL[session.status])}"
                  ></span>
                  <span class="session-title ${tone === "unread"
                    ? "unread"
                    : ""}">
                    ${session.parked
                      ? html`<span class="parked-mark" title="${
                        session
                            .parkedUntil
                          ? `Parked until ${
                            parkedUntilLabel(session.parkedUntil)
                          }`
                          : "Parked until something new"
                      }">${icon("pause")}</span>`
                      : proxied
                      ? html`
                        <span
                          class="parked-mark live"
                          title="Waiting: ${plainInline(
                            session.wait!.summary,
                          )} · ${under.working} working below"
                        >${icon("below")}</span>
                      `
                      : session.wait && !session.wait.user
                      ? html`
                        <span
                          class="parked-mark ${session.wait.limit
                            ? "limit"
                            : ""}"
                          title="${session.wait.limit
                            ? waitLine(session.wait)
                            : `Waiting: ${plainInline(session.wait.summary)}`}"
                        >${icon("pause")}</span>
                      `
                      : nothing}${this.#spareMark(session.id)}${kindMark(
                        session.kind,
                      ) ?? nothing}${session.title}
                    <span class="session-meta" title="${chip
                      ? `${chip.title} · ${meta}`
                      : meta}">${chip
                      ? html`
                        <span
                          class="phase-chip ${chip.tone}"
                          title="${chip.title}"
                        ><span class="visually-hidden">${chip
                          .title}. </span><span
                                                  aria-hidden="true"
                                                >${chip.text}</span></span>
                      `
                      : nothing}${session.parked && session.parkedUntil
                      ? html`<span class="parked-until">until ${
                        parkedUntilLabel(session.parkedUntil)
                      } · </span>`
                      : nothing}${needs
                      ? html`<span class="needs">${needsView(needs)}</span>`
                      : tone === "asks"
                      ? html`<span class="needs">${toneLabel}</span>`
                      : session.wait && !session.wait.user &&
                          session.status === "idle"
                      ? waitLine(session.wait, Date.now(), under.working)
                      : session.status === "listening"
                      ? html`<span title="${
                        waitingOnTitle(
                          session.statusDetail,
                          session.wait ?? null,
                        ) ?? nothing
                      }">${statusLabel}</span>`
                      : statusLabel}${detailsView}</span>
                  </span>
                  ${gauge && gauge.level !== "ok"
                    ? html`<span class="context-hot ${gauge.level}" title="${gauge.title}">${gauge.percent}%</span>`
                    : nothing}
                  ${load ? this.#loadChip(load) : nothing}
                  ${this.#quietChip(session.id)}
                  ${held > 0
                    ? html`<span class="held-count" title="Held acts">${held}</span>`
                    : nothing}
                  ${archiveAsk(session) !== null
                    ? html`
                      <span
                        class="archive-ask"
                        title="Asks to be archived: ${plainInline(
                          archiveAsk(session)!,
                        )}"
                      >archive?</span>
                    `
                    : nothing}
                </a>
              `}
            <button
              class="row-more"
              aria-label="Actions for ${session.title}"
              title="Actions"
              aria-haspopup="menu"
              aria-expanded="${this.#menuFor === key}"
              @click="${(event: Event) => {
                const button = event.currentTarget as HTMLElement;
                if (this.#menu()?.justClosed(key)) return;
                menu(button.getBoundingClientRect(), button);
              }}"
            >${icon("more")}</button>
            ${this.#expander(session.id, nodes, under)}
          </div>
          ${folded
            ? this.#underDots(session.id, folded, dotSources(), nodes)
            : nothing}
          ${this.#subagentList(session.id, nodes)}
          ${open && (hidden > 0 || showing)
            ? html`
              <button
                class="plain show-cleared"
                @click="${() => {
                  this.#setShowCleared(session.id, !showing);
                }}"
              >${showing ? "Hide cleared" : `Show cleared (${hidden})`}</button>
            `
            : nothing}
        </div>
        ${open ? kids.map((child) => row(child, depth + 1)) : nothing}
      `;
    };
    return html`
      <nav class="sidebar">
        <header>
          <span class="brand">helm</span>
          <span
            class="link ${this.#connected ? "up" : "down"}"
            title="${this.#connected ? "Connected" : "Reconnecting"}"
          >${this.#connected ? "" : "reconnecting…"}</span>
          <button
            class="icon-button"
            title="${tip("Find a session", "switch")}"
            aria-label="Find a session"
            aria-keyshortcuts="${MAC ? "Meta+K" : "Control+K"}"
            @click="${() => this.#openSwitcher()}"
          >
            <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
              <circle
                cx="7"
                cy="7"
                r="4.25"
                fill="none"
                stroke="currentColor"
                stroke-width="1.4"
              />
              <path
                d="M10.2 10.2l3.3 3.3"
                fill="none"
                stroke="currentColor"
                stroke-width="1.4"
                stroke-linecap="round"
              />
            </svg>
          </button>
          <button
            class="icon-button"
            title="${tip(
              "Route: say what happened, and send it to its session or start one",
              "route",
            )}"
            aria-label="Route something that happened"
            aria-keyshortcuts="${MAC ? "Meta+J" : "Control+J"}"
            @click="${() => this.#openQuickRoute()}"
          >
            <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
              <path
                d="M2 8h5.5M7.5 8 12 3.5M7.5 8l4.5 4.5M9.5 3.5H12V6M9.5 12.5H12V10"
                fill="none"
                stroke="currentColor"
                stroke-width="1.4"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
          </button>
          <button
            class="icon-button"
            title="${tip(
              "Feedback: say what should change about helm",
              "feedback",
            )}"
            aria-label="Feedback"
            aria-keyshortcuts="f"
            @click="${() => this.#openFeedback()}"
          >
            <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
              <path
                d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z"
                fill="none"
                stroke="currentColor"
                stroke-width="1.4"
                stroke-linejoin="round"
              />
            </svg>
          </button>
          ${this.#claimsNext()} ${this.#headerMore()}
          <div class="new-split">
            <button
              class="primary new-button"
              title="${tip("New session", "new-session")}"
              aria-label="New session"
              aria-keyshortcuts="c"
              @click="${() => this.#newFrom(null)}"
              @contextmenu="${(event: MouseEvent) => {
                if (!this.#description?.templates.length) return;
                event.preventDefault();
                this.#templateMenu(
                  { x: event.clientX, y: event.clientY },
                  event.currentTarget as HTMLElement,
                );
              }}"
            ><span aria-hidden="true">+</span> New ${keycap(
              "new-session",
            )}</button>
            ${this.#description?.templates.length
              ? html`
                <button
                  class="primary new-templates"
                  title="New session from a template"
                  aria-label="New session from a template"
                  aria-haspopup="menu"
                  aria-expanded="${this.#menuFor === "new-templates"}"
                  @click="${(event: MouseEvent) => {
                    const button = event.currentTarget as HTMLElement;
                    this.#templateMenu(button.getBoundingClientRect(), button);
                  }}"
                ><svg
                  viewBox="0 0 10 10"
                  width="10"
                  height="10"
                  aria-hidden="true"
                ><path
                  d="M2 3.5l3 3 3-3"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.5"
                /></svg></button>
              `
              : nothing}
          </div>
        </header>
        ${this.#quietBanner()} ${this.#checkoutBanner()} ${this.#updateBanner()}
        ${this.#redCiCards()}
        <div class="groups">
          ${orchestrators.length > 0
            ? html`<section class="pinned">${
              // Fixed, not by activity: the orchestrator, then the gardener.
              [...orchestrators].sort((a, b) =>
                Number(a.role === "claims") - Number(b.role === "claims")
              ).map((session) => row(session))}</section>`
            : nothing}
          ${needsYou.length > 0 || parkedCount > 0 || offers.length > 0
            ? html`
              <section class="needs-you">
                <h2>Needs you</h2>
                ${offers.map((offer) => this.#offerItem(offer))}
                ${needsYou.map((session) => this.#needsItem(session))}
                ${parkedCount > 0
                  ? html`
                    <button
                      class="plain parked-line"
                      title="Parked: not now. Show the first parked row."
                      @click="${() =>
                        this.#focusRow(".sidebar a.session-row.parked", null)}"
                    >${parkedCount} parked</button>
                  `
                  : nothing}
              </section>
            `
            : nothing}
          ${answers.length > 0
            ? html`
              <section class="needs-you answers">
                <h2>Answers</h2>
                ${answers.map((session) => this.#needsItem(session))}
              </section>
            `
            : nothing}
          ${this.#teamSections(teamed, row)}
          ${roots.length > 0 ? this.#railViewControl() : nothing}
          ${this.#railSections(roots, spawned, row)}
          ${archived.length > 0
            ? html`
              <section>
                <button
                  class="plain show-archived"
                  title="${tip(
                    `${this.#showArchived ? "Hide" : "Show"} archived`,
                    "go-archived",
                  )}"
                  @click="${() => {
                    this.#showArchived = !this.#showArchived;
                    this.requestUpdate();
                  }}"
                >
                  ${this.#showArchived ? "Hide" : "Show"} archived
                  (${archived.length})
                </button>
                ${this.#showArchived
                  ? archived.map((session) => row(session))
                  : nothing}
              </section>
            `
            : nothing}
        </div>
        <footer>
          ${this.#remoteCpuView()} ${this.#loadView()} ${this
            .#keepAwakeView()} ${this.#limitsView()}
          <button
            class="plain shortcuts-button"
            title="${tip("Keyboard shortcuts", "help")}"
            aria-label="Keyboard shortcuts"
            aria-keyshortcuts="?"
            @click="${() => this.#toggleHelp()}"
          >${keycap("help")} Shortcuts</button>
        </footer>
      </nav>
    `;
  }

  /**
   * The session a live one is listed under: the nearest above it that is
   * not archived, past any that are. None, when every one above is.
   */
  #shownParent(session: SessionRecord): SessionRecord | undefined {
    for (
      let at = session, hops = 0;
      at.parentId && hops < 8;
      hops++
    ) {
      const parent = this.#sessions.get(at.parentId);
      if (!parent) return undefined;
      if (!parent.archived) return parent;
      at = parent;
    }
    return undefined;
  }

  /** The session that started this one, if the user has archived it. */
  #archivedParent(session: SessionRecord): SessionRecord | undefined {
    const parent = session.parentId
      ? this.#sessions.get(session.parentId)
      : undefined;
    return !session.archived && parent?.archived ? parent : undefined;
  }

  /**
   * The teams' rows (docs/session-groups.md §3): one folded row a team,
   * above the projects, saying how many work and wait to start; unfolded,
   * its roots, each with its bonus or keep-going chip. The ⋯ menu acts on
   * the whole team.
   */
  #teamSections(
    teamed: Map<string, SessionRecord[]>,
    row: (session: SessionRecord, depth?: number) => TemplateResult,
  ): TemplateResult | typeof nothing {
    const teams = (this.#description?.teams ?? []).filter((team) =>
      (teamed.get(team.id)?.length ?? 0) > 0 || team.queue.length > 0
    );
    if (teams.length === 0) return nothing;
    const clock = (ms: number) =>
      new Date(ms).toLocaleTimeString([], {
        hour: "numeric",
        minute: "2-digit",
      });
    return html`
      <section class="teams">
        ${teams.map((team) => {
          const members = [...(teamed.get(team.id) ?? [])].sort((a, b) =>
            a.createdAt.localeCompare(b.createdAt)
          );
          const working = members.filter((member) =>
            member.status === "working" || member.status === "waiting"
          ).length;
          const open = this.#openTeams.has(team.id);
          const key = `team:${team.id}`;
          const parts = [
            ...(working > 0 ? [`${working} working`] : []),
            ...(members.length - working > 0
              ? [`${members.length - working} idle`]
              : []),
            ...(team.queue.length > 0
              ? [`${team.queue.length} ${team.held ? "held" : "queued"}`]
              : []),
          ];
          const menu = (button: HTMLElement) =>
            this.#showMenu(
              [
                {
                  kind: "action",
                  label: "Stop all",
                  title: "Stop every member, and start nothing more from " +
                    "the queue until you resume it",
                  run: () =>
                    void this.#command({
                      kind: "team",
                      teamId: team.id,
                      action: "stop",
                    }),
                },
                ...(team.held && team.queue.length > 0
                  ? [{
                    kind: "action" as const,
                    label: "Resume the queue",
                    run: () =>
                      void this.#command({
                        kind: "team",
                        teamId: team.id,
                        action: "resume",
                      }),
                  }]
                  : []),
                {
                  kind: "action",
                  label: "Archive finished",
                  title: "Archive members that are idle and wait on nothing",
                  run: () =>
                    void this.#command({
                      kind: "team",
                      teamId: team.id,
                      action: "archive-finished",
                    }),
                },
                {
                  kind: "action",
                  label: "Ungroup",
                  title: "List its sessions as usual, and drop what is queued",
                  run: () =>
                    void this.#command({
                      kind: "team",
                      teamId: team.id,
                      action: "ungroup",
                    }),
                },
              ],
              button.getBoundingClientRect(),
              key,
              `Actions for ${team.title}`,
              button,
            );
          return html`
            <div class="session-entry team-entry" data-team="${team.id}">
              <div class="rail-line ${this.#menuFor === key
                ? "menu-open"
                : ""}">
                <button
                  class="session-row team-row plain"
                  aria-expanded="${open}"
                  title="${team.missed.length > 0
                    ? team.missed.map((miss) =>
                      `${miss.start.title}: ${miss.why}`
                    ).join("\n")
                    : nothing}"
                  @click="${() => {
                    if (open) {
                      this.#openTeams.delete(team.id);
                    } else this.#openTeams.add(team.id);
                    this.requestUpdate();
                  }}"
                >
                  <span class="dot ${working > 0 ? "working" : "idle"}"></span>
                  <span class="session-title">
                    ${icon("spark")} ${team.title}
                    <span class="session-meta">${parts.join(" · ")}</span>
                  </span>
                </button>
                <button
                  class="row-more"
                  aria-label="Actions for ${team.title}"
                  title="Actions"
                  aria-haspopup="menu"
                  aria-expanded="${this.#menuFor === key}"
                  @click="${(event: Event) => {
                    if (this.#menu()?.justClosed(key)) {
                      return;
                    }
                    menu(event.currentTarget as HTMLElement);
                  }}"
                >${icon("more")}</button>
              </div>
              ${open
                ? members.map((member) =>
                  html`${row(member, 1)}${this.#deadlineChip(member, clock)}`
                )
                : nothing}
            </div>
          `;
        })}
      </section>
    `;
  }

  /**
   * A team member's "bonus only" (held at its deadline) or "keeps going"
   * chip: a tap flips it.
   */
  #deadlineChip(
    member: SessionRecord,
    clock: (ms: number) => string,
  ): TemplateResult | typeof nothing {
    const deadline = member.deadline;
    const until = member.pin?.until ?? null;
    if (deadline?.firedAt !== undefined) {
      return html`<div class="team-chip muted" style="--depth: 1">held at ${
        clock(deadline.at)
      }</div>`;
    }
    const at = deadline?.at ?? until;
    if (at === null || at === undefined) return nothing;
    return html`
      <div class="team-chip" style="--depth: 1">
        <button
          class="plain"
          title="${deadline
            ? "Bonus only: wrapped up and held at " + clock(at) +
              ". Tap to let it keep going after."
            : "Keeps going after " + clock(at) +
              " as an ordinary session. Tap to make it bonus only."}"
          @click="${() =>
            void this.#command({
              kind: "set-deadline",
              sessionId: member.id,
              at: deadline ? null : at,
            })}"
        >${deadline
          ? `bonus only · until ${clock(at)}`
          : `keeps going after ${clock(at)}`}</button>
      </div>
    `;
  }

  /**
   * A spare-quota offer as an item of Needs you (docs/spare-quota.md §3½):
   * one quiet line that opens the offer on the Dreams page. It stays until
   * the user answers it there, or it lapses.
   */
  #offerItem(offer: SpareOffer): TemplateResult {
    const until = new Date(offer.resetsAt).toLocaleTimeString([], {
      hour: "numeric",
      minute: "2-digit",
    });
    return html`
      <div class="session-entry needs-entry">
        <div class="rail-line">
          <a
            class="session-row needs-item offer-item-line"
            href="#/dreams"
            title="${offerLine(offer, shortProfile(offer.profile), until)}"
          >
            <span class="dot spare"></span>
            <span class="session-title">
              ${icon("spark")} Spare quota: ${shortProfile(offer.profile)}
              <span class="session-meta"><span class="needs quiet"
              >~${Math.round(offer.spendable * 100)}% until ${until} · ${offer
                .picks.length} suggestion${offer.picks.length === 1
                ? ""
                : "s"}</span></span>
            </span>
          </a>
        </div>
      </div>
    `;
  }

  /**
   * One item of Needs you: the session that waits on the user, wherever it
   * is in the tree, as a line or two: what it needs, and the root it is
   * under. Never what is under it: that stays in the tree below.
   */
  #needsItem(session: SessionRecord): TemplateResult {
    const held = this.#heldCount(session);
    const needs = this.#needs(session);
    const tone = this.#toneOf(session);
    const toneLabel = answerUnread(session) && tone === "unread"
      ? "New answer"
      : answerPending(session) && tone !== "asks"
      ? "answer ready"
      : tone === "asks"
      ? asksLabel(session) ?? TONE_LABEL[tone]
      : TONE_LABEL[tone];
    // The session it is under, if it is a sub-session: its parent, as near
    // as is in view (the root would say "in the orchestrator" of nearly
    // every one). The whole path is in the tooltip and on its overview.
    const parent = this.#shownParent(session);
    const path: string[] = [];
    for (
      let at: SessionRecord | undefined = parent, hops = 0;
      at && hops < 8;
      hops++, at = this.#shownParent(at)
    ) path.unshift(at.title);
    const mark = rowMark(
      { sessionId: session.id, subagentId: null },
      this.#place(),
      session.subagents,
    );
    const key = `session:${session.id}`;
    const menu = (at: Point | DOMRect, opener: HTMLElement) =>
      this.#openSessionMenu(session, at, opener);
    return html`
      <div class="session-entry needs-entry">
        <div class="rail-line ${this.#menuFor === key ? "menu-open" : ""}">
          <a
            class="session-row needs-item ${mark}"
            aria-current="${mark === "current" ? "page" : "false"}"
            href="#/s/${session.id}"
            title="${parent ? `In ${path.join(" › ")}` : nothing}"
            @contextmenu="${(event: MouseEvent) =>
              this.#menuEvent(event, menu)}"
            @long-press="${(event: CustomEvent<Point>) =>
              menu(event.detail, event.currentTarget as HTMLElement)}"
            @pointerdown="${this.#longPress.down}"
            @pointermove="${this.#longPress.move}"
            @pointerup="${this.#longPress.up}"
            @pointercancel="${this.#longPress.up}"
            @click="${(event: Event) => this.#longPress.swallow(event)}"
          >
            <span class="dot ${tone}"></span>
            <span class="session-title">
              ${this.#spareMark(session.id)}${kindMark(session.kind) ??
                nothing}${session.title}
              <span class="session-meta">${needs
                ? html`<span class="needs">${needsView(needs, false)}</span>`
                : html`<span class="needs ${
                  toneLabel === "answer ready" ? "quiet" : ""
                }">${
                  toneLabel ??
                    STATUS_LABEL[session.status]
                }</span>`}${parent
                ? html`<span class="needs-in"> · in ${parent.title}</span>`
                : nothing}</span>
            </span>
            ${held > 0
              ? html`<span class="held-count" title="Held acts">${held}</span>`
              : nothing}
          </a>
          <button
            class="row-more"
            aria-label="Actions for ${session.title}"
            title="Actions"
            aria-haspopup="menu"
            aria-expanded="${this.#menuFor === key}"
            @click="${(event: Event) => {
              const button = event.currentTarget as HTMLElement;
              if (this.#menu()?.justClosed(key)) return;
              menu(button.getBoundingClientRect(), button);
            }}"
          >${icon("more")}</button>
        </div>
      </div>
    `;
  }

  /** Who a profile is signed in as: the email, else the plan. */
  /** Whether a profile is signed in, as far as helm has heard. */
  #login = (profile: string): LoginState =>
    loginState(
      profile,
      this.#description?.accounts ?? {},
      this.#description?.signedOut ?? [],
    );

  #accountLabel(profile: string): string | null {
    const account = this.#description?.accounts[profile];
    return account?.email ?? account?.plan ?? null;
  }

  #accountTitle(profile: string): string {
    const account = this.#description?.accounts[profile];
    return [
      `Profile ${profile}`,
      account?.email,
      account?.plan && `${account.plan} plan`,
      account?.organization,
    ].filter(Boolean).join("\n");
  }

  /**
   * The button that opens or closes what is under a row, if anything: its
   * sub-agents, and for a session the sessions it started.
   */
  #expander(
    id: string,
    nodes: RailNode[],
    under: Under = {
      total: nodes.length,
      working: runningIn(nodes),
      needsYou: 0,
    },
  ): TemplateResult | typeof nothing {
    if (under.total === 0) return nothing;
    const open = this.#rail.isOpen(id);
    const running = under.working;
    const label = [
      `${under.total} sub-agent${under.total === 1 ? "" : "s"}`,
      ...(under.needsYou > 0 ? [`${under.needsYou} waiting on you`] : []),
      ...((under.failed ?? 0) > 0 ? [`${under.failed} failed`] : []),
      ...(running > 0 ? [`${running} running`] : []),
    ].join(", ");
    return html`
      <button
        class="expander ${open ? "open" : ""} ${running > 0
          ? "busy"
          : ""} ${under.needsYou > 0 ? "needs" : ""}"
        aria-expanded="${open}"
        aria-label="${open ? "Hide" : "Show"} ${label}"
        title="${id === this.#currentId ? tip(label, "fold") : label}"
        @click="${() => {
          this.#rail.toggle(id);
          this.requestUpdate();
        }}"
      >
        <span class="count">${under.total}</span>
        <span class="chevron" aria-hidden="true"></span>
      </button>
    `;
  }

  /**
   * What a folded row holds, a dot for each: hovered or focused, a dot says
   * what it is; pressed, it opens it. A tap on a touch screen first shows
   * what it is, and a second tap (on it or on its bubble) opens it.
   */
  #underDots(
    sessionId: string,
    summary: string,
    sources: DotSource[],
    nodes: RailNode[],
  ): TemplateResult {
    const { dots, more } = underDots(sources);
    const go = (dot: (typeof dots)[number]) => {
      this.#peekDot = null;
      if (dot.kind === "session") {
        location.hash = placeHash(dot.id);
        return;
      }
      const node = nodes.find((each) => each.agent.id === dot.id);
      if (node) this.#openSubagent(sessionId, node);
    };
    return html`
      <div class="under-dots" role="group" aria-label="${summary}">
        ${dots.map((dot) => {
          const key = `${sessionId}:${dot.id}`;
          const peeked = this.#peekDot === key;
          return html`
            <span class="under-dot ${peeked ? "peeked" : ""}">
              <button
                class="dot-button"
                aria-label="${dot.title}: ${dot.detail}"
                @click="${(event: PointerEvent) => {
                  const touch = event.pointerType
                    ? event.pointerType !== "mouse"
                    : event.detail > 0 && matchMedia("(hover: none)").matches;
                  if (touch && !peeked) {
                    this.#peekDot = key;
                    this.requestUpdate();
                  } else go(dot);
                }}"
              ><span class="dot ${dot.shown}"></span></button>
              <span
                class="dot-bubble"
                aria-hidden="true"
                @click="${() => go(dot)}"
              >
                <span class="dot-bubble-title">${dot.title}</span>
                <span class="dot-bubble-detail">${dot.detail}</span>
              </span>
            </span>
          `;
        })}
        ${more > 0
          ? html`
            <button
              class="plain dots-more"
              aria-label="Show all ${summary}"
              @click="${() => {
                this.#rail.open(sessionId);
                this.requestUpdate();
              }}"
            >+${more}</button>
          `
          : nothing}
        <span class="under-summary" aria-hidden="true">${summary.split(" · ")
          .map((part, index) =>
            html`${index > 0 ? " · " : ""}<span class="${
              part.endsWith(" failed") ? "failed" : ""
            }">${part}</span>`
          )}</span>
      </div>
    `;
  }

  /**
   * A list of sub-agents with those that ended well folded behind one quiet
   * "N done" row, which `key` keeps open or shut for the tab. The open one,
   * and any holding it, stays out of the fold. Only `top` lists fold: below
   * a row the user opened, everything shows.
   */
  #fold(
    sessionId: string,
    nodes: RailNode[],
    key: string,
    top: boolean,
  ): { nodes: RailNode[]; toggle: TemplateResult | typeof nothing } {
    if (!top) return { nodes, toggle: nothing };
    const place = this.#place();
    const all = this.#sessions.get(sessionId)?.subagents ?? [];
    const { live, settled } = foldSettled(
      nodes,
      (agent) =>
        rowMark({ sessionId, subagentId: agent.id }, place, all) !== "",
    );
    if (settled.length === 0) return { nodes, toggle: nothing };
    const open = this.#rail.isOpen(key);
    const count = everyNode(settled).length;
    return {
      nodes: open ? nodes : live,
      toggle: html`
        <li>
          <button
            class="plain show-done ${open ? "open" : ""}"
            aria-expanded="${open}"
            title="${open ? "Hide" : "Show"} the sub-agents that are done"
            @click="${() => {
              this.#rail.toggle(key);
              this.requestUpdate();
            }}"
          >${count} done <span class="chevron" aria-hidden="true"></span></button>
        </li>
      `,
    };
  }

  /** A row's sub-agents, when it is open, each level inside the last. */
  #subagentList(
    sessionId: string,
    nodes: RailNode[],
    parent = sessionId,
    above: RailNode[] = [],
  ): TemplateResult | typeof nothing {
    if (nodes.length === 0 || !this.#rail.isOpen(parent)) return nothing;
    const place = this.#place();
    const all = this.#sessions.get(sessionId)?.subagents ?? [];
    const fold = this.#fold(
      sessionId,
      nodes,
      `done:${parent}`,
      above.length === 0,
    );
    return html`
      <ul class="subagents">
        ${fold.nodes.map((node) => {
          const { agent } = node;
          const dot = agent.state === "running" ? "working" : agent.state;
          const key = `subagent:${agent.id}`;
          const mark = rowMark({ sessionId, subagentId: agent.id }, place, all);
          const menu = (at: Point | DOMRect, opener: HTMLElement) =>
            this.#openSubagentMenu(sessionId, node, above, at, opener);
          return html`
            <li>
              <div class="rail-line ${this.#menuFor === key
                ? "menu-open"
                : ""}">
                <button
                  class="subagent-row ${mark} ${node.cleared ? "cleared" : ""}"
                  aria-current="${mark === "current" ? "page" : "false"}"
                  title="${agent.promotedTo
                    ? `${agent.description} (now a session of its own)`
                    : agent.description}"
                  @contextmenu="${(event: MouseEvent) =>
                    this.#menuEvent(event, menu)}"
                  @long-press="${(event: CustomEvent<Point>) =>
                    menu(event.detail, event.currentTarget as HTMLElement)}"
                  @pointerdown="${this.#longPress.down}"
                  @pointermove="${this.#longPress.move}"
                  @pointerup="${this.#longPress.up}"
                  @pointercancel="${this.#longPress.up}"
                  @click="${(event: Event) => {
                    if (!this.#longPress.swallow(event)) {
                      this.#openSubagent(sessionId, node);
                    }
                  }}"
                >
                  <span class="dot ${dot}"></span>
                  <span class="subagent-title">${agent.description}</span>
                  <span class="subagent-state ${agent.promotedTo
                    ? "promoted"
                    : agent.state}">${agent.promotedTo
                    ? "own session"
                    : SUBAGENT_STATE_LABEL[agent.state]}</span>
                </button>
                ${this.#expander(agent.id, node.children)}
              </div>
              ${this.#subagentList(sessionId, node.children, agent.id, [
                ...above,
                node,
              ])}
            </li>
          `;
        })}
        ${fold.toggle}
      </ul>
    `;
  }

  // Context menus

  #menu(): ContextMenu | null {
    return this.querySelector<ContextMenu>("helm-context-menu");
  }

  /**
   * A right click, a long press on Android, or the context-menu key. From
   * the keyboard there is no pointer, so the menu goes under the row.
   */
  #menuEvent(
    event: MouseEvent,
    open: (at: Point | DOMRect, opener: HTMLElement) => void,
  ): void {
    event.preventDefault();
    this.#longPress.claim();
    const target = event.currentTarget as HTMLElement;
    const keyboard = event.clientX === 0 && event.clientY === 0;
    open(
      keyboard
        ? target.getBoundingClientRect()
        : { x: event.clientX, y: event.clientY },
      target,
    );
  }

  #showMenu(
    items: MenuItem[],
    at: Point | DOMRect,
    key: string,
    label: string,
    opener: HTMLElement,
    submenu?: string,
  ): void {
    const menu = this.#menu();
    if (!menu) return;
    menu.onClose = () => {
      this.#menuFor = null;
      this.requestUpdate();
    };
    menu.open(items, at, { key, label, opener, submenu });
    this.#menuFor = key;
    this.requestUpdate();
  }

  /** A session's sub-agents as its row shows them. */
  #railOf(session: SessionRecord) {
    const tree = subagentTree(session.subagents);
    const showing = this.#showCleared.has(session.id);
    const { nodes, hidden } = railTree(tree);
    return {
      nodes: showing ? railTree(tree, true).nodes : nodes,
      hidden,
      showing,
    };
  }

  #setShowCleared(sessionId: string, show: boolean): void {
    if (show) {
      this.#showCleared.add(sessionId);
      this.#rail.open(sessionId);
    } else {
      this.#showCleared.delete(sessionId);
    }
    this.requestUpdate();
  }

  #openSessionMenu(
    session: SessionRecord,
    at: Point | DOMRect,
    opener: HTMLElement,
    submenu?: string,
  ): void {
    const { nodes, hidden, showing } = this.#railOf(session);
    const items = sessionMenu(session, {
      current: session.id === this.#currentId,
      unread: session.unread && !this.#looking(session),
      providers: this.#description?.providers ?? [],
      models: this.#description?.models[session.profile] ?? [],
      topTierModels: this.#description?.topTierModels,
      profileLabel: (profile) => this.#profileLabel(profile),
      profileTone: (profile) => this.#profileTone(profile),
      rail: nodes,
      hiddenSubagents: hidden,
      showingCleared: showing,
      moving: this.#busy.has(`move:${session.id}`),
      groups: this.#groups(),
      machines: this.#description?.machines ?? [],
      browser: this.#description?.browser === true,
      home: location.origin,
      template: this.#templateOf(session)?.name,
      actions: {
        setMachine: (machine, allowed) =>
          this.#command({
            kind: "set-machine",
            sessionId: session.id,
            machine,
            allowed,
          }),
        setBrowser: (allowed) =>
          this.#command({
            kind: "set-browser",
            sessionId: session.id,
            allowed,
          }),
        open: () => {
          location.hash = `#/s/${session.id}`;
        },
        openInTab: inMacApp() ? undefined : () => {
          open(
            `${location.pathname}${location.search}#/s/${session.id}`,
            "_blank",
            "noopener",
          );
        },
        rename: () => this.#startRailRename(session.id),
        interrupt: () =>
          this.#command({ kind: "interrupt", sessionId: session.id }),
        interruptWith: () => this.#openInterrupt(session.id),
        detach: () => this.#detach(session),
        setMode: (mode) =>
          this.#command({ kind: "set-mode", sessionId: session.id, mode }),
        setModel: (model) =>
          this.#command({ kind: "set-model", sessionId: session.id, model }),
        move: (provider, profile) => this.#move(session, provider, profile),
        moveDirectory: () => this.#openDirDialog(session.id, "move"),
        setGroup: (group) => this.#setGroup(session, group),
        chooseGroup: () => this.#openDirDialog(session.id, "group"),
        copy: (text, what) => this.#copy(text, what),
        feedback: () => this.#openFeedback(session.id),
        saveAsTemplate: () => this.#saveSessionAsTemplate(session),
        updateTemplate: () => this.#updateTemplateFrom(session),
        archive: (archived) => this.#archive(session, archived),
        park: (parked, minutes) => this.#park(session, parked, minutes),
        setPrivate: (isPrivate) =>
          this.#command({
            kind: "set-private",
            sessionId: session.id,
            private: isPrivate,
          }),
        clearSubagents: (ids) => this.#clearSubagents(session.id, ids, true),
        showCleared: (show) => this.#setShowCleared(session.id, show),
        setRead: (state) => this.#setRead(session, state),
        setNotes: (notes) =>
          this.#command(
            {
              kind: "set-repo-kind",
              repoRoot: session.repoRoot,
              repoKind: notes ? "notes" : "code",
            },
            `repo-kind:${session.repoRoot}`,
          ),
        setKind: (kind) =>
          this.#command({
            kind: "set-session-kind",
            sessionId: session.id,
            sessionKind: kind,
          }),
      },
    });
    if (!session.parentId && !session.archived) {
      items.push(
        { kind: "separator" },
        session.pin
          ? {
            kind: "action",
            label: `Unpin from ${this.#profileLabel(session.pin.profile)}`,
            title: "Let what it starts go to any account again",
            run: () =>
              void this.#command({
                kind: "set-pin",
                sessionId: session.id,
                pinned: false,
              }),
          }
          : {
            kind: "action",
            label: `Keep on ${this.#profileLabel(session.profile)}`,
            title: "Keep what it starts on this account, " +
              "not the least-used one",
            run: () =>
              void this.#command({
                kind: "set-pin",
                sessionId: session.id,
                pinned: true,
                until: null,
              }),
          },
      );
    }
    this.#showMenu(
      items,
      at,
      `session:${session.id}`,
      `Actions for ${session.title}`,
      opener,
      submenu,
    );
  }

  /** Takes a session another one started over as the user's own. */
  #detach(session: SessionRecord): void {
    this.#command(
      { kind: "detach-session", sessionId: session.id },
      `detach:${session.id}`,
    );
  }

  /** The groups the sidebar shows sessions under, as it orders them. */
  #groups(): string[] {
    return [
      ...new Set(
        [...this.#sessions.values()]
          .filter((session) => !session.archived && session.role === null)
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
          .map((session) => session.group),
      ),
    ];
  }

  async #setGroup(
    session: SessionRecord,
    group: string | null,
  ): Promise<boolean> {
    const receipt = await this.#command(
      { kind: "set-group", sessionId: session.id, group },
      `group:${session.id}`,
    );
    return receipt.status === "succeeded";
  }

  #openDirDialog(sessionId: string, purpose: "move" | "group"): void {
    this.#dirDialog = { sessionId, purpose };
    this.#dirDialogError = null;
    this.requestUpdate();
    this.updateComplete.then(() =>
      this.querySelector<HTMLInputElement>(".directory-dialog input")?.focus()
    );
  }

  #closeDirDialog(): void {
    this.#dirDialog = null;
    this.#dirDialogError = null;
    this.requestUpdate();
  }

  /** What the directory dialog asks, and does once it has an answer. */
  #dirDialogPanel(): TemplateResult | typeof nothing {
    const dialog = this.#dirDialog;
    const session = dialog && this.#sessions.get(dialog.sessionId);
    if (!dialog || !session) return nothing;
    const moving = dialog.purpose === "move";
    const draft = `${moving ? "move-dir" : "group-dir"}:${session.id}`;
    const busy = this.#busy.has(`move:${session.id}`) ||
      this.#busy.has(`group:${session.id}`);
    const active = session.status === "working" ||
      session.status === "waiting";
    const provider = this.#providerOf(session.provider);
    const label = provider?.id === session.provider
      ? provider.label
      : session.provider;
    const offered = [
      ...new Set([
        ...this.#groups(),
        ...(this.#description?.recentDirectories ?? []),
      ]),
    ].filter((dir) => dir !== session.cwd);
    const submit = async (event: Event) => {
      event.preventDefault();
      const input = (event.currentTarget as HTMLFormElement)
        .querySelector<HTMLInputElement>("input")!;
      const directory = input.value.trim();
      if (!directory) return;
      const done = moving
        ? await this.#moveDirectory(session, directory)
        : await this.#setGroup(session, directory);
      if (done) {
        this.#drafts.clear(draft);
        this.#closeDirDialog();
      }
    };
    return html`
      <div
        class="overlay feedback-overlay"
        @click="${(event: Event) => {
          if (event.target === event.currentTarget) this.#closeDirDialog();
        }}"
      >
        <form
          class="feedback directory-dialog"
          role="dialog"
          aria-label="${moving ? "Move to directory" : "Show under directory"}"
          @submit="${submit}"
        >
          <h1>${moving ? "Move to directory" : "Show under directory"}</h1>
          <p>
            ${moving
              ? html`
                “${session.title}” works in
                <code>${session.cwd}</code>. From its next message its agent
                works in the directory below instead, and the session is
                listed under that directory's repository. It keeps its
                conversation${provider?.resumesElsewhere
                  ? `: ${label} resumes the same thread there.`
                  : !provider?.carriesTranscript
                  ? " in helm's record, which the agent there starts from; " +
                    "it does not have the memory of the one here."
                  : `: helm copies ${label}'s transcript of it to the new ` +
                    "directory. If that cannot be done, the agent there " +
                    "starts from helm's record of the session."}
                Files are not moved. ${active
                  ? "It is working: the turn is cut off, with anything " +
                    "running in the background, and carried on there at once."
                  : "Nothing is spent until you send a message."}
              `
              : html`
                Lists “${session.title}” under the repository of the
                directory below. Its agent keeps working in
                <code>${session.cwd}</code>.
              `}
          </p>
          ${this.#dirDialogError
            ? html`<p class="feedback-error" role="alert">${this.#dirDialogError}</p>`
            : nothing}
          <input
            name="directory"
            data-draft="${draft}"
            aria-label="Directory"
            required
            autocomplete="off"
            autocapitalize="off"
            spellcheck="false"
            placeholder="~/Code/project"
            list="directory-dialog-choices"
          >
          <datalist id="directory-dialog-choices">
            ${offered.map((dir) => html`<option value="${dir}"></option>`)}
          </datalist>
          <div class="feedback-actions">
            <button type="button" @click="${() => this.#closeDirDialog()}">
              Cancel
            </button>
            <button class="primary" ?disabled="${busy}">
              ${moving ? "Move" : "Show here"}
            </button>
          </div>
        </form>
      </div>
    `;
  }

  /**
   * Moves a session's agent to work in another directory, asking first
   * where its provider has not worked in that repository. True if it moved.
   */
  async #moveDirectory(
    session: SessionRecord,
    directory: string,
  ): Promise<boolean> {
    const command: NewCommand = {
      kind: "move",
      sessionId: session.id,
      cwd: directory,
    };
    const busy = `move:${session.id}`;
    const quiet = new Set(["untrusted-directory", "bad-directory"]);
    let receipt = await this.#command(command, busy, quiet);
    if (receipt.error?.code === "untrusted-directory") {
      const provider = this.#providerOf(session.provider);
      const trusted = confirm(
        `${receipt.error.message}\n\n${
          provider?.label ?? session.provider
        } will load that directory's own instructions, settings, hooks and ` +
          "MCP servers. They can run commands on this Mac without asking. " +
          "Move only to a directory you trust.",
      );
      if (!trusted) return false;
      receipt = await this.#command(
        { ...command, trustDirectory: true },
        busy,
        quiet,
      );
    }
    if (receipt.status !== "succeeded") {
      this.#dirDialogError = receipt.error?.message ?? "It could not be moved.";
      this.requestUpdate();
      return false;
    }
    return true;
  }

  #openSubagentMenu(
    sessionId: string,
    node: RailNode,
    above: RailNode[],
    at: Point | DOMRect,
    opener: HTMLElement,
  ): void {
    const items = subagentMenu(node, above, {
      open: () => this.#openSubagent(sessionId, node),
      copy: (text, what) => this.#copy(text, what),
      clear: (ids, cleared) => this.#clearSubagents(sessionId, ids, cleared),
      stop: () =>
        this.#command({
          kind: "stop-subagent",
          sessionId,
          subagentId: node.agent.id,
        }),
      promote: () => {
        const session = this.#sessions.get(sessionId);
        if (session) this.#promoteSubagent(session, node.agent.id);
      },
      openSession: (id) => location.hash = `#/s/${id}`,
    });
    this.#showMenu(
      items,
      at,
      `subagent:${node.agent.id}`,
      `Actions for ${node.agent.description || "sub-agent"}`,
      opener,
    );
  }

  #clearSubagents(sessionId: string, ids: string[], cleared: boolean): void {
    if (ids.length === 0) return;
    this.#command({ kind: "clear-subagents", sessionId, ids, cleared });
  }

  #copy(text: string, what: string): void {
    const failed = () => this.#fail(`Could not copy ${what}: ${text}`);
    if (!navigator.clipboard) return failed();
    navigator.clipboard.writeText(text).then(
      () => this.#note(`Copied ${what}.`),
      failed,
    );
  }

  #note(
    message: string,
    action: { label: string; run: () => void } | null = null,
  ): void {
    this.#notice = message;
    this.#noticeAction = action;
    clearTimeout(this.#noticeTimer);
    // Long enough to reach an action; a plain note goes sooner.
    this.#noticeTimer = setTimeout(() => {
      this.#notice = null;
      this.#noticeAction = null;
      this.requestUpdate();
    }, action ? 8000 : 2500);
    this.requestUpdate();
  }

  #noticeButton(): TemplateResult | typeof nothing {
    const action = this.#noticeAction;
    if (!action) return nothing;
    return html`
      ·
      <button
        class="link-button"
        title="${action.label === "Undo" ? tip("Undo", "undo") : ""}"
        @click="${action.run}"
      >${action.label}</button>
    `;
  }

  /**
   * Archives or unarchives a session, from wherever the page offers it.
   * Archiving the open one moves the page on, to the next session in the
   * sidebar (else the one above, else the empty view), and a toast offers
   * Undo, which brings it back and opens it again.
   */
  async #archive(
    session: SessionRecord,
    archived: boolean,
    busyKey?: string,
    quiet = false,
    family?: "only" | "all",
  ): Promise<void> {
    // With live sessions below it, the user says what becomes of them.
    if (
      archived && family === undefined &&
      this.#liveBelow(session.id).length > 0
    ) {
      this.#archiveFamilyFor = { sessionId: session.id, busyKey, quiet };
      this.requestUpdate();
      await this.updateComplete;
      this.querySelector<HTMLButtonElement>(
        ".archive-family-box button.primary",
      )?.focus();
      return;
    }
    // The sidebar's order as it stands, before the archive reshapes it.
    const order = [
      ...this.querySelectorAll<HTMLAnchorElement>(".sidebar a.session-row"),
    ]
      .map((row) => row.getAttribute("href")?.replace(/^#\/s\//, "") ?? "")
      .filter((id) =>
        id === session.id ||
        (this.#sessions.get(id) !== undefined &&
          !this.#sessions.get(id)!.archived)
      );
    const receipt = await this.#command(
      {
        kind: "archive",
        sessionId: session.id,
        archived,
        ...(family ? { family } : {}),
      },
      busyKey,
    );
    if (receipt.status !== "succeeded" || !archived) return;
    // Undo brings back all that this archive put away.
    const ids = Array.isArray(receipt.result?.archivedIds)
      ? receipt.result.archivedIds as string[]
      : [session.id];
    if (this.#currentId === session.id) {
      const next = nextAfterArchive(order, session.id);
      this.#quietOpen = quiet;
      location.hash = next ? `#/s/${next}` : "";
    }
    const more = ids.length - 1;
    this.#note(
      `Archived ${session.title}${
        more > 0 ? ` and ${more} sub-session${more === 1 ? "" : "s"}` : ""
      }`,
      {
        label: "Undo",
        run: () => {
          clearTimeout(this.#noticeTimer);
          this.#notice = null;
          this.#noticeAction = null;
          this.requestUpdate();
          for (const id of ids.slice(1)) {
            void this.#command({
              kind: "archive",
              sessionId: id,
              archived: false,
            });
          }
          this.#command({
            kind: "archive",
            sessionId: session.id,
            archived: false,
          }).then((undone) => {
            if (undone.status === "succeeded") {
              this.#quietOpen = quiet;
              location.hash = `#/s/${session.id}`;
            }
          });
        },
      },
    );
  }

  /**
   * Parks a session or unparks it, with Undo (and `z`) in the note. Parking
   * the open session goes on to the next for the user, as `n` would;
   * unparking stays, as the user unparks one to deal with it. See
   * docs/parking.md.
   */
  async #park(
    session: SessionRecord,
    parked: boolean,
    minutes?: number,
  ): Promise<void> {
    // `n`'s queue as it stands, before the park reshapes the sidebar.
    const queue = nextQueue(this.#needingIds(), this.#unreadIds());
    // What Undo puts back: the park it had, if any, and how long was left.
    const before = session.parked
      ? session.parkedUntil
        ? Math.max(
          1,
          Math.round((Date.parse(session.parkedUntil) - Date.now()) / 60_000),
        )
        : null
      : undefined;
    // Drawn parked at once, and put back if helm refuses (park-time.ts).
    const ahead = parkedAhead(session, parked, minutes);
    this.#sessions.set(session.id, ahead);
    const moved = parked && !session.parked && this.#currentId === session.id;
    if (moved) this.#openByKey(afterPark(queue, session.id));
    this.requestUpdate();
    const receipt = await this.#command(
      {
        kind: "set-parked",
        sessionId: session.id,
        parked,
        ...(parked && minutes ? { minutes } : {}),
      },
      `park:${session.id}`,
    );
    if (receipt.status !== "succeeded") {
      const current = this.#sessions.get(session.id);
      const back = current && parkRolledBack(current, ahead, session);
      if (back) this.#sessions.set(session.id, back);
      if (moved) this.#openByKey(session.id);
      this.requestUpdate();
      return;
    }
    const length = PARK_FOR.find((each) => each.minutes === minutes)?.label;
    this.#note(
      `${parked ? "Parked" : "Unparked"} ${session.title}${
        parked && length ? ` for ${length}` : ""
      }`,
      {
        label: "Undo",
        run: () => {
          clearTimeout(this.#noticeTimer);
          this.#notice = null;
          this.#noticeAction = null;
          this.requestUpdate();
          this.#command({
            kind: "set-parked",
            sessionId: session.id,
            parked: before !== undefined,
            ...(before ? { minutes: before } : {}),
          }).then((undone) => {
            if (undone.status === "succeeded" && moved) {
              this.#openByKey(session.id);
            }
          });
        },
      },
    );
  }

  /**
   * Takes a mark off the overview, with Undo in the note for 8 seconds. The
   * user tidying their view: the agent is not told.
   */
  async #dismissMark(sessionId: string, mark: OverviewMark): Promise<void> {
    const receipt = await this.#command(
      { kind: "dismiss-mark", sessionId, mark: mark.seq, dismissed: true },
      `dismiss:${mark.seq}`,
    );
    if (receipt.status !== "succeeded") return;
    this.#note(`Dismissed ${mark.label} v${mark.version}`, {
      label: "Undo",
      run: () => {
        clearTimeout(this.#noticeTimer);
        this.#notice = null;
        this.#noticeAction = null;
        this.requestUpdate();
        this.#command({
          kind: "dismiss-mark",
          sessionId,
          mark: mark.seq,
          dismissed: false,
        });
      },
    });
  }

  #startRailRename(sessionId: string): void {
    this.#drafts.clear(`rail-rename:${sessionId}`);
    this.#railRenaming = sessionId;
    this.requestUpdate();
    this.updateComplete.then(() =>
      this.querySelector<HTMLInputElement>(".rail-rename")?.select()
    );
  }

  #endRailRename(session: SessionRecord, event: Event, keep: boolean): void {
    // Taking the field off the page blurs it too, after Escape gave up.
    if (this.#railRenaming !== session.id) return;
    const input = event.currentTarget as HTMLInputElement;
    this.#railRenaming = null;
    this.#drafts.clear(`rail-rename:${session.id}`);
    const title = input.value.trim();
    if (keep && title && title !== session.title) {
      this.#command({ kind: "rename", sessionId: session.id, title });
    }
    this.requestUpdate();
  }

  /**
   * Draws again when the next usage window resets, so a spent window's old
   * figure is not left showing, then waits for the one after.
   */
  #watchResets(): void {
    clearTimeout(this.#resetTimer);
    const next = nextReset(this.#limits);
    if (next === null) return;
    // setTimeout overflows past ~24.8 days; wake by then and look again.
    const wait = Math.min(Math.max(next - Date.now(), 0) + 1000, 2 ** 31 - 1);
    this.#resetTimer = setTimeout(() => {
      this.requestUpdate();
      this.#watchResets();
    }, wait);
  }

  /**
   * Usage at the foot of the rail, at one of three sizes: one line that says
   * only what is worth a glance; a line per profile with the window that
   * binds it first; or every window with when it resets.
   */
  #limitsView(): TemplateResult | typeof nothing {
    const all = profileUsage(
      this.#description?.providers ?? [],
      this.#limits,
      undefined,
      this.#login,
    );
    if (all.length === 0) return nothing;
    // Reserve accounts wait behind one muted line at the foot.
    const { everyday: rows, reserve } = splitReserve(
      all,
      (row) => this.#isReserve(row.profile),
    );
    const level = this.#usage.level;
    const show = (next: UsageLevelShown) => {
      this.#usage.set(next);
      this.requestUpdate();
    };
    const forecast = this.#forecastLine();
    const blockedLine = this.#blockedLine();
    const riskLine = this.#riskLine();
    if (level === "compact") return this.#usageCompact(rows, forecast, show);
    const expanded = level === "detail";
    const showing = expanded && this.#showingReserve.has("usage");
    const reserveLine = reserve.length === 0 ? nothing : html`
      <button
        class="reserve-toggle"
        aria-expanded="${showing}"
        title="Accounts used only with your permission"
        @click="${() => {
          this.#toggleReserve("usage", !showing);
          if (!expanded) show("detail");
        }}"
      >${reserveToggleLabel(reserve.length, showing)}</button>
    `;
    return html`
      <section class="usage open ${expanded ? "expanded" : ""}">
        <button
          class="usage-head"
          title="${tip(
            expanded ? "Fewer details" : "Fold to one line",
            "go-usage",
          )}"
          aria-expanded="true"
          @click="${() => show(expanded ? "rows" : "compact")}"
        >
          <span class="usage-title">Usage</span>
          <span class="chevron" aria-hidden="true">▸</span>
          ${blockedLine || riskLine || forecast
            ? html`<span class="usage-summary-text">${
              [
                blockedLine
                  ? html`
                    <span class="usage-blocked-inline"
                      title="${blockedLine.title}">${icon(
                        "blocked",
                      )} ${blockedLine.text}</span>
                  `
                  : null,
                riskLine
                  ? html`
                    <span class="usage-risk-inline"
                      title="${riskLine.title}">${icon("warning")} ${riskLine
                        .text}</span>
                  `
                  : null,
                forecast
                  ? html`
                    <span
                      class="usage-forecast-inline ${forecast.level}"
                      title="${forecast.title}"
                    >${forecastIcon(forecast.level)}${forecast.text}</span>
                  `
                  : null,
              ].filter((part) => part !== null).map((part, i) =>
                i === 0 ? part : html`<span class="usage-dot">·</span>${part}`
              )
            }</span>`
            : nothing}
        </button>
        ${expanded && forecast
          ? html`<div class="usage-forecast-detail">${forecast.title}${
            forecast
                .level === "spare"
              ? html`
                <a href="#/dreams">Spend it in Dreams →</a>
              `
              : nothing
          }</div>`
          : nothing}
        ${expanded
          ? html`
            <div class="usage-forecast-detail">
              <a href="#" @click="${(event: Event) => {
                event.preventDefault();
                this.#openSpend();
              }}">Quota spend (24h) →</a>
            </div>
          `
          : nothing}
        ${rows.map((row) =>
          expanded ? this.#usageDetail(row) : html`
            <button
              class="usage-line ${row.state === "signed-out"
                ? "signed-out"
                : usageLevel(row.primary)} ${this.#isPaused(row.profile)
                ? "paused"
                : ""} ${this.#profileBlocked(row.profile) ? "blocked" : ""}"
              title="${this.#blockedTitle(row.profile)}${this.#riskTitle(
                row.profile,
              )}${this.#isPaused(
                  row.profile,
                )
                ? "Paused: nothing new goes here unless you ask.\n"
                : ""}${this.#usageTitle(row)}"
              @click="${() => show("detail")}"
            >
              ${this.#usageName(row)} ${this.#profileBlocked(row.profile)
                ? this.#blockedGlance(row.profile)
                : this.#profileRisk(row.profile)
                ? this.#riskGlance(row.profile)
                : this.#resetGlance(
                  row.state === "figures" ? row.primary : null,
                )} ${row.state === "signed-out"
                ? html`<span class="usage-signin">Sign in</span>`
                : row.state === "unused"
                ? html`<span class="usage-none">no usage yet</span>`
                : this.#usageBar(row)}
            </button>
            ${this.#spareOffer(row.profile)} ${this.#resumeQueueView(
              row.profile,
            )}
          `
        )}
        ${reserveLine}
        ${showing
          ? html`
            <div class="reserve-list">${reserve.map((row) =>
              this.#usageDetail(row)
            )}</div>
          `
          : nothing}
      </section>
    `;
  }

  /**
   * The panel folded to one line: the forecast, amber when a provider runs
   * dry; the account nearest its limit; any signed out; and a tiny bar per
   * account. A tap opens the line per profile.
   */
  #usageCompact(
    rows: readonly ProfileUsage[],
    forecast: ForecastLine | null,
    show: (level: UsageLevelShown) => void,
  ): TemplateResult {
    const { busiest, signedOut } = usageSummary(rows);
    const parts: TemplateResult[] = [];
    const blockedLine = this.#blockedLine();
    if (blockedLine) {
      parts.push(html`
        <span class="usage-blocked-inline">${icon("blocked")} ${blockedLine
          .text}</span>
      `);
    }
    const riskLine = this.#riskLine();
    if (riskLine) {
      parts.push(html`
        <span class="usage-risk-inline">${icon("warning")} ${riskLine
          .text}</span>
      `);
    }
    if (forecast) {
      parts.push(html`
        <span class="usage-forecast-inline ${forecast.level}"
        >${forecastIcon(forecast.level)}${forecast.text}</span>
      `);
    }
    if (busiest) {
      parts.push(html`
        <span class="usage-busiest ${busiest.level}"
        ><span class="usage-pct">${busiest.percent}%</span> ${this.#profileName(
          busiest.profile,
        )}</span>
      `);
    }
    if (signedOut > 0) {
      parts.push(
        html`<span class="usage-signin">${signedOut} signed out</span>`,
      );
    }
    const title = [
      blockedLine?.title ?? "",
      riskLine?.title ?? "",
      forecast?.title ?? "",
      "",
      ...rows.map((row) =>
        `${this.#profileName(row.profile)}: ${
          row.state === "signed-out"
            ? "signed out"
            : row.primary
            ? `${percentOf(row.primary) ?? "—"}%`
            : "no usage yet"
        }`
      ),
    ].join("\n").trim();
    return html`
      <section class="usage compact">
        <button
          class="usage-head usage-summary"
          title="${title}"
          aria-expanded="false"
          aria-label="Usage: ${forecast?.text ?? ""}. Show accounts"
          @click="${() => show("rows")}"
        >
          <span class="usage-title">Usage</span>
          <span class="chevron" aria-hidden="true">▸</span>
          <span class="usage-summary-text">${parts.map((part, i) =>
            i === 0 ? part : html`<span class="usage-dot">·</span>${part}`
          )}</span>
          <span class="usage-bars" aria-hidden="true">${rows.map((row) => {
            const percent = row.primary
              ? row.primary.status === "allowed"
                ? percentOf(row.primary) ?? 0
                : 100
              : 0;
            const state = row.state === "signed-out"
              ? "signed-out"
              : usageLevel(row.primary);
            return html`
              <span class="usage-bar ${state}"
              ><span style="height:${Math.min(percent, 100)}%"></span></span>
            `;
          })}</span>
        </button>
      </section>
    `;
  }

  /**
   * Whether, at the pace of the last day, every everyday account of a
   * provider runs dry before a reset. See docs/quota-forecast.md.
   */
  #forecastLine(): ForecastLine | null {
    const forecast = this.#forecastOnly();
    // A provider running dry outranks spare quota; otherwise spare shows.
    if (forecast?.level === "warn") return forecast;
    const spare = spareLine(
      this.#limits,
      (profile) => shortProfile(profile),
    );
    if (!spare) return forecast;
    return {
      level: "spare",
      text: spare.text,
      title: forecast ? `${spare.title}\n\n${forecast.title}` : spare.title,
    };
  }

  /** Each everyday account with a run's worth spare, soonest reset first. */
  #spares(): Spare[] {
    const now = Date.now();
    return [...new Set(this.#limits.map((limit) => limit.profile))]
      .filter((profile) =>
        !this.#isReserve(profile) && !this.#isPaused(profile)
      )
      .flatMap((profile) => {
        const spare = spareOf(
          this.#limits.filter((limit) => limit.profile === profile),
          now,
        );
        return spare ? [spare] : [];
      })
      .sort((a, b) => a.resetsAt - b.resetsAt);
  }

  /**
   * When the first account of a provider helm may pick lifts its usage
   * limit, ms, if every one is blocked; null when one is free.
   */
  #providerBlocked(provider: string): number | null {
    const profiles = this.#providerOf(provider)?.profiles ?? [];
    return providerBlockedUntil(
      profiles,
      this.#limits,
      (profile) => this.#isReserve(profile) || this.#isPaused(profile),
      (profile) => this.#login(profile),
    );
  }

  /**
   * The Usage head's alarm, ahead of the forecast: each provider whose every
   * account is blocked by its usage limit, and when the first lifts. Null
   * when none is.
   */
  #blockedLine(): { text: string; title: string } | null {
    const blocked = (this.#description?.providers ?? []).flatMap((each) => {
      const until = this.#providerBlocked(each.id);
      return until === null ? [] : [{ label: each.label, until }];
    });
    if (blocked.length === 0) return null;
    return {
      text: blocked.map((each) =>
        `${each.label} blocked until ${resetGlance(each.until / 1000)}`
      ).join(" · "),
      title: blocked.map((each) =>
        `Every ${each.label} account is at its usage limit until ` +
        `${resetFull(each.until / 1000)}. helm sends no new work there ` +
        "until then, and resumes sessions the limit stopped."
      ).join("\n"),
    };
  }

  #forecastOnly(): ForecastLine | null {
    return forecastLine(
      forecastCoverage(
        this.#description?.providers ?? [],
        this.#limits,
        (profile) =>
          !this.#isReserve(profile) && this.#login(profile) !== "signed-out",
        Date.now(),
      ),
      (provider) => this.#providerOf(provider)?.label ?? provider,
    );
  }

  #usageName(row: ProfileUsage): TemplateResult {
    const provider = row.provider && this.#providerOf(row.provider);
    return html`
      <span class="usage-glyph ${row.provider ?? ""} ${providerClass(
        row.provider,
      )}" title="${provider ? provider.label : ""}"
      >${row.provider ? providerMark(row.provider) : "·"}</span>
      <span class="usage-name">${this.#profileName(
        row.profile,
      )}${this.#isReserve(
          row.profile,
        )
        ? html`
          <span
            class="usage-reserve"
            title="A reserve account, used only with your permission"
          >reserve</span>
        `
        : nothing}${this.#isPaused(row.profile)
        ? html`
          <span
            class="usage-paused"
            title="Paused: nothing new goes here unless you ask for it"
          >paused</span>
        `
        : nothing}</span>
    `;
  }

  /** Pauses or resumes an account, in the open usage panel. */
  #pauseToggle(profile: string): TemplateResult {
    const paused = this.#isPaused(profile);
    const busy = this.#busy.has(`pause:${profile}`);
    return html`
      <button
        type="button"
        class="usage-pause"
        ?disabled="${busy}"
        aria-pressed="${paused}"
        title="${paused
          ? "Paused: no new session or sub-agent is sent to this account " +
            "unless you ask. Resume to let helm and agents use it again."
          : "Active: helm and agents may send new work here. Pause to " +
            "keep new work off it; running sessions go on."}"
        @click="${() => this.#setPaused(profile, !paused)}"
      >${paused ? "Resume" : "Pause"}</button>
    `;
  }

  /** When a profile's usage limit lifts, ms, if it is blocked now. */
  #profileBlocked(profile: string): number | null {
    return blockedUntil(
      this.#limits.filter((limit) => limit.profile === profile),
    );
  }

  /** In the reset's place, in the alert colour: "blocked · lifts 12:02p". */
  #blockedGlance(profile: string): TemplateResult {
    const until = this.#profileBlocked(profile);
    return html`<span class="usage-when blocked">blocked · lifts ${
      until ? resetGlance(until / 1000) : ""
    }</span>`;
  }

  /** The hover's first lines for a blocked profile; empty if it is not. */
  #blockedTitle(profile: string): string {
    const until = this.#profileBlocked(profile);
    if (until === null) return "";
    const why = blockingWindows(
      this.#limits.filter((limit) => limit.profile === profile),
    );
    return `Blocked by its usage limit until ${resetFull(until / 1000)}` +
      `${why.length > 0 ? ` (${why.join("; ")})` : ""}. helm sends no new ` +
      "work here until then, and resumes sessions the limit stopped.\n\n";
  }

  /** A 5-hour window of a profile on pace to hit its limit before reset. */
  #profileRisk(profile: string) {
    return shortRisk(
      this.#limits.filter((limit) => limit.profile === profile),
    );
  }

  /** In the reset's place, in the warning colour: "5h 35% → ~11:40a". */
  #riskGlance(profile: string): TemplateResult {
    const risk = this.#profileRisk(profile);
    return html`<span class="usage-when risk">${
      risk ? shortRiskGlance(risk) : ""
    }</span>`;
  }

  /** The hover's first lines for a profile at risk; empty if it is not. */
  #riskTitle(profile: string): string {
    const risk = this.#profileRisk(profile);
    return risk ? `${shortRiskTitle(risk)}\n\n` : "";
  }

  /**
   * The Usage head's warning, after any block: each account helm may pick
   * on pace to hit a 5-hour limit before it resets. Null when none is.
   */
  #riskLine(): { text: string; title: string } | null {
    const profiles = [...new Set(this.#limits.map((limit) => limit.profile))]
      .filter((profile) =>
        !this.#isReserve(profile) && this.#login(profile) !== "signed-out"
      );
    return shortRiskLine(
      this.#limits,
      profiles,
      (profile) => shortProfile(profile),
    );
  }

  /** When the window shown resets, tiny and muted; blank when unknown. */
  #resetGlance(limit: ProfileLimit | null): TemplateResult {
    const resetsAt = limit?.resetsAt ?? null;
    const label = resetRowGlance(resetsAt);
    const soon = resetSoon(resetsAt);
    return html`
      <span
        class="usage-when ${soon ? "soon" : ""}"
        title="${label
          ? `Resets ${resetFull(resetsAt)}${
            soon ? ": what is left of the window goes then." : ""
          }`
          : ""}"
      >${label}</span>
    `;
  }

  /**
   * Under an account's usage row, when its window resets soon with a run's
   * worth spare: how much would go unused, and **Spend it**, right there
   * (docs/spare-quota.md, the nudge). While a run spends it, when it stops.
   */
  #spareOffer(profile: string): TemplateResult | typeof nothing {
    const spare = this.#spares().find((each) => each.profile === profile);
    const going = (this.#description?.spareRuns ?? []).find((run) =>
      run.profile === profile && run.endedAt === null
    );
    if (going) {
      return html`
        <div class="usage-spare-offer going">
          <button
            type="button"
            class="plain spare-reveal"
            title="Show the sessions spending it: each is marked with a spark"
            @click="${() => this.#revealSpare(going)}"
          >${icon("spark")} Spending spare quota · stops ${resetGlance(
            runStops(going) / 1000,
          )}</button>
        </div>
      `;
    }
    if (!spare || spare.resetsAt - Date.now() > RESET_SOON_MS) return nothing;
    return html`
      <div class="usage-spare-offer">
        <span
          title="Would go unused at the reset even if you came in now with your busiest stretch of work."
        >${icon("spark")} ~${Math.round(
          spare.spendable * 100,
        )}% would go unused at ${resetGlance(
          spare.resetsAt / 1000,
        )}</span>
        <button
          type="button"
          title="Start a run on this account: it works down the Dreams list until ${resetGlance(
            spare.cutoff / 1000,
          )}, and stops at ready pull requests"
          ?disabled="${this.#busy.has(`spend:${profile}`)}"
          @click="${() =>
            this.#command(
              { kind: "spend-spare", profile },
              `spend:${profile}`,
            )}"
        >Spend it</button>
      </div>
    `;
  }

  /**
   * The sessions a spare run spends on, from its usage line: a team's
   * folded row opened, or the spender's family opened under it.
   */
  #revealSpare(run: SpareRun): void {
    if (run.teamId) {
      const teamId = run.teamId;
      this.#openTeams.add(teamId);
      this.requestUpdate();
      void this.updateComplete.then(() =>
        this.querySelector(`.team-entry[data-team="${CSS.escape(teamId)}"]`)
          ?.scrollIntoView({ block: "nearest", behavior: "smooth" })
      );
      return;
    }
    this.#rail.open(run.rootId);
    this.#revealInRail(run.rootId, null);
    location.hash = `#/s/${run.rootId}`;
  }

  /** A window's bar and percentage; a muted dash while nothing is known. */
  #usageMeter(limit: ProfileLimit | null): TemplateResult {
    if (!limit) return html`<span class="usage-none">—</span>`;
    const percent = percentOf(limit);
    const width = limit.status === "allowed" ? percent ?? 0 : 100;
    return html`
      <span class="meter"><span style="width:${width}%"></span></span>
      <span class="usage-pct">${percent !== null
        ? `${percent}%`
        : limit.status === "allowed"
        ? "—"
        : "limit"}</span>
    `;
  }

  /**
   * A profile's one bar, read the same on every row: the all-models week
   * fills it and gives the percentage. Each other window is a tick on the
   * same scale (5-hour hanging from the top, the week standing below, the
   * top-tier model's a tall violet one); one at 80% or more turns its tick
   * amber or red and puts its small tag (`5h`, or the top tier's spark) after the percentage.
   */
  #usageBar(row: ProfileUsage): TemplateResult {
    const bar = usageBar(row.limits);
    if (!bar) return this.#usageMeter(row.primary);
    const percent = bar.primary.status === "allowed"
      ? percentOf(bar.primary)
      : 100;
    // A provider with no weekly figure says which window it shows instead;
    // a secondary window near its limit takes the slot, in its level's colour.
    const own = bar.kind === "week" ? "" : KIND_TAG[bar.kind];
    return html`
      <span class="usage-bar-row">
        <span class="meter"><span style="width:${bar.fill}%"></span></span>
        ${bar.ticks.map((tick) =>
          html`
            <span
              class="usage-tick ${tick.kind} ${tick.level}"
              style="left:${tick.at}%"
            ></span>
          `
        )}
      </span>
      <span class="usage-pct">${percent === null ? "—" : `${percent}%`}<span
          class="usage-tag ${bar.flag
            ? `${bar.flag.kind} ${bar.flag.level}`
            : ""}"
          title="${bar.flag ? shortWindowLabel(bar.flag.window) : ""}"
        >${tagView(bar.flag?.tag ?? own)}</span></span>
    `;
  }

  /** Who the profile is, and each window with when it resets. */
  #usageTitle(row: ProfileUsage): string {
    if (row.state === "signed-out") {
      return `${row.profile} is not signed in. Open to see how to sign in.`;
    }
    return [
      this.#accountTitle(row.profile),
      "",
      ...row.limits.map((limit) =>
        `${limit === row.primary ? "▸ " : "   "}${this.#windowTitle(limit)}`
      ),
      row.state === "unused" ? `No usage seen yet. ${UNUSED_ABOUT}` : "",
    ].join("\n").trim();
  }

  #windowTitle(limit: ProfileLimit): string {
    const percent = percentOf(limit);
    const reset = resetTime(limit.resetsAt);
    return [
      `${WINDOW_LABEL[limit.window]} ${
        percent === null ? limit.status : `${percent}%`
      }`,
      limit.status === "allowed" ? "" : ` (${limit.status})`,
      reset ? ` · resets ${reset}` : "",
    ].join("");
  }

  /** Asks the provider again about a profile: its login, and its limits. */
  async #checkProfile(profile: string): Promise<void> {
    const receipt = await this.#command(
      { kind: "check-profile", profile },
      `check:${profile}`,
    );
    if (receipt.status !== "succeeded") return;
    const result = receipt.result as { signedIn?: boolean } | undefined;
    if (result?.signedIn === false) {
      this.#note(`${this.#profileName(profile)} is still not signed in.`);
    }
  }

  #checkButton(profile: string, label: string): TemplateResult {
    const busy = this.#busy.has(`check:${profile}`);
    return html`
      <button
        type="button"
        class="usage-check"
        ?disabled="${busy}"
        @click="${() => this.#checkProfile(profile)}"
      >${busy ? "Checking…" : label}</button>
    `;
  }

  /** What to do about a profile that is not signed in. */
  #signInView(row: ProfileUsage): TemplateResult {
    const command = row.provider && loginCommand(row.provider, row.profile);
    return html`
      <div class="usage-login">
        <p>Not signed in. ${command
          ? "Run this in a terminal and sign in, then check again:"
          : "Sign in with its provider's CLI, then check again."}</p>
        ${command ? copyable(html`<pre>${command}</pre>`) : nothing}
        ${this.#checkButton(row.profile, "Check again")}
      </div>
    `;
  }

  /** A profile signed in, or not known to be signed out, with no figures. */
  #unusedView(row: ProfileUsage): TemplateResult {
    return html`
      <div class="usage-window usage-unused">
        <span class="usage-none">No usage seen yet</span>
        <helm-info
          .label="${"About usage figures"}"
          .content="${UNUSED_ABOUT}"
        ></helm-info>
        ${this.#checkButton(row.profile, "Refresh")}
      </div>
    `;
  }

  #usageDetail(row: ProfileUsage): TemplateResult {
    const account = row.state === "signed-out"
      ? "signed out"
      : this.#accountLabel(row.profile);
    return html`
      <div class="usage-profile ${row.state}">
        <div class="usage-line" title="${this.#accountTitle(row.profile)}">
          ${this.#usageName(row)}
          <span class="usage-account">${account ?? ""}</span>
          ${this.#pauseToggle(row.profile)}
        </div>
        ${this.#profileBlocked(row.profile)
          ? html`<div class="usage-blocked" title="${
            this.#blockedTitle(
              row.profile,
            )
          }">${this.#blockedGlance(row.profile)}</div>`
          : this.#profileRisk(row.profile)
          ? html`<div class="usage-risk" title="${
            this.#riskTitle(
              row.profile,
            )
          }">${this.#riskGlance(row.profile)}</div>`
          : nothing}
        ${row.state === "signed-out"
          ? this.#signInView(row)
          : row.state === "unused"
          ? this.#unusedView(row)
          : row.limits.map((limit) =>
            html`
              <div
                class="usage-window ${usageLevel(limit)}"
                title="${this.#windowTitle(limit)}\\nAs of ${new Date(
                  limit.updatedAt,
                ).toLocaleString()}"
              >
                <span class="usage-label">${shortWindowLabel(
                  limit.window,
                )}</span>
                ${this.#usageMeter(limit)}
                <span class="usage-reset">${resetTime(limit.resetsAt)}</span>
              </div>
            `
          )}
        ${this.#resumeQueueView(row.profile)}
      </div>
    `;
  }

  /**
   * An account's sessions a usage limit paused, under its usage: one line,
   * "Resuming at 12:03p · 5 sessions", that opens to the list in the order
   * they resume, each with Move up, Move down and Don't resume
   * (docs/limit-stop.md).
   */
  #resumeQueueView(profile: string): TemplateResult | typeof nothing {
    const queue = resumeQueue(this.#sessions.values(), profile);
    if (!queue) return nothing;
    const open = this.#openQueues.has(profile);
    const act = (id: string, action: "up" | "down" | "stop") =>
      this.#command({ kind: "wait", sessionId: id, action }, `wait:${id}`);
    return html`
      <div class="resume-queue ${queue.held ? "held" : ""}">
        <button
          type="button"
          class="resume-queue-head"
          aria-expanded="${open}"
          title="${queue.held
            ? "Held: the account is at its limit again, or on pace to be. "
            : ""}Paused sessions resume a few at a time once the limit lifts, in this order${queue
              .ranked
            ? ", which an agent proposed from what each is doing"
            : ""}. Open to reorder or skip."}"
          @click="${() => {
            if (open) this.#openQueues.delete(profile);
            else this.#openQueues.add(profile);
            this.requestUpdate();
          }}"
        >
          <span class="chevron" aria-hidden="true">▸</span>
          ${queue.head}${queue.held ? " · held" : ""}${queue.ranked
            ? " · ranked by agent"
            : ""}
        </button>
        ${open
          ? html`
            <ol class="resume-queue-list">
              ${queue.rows.map((row, index) =>
                html`
                  <li>
                    <div class="resume-queue-what">
                      <a class="resume-queue-title" href="#/s/${row.id}"
                        title="${row.title}">${row.title}</a>
                      ${row.reason
                        ? html`
                          <span class="resume-queue-reason"
                            title="${row.reason}">${row.reason}</span>
                        `
                        : nothing}
                    </div>
                    <button
                      type="button"
                      class="resume-queue-move"
                      title="Move up"
                      aria-label="Move ${row.title} up"
                      ?disabled="${index === 0 ||
                        this.#busy.has(`wait:${row.id}`)}"
                      @click="${() => act(row.id, "up")}"
                    >${icon("up")}</button>
                    <button
                      type="button"
                      class="resume-queue-move"
                      title="Move down"
                      aria-label="Move ${row.title} down"
                      ?disabled="${index === queue.rows.length - 1 ||
                        this.#busy.has(`wait:${row.id}`)}"
                      @click="${() => act(row.id, "down")}"
                    >${icon("down")}</button>
                    <button
                      type="button"
                      class="resume-queue-skip"
                      title="Don't resume: it stays stopped until you speak to it"
                      aria-label="Don't resume ${row.title}"
                      ?disabled="${this.#busy.has(`wait:${row.id}`)}"
                      @click="${() => act(row.id, "stop")}"
                    >${icon("x")}</button>
                  </li>
                `
              )}
            </ol>
          `
          : nothing}
      </div>
    `;
  }

  /** How full the session's context window is, for the details rail. */
  #contextSection(session: SessionRecord): TemplateResult {
    const gauge = contextGauge(session.context);
    const left = contextRemaining(session.context);
    return html`
      <section>
        <h3>Context</h3>
        ${gauge
          ? html`
            <div class="context-gauge wide ${gauge.level}" title="${gauge
              .title}">
              ${gauge.percent === null ? nothing : html`
                <span class="meter" role="meter" aria-label="Context used"
                  aria-valuenow="${gauge.percent}" aria-valuemin="0"
                  aria-valuemax="100"><span style="width:${gauge
                    .percent}%"></span></span>
              `}
              <span>${gauge.label}</span>
            </div>
            <p class="muted">${left ?? gauge.title}</p>
          `
          : html`<p class="muted">Known after the agent's first call.</p>`}
      </section>
    `;
  }

  /** A heavy session's chip: what it runs and how much CPU. */
  /** "held for quiet: xcodebuild" on a row whose build the demo holds. */
  #quietChip(sessionId: string): TemplateResult | typeof nothing {
    const what = heldFor(this.#quiet, sessionId);
    if (what === null) return nothing;
    return html`
      <span class="cpu-hot quiet-held"
        title="Suspended until the demo ends, or until you write to this session"
      >${icon("pause")} held for quiet: ${what}</span>
    `;
  }

  #loadChip(load: SessionLoad): TemplateResult {
    return html`<span class="cpu-hot" title="${chipTitle(load)}"><span
        aria-hidden="true"
      >${icon("cpu")}</span> ${chipText(load)}</span>`;
  }

  /**
   * A small chip for each remote machine, always there: for each metric
   * its command reports (CPU, memory pressure, disk latency), a sparkline of
   * the last half hour coloured by severity, and the latest value. Clicking one opens the
   * new-session form with a prompt to look into it.
   */
  #remoteCpuView(): TemplateResult | typeof nothing {
    if (this.#remoteCpu.length === 0) return nothing;
    const now = Date.now();
    return html`
      <section class="remote-cpu">
        ${this.#remoteCpu.map((status) => {
          const chip = remoteCpuChip(status, now);
          return html`
            <button class="remote-cpu-chip ${chip.tone}" title="${chip.title}"
              @click="${() => this.#lookIntoCpu(chip.prompt)}"
            >
              <span class="name">${chip.name}</span>
              ${chip.word !== null
                ? html`<span class="metric off"><span class="value"
                    >${chip.word}</span></span>`
                : chip.metrics.map((metric) =>
                  html`
                    <span class="metric ${metric.level}">
                      ${chip.metrics.length > 1
                        ? html`<span class="label">${metric.label}</span>`
                        : nothing}
                      <svg viewBox="0 0 ${chip.width} ${chip.height}"
                        width="${chip.width}" height="${chip.height}"
                        aria-hidden="true"
                      >
                        <rect width="${chip.width}" height="${chip
                          .height}" rx="2" />
                        ${metric.runs.map((run) =>
                          svg`
                            <path class="area ${run.level}" d="${run.area}" />
                            <path class="line ${run.level}" d="${run.line}" />
                          `
                        )}
                      </svg>
                      <span class="value">${metric.value}</span>
                    </span>
                  `
                )}
            </button>
          `;
        })}
      </section>
    `;
  }

  /** The new-session form, with a prompt to look into a remote's CPU. */
  async #lookIntoCpu(prompt: string): Promise<void> {
    this.#drafts.set("new:prompt", prompt);
    this.#openNew();
    location.hash = "";
    this.requestUpdate();
    await this.updateComplete;
    const box = this.querySelector<HTMLTextAreaElement>(
      ".new-session textarea[name=prompt]",
    );
    if (box) {
      box.value = prompt;
      box.focus();
    }
  }

  /**
   * The machine's line over Usage, only while something is heavy: what helm
   * and the agents use, and, opened, the sessions by CPU.
   */
  /** The line that says helm keeps the Mac awake, only while it does. */
  #keepAwakeView(): TemplateResult | typeof nothing {
    const keepAwake = this.#keepAwake;
    if (!keepAwake?.holding) return nothing;
    return html`
      <div class="awake-line"
        title="helm keeps this Mac from sleeping while agents work on good power. Turn it off from the ⋯ menu, Keep Mac awake.">
        ${keepAwake.line}
      </div>
    `;
  }

  #loadView(): TemplateResult | typeof nothing {
    const line = machineLine(this.#load);
    if (!line) return nothing;
    return html`
      <section class="cpu-line">
        <button
          class="cpu-head"
          title="What helm and its sessions use of this Mac's CPU, as a share of one core. Open Running to see and stop it."
          @click="${() => this.#openRunning()}"
        >
          <span>${line}</span>
          <span class="chevron" aria-hidden="true">▸</span>
        </button>
      </section>
    `;
  }

  /** How full the session's context window is, for its header. */
  #contextView(session: SessionRecord): TemplateResult | typeof nothing {
    const gauge = contextGauge(session.context);
    if (!gauge) return nothing;
    return html`
      <span class="context-gauge ${gauge.level}" title="${gauge.title}">
        ${gauge.percent === null ? nothing : html`
          <span class="meter" role="meter" aria-label="Context used"
            aria-valuenow="${gauge.percent}" aria-valuemin="0"
            aria-valuemax="100"><span style="width:${gauge
              .percent}%"></span></span>
        `}
        <span>${gauge.label}</span>
      </span>
    `;
  }

  /**
   * The model a new session starts on, named outright so what is shown is
   * what runs. Until the profile's models are known, the provider chooses.
   */
  /** A provider this helm offers, by id; the first when the id is none. */
  #providerOf(id: string | null | undefined): ProviderDescription | undefined {
    const providers = this.#description?.providers ?? [];
    return providers.find((provider) => provider.id === id) ?? providers[0];
  }

  #newModelSelect(
    provider: ProviderDescription,
    profile: string,
  ): TemplateResult {
    const models = this.#description?.models[profile] ?? [];
    const chosen = models.find((model) => model.default);
    const option = (model: ModelDescription) =>
      html`
        <option
          value="${model.id}"
          ?selected="${model === chosen}"
          title="${model.description}"
          class="${this.#modelTone(model.id, models)}"
        >${choiceLabel(
          model.label,
          this.#topTier(model.id, models),
        )}${model.default ? " (default)" : ""}</option>
      `;
    const secondary = models.filter((model) => model.secondary);
    // Keyed, so another profile's list starts from its own default.
    return keyed(
      `${profile} ${models.map((model) => model.id).join(" ")}`,
      html`
        <select name="model" data-draft="new:model:${profile}">
          ${!models.some((model) => model.default)
            ? html`<option value="" selected>${provider.agent}'s default</option>`
            : nothing}
          ${models.filter((model) => !model.secondary).map(option)}
          ${secondary.length > 0
            ? html`<optgroup label="More models">${
              secondary.map(option)
            }</optgroup>`
            : nothing}
        </select>
      `,
    ) as TemplateResult;
  }

  #newSession(): TemplateResult {
    const description = this.#description;
    const provider = this.#providerOf(this.#newProvider);
    if (!description || !provider) return html`<main class="pane"></main>`;
    // A reserve profile is chosen only by hand, never kept as the choice.
    // Left unchosen, the everyday profile whose quota is most at risk of
    // going unused (`chooseProfile`, as helm picks for every new session).
    const chosen = this.#newProfile &&
        provider.profiles.includes(this.#newProfile) &&
        !this.#isReserve(this.#newProfile)
      ? this.#newProfile
      : null;
    const pick = chooseProfile(
      provider.profiles,
      this.#limits,
      (each) => this.#isReserve(each) || this.#isPaused(each),
      { preferred: provider.defaultProfile, login: this.#login },
    );
    const auto = pick?.profile ?? null;
    const profile = chosen ?? auto ?? provider.defaultProfile;
    const pickedLabel = pickedProfileLabel(
      chosen !== null,
      provider.profiles.length,
      pick?.reason ?? null,
    );
    const pickedDetail = chosen === null ? pick?.detail ?? null : null;
    const newReserve = `new:${provider.id}`;
    const folders = description.recentDirectories;
    const cwd = String(
      this.#drafts.get("new:cwd") ??
        readLastDirectory(browserStorage(), description.directoryAliases)
          ?.cwd ??
        folders[0] ?? "",
    );
    this.#askDirectory(cwd);
    const other = this.#otherFolder || folders.length === 0 ||
      !folders.includes(cwd);
    const instructions = this.#drafts.get("new:instructions");
    const changed = advancedChips({
      template: this.#pickedTemplate()?.name ?? null,
      provider,
      profile,
      autoProfile: auto ?? provider.defaultProfile,
      models: description.models[profile] ?? [],
      model: this.#drafts.get(`new:model:${profile}`),
      mode: this.#drafts.get(`new:mode:${provider.id}`),
      sandbox: this.#drafts.get("new:sandbox"),
      defaultSandbox: description.defaultSandbox,
      instructions,
    });
    const advanced = html`
      ${keyed(
        provider.id,
        html`
          <div class="row">
            <label>
              Profile
              <select
                name="profile"
                data-draft="new:profile:${provider.id}"
                title="${pickedDetail ?? nothing}"
                @change="${(event: Event) => {
                  const select = event
                    .currentTarget as HTMLSelectElement;
                  if (select.value === RESERVE_TOGGLE) {
                    // Not a choice: puts the last one back.
                    select.value = this.#newProfile &&
                        provider.profiles.includes(this.#newProfile)
                      ? this.#newProfile
                      : profile;
                    this.#toggleReserve(
                      newReserve,
                      !this.#showingReserve.has(newReserve),
                    );
                    return;
                  }
                  this.#newProfile = select.value;
                  this.requestUpdate();
                }}"
              >
                ${this.#profileOptions(
                  provider.profiles,
                  newReserve,
                  (each) => each === profile,
                  (each) =>
                    html`
                      <option
                        value="${each}"
                        title="${each === profile && pickedDetail
                          ? pickedDetail
                          : nothing}"
                        ?selected="${each === profile}"
                        class="${this.#isReserve(each) ? "reserve" : ""} ${this
                          .#profileTone(each)}"
                      >${[
                        // First, so a narrow select still shows that helm
                        // picked it, not the user.
                        each === profile && pickedLabel,
                        each,
                        this.#accountLabel(each),
                        this.#isReserve(each) && "reserve",
                        this.#isPaused(each) && "paused",
                      ].filter(Boolean).join(" · ")}</option>
                    `,
                )}
              </select>
            </label>
            <label>
              Model
              ${this.#newModelSelect(provider, profile)}
            </label>
            <label>
              Permissions
              <select name="mode" data-draft="new:mode:${provider.id}">
                ${provider.modes.map((mode) =>
                  html`
                    <option
                      value="${mode.id}"
                      ?selected="${mode.id === provider.defaultMode}"
                      title="${mode.description}"
                    >${mode.label}</option>
                  `
                )}
              </select>
            </label>
          </div>
          ${provider.sandbox
            ? html`
              <label class="check">
                <input
                  type="checkbox"
                  name="sandbox"
                  data-draft="new:sandbox"
                  ?checked="${description.defaultSandbox}"
                >
                Sandbox commands (Claude Code's own sandbox)
              </label>
            `
            : html`<p class="hint">${provider.confinement}</p>`}
        `,
      )}
      <details
        class="system-prompt"
        ?open="${typeof instructions === "string" &&
          instructions !== ""}"
      >
        <summary>System prompt</summary>
        <label>
          Added to ${provider.agent}'s own, for the whole session
          <textarea
            name="instructions"
            data-draft="new:instructions"
            rows="5"
            placeholder="You review code for…"
          ></textarea>
        </label>
      </details>
    `;
    // Files go with the first prompt as with any later one: dropped on the
    // form, pasted into the prompt, or picked.
    const promptFiles = html`
      <div class="prompt-files">
        ${attachButton(
          this.#target(this.#newFiles),
        )} ${this.#newFiles.files.length >
            0
          ? attachedList(this.#newFiles)
          : html`<span class="hint">Attach files, or paste or drop them</span>`}
      </div>
    `;
    // Made anew when a template is put in, so every field is filled again.
    return html`
      <main class="pane">
        ${keyed(
          this.#formKey,
          html`
            <form
              class="new-session"
              @submit="${this.#start}"
              @change="${() => this.requestUpdate()}"
              @dragover="${dropTarget}"
              @drop="${(event: DragEvent) =>
                dropped(event, this.#target(this.#newFiles))}"
            >
              <div class="pane-head">
                <button
                  type="button"
                  class="plain back"
                  @click="${() => {
                    this.#showNew = false;
                    this.requestUpdate();
                  }}"
                >Sessions</button>
                <h1>New intention</h1>
              </div>
              ${this.#folderField(folders, cwd, other)}
              ${this.#worktreeOption(cwd)}
              <label>
                    What do you want?
                    <textarea
                      name="prompt"
                      data-draft="new:prompt"
                      required
                      rows="4"
                      placeholder="The outcome, not the steps"
                      @input="${() => {
                        // The branch it proposes, and the templates it
                        // offers, follow the want.
                        this.requestUpdate();
                      }}"
                      @paste="${(event: ClipboardEvent) =>
                        pasted(event, this.#target(this.#newFiles))}"
                    ></textarea>
                  </label>
                  ${promptFiles}
                  <label>
                    How <span class="muted">(optional: context, constraints, where to look)</span>
                    <textarea name="how" data-draft="new:how" rows="3"></textarea>
                  </label>
                  ${this.#agentSwitch(description.providers, provider)}
                  <details class="advanced">
                    <summary>Advanced: template, model, permissions</summary>
                    ${this.#templateBar(description.templates)} ${advanced}
                  </details>
                  ${this.#advancedChips(changed)}
              ${this.#templateMatches(description.templates, cwd)}
              ${this.#sessionMatches(cwd)}
              ${this.#routeCard()}
              <div class="start-row">
                <button
                  class="primary"
                  title="${tip("Start", "send")}"
                  ?disabled="${this.#busy.has("start")}"
                >
                  ${this.#busy.has("start")
                    ? "Starting…"
                    : html`Start ${keycap("send")}`}
                </button>
                <button
                  type="button"
                  class="route-button"
                  title="Something happened (a message, a screenshot, a link)? Find the session that should hear it, or one to start"
                  ?disabled="${this.#busy.has("route")}"
                  @click="${() => void this.#routeNews()}"
                >${this.#busy.has("route")
                  ? "Finding its session…"
                  : "Find its session"}</button>
              </div>
              ${this.#suggestionsView()}
            </form>
          `,
        )}
      </main>
    `;
  }

  /**
   * Which agent the form starts, always in sight: one tap switches it. A
   * provider whose every profile is paused says so, and can still be chosen,
   * as its profiles can.
   */
  #agentSwitch(
    providers: ProviderDescription[],
    chosen: ProviderDescription,
  ): TemplateResult {
    if (providers.length < 2) {
      return html`<input type="hidden" name="provider" value="${chosen.id}">`;
    }
    const pick = (id: string) => {
      this.#newProvider = this.#providerOf(id)?.id ?? null;
      this.#drafts.set("new:provider", id);
      const saved = this.#drafts.get(`new:profile:${id}`);
      this.#newProfile = typeof saved === "string" ? saved : null;
      this.requestUpdate();
    };
    return html`
      <div class="agent-switch" role="radiogroup" aria-label="Agent">
        ${providers.map((each) => {
          const paused = each.profiles.length > 0 &&
            each.profiles.every((profile) => this.#isPaused(profile));
          const blocked = paused ? null : this.#providerBlocked(each.id);
          return html`
            <label
              class="${providerClass(each.id)} ${paused
                ? "paused"
                : ""} ${blocked !== null ? "blocked" : ""}"
              title="${paused
                ? `${each.agent}: every profile is paused`
                : blocked !== null
                ? `${each.agent}: every account is at its usage limit ` +
                  `until ${resetFull(blocked / 1000)}`
                : each.agent}"
            >
              <input
                type="radio"
                name="provider"
                value="${each.id}"
                .checked="${each.id === chosen.id}"
                @change="${() => pick(each.id)}"
              >
              <span class="mark">${providerMark(each.id)}</span>
              ${each.label}${paused
                ? html`<span class="paused-note">paused</span>`
                : blocked !== null
                ? html`<span class="blocked-note">blocked · lifts ${
                  resetGlance(
                    blocked / 1000,
                  )
                }</span>`
                : nothing}
            </label>
          `;
        })}
      </div>
    `;
  }

  /**
   * What is set under Advanced and not its default, shown while it is
   * folded: a chip opens it at that field; the template's also clears it.
   */
  #advancedChips(chips: AdvancedChip[]): TemplateResult | typeof nothing {
    if (chips.length === 0) return nothing;
    const open = (field: string) => {
      const section = this.querySelector<HTMLDetailsElement>(
        ".new-session details.advanced",
      );
      if (!section) return;
      section.open = true;
      const prompt = section.querySelector<HTMLDetailsElement>(
        "details.system-prompt",
      );
      if (field === "instructions" && prompt) prompt.open = true;
      const target = section.querySelector<HTMLElement>(
        field === "template" ? ".template-bar select" : `[name=${field}]`,
      );
      target?.scrollIntoView({ block: "center" });
      target?.focus({ preventScroll: true });
    };
    return html`
      <div class="advanced-chips">
        ${chips.map((chip) =>
          html`
            <span class="advanced-chip">
              <button
                type="button"
                class="plain"
                title="Change in Advanced"
                @click="${() => open(chip.field)}"
              >${chip.label}</button>
              ${chip.field === "template"
                ? html`
                  <button
                    type="button"
                    class="plain clear"
                    title="Use no template"
                    aria-label="Use no template"
                    @click="${() => this.#pickTemplate("")}"
                  >${icon("x")}</button>
                `
                : nothing}
            </span>
          `
        )}
      </div>
    `;
  }

  /** The template the new-session form was last given, if it is still saved. */
  #pickedTemplate(): SessionTemplate | null {
    const id = this.#drafts.get("new:template");
    return this.#description?.templates.find((each) => each.id === id) ??
      null;
  }

  /** Picking a saved template, saving the form as one, or making one. */
  #templateBar(templates: SessionTemplate[]): TemplateResult {
    const picked = this.#pickedTemplate();
    const about = html`
      <p>A template fills in this form: the directory, agent, profile,
        model, permissions, and a system prompt. You add your own first
        prompt.</p>
      <p><strong>Save as template</strong> keeps the form as it is now.
        <strong>Make one with an agent</strong> starts a Claude session in
        the directory above that works one out with you and saves it.</p>
    `;
    return html`
      <div class="template-bar">
        <label>
          Template
          <select
            @change="${(event: Event) =>
              this.#pickTemplate(
                (event.currentTarget as HTMLSelectElement).value,
              )}"
          >
            <option value="" ?selected="${!picked}">None</option>
            ${templates.map((each) =>
              html`
                <option
                  value="${each.id}"
                  ?selected="${each.id === picked?.id}"
                  title="${each.description}"
                >${each.name}</option>
              `
            )}
          </select>
        </label>
        <div class="template-actions">
          <button
            type="button"
            class="plain"
            ?disabled="${this.#busy.has("template")}"
            @click="${() => this.#saveTemplate()}"
          >Save as template…</button>
          ${picked
            ? html`
              <button
                type="button"
                class="plain"
                ?disabled="${this.#busy.has("template")}"
                @click="${() => this.#deleteTemplate(picked)}"
              >Delete</button>
            `
            : nothing}
          <button
            type="button"
            class="plain"
            ?disabled="${this.#busy.has("start")}"
            @click="${() => this.#makeTemplate()}"
          >Make one with an agent</button>
          <helm-info
            .label="${"About templates"}"
            .content="${about}"
          ></helm-info>
        </div>
      </div>
      ${picked?.description
        ? html`<p class="hint">${picked.description}</p>`
        : nothing}
    `;
  }

  /**
   * Saved templates that fit the first prompt typed so far, offered as chips
   * while none is picked. Not while a suggestion is being edited: picking
   * would overwrite it.
   */
  #templateMatches(
    templates: SessionTemplate[],
    cwd: string,
  ): TemplateResult | typeof nothing {
    if (this.#pickedTemplate() || this.#editedSuggestion()) return nothing;
    const prompt = this.#drafts.get("new:prompt");
    if (typeof prompt !== "string") return nothing;
    const found = rankTemplates(prompt, templates, cwd || null);
    if (found.length === 0) return nothing;
    return html`
      <div class="template-matches">
        <span class="hint">Use a template?</span>
        ${found.map(({ template: each, strong }) =>
          html`
            <button
              type="button"
              class="template-chip${strong ? " strong" : ""}"
              title="${[each.description, each.cwd].filter(Boolean).join(
                "\n",
              )}"
              @click="${async () => {
                this.#pickTemplate(each.id);
                await this.updateComplete;
                const box = this.querySelector<HTMLTextAreaElement>(
                  ".new-session textarea[name=prompt]",
                );
                box?.focus();
                box?.setSelectionRange(box.value.length, box.value.length);
              }}"
            >${each.name}</button>
          `
        )}
      </div>
    `;
  }

  /**
   * Sessions of the form's repository that seem to own what is typed
   * already: one tap sends the want to that session instead, bringing it
   * back if archived. A hint only: Start still starts a new one.
   */
  #sessionMatches(cwd: string): TemplateResult | typeof nothing {
    const prompt = this.#drafts.get("new:prompt");
    if (typeof prompt !== "string" || !cwd) return nothing;
    const found = rankSessions(prompt, this.#sessions.values(), cwd);
    if (found.length === 0) return nothing;
    return html`
      <div class="session-matches">
        ${found.map(({ session, strong }) =>
          html`
            <div class="session-match${strong ? " strong" : ""}">
              <span class="hint">Looks like</span>
              <a href="#/s/${session.id}" title="Open it">${session.title}</a>
              <span class="muted">(${session.archived
                ? "archived"
                : session.status} · ${ago(session.updatedAt)})</span>
              <button
                type="button"
                class="template-chip${strong ? " strong" : ""}"
                title="Send what you typed to that session instead of starting a new one${session
                    .archived
                  ? "; it is brought back from the archive"
                  : ""}"
                ?disabled="${this.#busy.has("continue")}"
                @click="${() => this.#continueThere(session)}"
              >Continue there</button>
            </div>
          `
        )}
      </div>
    `;
  }

  #clearRoute(): void {
    this.#routed = null;
    this.#routeTitle = null;
    this.#routeRelated = [];
  }

  /**
   * "Find its session": asks helm's router which session the typed news
   * (and the names of the files attached) is for. It only answers; the
   * card it draws sends, or starts, at the user's tap.
   */
  async #routeNews(): Promise<void> {
    const form = this.querySelector<HTMLFormElement>("form.new-session");
    if (!form) return;
    const data = new FormData(form);
    const typed = String(data.get("prompt") ?? "").trim();
    const how = String(data.get("how") ?? "").trim();
    const text = how ? `${typed}\n\n${how}` : typed;
    const files = this.#newFiles.files.map((file) => file.name);
    if (!text && files.length === 0) {
      form.querySelector<HTMLTextAreaElement>("textarea[name=prompt]")
        ?.focus();
      this.#fail("Say what happened first.");
      return;
    }
    this.#clearRoute();
    const routed = await this.#askRouter(text, files);
    if (!routed) return;
    this.#routed = { ...routed, text: typed };
    this.requestUpdate();
  }

  /**
   * Asks helm's router which session `text` (and files of these names) is
   * for; null if it could not say (the page has said why).
   */
  async #askRouter(text: string, files: string[]): Promise<Routed | null> {
    const receipt = await this.#command(
      { kind: "route", text, ...(files.length > 0 ? { files } : {}) },
      "route",
    );
    if (receipt.status !== "succeeded" || !receipt.result) return null;
    const result = receipt.result as Partial<Routed>;
    return {
      text,
      via: String(result.via ?? "words"),
      why: typeof result.why === "string" ? result.why : null,
      picks: (result.picks ?? []).filter((pick) =>
        this.#sessions.has(pick.sessionId)
      ),
      proposed: result.proposed ?? null,
    };
  }

  /**
   * The router's answer in the form: the session to send the news to, with
   * its reason, and any others that might fit; or a new session to start.
   * Nothing goes anywhere until the user taps.
   */
  #routeCard(): TemplateResult | typeof nothing {
    const routed = this.#routed;
    if (!routed) {
      return this.#routeTitle
        ? html`<p class="hint route-title">
          Titled <strong>${this.#routeTitle}</strong>
          <button
            type="button"
            class="plain"
            title="Let helm name it from what you typed"
            @click="${() => {
          this.#routeTitle = null;
          this.requestUpdate();
        }}"
          >${icon("x")}</button>
        </p>`
        : nothing;
    }
    const typed = this.#drafts.get("new:prompt");
    const stale = typeof typed === "string" && typed.trim() !== routed.text;
    const busy = this.#busy.has("continue") || this.#busy.has("start");
    const line = (
      pick: { sessionId: string; reason: string },
      first: boolean,
    ) => {
      const session = this.#sessions.get(pick.sessionId)!;
      return html`
        <div class="route-pick${first ? " first" : ""}">
          <span>
            ${first ? "Send to" : "Or"}
            <a href="#/s/${session.id}" title="Open it">${session.title}</a>
            <span class="muted">(${session.archived
              ? "archived"
              : session.status} · ${ago(session.updatedAt)})</span>
            ${pick.reason
              ? html`<span class="route-reason">— ${pick.reason}</span>`
              : nothing}
          </span>
          <button
            type="button"
            class="${first ? "primary" : "template-chip"}"
            title="Send what you typed, and the files, to that session as your message${session
                .archived
              ? "; it is brought back from the archive"
              : ""}"
            ?disabled="${busy}"
            @click="${() => this.#continueThere(session)}"
          >Send</button>
        </div>
      `;
    };
    const via = routed.via === "words"
      ? html`<p class="hint">Matched by words only${
        routed.why ? `: ${routed.why}` : ""
      }</p>`
      : nothing;
    const staleNote = stale
      ? html`<p class="hint">You changed the text since: find again to be sure.</p>`
      : nothing;
    const dismiss = html`
      <button
        type="button"
        class="plain route-dismiss"
        title="Put this away"
        @click="${() => {
          this.#clearRoute();
          this.requestUpdate();
        }}"
      >${icon("x")}</button>
    `;
    if (routed.picks.length > 0) {
      return html`
        <div class="route-card" role="status">
          ${dismiss}
          ${routed.picks.map((pick, i) => line(pick, i === 0))}
          <div class="route-actions">
            <button
              type="button"
              class="plain"
              title="Start a new session with it instead; it is told of these"
              ?disabled="${busy}"
              @click="${() =>
                void this.#startRouted(
                  null,
                  routed.picks.map((pick) => pick.sessionId),
                  true,
                )}"
            >New session instead</button>
          </div>
          ${via} ${staleNote}
        </div>
      `;
    }
    const proposed = routed.proposed;
    const where = proposed?.cwd ?? null;
    return html`
      <div class="route-card" role="status">
        ${dismiss}
        <p>
          No session owns this. Start ${proposed?.title
            ? html`<strong>${proposed.title}</strong>`
            : "a new one"}${where
            ? html`
              in <code>${where}</code>
            `
            : nothing}?
          ${proposed?.reason
            ? html`<span class="route-reason">${proposed.reason}</span>`
            : nothing}
        </p>
        <div class="route-actions">
          <button
            type="button"
            class="primary"
            ?disabled="${busy}"
            @click="${() => void this.#startRouted(proposed, [], true)}"
          >Start</button>
          <button
            type="button"
            title="Put its directory and title in the form, to change before you start"
            @click="${() => void this.#startRouted(proposed, [], false)}"
          >Edit</button>
        </div>
        ${via} ${staleNote}
      </div>
    `;
  }

  /**
   * Starts the form's news as a new session: in the directory and with the
   * title the router proposed, if any, told of the sessions it offered.
   * With `go` false, only fills the form in for the user to change.
   */
  async #startRouted(
    proposed: Routed["proposed"],
    related: string[],
    go: boolean,
  ): Promise<void> {
    if (proposed?.cwd) {
      const folders = this.#description?.recentDirectories ?? [];
      this.#drafts.set("new:cwd", proposed.cwd);
      this.#otherFolder = folders.length > 0 &&
        !folders.includes(proposed.cwd);
      this.#folderNote = null;
      this.#askDirectory(proposed.cwd);
    }
    this.#routed = null;
    this.#routeTitle = proposed?.title || null;
    this.#routeRelated = related;
    this.requestUpdate();
    await this.updateComplete;
    if (!go) return;
    this.querySelector<HTMLFormElement>("form.new-session")?.requestSubmit();
  }

  /**
   * Sends the new-session form's want to `session` as the user's message,
   * which brings it back if archived, and opens it.
   */
  async #continueThere(session: SessionRecord): Promise<void> {
    const form = this.querySelector<HTMLFormElement>("form.new-session");
    if (!form) return;
    const data = new FormData(form);
    const typed = String(data.get("prompt") ?? "").trim();
    const how = String(data.get("how") ?? "").trim();
    if (!typed) return;
    const text = how ? `${typed}\n\n${how}` : typed;
    if (!await this.#sendTo(session, text, this.#newFiles)) return;
    form.reset();
    this.#newProvider = null;
    this.#newProfile = null;
    this.#otherFolder = false;
    this.#folderNote = null;
    this.#drafts.clear("new:");
    this.#showNew = false;
    this.#clearRoute();
    location.hash = `#/s/${session.id}`;
  }

  /**
   * Sends `text` and the files in `from` to `session` as the user's
   * message, which brings it back if archived, and opens it. The files come
   * back to `from` if it could not be sent.
   */
  async #sendTo(
    session: SessionRecord,
    text: string,
    from: Attachments,
  ): Promise<boolean> {
    const result = await sendAttached(text, from, async (files) => {
      const receipt = await this.#command({
        kind: "prompt",
        sessionId: session.id,
        text,
        ...(files.length > 0 ? { files: sentFiles(files) } : {}),
      }, "continue");
      return receipt.status === "succeeded";
    });
    if (result !== "sent") return false;
    location.hash = `#/s/${session.id}`;
    return true;
  }

  /** Puts a saved template in the new-session form, or (`""`) none. */
  #pickTemplate(id: string): void {
    this.#drafts.clear("new:suggestion");
    this.#putInForm(
      this.#description?.templates.find((each) => each.id === id) ?? null,
    );
  }

  /** Fills the new-session form from a template, or clears what one put. */
  #putInForm(template: SessionTemplate | null): void {
    const provider = this.#providerOf(template?.provider ?? this.#newProvider);
    if (!provider) return;
    const saved = this.#drafts.get(`new:profile:${provider.id}`);
    const profile = template?.profile ??
      (typeof saved === "string" && provider.profiles.includes(saved) &&
          !this.#isReserve(saved)
        ? saved
        : chooseProfile(
          provider.profiles,
          this.#limits,
          (each) => this.#isReserve(each) || this.#isPaused(each),
          { preferred: provider.defaultProfile, login: this.#login },
        )?.profile ?? provider.defaultProfile);
    // The box if the form is shown; else what was typed in it before.
    const draft = this.#drafts.get("new:prompt");
    const typed = this.querySelector<HTMLTextAreaElement>(
      ".new-session textarea[name=prompt]",
    )?.value ?? (typeof draft === "string" ? draft : "");
    // A model named loosely ("opus") is put in as the form offers it.
    const offered = this.#description?.models[profile] ?? [];
    const model = template?.model
      ? matchModel(template.model, offered) ?? template.model
      : null;
    const changes = templateDrafts(
      template && { ...template, model },
      provider.id,
      profile,
      typed,
      this.#pickedTemplate(),
      (key) => this.#drafts.get(key),
    );
    for (const prefix of changes.clear) this.#drafts.clear(prefix);
    for (const key of changes.forget) this.#drafts.delete(key);
    for (const [key, value] of changes.set) this.#drafts.set(key, value);
    this.#otherFolder = false;
    this.#folderNote = null;
    if (template) {
      this.#newProvider = provider.id;
      this.#newProfile = profile;
    } else {
      // The agent and profile as the drafts now have them, put back or not.
      const chosen = this.#drafts.get("new:provider");
      this.#newProvider = PROVIDER_IDS.includes(chosen as ProviderId)
        ? chosen as ProviderId
        : null;
      const kept = this.#drafts.get(
        `new:profile:${this.#newProvider ?? "claude"}`,
      );
      this.#newProfile = typeof kept === "string" ? kept : null;
    }
    this.#formKey++;
    this.requestUpdate();
  }

  /** Saves the new-session form as a template, under a name asked for. */
  async #saveTemplate(): Promise<void> {
    const form = this.querySelector<HTMLFormElement>("form.new-session");
    if (!form) return;
    const picked = this.#pickedTemplate();
    const suggestion = picked ? null : this.#editedSuggestion();
    const name = prompt(
      "Save this form as a template named:",
      picked?.name ?? suggestion?.template.name,
    );
    if (!name?.trim()) return;
    const templates = this.#description?.templates ?? [];
    const same = (each: SessionTemplate) =>
      each.name.trim().toLowerCase() === name.trim().toLowerCase();
    // The one picked keeps its id under a new name; another of the same
    // name is replaced only when the human says so.
    let over = picked && (same(picked) || !templates.some(same))
      ? picked
      : templates.find(same) ?? null;
    if (over && over !== picked && !confirm(`Replace “${over.name}”?`)) {
      return;
    }
    if (over && over === picked && !same(picked) && templates.some(same)) {
      over = null;
    }
    const data = new FormData(form);
    const provider = this.#providerOf(String(data.get("provider") ?? ""));
    const info = this.#directoryFor(String(data.get("cwd") ?? ""));
    const fields = formTemplate(
      (field) => {
        const value = data.get(field);
        return typeof value === "string" ? value : null;
      },
      name,
      {
        sandbox: provider?.sandbox === true,
        worktree: !!info?.repoRoot && !info.helm,
      },
      over,
    );
    // A suggestion being edited is accepted as edited, unless the human
    // chose to save over a template of the same name.
    const receipt = await this.#command(
      suggestion && !over
        ? {
          kind: "accept-suggestion",
          suggestionId: suggestion.id,
          template: fields,
        }
        : {
          kind: "save-template",
          ...(over ? { templateId: over.id } : {}),
          template: fields,
        },
      "template",
    );
    const id = receipt.result?.templateId;
    if (receipt.status === "succeeded" && typeof id === "string") {
      this.#drafts.clear("new:suggestion");
      this.#drafts.set("new:template", id);
      this.#note(`Saved template “${fields.name}”.`);
    }
  }

  /** The suggestion put in the form to edit, while it is still pending. */
  #editedSuggestion(): TemplateSuggestion | null {
    const id = this.#drafts.get("new:suggestion");
    return this.#description?.suggestions.pending.find((each) =>
      each.id === id
    ) ?? null;
  }

  /**
   * Templates an agent suggested from how sessions were started, each to
   * add as it is, put in the form to edit first, or dismiss.
   */
  #suggestionsView(): TemplateResult | typeof nothing {
    const suggestions = this.#description?.suggestions;
    if (!suggestions) return nothing;
    const { pending, looking, lastLook } = suggestions;
    const edited = this.#editedSuggestion();
    const settings = (each: TemplateSuggestion) => {
      const t = each.template;
      const provider = t.provider
        ? this.#providerOf(t.provider)?.label ?? t.provider
        : null;
      const mode = t.mode
        ? this.#providerOf(t.provider ?? this.#newProvider)?.modes.find((m) =>
          m.id === t.mode
        )?.label ?? t.mode
        : null;
      return [
        t.cwd,
        provider,
        t.profile,
        t.model,
        mode,
        t.sandbox === null ? null : t.sandbox ? "sandboxed" : "no sandbox",
        t.worktree === null ? null : t.worktree ? "new worktree" : "in place",
      ].filter(Boolean).join(" · ");
    };
    return html`
      <section class="template-suggestions" aria-label="Suggested templates">
        <div class="suggestions-head">
          <h2>Suggested templates</h2>
          <button
            type="button"
            class="plain"
            ?disabled="${looking || this.#busy.has("suggest")}"
            title="Have an agent read the sessions you started lately and suggest templates for what repeats"
            @click="${() =>
              this.#command({ kind: "suggest-templates" }, "suggest")}"
          >${looking
            ? "Looking for patterns…"
            : "Look for patterns now"}</button>
        </div>
        ${pending.length === 0
          ? html`<p class="hint">${
            looking
              ? "An agent is reading the sessions you started lately."
              : lastLook?.error
              ? `The last look failed: ${lastLook.error}`
              : lastLook
              ? "Nothing repeats enough to suggest a template yet."
              : "After every few sessions you start, an agent looks for " +
                "patterns in how you set them up and suggests templates here."
          }</p>`
          : pending.map((each) =>
            html`
              <div
                class="suggestion ${each.id === edited?.id ? "editing" : ""}"
              >
                <div class="suggestion-name">
                  <strong>${each.template.name}</strong>
                  ${each.template.description
                    ? html`<span>${each.template.description}</span>`
                    : nothing}
                </div>
                ${each.reason
                  ? html`<p class="hint">${each.reason}</p>`
                  : nothing}
                ${settings(each)
                  ? html`<p class="suggestion-settings">${settings(each)}</p>`
                  : nothing}
                ${each.template.instructions
                  ? html`
                    <details>
                      <summary>System prompt</summary>
                      <p class="suggestion-prompt">${each.template
                        .instructions}</p>
                    </details>
                  `
                  : nothing}
                <div class="suggestion-actions">
                  <button
                    type="button"
                    ?disabled="${this.#busy.has(`suggestion:${each.id}`)}"
                    @click="${() => this.#acceptSuggestion(each)}"
                  >Add template</button>
                  <button
                    type="button"
                    class="plain"
                    @click="${() => this.#editSuggestion(each)}"
                  >${each.id === edited?.id
                    ? "Editing above"
                    : "Edit first"}</button>
                  <button
                    type="button"
                    class="plain"
                    ?disabled="${this.#busy.has(`suggestion:${each.id}`)}"
                    @click="${() =>
                      this.#command(
                        { kind: "dismiss-suggestion", suggestionId: each.id },
                        `suggestion:${each.id}`,
                      )}"
                  >Dismiss</button>
                </div>
              </div>
            `
          )}
      </section>
    `;
  }

  async #acceptSuggestion(suggestion: TemplateSuggestion): Promise<void> {
    const receipt = await this.#command(
      { kind: "accept-suggestion", suggestionId: suggestion.id },
      `suggestion:${suggestion.id}`,
    );
    if (receipt.status === "succeeded") {
      this.#note(`Added template “${suggestion.template.name}”.`);
    }
  }

  /**
   * Puts a suggestion in the form, to change before saving it with Save as
   * template, which accepts it as changed.
   */
  #editSuggestion(suggestion: TemplateSuggestion): void {
    this.#putInForm({
      ...suggestion.template,
      id: "",
      createdAt: suggestion.createdAt,
      updatedAt: suggestion.createdAt,
      updatedBy: "",
    });
    // Not a saved template: the picker shows none while it is edited.
    this.#drafts.clear("new:template");
    this.#drafts.set("new:suggestion", suggestion.id);
    this.querySelector(".new-session")?.scrollTo({
      top: 0,
      behavior: "smooth",
    });
    this.#note(
      `“${suggestion.template.name}” is in the form. Change it, then ` +
        "Save as template.",
    );
  }

  /** The saved template a session was started from, while it exists. */
  #templateOf(session: SessionRecord): SessionTemplate | undefined {
    return session.templateId
      ? this.#description?.templates.find((each) =>
        each.id === session.templateId
      )
      : undefined;
  }

  /**
   * Writes how a session works back over the template it was started
   * from: its name, description and prompt stay the template's.
   */
  async #updateTemplateFrom(session: SessionRecord): Promise<void> {
    const template = this.#templateOf(session);
    if (!template) return;
    if (
      !confirm(
        `Update “${template.name}” to start sessions as this one works now? ` +
          "Its directory, agent, account, model, permissions and system " +
          "prompt are replaced with this session's.",
      )
    ) return;
    const receipt = await this.#command(
      {
        kind: "save-template",
        templateId: template.id,
        template: {
          ...sessionTemplate(
            session,
            template.name,
            this.#description?.models[session.profile] ?? [],
          ),
          description: template.description,
          prompt: template.prompt,
        },
      },
      "template",
    );
    if (receipt.status === "succeeded") {
      this.#note(`Updated template “${template.name}”.`);
    }
  }

  /**
   * Saves where and how a session works as a template, under a name asked
   * for: a session that went well, to start more like it.
   */
  async #saveSessionAsTemplate(session: SessionRecord): Promise<void> {
    const name = prompt(
      "Save this session's setup as a template named:",
      session.title,
    );
    if (!name?.trim()) return;
    const same = this.#description?.templates.find((each) =>
      each.name.trim().toLowerCase() === name.trim().toLowerCase()
    );
    if (same && !confirm(`Replace “${same.name}”?`)) return;
    const fields = sessionTemplate(
      session,
      name,
      this.#description?.models[session.profile] ?? [],
    );
    const receipt = await this.#command(
      {
        kind: "save-template",
        ...(same ? { templateId: same.id } : {}),
        template: fields,
      },
      "template",
    );
    if (receipt.status === "succeeded") {
      this.#note(
        `Saved template “${fields.name}”. Pick it in New session.`,
      );
    }
  }

  async #deleteTemplate(template: SessionTemplate): Promise<void> {
    if (!confirm(`Delete the template “${template.name}”?`)) return;
    const receipt = await this.#command(
      { kind: "delete-template", templateId: template.id },
      "template",
    );
    if (receipt.status === "succeeded") this.#drafts.clear("new:template");
  }

  /**
   * Starts a Claude session, in the form's directory, that works out a
   * template with the human and saves it. What is typed as the first prompt
   * is what it starts from.
   */
  async #makeTemplate(): Promise<void> {
    const form = this.querySelector<HTMLFormElement>("form.new-session");
    if (!form) return;
    const data = new FormData(form);
    const cwd = String(data.get("cwd") ?? "").trim();
    if (!cwd) {
      this.#fail("Give the directory the template is for, first.");
      return;
    }
    const provider = this.#providerOf("claude");
    if (provider?.id !== "claude") {
      this.#fail("Making a template takes Claude, which helm does not have.");
      return;
    }
    // The form's own choices where they are Claude's.
    const claude = data.get("provider") === "claude" ||
      !data.get("provider");
    const typed = String(data.get("prompt") ?? "").trim();
    const command: Extract<NewCommand, { kind: "start" }> = {
      kind: "start",
      cwd,
      prompt: typed || "Help me make a session template.",
      provider: "claude",
      title: "New template",
      makesTemplates: true,
      ...(claude
        ? {
          profile: String(data.get("profile") ?? "") || undefined,
          model: String(data.get("model") ?? "") || undefined,
          sandbox: data.get("sandbox") === "on",
        }
        : {}),
    };
    const info = this.#directoryFor(cwd);
    // It only reads there; helm's own checkout still takes a worktree.
    if (info?.helm) command.worktree = "";
    const receipt = await this.#startWith(command, provider);
    if (receipt?.sessionId && this.#sessions.has(receipt.sessionId)) {
      this.#drafts.set("new:prompt", "");
      this.#showNew = false;
      location.hash = `#/s/${receipt.sessionId}`;
    }
  }

  /**
   * Opens the new-session form, from a saved template or (null) as it was.
   */
  #newFrom(templateId: string | null): void {
    this.#openNew();
    location.hash = "";
    if (templateId !== null) this.#pickTemplate(templateId);
    this.requestUpdate();
  }

  /** The saved templates, to open the new-session form from one. */
  #templateMenu(at: Point | DOMRect, opener: HTMLElement): void {
    const templates = this.#description?.templates ?? [];
    this.#showMenu(
      [
        { kind: "heading", label: "New session from" },
        ...templates.map((template): MenuItem => ({
          kind: "action",
          label: template.name,
          ...(template.description ? { title: template.description } : {}),
          run: () => this.#newFrom(template.id),
        })),
        { kind: "separator" },
        {
          kind: "action",
          label: "Blank form",
          run: () => {
            this.#newFrom(null);
            if (this.#drafts.get("new:template")) this.#pickTemplate("");
          },
        },
      ],
      at,
      "new-templates",
      "New session from a template",
      opener,
    );
  }

  /**
   * Opens the new-session form on the repository of the session open now,
   * if one is: a new session most often goes where the last one was.
   */
  #openNew(): void {
    const from = this.#currentId
      ? this.#sessions.get(this.#currentId)
      : undefined;
    const last = readLastDirectory(
      browserStorage(),
      this.#description?.directoryAliases,
    );
    const cwd = openingDirectory(
      last,
      from && from.role !== "claims" ? from.repoRoot : null,
    );
    if (cwd !== null) {
      const folders = this.#description?.recentDirectories ?? [];
      this.#drafts.set("new:cwd", cwd);
      this.#otherFolder = folders.length > 0 && !folders.includes(cwd);
      this.#folderNote = null;
      this.#askDirectory(cwd);
    }
    // The worktree choice made with that directory last time, unless one
    // has been made for it since.
    if (
      last?.cwd === cwd && last.worktree !== undefined &&
      this.#drafts.get(`new:worktree:${cwd}`) === undefined
    ) this.#drafts.set(`new:worktree:${cwd}`, last.worktree);
    this.#showNew = true;
  }

  /**
   * The new session's directory: one of the folders sessions have run in,
   * or another typed in. Only the hidden or typed `cwd` is sent.
   */
  #folderField(
    folders: string[],
    cwd: string,
    other: boolean,
  ): TemplateResult {
    const pick = (event: Event) => {
      const value = (event.currentTarget as HTMLSelectElement).value;
      this.#folderNote = null;
      if (value === OTHER_FOLDER) {
        this.#otherFolder = true;
        this.requestUpdate();
        this.updateComplete.then(() =>
          this.querySelector<HTMLInputElement>(
            ".new-session input[name=cwd]",
          )?.focus()
        );
        return;
      }
      this.#otherFolder = false;
      this.#drafts.set("new:cwd", value);
      this.requestUpdate();
    };
    // Told at the field once helm has said there is no such folder.
    const missing = other && cwd.trim() !== "" &&
      cwd.trim() === this.#directoryAsked && this.#directoryAnswered &&
      this.#directory === null && this.#folderNote === null;
    return html`
      ${folders.length > 0
        ? html`
          <label>
            Directory
            <span class="folder-line">
            <select class="folder" @change="${pick}">
              ${folders.map((dir) =>
                html`
                  <option value="${dir}" .selected="${!other && dir === cwd}">
                    ${dir}
                  </option>
                `
              )}
              <option value="${OTHER_FOLDER}" .selected="${other}">
                Type another folder…
              </option>
            </select>
            ${other ? nothing : this.#chooseButton(cwd)}
            </span>
          </label>
        `
        : nothing}
      ${other
        ? html`
          <label>
            ${folders.length > 0 ? "Path" : "Directory"}
            <span class="folder-line">
            <input
              name="cwd"
              data-draft="new:cwd"
              required
              list="folder-suggestions"
              aria-invalid="${missing ? "true" : "false"}"
              autocomplete="off"
              autocapitalize="off"
              spellcheck="false"
              placeholder="~/Code/project"
              .value="${cwd}"
              @input="${(event: Event) => {
                // Stays a path to type even when it names a listed folder.
                this.#otherFolder = true;
                if (this.#folderNote) {
                  this.#folderNote = null;
                  this.requestUpdate();
                }
                this.#askDirectory(
                  (event.currentTarget as HTMLInputElement).value,
                );
              }}"
            >
            ${this.#chooseButton(cwd)}
            </span>
            <datalist id="folder-suggestions">
              ${this.#folderSuggestions.map((dir) =>
                html`<option value="${dir}"></option>`
              )}
            </datalist>
          </label>
          ${missing ? this.#missingFolder(cwd) : nothing}
        `
        : html`<input type="hidden" name="cwd" .value="${cwd}">`}
      ${this.#folderNote
        ? html`<p class="hint">${this.#folderNote}</p>`
        : nothing}
    `;
  }

  /**
   * Choose…, which opens the Mac's own folder dialog: only on a page on
   * helm's Mac, since the dialog opens on that Mac's screen.
   */
  #chooseButton(cwd: string): TemplateResult | typeof nothing {
    if (!this.#onThisMachine) return nothing;
    return html`
      <button
        type="button"
        class="choose-folder"
        title="Pick a folder in the Mac's own dialog"
        ?disabled="${this.#choosingFolder}"
        @click="${() => {
          this.#choosingFolder = true;
          this.#connection.send({
            type: "choose-folder",
            ...(cwd.trim() ? { near: cwd.trim() } : {}),
          });
          this.requestUpdate();
        }}"
      >${this.#choosingFolder ? "Choosing…" : "Choose…"}</button>
    `;
  }

  /** Says, at the field, that the typed folder is not there, and offers near ones. */
  #missingFolder(cwd: string): TemplateResult {
    const typed = cwd.trim();
    const near = this.#folderSuggestions.slice(0, 4);
    return html`
      <div class="folder-missing" role="alert">
        <p>${/^[~/]/.test(typed)
          ? `There is no folder at ${typed}.`
          : "Give the whole path, starting with / or ~/."}</p>
        ${near.length > 0
          ? html`
            <p class="folder-near">
              Did you mean ${near.map((dir) =>
                html`
                  <button
                    type="button"
                    class="plain"
                    @click="${() => this.#useFolder(dir)}"
                  >${dir}</button>
                `
              )}
            </p>
          `
          : nothing}
      </div>
    `;
  }

  /** Puts a folder in the form: from the list when it is there, else typed. */
  #useFolder(dir: string): void {
    const folders = this.#description?.recentDirectories ?? [];
    this.#otherFolder = !folders.includes(dir);
    this.#folderNote = null;
    this.#drafts.set("new:cwd", dir);
    this.#askDirectory(dir);
    this.requestUpdate();
  }

  /** What helm said of `cwd`, if that is what it was asked last. */
  #directoryFor(cwd: string): DirectoryInfo | null {
    return cwd.trim() === this.#directoryAsked ? this.#directory : null;
  }

  /** Asks helm about the directory typed in, after a pause in typing. */
  #askDirectory(cwd: string): void {
    const wanted = cwd.trim();
    clearTimeout(this.#directoryTimer);
    if (wanted === this.#directoryAsked) return;
    this.#directoryTimer = setTimeout(() => {
      this.#directoryAsked = wanted;
      this.#directory = null;
      this.#directoryAnswered = false;
      this.#folderSuggestions = [];
      if (wanted) this.#connection.send({ type: "directory", cwd: wanted });
      this.requestUpdate();
    }, 250);
  }

  /**
   * Whether the session starts in a new linked worktree, and on what
   * branch. On by default in a repository's primary checkout, and always in
   * helm's own.
   */
  #worktreeOption(cwd: string): TemplateResult | typeof nothing {
    const info = this.#directoryFor(cwd);
    if (!info?.repoRoot) return nothing;
    const key = `new:worktree:${info.dir}`;
    // A template's choice stands where the directory has none of its own.
    const saved = this.#drafts.get(key) ?? this.#drafts.get("new:worktree");
    const on = worktreeTicked(info, saved);
    const typed = this.#drafts.get("new:branch");
    const about = html`
      ${info.helm
        ? html`<p>helm runs from this checkout, so a session never works in
          it: it gets a worktree of its own.</p>`
        : nothing}
      ${on
        ? html`
          <p>A linked worktree of ${info.repoRoot}, on a new branch from
                      what it has checked out${info.worktreePlace
                        ? html`, in ${info.worktreePlace}`
                        : nothing}.</p>
          <p>Leave Branch blank and helm names it from a few words of your
                      first message, adding -2, -3 and so on if that name is taken.</p>
        `
        : html`<p>The session works in ${info.dir} itself.</p>`}
    `;
    return html`
      <div class="worktree-option">
        <div class="worktree-line">
          <label class="check">
            <input
              type="checkbox"
              name="worktree"
              data-draft="${key}"
              .checked="${on}"
              ?disabled="${info.helm}"
              @change="${() => this.requestUpdate()}"
            >
            New worktree
          </label>
          <helm-info
            .label="${"About the new worktree"}"
            .content="${about}"
          ></helm-info>
          ${this.#worktreeDefaultButton(info, on)}
        </div>
        ${on
          ? html`
            <label class="branch">
              Branch
              <input
                name="branch"
                data-draft="new:branch"
                autocomplete="off"
                autocapitalize="off"
                spellcheck="false"
                placeholder="named from your first message"
                .value="${typeof typed === "string" ? typed : ""}"
              >
            </label>
          `
          : nothing}
      </div>
    `;
  }

  /**
   * Where the switch is not the repository's default, a button that makes
   * it so: its next sessions start the same way unless changed on the form.
   */
  #worktreeDefaultButton(
    info: DirectoryInfo,
    on: boolean,
  ): TemplateResult | typeof nothing {
    const repoRoot = info.repoRoot;
    if (!repoRoot || info.helm || on === info.worktreeDefault) return nothing;
    const busy = `repo-worktree:${repoRoot}`;
    return html`
      <button
        type="button"
        class="plain worktree-default"
        title="${on
          ? `New sessions in ${repoRoot} start in a new worktree, unless you untick it`
          : `New sessions in ${repoRoot} start in it, with no worktree, unless you tick it`}"
        ?disabled="${this.#busy.has(busy)}"
        @click="${async () => {
          const receipt = await this.#command(
            { kind: "set-repo-worktree", repoRoot, worktree: on },
            busy,
          );
          if (receipt.status === "succeeded" && this.#directory) {
            this.#directory = { ...this.#directory, worktreeDefault: on };
            this.requestUpdate();
          }
        }}"
      >Make default for this repo</button>
    `;
  }

  /** The colour of a session's dot in the sidebar: see `attention.ts`. */
  #toneOf(session: SessionRecord) {
    const needs = this.#needs(session);
    return rowTone(
      session,
      // Good news (a change landed) is a muted line, not amber.
      needs !== null && needs.lifecycle !== "done",
      this.#looking(session),
    );
  }

  /** The session is open on this page, and the page can be seen. */
  #looking(session: SessionRecord): boolean {
    return session.id === this.#currentId &&
      document.visibilityState === "visible" &&
      this.#keptUnread !== session.id;
  }

  /**
   * Tells helm the open session has been seen, once it has something unseen
   * and the page can be seen: both of the user's pages then stop showing it
   * as unread.
   */
  #markSeen(): void {
    const session = this.#currentId
      ? this.#sessions.get(this.#currentId)
      : undefined;
    if (
      // A failure's notice waits for Done on its card, not for a look.
      !(session?.unread || (session?.lifecycle && !session.lifecycle.failed)) ||
      !this.#looking(session)
    ) return;
    const key = `${session.id}:${session.lastSeq}`;
    if (this.#seenSent === key) return;
    this.#seenSent = key;
    this.#command(
      { kind: "set-read", sessionId: session.id, state: "read" },
      undefined,
      "no-session",
    );
  }

  /**
   * With intentions on, tells helm the user is looking at the open session,
   * at most once a minute: where "since you last looked" starts next time.
   */
  #markVisit(): void {
    const session = this.#currentId
      ? this.#sessions.get(this.#currentId)
      : undefined;
    if (!session || !this.#looking(session)) return;
    const key = `${session.id}:${Math.floor(Date.now() / 60_000)}`;
    if (this.#visitSent === key) return;
    this.#visitSent = key;
    this.#command(
      { kind: "visit", sessionId: session.id },
      undefined,
      "no-session",
    );
  }

  /** Marks a session read, unread or done, from its menu. */
  #setRead(
    session: SessionRecord,
    state: "read" | "unread" | "done",
  ): void {
    // Marked unread while open, it stays so until the user leaves it.
    this.#keptUnread = state === "unread" && session.id === this.#currentId
      ? session.id
      : this.#keptUnread === session.id
      ? null
      : this.#keptUnread;
    this.#command({ kind: "set-read", sessionId: session.id, state });
  }

  /** How many of a session's acts wait on an answer. */
  #heldCount(session: SessionRecord): number {
    return this.#held.get(session.id)?.length ?? session.heldCount;
  }

  /** What a session waits on the human for, in a few words, if anything. */
  #needs(session: SessionRecord) {
    // A change shipped or its CI broke: a line of its own, not a question.
    if (session.lifecycle && !session.asks && this.#heldCount(session) === 0) {
      return {
        text: session.lifecycle.text,
        more: 0,
        lifecycle: session.lifecycle.failed
          ? "failed" as const
          : "done" as const,
      };
    }
    if (session.overage === "held") {
      return { text: "allow usage credits?", more: 0 };
    }
    const acts = this.#held.get(session.id) ?? [];
    if (acts.length > 0) return sessionNeeds(acts);
    // Counted by the host, not yet sent to this page.
    if (session.heldCount > 0) {
      return { text: "answer a request", more: session.heldCount - 1 };
    }
    // A message another session sent it, held for the human's yes.
    if (session.busVets) {
      // A session an agent proposed outside its own repository.
      if (session.busVetProposed) {
        return { text: "start a proposed session?", more: 0 };
      }
      // A child's brief held because its account is paused.
      if (this.#isPaused(session.profile) && session.parentId) {
        return { text: "start on a paused account?", more: 0 };
      }
      return { text: "pass on a message?", more: session.busVets - 1 };
    }
    // Its family burns fast, or was throttled for it.
    return session.burn
      ? {
        text: session.burn.throttled
          ? "throttled: burning fast"
          : "burning fast",
        more: 0,
      }
      : null;
  }

  /**
   * A session stopped for spending usage credits: the human lets it, for
   * this session, or leaves it stopped.
   */
  #overageCard(session: SessionRecord): TemplateResult {
    const busy = `overage:${session.id}`;
    const answer = (decision: "allow" | "deny") =>
      this.#command(
        { kind: "answer-overage", sessionId: session.id, decision },
        busy,
      );
    return html`
      <div class="held-list">
        <section class="held overage" tabindex="0" aria-label="Usage credits">
          <div class="held-head">
            <strong>This session started using usage credits (extra usage).
              Allow it for this session?</strong>
          </div>
          <div class="held-reason">
            helm stopped it as soon as ${this.#profileName(
              session.profile,
            )} said
            so; anything spent before then is spent. Allowed, it may use them
            on this account from now on, and carries on. Not allowed, it stays
            stopped.
          </div>
          <div class="held-actions">
            <span class="spacer"></span>
            <button
              class="held-deny"
              ?disabled="${this.#busy.has(busy)}"
              @click="${() => answer("deny")}"
            >Keep it stopped</button>
            <button
              class="primary held-allow"
              ?disabled="${this.#busy.has(busy)}"
              @click="${() => answer("allow")}"
            >Allow for this session</button>
          </div>
        </section>
      </div>
    `;
  }

  /**
   * What the session waits on the user for, each as a decision card (see
   * `decision-view.ts`): a request to be archived, something to do outside
   * helm, a wait that ran out, a pitch or plan to decide on, a question.
   * On the overview, a pitch or plan is its own mark card, so it is left
   * out here.
   */
  #decisions(session: SessionRecord, view: SessionView): Decision[] {
    return [
      // The chat offers it under the closing words instead: `#archiveLine`.
      view === "overview" ? this.#archiveDecision(session) : null,
      this.#actionDecision(session),
      this.#deadlineDecision(session),
      view === "chat" ? this.#markDecision(session) : null,
      // The chat draws it in the transcript, under the brief.
      view === "overview" ? this.#startDecision(session) : null,
      this.#questionDecision(session),
    ].filter((each): each is Decision => each !== null);
  }

  #decisionCards(
    session: SessionRecord,
    view: SessionView,
  ): TemplateResult | typeof nothing {
    const decisions = this.#decisions(session, view);
    if (decisions.length === 0) return nothing;
    const ui = {
      open: this.#overviewOpen,
      toggle: (key: string) => {
        if (!this.#overviewOpen.delete(key)) this.#overviewOpen.add(key);
        this.requestUpdate();
      },
    };
    return html`<div class="decision-list on-${view}">${
      decisions.map((each) => decisionCard(each, ui))
    }</div>`;
  }

  /** Sends the user's words to a session; true once helm has them. */
  async #tell(
    session: SessionRecord,
    text: string,
    busy: string,
    quoted?: { quote: string; seq?: number; mark?: number },
    files: Attachment[] = [],
    /** A button's words, not typed: its reply is no answer to keep. */
    quick = false,
  ): Promise<boolean> {
    // A reply box on the overview has no bell: its words are flagged as
    // the composer's guess would have them, and teach it nothing.
    const flagged = !quick && session.kind !== "question" &&
      guessTellMe(text, this.#tellMeModel);
    const receipt = await this.#command({
      kind: "prompt",
      sessionId: session.id,
      text,
      ...(files.length > 0 ? { files: sentFiles(files) } : {}),
      ...(quick ? { quick: true } : {}),
      ...(flagged ? { flagged: true } : {}),
      ...(quoted
        ? { comments: forHelm([{ ...quoted, who: "agent", text: "" }]) }
        : {}),
    }, busy);
    return receipt.status === "succeeded";
  }

  /**
   * A session's request to be archived, when it is the user's to answer:
   * Archive, where it can be brought back; or words that say not yet,
   * which give it more to do and then turn the request down. The request
   * stands through later turns otherwise, so a question asked another way
   * leaves it offered.
   */
  #archiveDecision(session: SessionRecord): Decision | null {
    const reason = archiveAsk(session);
    if (reason === null) return null;
    const busy = `archive-ask:${session.id}`;
    const held = archiveHeld(session);
    return {
      key: `archive:${session.id}`,
      tone: "archive",
      label: held
        ? "Asked to be archived; helm held it"
        : "Asks to be archived",
      ask: html`${markdown(reason || "It says its work is done.")}${
        held ? html`<p class="archive-refused">${held}</p>` : nothing
      }`,
      answers: [{
        label: held ? "Archive anyway" : "Archive",
        title: "Archive it. You can unarchive it later.",
        primary: true,
        key: "y",
        run: () => this.#archive(session, true, busy),
      }],
      box: {
        placeholder: "Not yet: tell it what is left…",
        send: "Send",
        title: "Keep it, and tell it this",
        attach: this.#replyFiles(`archive:${session.id}`),
        run: async (text, files) => {
          const sent = await this.#tell(session, text, busy, undefined, files);
          if (sent) {
            await this.#command(
              { kind: "dismiss-archive-request", sessionId: session.id },
              busy,
            );
          }
          return sent;
        },
      },
      quiet: [{
        label: "Keep it, say nothing",
        title: "Turn the request down without telling it anything",
        run: () =>
          this.#command(
            { kind: "dismiss-archive-request", sessionId: session.id },
            busy,
          ),
      }],
      busy: this.#busy.has(busy),
    };
  }

  /**
   * In the chat, a session's request to be archived, when it is the user's
   * to answer: one line right under its closing words, where the eye is
   * when the turn ends, with Archive and Keep. Words that say not yet go in
   * the composer; the request stands through them, as on the overview.
   */
  #archiveLine(session: SessionRecord): TemplateResult | typeof nothing {
    const reason = archiveAsk(session);
    if (reason === null) return nothing;
    const busy = `archive-ask:${session.id}`;
    const working = this.#busy.has(busy);
    const held = archiveHeld(session);
    return html`
      <div class="item archive-line" role="group" aria-label="Asks to be archived">
        <span
          class="archive-line-text"><strong>${held
            ? "Asked to be archived; helm held it"
            : "Ready to archive"}</strong>${reason
            ? html`
              · <span title="${plainInline(reason)}">${inlineMarkdown(
                reason,
              )}</span>
            `
            : nothing}</span>
        <span class="archive-line-actions">
          <button
            class="primary"
            ?disabled="${working}"
            title="${held
              ? `${held} Archive it anyway; you can unarchive it later.`
              : "Archive it. You can unarchive it later."}"
            @click="${() => this.#archive(session, true, busy)}"
          >${held ? "Archive anyway" : "Archive"}</button>
          <button
            ?disabled="${working}"
            title="Keep it: turn the request down"
            @click="${() =>
              this.#command(
                { kind: "dismiss-archive-request", sessionId: session.id },
                busy,
              )}"
          >Keep</button>
        </span>
      </div>
    `;
  }

  /**
   * A session held unstarted for the user's yes, on the overview: one an
   * agent proposed outside its own repository, or a child's brief on a
   * paused account. The same question the chat asks under the brief, with
   * the brief folded in. It takes no words: nothing reaches it unstarted.
   */
  #startDecision(session: SessionRecord): Decision | null {
    if (!session.busVets || this.#currentId !== session.id) return null;
    const held = heldStart(this.#transcript);
    if (!held) return null;
    const busy = `vet:${held.messageId}`;
    const vet = (allow: boolean) => () =>
      this.#command({
        kind: "vet-bus-message",
        sessionId: session.id,
        messageId: held.messageId,
        allow,
      }, busy);
    const who = html`<a href="#/s/${held.from}">${
      held.fromTitle ||
      held.from
    }</a>`;
    const briefKey = `start:${held.messageId}:brief`;
    const briefOpen = this.#overviewOpen.has(briefKey);
    return {
      key: `start:${held.messageId}`,
      tone: "action",
      label: held.proposed
        ? "Start a proposed session?"
        : "Start it on a paused account?",
      ask: html`
        <p>${held.proposed
          ? html`${who} proposes this session, ${
            proposalWhere(held.proposal, held.proposed)
          }. ${proposalTerms(held.proposal)}${
            held.paused
              ? html`
                It would run on ${held.paused}, an account you paused.
              `
              : nothing
          }`
          : html`${who} asked for this session on ${held.paused}, an account
            you paused. It starts only if you say so; if not, it is archived
            and its parent is told.`}</p>
        ${held.said
          ? html`
            <p class="muted">Your words, which it passed on:</p>
            <blockquote class="start-said">${held.said}</blockquote>
          `
          : nothing}
        ${held.brief
          ? html`
            <button class="plain decision-more" aria-expanded="${briefOpen}"
              @click="${() => {
                if (!this.#overviewOpen.delete(briefKey)) {
                  this.#overviewOpen.add(briefKey);
                }
                this.requestUpdate();
              }}">${briefOpen ? "Hide its brief" : "Read its brief"}</button>
            ${briefOpen
              ? html`<div class="start-brief">${markdown(held.brief)}</div>`
              : nothing}
          `
          : nothing}
      `,
      answers: [{
        label: "Start it",
        title: "Give it its brief: it starts now",
        primary: true,
        key: "y",
        run: vet(true),
      }, {
        label: "Don't start",
        title: "Archive it unstarted; the proposer is told",
        key: "x",
        run: vet(false),
      }],
      busy: this.#busy.has(busy),
    };
  }

  /**
   * What a session waits on the user to do outside helm (`waiting_on_user`):
   * each command in it with a Copy button, and Done, which tells the agent
   * the user did it.
   */
  #actionDecision(session: SessionRecord): Decision | null {
    if (!session.asks || session.awaits?.kind !== "action") return null;
    // A guess from its last words, once it asked to be archived, is about
    // that: the archive card answers it.
    if (session.awaits.approve?.guessed && archiveAsk(session) !== null) {
      return null;
    }
    if (session.awaits.send) {
      return this.#sendDecision(session, session.awaits.send);
    }
    if (session.awaits.approve) {
      return this.#approvalDecision(session, session.awaits.approve);
    }
    const dream = session.awaits.dream
      ? this.#description?.dreams.find((each) =>
        each.id === (session.awaits as { dream?: string }).dream
      )
      : undefined;
    if (
      dream && !isAccepted(dream) && dream.status !== "done" &&
      dream.status !== "dropped"
    ) {
      return this.#dreamDecision(session, dream);
    }
    const action = session.awaits.action;
    const busy = `waiting:${session.id}`;
    const parts = action.split(/`([^`\n]+)`/);
    const words = this.#newestWords(session);
    return {
      key: `action:${session.id}:${action}`,
      tone: "action",
      label: "Waiting on you to",
      ask: html`<p>${
        parts.map((part, index) =>
          index % 2 === 0
            ? inlineMarkdown(part)
            : html`<code>${part}</code>${copyButton(part, "waiting-copy")}`
        )
      }</p>`,
      answers: [{
        label: "Done",
        title: "Tell it you have done this",
        primary: true,
        key: "y",
        run: () =>
          this.#command(
            {
              kind: "prompt",
              sessionId: session.id,
              text: `Done: ${action}`,
              quick: true,
            },
            busy,
          ),
      }],
      box: {
        placeholder: "Tell it something different…",
        send: "Send",
        title: "Send, with what it asked quoted",
        attach: this.#replyFiles(`action:${session.id}`),
        run: (text, files) =>
          this.#tell(
            session,
            text,
            busy,
            { quote: action, seq: words.seq },
            files,
          ),
      },
      busy: this.#busy.has(busy),
    };
  }

  /**
   * A dream the session waits on the user to accept (a park on
   * `dream-accepted`, as a spare-quota run's merge refusal suggests): the
   * item itself, with Accept and Drop, which save it as Dreams' own buttons
   * do. Its wait sees the change and wakes it; nothing is said for the user.
   */
  #dreamDecision(session: SessionRecord, dream: Dream): Decision {
    const busy = `dream:${session.id}`;
    const words = this.#newestWords(session);
    const save = (status: string) => () =>
      void this.#command(
        { kind: "save-dream", dreamId: dream.id, fields: {}, status },
        busy,
      );
    const answers: DecisionAnswer[] = [{
      label: "Accept",
      title: "Accept it, as in Dreams: it may land, and the session wakes",
      primary: true,
      key: "y",
      // Accept on a proposal is `open`; on one under way, its own status.
      run: save(dream.status === "proposed" ? "open" : dream.status),
    }, {
      label: "Drop",
      title: "Take it off Dreams; the session wakes and is told",
      key: "x",
      run: save("dropped"),
    }];
    if (dream.pr && /^https?:\/\//.test(dream.pr)) {
      const link = dream.pr;
      answers.push({
        label: "Open PR ↗",
        title: `Open ${link}`,
        run: () => void open(link, "_blank", "noopener"),
      });
    }
    return {
      key: `dream:${session.id}:${dream.id}`,
      tone: "pitch",
      label: "Wants you to accept the dream",
      ask: html`<p class="approve-act"><strong>${
        inlineMarkdown(dream.title)
      }</strong></p>${dream.body ? markdown(dream.body) : nothing}`,
      long: dream.body.length > 400,
      answers,
      box: {
        placeholder: "Tell it something else…",
        send: "Send",
        title: "Send it these words",
        attach: this.#replyFiles(`dream:${session.id}`),
        run: (text, files) =>
          this.#tell(session, text, busy, {
            quote: dream.title,
            seq: words.seq,
          }, files),
      },
      busy: this.#busy.has(busy),
    };
  }

  /**
   * An act the agent stopped short of for the user's go
   * (`request_approval`), or helm guessed it waits on their go from its
   * last words: Approve, which gives it the user's words "Approved: <act>"
   * and nothing more, Don't, and a box to tell it something else.
   */
  #approvalDecision(session: SessionRecord, ask: ApprovalAsk): Decision {
    if (ask.handoff) return this.#handoffDecision(session, ask);
    if (ask.model) return this.#modelDecision(session, ask);
    const busy = `approve:${session.id}`;
    const words = this.#newestWords(session);
    // A guessed act is the agent's sentence: quoted, not repeated. One it
    // asked for is named in the words themselves.
    const quoted = ask.guessed ? { quote: ask.act, seq: words.seq } : undefined;
    const say = (text: string) => () => {
      this.#tell(session, text, busy, quoted, [], true);
    };
    // A brief left for the user to copy belongs in a proposed session.
    const copy = ask.step === true && /\b(?:copy|paste)\b/i.test(ask.act);
    const answers: DecisionAnswer[] = ask.step
      ? [
        ...(copy
          ? [{
            label: "Propose as a session",
            title: "Ask it to propose the session itself, for your one tap",
            primary: true,
            key: "y" as const,
            run: say(
              "Don't leave it for me to copy: propose it with " +
                "spawn_session, its cwd set to the directory it is for, " +
                "and I'll start it with one tap.",
            ),
          }]
          : []),
        {
          label: "Done",
          title: "Tell it you did it, as your message",
          ...(copy ? {} : { primary: true, key: "y" as const }),
          run: say("Done."),
        },
      ]
      : [{
        label: "Approve",
        title: "Give it your go, as your message",
        primary: true,
        key: "y",
        run: say(ask.guessed ? "Approved: go ahead." : `Approved: ${ask.act}`),
      }, {
        label: "Don't",
        title: "Tell it no",
        key: "x",
        run: say(
          ask.guessed
            ? "Not approved: don't do it."
            : `Not approved: don't ${ask.act}`,
        ),
      }];
    if (ask.link) {
      const link = ask.link;
      answers.push({
        label: "Open ↗",
        title: `Open ${link}`,
        run: () => void open(link, "_blank", "noopener"),
      });
    }
    return {
      key: `approve:${session.id}:${ask.act}`,
      tone: "pitch",
      label: ask.step
        ? "Seems to wait for you"
        : ask.guessed
        ? "Seems to wait for your go"
        : "Wants your go to",
      ask: ask.guessed
        ? html`<blockquote class="approve-act">${
          markdown(ask.act)
        }</blockquote>`
        : html`<p class="approve-act"><strong>${ask.act}</strong></p>${
          ask.detail ? markdown(ask.detail) : nothing
        }`,
      answers,
      box: {
        placeholder: "No, or tell it something else…",
        send: "Send",
        title: "Send it these words",
        attach: this.#replyFiles(`approve:${session.id}`),
        run: (text, files) => this.#tell(session, text, busy, quoted, files),
      },
      ...(ask.guessed
        ? {
          quiet: [{
            label: "Not waiting on me",
            title: "helm read it wrong: mark it done, as Mark as done does",
            run: () => this.#setRead(session, "done"),
          }],
        }
        : {}),
      busy: this.#busy.has(busy),
    };
  }

  /**
   * A model the agent suggested for itself (`suggest_model`): Switch, which
   * changes its model as the header's picker does and then tells it, as the
   * user's words, which wakes it if idle; Keep, which tells it the user kept
   * the one it is on.
   */
  #modelDecision(session: SessionRecord, ask: ApprovalAsk): Decision {
    const model = ask.model!;
    const busy = `approve:${session.id}`;
    return {
      key: `model:${session.id}:${model.id}`,
      tone: "pitch",
      label: "Suggests another model",
      ask:
        html`<p class="approve-act"><strong>Switch to ${model.label}?</strong>
          It is on ${model.fromLabel}.</p>${
          ask.detail ? markdown(ask.detail) : nothing
        }`,
      answers: [{
        label: "Switch",
        title: `Switch it to ${model.label}, and tell it`,
        primary: true,
        key: "y",
        run: async () => {
          const receipt = await this.#command(
            { kind: "set-model", sessionId: session.id, model: model.id },
            busy,
          );
          if (receipt.status !== "succeeded") return;
          await this.#tell(
            session,
            `Switched you to ${model.label}. Carry on.`,
            busy,
            undefined,
            [],
            true,
          );
        },
      }, {
        label: `Keep ${model.fromLabel}`,
        title: "Tell it you kept the model it is on",
        key: "x",
        run: () =>
          void this.#tell(
            session,
            `Kept you on ${model.fromLabel}, not ${model.label}. Carry on.`,
            busy,
            undefined,
            [],
            true,
          ),
      }],
      box: {
        placeholder: "Or tell it something else…",
        send: "Send",
        title: "Send it these words",
        attach: this.#replyFiles(`approve:${session.id}`),
        run: (text, files) => this.#tell(session, text, busy, undefined, files),
      },
      busy: this.#busy.has(busy),
    };
  }

  /**
   * A hand-off the agent proposed (`propose_handoff`): Hand off, which
   * sends the session it named this one's original request as the user's
   * words and archives this one; Keep here, which tells it to carry on.
   */
  #handoffDecision(session: SessionRecord, ask: ApprovalAsk): Decision {
    const handoff = ask.handoff!;
    const busy = `approve:${session.id}`;
    const target = this.#sessions.get(handoff.to);
    const title = target?.title ?? handoff.toTitle;
    return {
      key: `handoff:${session.id}:${handoff.to}`,
      tone: "pitch",
      label: "Thinks another session should handle this",
      ask: html`<p class="approve-act">
          <strong>${session.title}</strong> thinks
          <a href="#/s/${handoff.to}">${title}</a>${
        target?.archived ? " (archived)" : ""
      } should handle this.
        </p>${ask.detail ? markdown(ask.detail) : nothing}`,
      answers: [{
        label: "Hand off",
        title: `Send ${title} this session's original request, as your ` +
          "words, and archive this one",
        primary: true,
        key: "y",
        run: async () => {
          const receipt = await this.#command(
            { kind: "handoff", sessionId: session.id },
            busy,
          );
          if (receipt.status === "succeeded") {
            this.#note(`Handed to ${title}`);
            location.hash = `#/s/${handoff.to}`;
          }
        },
      }, {
        label: "Keep here",
        title: "Tell it to carry on with the task itself",
        key: "x",
        run: () =>
          void this.#tell(
            session,
            `Keep here: don't hand this off to ${title}; carry on with it ` +
              "yourself.",
            busy,
            undefined,
            [],
            true,
          ),
      }],
      box: {
        placeholder: "Or tell it something else…",
        send: "Send",
        title: "Send it these words",
        attach: this.#replyFiles(`approve:${session.id}`),
        run: (text, files) => this.#tell(session, text, busy, undefined, files),
      },
      busy: this.#busy.has(busy),
    };
  }

  /**
   * A message the agent drafted for the user to send someone
   * (`ask_user_to_send`): the draft to edit, Copy, Open where it gave a
   * link, and Sent, which takes it out of Needs you. The box passes their
   * reply back to the agent, as the user's own message. helm sends nothing
   * anywhere: the user does.
   */
  #sendDecision(session: SessionRecord, draft: SendDraft): Decision {
    const busy = `send:${session.id}`;
    const key = `send:${session.id}:${draft.message}`;
    const text = () => this.#sendEdits.get(key) ?? draft.message;
    const answers: DecisionAnswer[] = [{
      label: "Copy",
      title: "Copy the message, to paste where you send it",
      primary: true,
      key: "y",
      run: () =>
        // The markdown as written, for GitHub, chat or email; beside it the
        // same drawn as bare HTML, for an editor that pastes formatting.
        writeClipboard(text(), draftHtml(text())).then(
          () => this.#note("Copied the message"),
          () => this.#note("Could not copy: select the text and copy it"),
        ),
    }];
    if (draft.link) {
      const link = draft.link;
      answers.push({
        label: "Open ↗",
        title: `Open ${link}`,
        // A new GitHub issue opens with the draft's title and body in it.
        run: () => void open(prefilledLink(link, text()), "_blank", "noopener"),
      });
    }
    answers.push({
      label: "Sent",
      title: "You sent it: take it out of Needs you",
      key: "x",
      run: () => {
        this.#sendEdits.delete(key);
        this.#sendOpen.delete(key);
        this.#sendEditing.delete(key);
        this.#setRead(session, "done");
        this.#note(`Marked the message to ${draft.to} sent`);
      },
    });
    // The draft shows drawn, as it will read once sent; Edit shows the
    // markdown to change, Done draws it again. A long one shows folded,
    // with More to show it whole; Copy takes it whole either way.
    const rows = draftRows(text());
    const long = rows > DRAFT_FOLDED_ROWS;
    const whole = this.#sendOpen.has(key);
    const editing = this.#sendEditing.has(key);
    const toggleEdit = () => {
      if (editing) this.#sendEditing.delete(key);
      else this.#sendEditing.add(key);
      this.requestUpdate();
      if (!editing) {
        void this.updateComplete.then(() =>
          this.querySelector<HTMLTextAreaElement>(
            `.send-draft[data-key="${CSS.escape(key)}"]`,
          )?.focus()
        );
      }
    };
    return {
      key,
      tone: "action",
      label: `Send to ${plainInline(draft.to)} · ${plainInline(draft.via)}`,
      ask: html`
        ${editing
          ? html`
            <textarea
              class="send-draft ${long && whole ? "whole" : ""}"
              data-key="${key}"
              rows="${long && !whole ? DRAFT_FOLDED_ROWS : rows}"
              aria-label="The message to send ${draft.to}, as markdown"
              .value="${text()}"
              @input="${(event: Event) =>
                this.#sendEdits.set(
                  key,
                  (event.target as HTMLTextAreaElement).value,
                )}"
            ></textarea>
          `
          : markdown(
            text(),
            undefined,
            `md send-draft-view ${long && !whole ? "folded" : ""}`,
          )}
        <div class="send-draft-tools">
          ${long
            ? html`
              <button
                class="plain decision-more"
                title="${whole ? "Fold the message" : "Show the whole message"}"
                @click="${() => {
                  if (whole) this.#sendOpen.delete(key);
                  else this.#sendOpen.add(key);
                  this.requestUpdate();
                }}"
              >${whole ? "Less" : "More"}</button>
            `
            : nothing}
          <button
            class="plain decision-more send-draft-edit"
            title="${editing
              ? "Show the message as it will read"
              : "Change the message, as markdown"}"
            @click="${toggleEdit}"
          >${editing ? icon("check") : icon("pencil")}${editing
            ? "Done"
            : "Edit"}</button>
        </div>
      `,
      answers,
      box: {
        placeholder: `${draft.to}'s reply, to pass on…`,
        send: "Pass to agent",
        title: `Send it ${draft.to}'s reply, as your message`,
        run: async (reply) => {
          const sent = await this.#tell(
            session,
            `${draft.to} replied on ${draft.via}:\n\n${reply}`,
            busy,
          );
          if (sent) this.#sendEdits.delete(key);
          return sent;
        },
      },
      busy: this.#busy.has(busy),
    };
  }

  /**
   * A wait of the session's own that reached its deadline with nothing it
   * waited on having happened: Wake now, or Stop waiting.
   */
  #deadlineDecision(session: SessionRecord): Decision | null {
    if (!session.asks || session.awaits?.kind !== "deadline") return null;
    const awaits = session.awaits;
    const busy = `wait:${session.id}`;
    const act = (action: "wake" | "stop") => () =>
      this.#command({ kind: "wait", sessionId: session.id, action }, busy);
    return {
      key: `deadline:${session.id}`,
      tone: "wait",
      label: `Its wait ran out: nothing happened in ${awaits.days}d`,
      ask: html`<p>It waited for: ${inlineMarkdown(awaits.summary)}</p>`,
      answers: [{
        label: "Wake now",
        title: "Wake it, saying its wait ran out",
        primary: true,
        key: "y",
        run: act("wake"),
      }, {
        label: "Stop waiting",
        title: "Leave it be: it waits on nothing now",
        key: "x",
        run: act("stop"),
      }],
      box: {
        placeholder: "Tell it something different…",
        send: "Send",
        title: "Wake it with these words",
        attach: this.#replyFiles(`deadline:${session.id}`),
        run: (text, files) => this.#tell(session, text, busy, undefined, files),
      },
      busy: this.#busy.has(busy),
    };
  }

  /**
   * A pitch or plan the agent marked, waiting on the user's decision, in
   * the chat: what it says (whole behind "Read it all"), Approve, and words
   * that push back on it.
   */
  #markDecision(session: SessionRecord): Decision | null {
    const awaits = session.awaits;
    if (
      !session.asks || (awaits?.kind !== "pitch" && awaits?.kind !== "plan")
    ) {
      return null;
    }
    const mark = this.#overviews.get(session.id)?.marks.find((each) =>
      each.seq === awaits.mark
    );
    if (!mark) return null;
    const busy = `decide:${mark.seq}`;
    return {
      key: `mark:${mark.seq}`,
      tone: "pitch",
      label: `Its ${mark.label} v${mark.version} waits on you`,
      ask: markdown(mark.text),
      long: mark.text.length > 500 || mark.text.split("\n").length > 10,
      answers: [{
        label: "Approve",
        title: `Approve this ${mark.label}`,
        primary: true,
        key: "y",
        run: () => this.#approve(session.id, mark),
      }],
      box: {
        placeholder: "Push back: tell it what to change…",
        send: "Push back",
        title: `Send, and record that you pushed back on this ${mark.label}`,
        attach: this.#replyFiles(`mark:${session.id}:${mark.seq}`),
        run: (text, files) => this.#pushBackWith(session.id, mark, text, files),
      },
      quiet: [{
        label: "Open the overview",
        title: "See it with its reviews and what changed",
        run: () => this.#setView(session.id, "overview"),
      }],
      busy: this.#busy.has(busy),
    };
  }

  #approve(sessionId: string, mark: OverviewMark): void {
    this.#command({
      kind: "decide",
      sessionId,
      mark: mark.seq,
      verdict: "approve",
    }, `decide:${mark.seq}`);
  }

  /**
   * Pushes back on a mark with the user's words: they go to the agent, and
   * once it has them the decision is recorded with them as its note.
   */
  async #pushBackWith(
    sessionId: string,
    mark: OverviewMark,
    text: string,
    files: Attachment[] = [],
  ): Promise<boolean> {
    const busy = `decide:${mark.seq}`;
    // A push back is a decision on the card, not a question: no answer card.
    const receipt = await this.#command({
      kind: "prompt",
      sessionId,
      text,
      ...(files.length > 0 ? { files: sentFiles(files) } : {}),
      quick: true,
    }, busy);
    if (receipt.status !== "succeeded") return false;
    await this.#command({
      kind: "decide",
      sessionId,
      mark: mark.seq,
      verdict: "revise",
      ...(text ? { note: text } : {}),
    }, busy);
    return true;
  }

  /**
   * The question a session's last words ended on, when that is why it waits
   * on the user: the question whole, the words before it, and answers that
   * fit it: its choices, Yes and No for a plain yes-or-no question, or for
   * an open one only the box. A quiet "Not a question" marks it done when
   * helm read wrong.
   */
  #questionDecision(session: SessionRecord): Decision | null {
    if (!session.asks || session.awaits || !session.question) return null;
    const question = session.question;
    const words = this.#newestWords(session);
    const quoted = { quote: question, seq: words.seq };
    const busy = `answer:${session.id}`;
    const read = readQuestion(question, words.text);
    const parts = questionParts(question, words.text);
    const answer = (each: QuickAnswer) => () => {
      this.#tell(session, each.text, busy, quoted, [], true);
    };
    const answers: DecisionAnswer[] = read.kind === "choices"
      ? read.choices.map((each) => ({
        label: plainInline(each.label),
        title: `Answer: ${each.text}`,
        run: answer(each),
      }))
      : read.kind === "yes-no"
      ? [{
        label: YES.label,
        title: "Answer yes, with the question quoted",
        primary: true,
        key: "y",
        run: answer(YES),
      }, {
        label: NO.label,
        title: "Answer no, with the question quoted",
        key: "x",
        run: answer(NO),
      }]
      : [];
    return {
      key: `question:${session.id}:${question}`,
      tone: "asks",
      label: "Asks you",
      ask: markdown(parts.ask),
      lead: parts.lead,
      context: parts.context,
      answers,
      other: read.kind === "choices",
      box: {
        placeholder: read.kind === "open"
          ? "Your answer…"
          : "Tell it something different…",
        main: read.kind === "open",
        send: read.kind === "open" ? "Answer" : "Send",
        title: "Send, with the question quoted",
        attach: this.#replyFiles(`question:${session.id}`),
        run: (text, files) => this.#tell(session, text, busy, quoted, files),
      },
      quiet: [{
        label: "Not a question",
        title: "It asks nothing: mark it done, as Mark as done does",
        run: () => this.#setRead(session, "done"),
      }],
      busy: this.#busy.has(busy),
    };
  }

  /** The agent's newest words in the open session's chat, if they show. */
  #newestWords(session: SessionRecord): { text: string; seq?: number } {
    const reply = this.#currentId === session.id
      ? newestReply(this.#transcript)
      : null;
    return reply && !reply.streaming
      ? { text: reply.text, seq: reply.seq }
      : { text: "" };
  }

  #heldCard(act: HeldAct): TemplateResult {
    return heldCard(act, {
      busy: this.#busy.has(act.id),
      expanded: this.#expandedHeld,
      toggle: (key) => {
        if (!this.#expandedHeld.delete(key)) this.#expandedHeld.add(key);
        this.requestUpdate();
      },
      answer: (decision, card, always) =>
        this.#answer(act, decision, card, always),
      alwaysAllow: this.#alwaysAllow(act),
      draft: (key) => this.#drafts.get(key),
      setDraft: (key, value) => this.#drafts.set(key, value),
      refresh: () => this.requestUpdate(),
    });
  }

  #openPanelCard(panel: OpenPanel): TemplateResult {
    return openPanelCard(panel, {
      busy: this.#busy.has(panel.id),
      draft: (key) => this.#drafts.get(key),
      expanded: this.#expandedHeld,
      toggle: (key) => {
        if (!this.#expandedHeld.delete(key)) this.#expandedHeld.add(key);
        this.requestUpdate();
      },
      send: (card) => this.#panelSend(panel, card),
      close: () =>
        this.#command({
          kind: "panel-close",
          sessionId: panel.sessionId,
          panelId: panel.id,
        }, panel.id),
    });
  }

  /** Sends what an open panel gave, with the human's words, if any. */
  async #panelSend(panel: OpenPanel, card: HTMLElement): Promise<void> {
    const box = card.querySelector<HTMLInputElement>(".held-note");
    const note = box?.value.trim() || undefined;
    const data = this.#drafts.get(panelDraft(panel.id));
    if (typeof data !== "string" && !note) {
      this.#fail("Use the panel first, or write something to the agent.");
      return;
    }
    const receipt = await this.#command({
      kind: "panel-send",
      sessionId: panel.sessionId,
      panelId: panel.id,
      ...(typeof data === "string" ? { data } : {}),
      note,
    }, panel.id);
    if (receipt.status === "succeeded") {
      this.#drafts.clear(panelDraft(panel.id));
      this.#drafts.clear(openPanelNote(panel.id));
      if (box) box.value = "";
      this.requestUpdate();
    }
  }

  /** Gives each open panel's frame the data the agent pushed, once. */
  #pushPanelData(): void {
    for (
      const frame of this.querySelectorAll<HTMLIFrameElement>(
        ".open-panel iframe[data-panel]",
      )
    ) {
      const id = frame.dataset.panel!;
      const panel = [...this.#panels.values()].flat().find((each) =>
        each.id === id
      );
      if (!panel || panel.data === undefined) continue;
      if (this.#panelSeq.get(id) === panel.dataSeq) continue;
      this.#panelSeq.set(id, panel.dataSeq);
      frame.contentWindow?.postMessage({ helm: "data", data: panel.data }, "*");
    }
  }

  /** Brings a session's first held act into view, and gives it focus. */
  #showHeld(): void {
    const card = this.querySelector<HTMLElement>(".held");
    card?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    card?.focus({ preventScroll: true });
  }

  #startRename(): void {
    this.#renaming = true;
    this.requestUpdate();
    this.updateComplete.then(() =>
      this.querySelector<HTMLInputElement>(".rename")?.select()
    );
  }

  /** Whether a model is top tier, by the config's patterns or the page's. */
  #topTier(
    model: string | null | undefined,
    models: ModelDescription[],
  ): boolean {
    return isTopTier(model, models, this.#description?.topTierModels);
  }

  /**
   * A session's service and model, its vendor, family and version each in
   * its own colour, the family's rising with its tier; called out with a ✦
   * when the model is top tier.
   */
  #modelName(session: SessionRecord): TemplateResult {
    const models = this.#description?.models[session.profile] ?? [];
    const name = serviceAndModel(session, models);
    const tier = modelTier(
      session.model,
      models,
      this.#description?.topTierModels,
    );
    const id = fullModelId(session, models);
    const title = [
      id && id !== name ? id : "",
      tier === 4 ? "Top-tier model" : "",
    ].filter(Boolean).join(" · ");
    return html`
      <span
        class="model-name"
        title="${title}"
      >${tier === 4
        ? html`<span class="top-tier">${icon("spark")} </span>`
        : nothing}${modelSegments(name).map((segment) =>
          html`<span class="${segment.part} ${
            segment.part === "family"
              ? tierClass(tier)
              : segment.part === "vendor"
              ? providerClass(segment.text)
              : ""
          }">${segment.text}</span>`
        )}</span>
    `;
  }

  /** The classes for a model as a choice: its tier's colour. */
  #modelTone(
    model: string | null | undefined,
    models: ModelDescription[],
  ): string {
    const tier = modelTier(model, models, this.#description?.topTierModels);
    return tier === 4 ? "tier-4 top-tier" : tierClass(tier);
  }

  /** The palette slot of each everyday profile, and the config's pins. */
  #profileSlots(): Map<string, number> {
    const profiles = (this.#description?.providers ?? []).flatMap((
      provider,
    ) =>
      provider.profiles.filter((profile) =>
        !provider.reserveProfiles?.includes(profile)
      )
    );
    const pins = this.#description?.profileColors ?? {};
    const key = JSON.stringify([profiles, pins]);
    if (this.#slots?.key !== key) {
      this.#slots = { key, slots: profileSlots(profiles, pins) };
    }
    return this.#slots.slots;
  }

  /** The class that colours a profile's name: muted for a reserve one. */
  #profileTone(profile: string): string {
    return profileClass(
      profile,
      this.#profileSlots(),
      this.#isReserve(profile),
    );
  }

  /** A profile's short name, in its colour. */
  #profileName(profile: string): TemplateResult {
    return html`<span class="${this.#profileTone(profile)}">${
      shortProfile(profile)
    }</span>`;
  }

  #modelSelect(session: SessionRecord): TemplateResult {
    const models = this.#description?.models[session.profile] ?? [];
    const current = offeredModel(session, models);
    const option = (model: ModelDescription) =>
      html`
        <option
          value="${model.id}"
          .selected="${model === current}"
          title="${model.description}"
          class="${this.#modelTone(model.id, models)}"
        >${choiceLabel(model.label, this.#topTier(model.id, models))}</option>
      `;
    const secondary = models.filter((model) => model.secondary);
    return html`
      <select
        title="Model"
        aria-label="Model"
        ?disabled="${models.length === 0}"
        @change="${async (event: Event) => {
          const select = event.currentTarget as HTMLSelectElement;
          const receipt = await this.#command({
            kind: "set-model",
            sessionId: session.id,
            model: select.value,
          });
          // A refused change must not leave the refused model showing.
          if (receipt.status !== "succeeded" && select.isConnected) {
            select.value = current?.id ?? "";
          }
        }}"
      >
        ${current ? nothing : html`
          <option
            value=""
            .selected="${true}"
            disabled
            class="${this.#modelTone(session.model, models)}"
          >
            ${session.model
              ? choiceLabel(
                session.model,
                this.#topTier(session.model, models),
              )
              : "Model"}
          </option>
        `}
        ${models.filter((model) => !model.secondary).map(option)}
        ${secondary.length > 0
          ? html`<optgroup label="More models">${
            secondary.map(option)
          }</optgroup>`
          : nothing}
      </select>
    `;
  }

  /** A profile as a choice: its name, who it is signed in as, how used. */
  #profileLabel(profile: string): string {
    const hottest = tightest(
      this.#limits.filter((limit) => limit.profile === profile)
        .map((limit) => currentLimit(limit)),
    );
    return [
      profile,
      this.#accountLabel(profile),
      this.#isReserve(profile) && "reserve",
      this.#isPaused(profile) && "paused",
      hottest && percentOf(hottest) !== null &&
      `${WINDOW_LABEL[hottest.window]} ${percentOf(hottest)}%`,
    ].filter(Boolean).join(" · ");
  }

  /**
   * A select's options for these profiles: the reserve ones left out, behind
   * a muted "Reserve accounts" choice at the foot that shows them, greyed.
   * `keep` is listed as usual all the same: what is chosen now.
   */
  #profileOptions(
    profiles: readonly string[],
    where: string,
    keep: (profile: string) => boolean,
    option: (profile: string) => TemplateResult,
  ): TemplateResult {
    const { everyday, reserve } = splitReserve(
      profiles,
      (profile) => this.#isReserve(profile),
      keep,
    );
    const showing = this.#showingReserve.has(where);
    return html`
      ${everyday.map(option)}
      ${reserve.length === 0 ? nothing : html`
        <option value="${RESERVE_TOGGLE}" class="reserve-toggle">
          ${reserveToggleLabel(reserve.length, showing)}
        </option>
        ${showing
          ? html`
            <optgroup label="${reserveHeading(reserve.length)}" class="reserve">
              ${reserve.map(option)}
            </optgroup>
          `
          : nothing}
      `}
    `;
  }

  /** Shows or hides the reserve accounts in one list: `where` names it. */
  #toggleReserve(where: string, show: boolean): void {
    if (show) this.#showingReserve.add(where);
    else this.#showingReserve.delete(where);
    this.requestUpdate();
  }

  /** Whether the user paused a profile: nothing new goes there unasked. */
  #isPaused(profile: string): boolean {
    return this.#description?.providers.some((provider) =>
      provider.pausedProfiles?.includes(profile)
    ) ?? false;
  }

  #setPaused(profile: string, paused: boolean): void {
    this.#command(
      { kind: "set-profile-paused", profile, paused },
      `pause:${profile}`,
    );
  }

  /** Whether a profile is kept in reserve, used only with the human's yes. */
  #isReserve(profile: string): boolean {
    return this.#description?.providers.some((provider) =>
      provider.reserveProfiles?.includes(profile)
    ) ?? false;
  }

  /**
   * The account a session runs on, as a choice among every profile of every
   * provider: choosing another moves the session there.
   */
  #accountSelect(session: SessionRecord): TemplateResult {
    const providers = this.#description?.providers ?? [];
    const value = (provider: string, profile: string) =>
      `${provider} ${profile}`;
    const current = value(session.provider, session.profile);
    const listed = providers.some((provider) =>
      provider.id === session.provider &&
      provider.profiles.includes(session.profile)
    );
    const option = (provider: ProviderDescription, profile: string) =>
      html`
        <option
          value="${value(provider.id, profile)}"
          .selected="${value(provider.id, profile) === current}"
          class="${this.#isReserve(profile) ? "reserve" : ""} ${this
            .#profileTone(profile)}"
        >${this.#profileLabel(profile)}</option>
      `;
    // Reserve accounts wait behind one muted choice at the foot, all but the
    // one this session runs on.
    const places = providers.map((provider) => ({
      provider,
      ...splitReserve(
        provider.profiles,
        (profile) => this.#isReserve(profile),
        (profile) => value(provider.id, profile) === current,
      ),
    }));
    const options = (place: (typeof places)[number]) =>
      place.everyday.map((profile) => option(place.provider, profile));
    const where = `account:${session.id}`;
    const showing = this.#showingReserve.has(where);
    const reserveCount = places.reduce(
      (sum, place) => sum + place.reserve.length,
      0,
    );
    const reserveOptions = reserveCount === 0 ? nothing : html`
      <option value="${RESERVE_TOGGLE}" class="reserve-toggle">
        ${reserveToggleLabel(reserveCount, showing)}
      </option>
      ${showing
        ? html`
          <optgroup label="${reserveHeading(reserveCount)}" class="reserve">
            ${places.flatMap((place) =>
              place.reserve.map((profile) => option(place.provider, profile))
            )}
          </optgroup>
        `
        : nothing}
    `;
    return html`
      <select
        class="account-select"
        title="${this.#accountTitle(session.profile) +
          "\nChoose another to move this session there."}"
        aria-label="Account"
        ?disabled="${this.#busy.has(`move:${session.id}`)}"
        @change="${async (event: Event) => {
          const select = event.currentTarget as HTMLSelectElement;
          if (select.value === RESERVE_TOGGLE) {
            // Not a choice: the session stays where it is.
            select.value = current;
            this.#toggleReserve(where, !showing);
            return;
          }
          const [id, ...rest] = select.value.split(" ");
          const moved = await this.#move(session, id, rest.join(" "));
          if (!moved && select.isConnected) select.value = current;
        }}"
      >
                    ${listed ? nothing : html`
                      <option
                        value="${current}"
                        .selected="${true}"
                        disabled
                        class="${this.#profileTone(session.profile)}"
                      >
                        ${this.#profileLabel(session.profile)}
                      </option>
                    `}
                    ${places.length === 1
                      ? options(places[0])
                      : places.filter((place) => place.everyday.length > 0)
                        .map((place) =>
                          html`
                            <optgroup label="${place.provider.label}">${options(
                              place,
                            )}</optgroup>
                          `
                        )}
                    ${reserveOptions}
                  </select>
    `;
  }

  /** Moves a session to another account, once agreed. True if it moved. */
  async #move(
    session: SessionRecord,
    id: string,
    profile: string,
  ): Promise<boolean> {
    const provider = this.#providerOf(id);
    if (!provider || provider.id !== id) return false;
    const across = provider.id !== session.provider;
    const active = session.status === "working" || session.status === "waiting";
    const agreed = confirm(
      `Move “${session.title}” to ${provider.label} on ${
        this.#profileLabel(profile)
      }?\n\n` +
        (!across && provider.carriesTranscript
          ? `It keeps its conversation: helm copies ${provider.label}'s ` +
            "transcript of it to that account. If that cannot be done, the " +
            "agent there starts from helm's record of the session instead."
          : "The agent there starts fresh, from helm's record of the " +
            "session so far. It does not have the memory of the one here.") +
        (across
          ? ` The permission mode becomes the nearest one ${provider.label} ` +
            "has."
          : "") +
        "\n\n" +
        (active
          ? "This session is working. The turn is cut off, with anything " +
            "running in the background, and carried on there at once."
          : session.running.length > 0
          ? "What this session has running in the background is stopped. " +
            "Nothing is spent there until you send a message."
          : "Nothing is spent there until you send a message."),
    );
    if (!agreed) return false;
    const command: NewCommand = {
      kind: "move",
      sessionId: session.id,
      provider: provider.id,
      profile,
    };
    const busy = `move:${session.id}`;
    let receipt = await this.#command(command, busy, ASKED_FIRST);
    for (;;) {
      const code = receipt.error?.code;
      if (code === "untrusted-directory" && !command.trustDirectory) {
        // The question a provider asks in a terminal before it first works
        // in a directory.
        const trusted = confirm(
          `${receipt.error!.message}\n\n${provider.label} will load that ` +
            "directory's own instructions, settings, hooks and MCP servers. " +
            "They can run commands on this Mac without asking. Move only a " +
            "session whose directory you trust.",
        );
        if (!trusted) return false;
        command.trustDirectory = true;
      } else if (code === "reserve-profile" && !command.useReserve) {
        if (!reserveAgreed(profile)) return false;
        command.useReserve = true;
      } else break;
      receipt = await this.#command(command, busy, ASKED_FIRST);
    }
    return receipt.status === "succeeded";
  }

  #sessionView(session: SessionRecord): TemplateResult {
    const provider = this.#providerOf(session.provider);
    const modes = provider?.id === session.provider ? provider.modes : [];
    // A session helm runs for its claims keeps the account, model and mode
    // helm gave it: the server refuses to change them.
    const helmsOwn = session.role === "claims";
    const label = provider?.id === session.provider
      ? provider.label
      : session.provider;
    const held = this.#held.get(session.id) ?? [];
    const panels = this.#panels.get(session.id) ?? [];
    const needs = this.#needs(session);
    const active = session.status === "working" || session.status === "waiting";
    const attachments = this.#chatAttachments(session.id);
    const command = (command: NewCommand) => () => this.#command(command);
    const view = this.#viewChoice.of(session.id);
    const rename = (event: Event) => {
      // Taking the field off the page blurs it too, after Escape gave up.
      if (!this.#renaming) return;
      const input = event.currentTarget as HTMLInputElement;
      this.#renaming = false;
      this.#drafts.clear(`rename:${session.id}`);
      const title = input.value.trim();
      if (title && title !== session.title) {
        this.#command({ kind: "rename", sessionId: session.id, title });
      }
      this.requestUpdate();
    };
    return html`
      <main class="pane session ${session.kind ?? ""}">
        <div class="pane-head">
          <a class="plain back" href="#" title="${tip(
            "Back to the list",
            "go-list",
          )}">Sessions</a>
          ${this.#renaming
            ? html`
              <input
                class="rename"
                data-draft="rename:${session.id}"
                aria-label="Session name"
                maxlength="200"
                .value="${session.title}"
                @blur="${rename}"
                @keydown="${(event: KeyboardEvent) => {
                  if (event.key === "Enter") {
                    (event.currentTarget as HTMLElement).blur();
                  }
                  if (event.key === "Escape") {
                    this.#drafts.clear(`rename:${session.id}`);
                    this.#renaming = false;
                    this.requestUpdate();
                  }
                }}"
              >
            `
            : html`
              <h1
                class="renamable"
                tabindex="0"
                role="button"
                aria-label="${session.title}. Click to rename"
                aria-keyshortcuts="t"
                title="${tip("Click to rename", "rename")}"
                @click="${this.#startRename}"
                @keydown="${(event: KeyboardEvent) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    this.#startRename();
                  }
                }}"
              >${kindMark(session.kind) ?? nothing}${session.title}</h1>
            `}
          <div class="view-toggle" role="group" aria-label="View">
            ${(["overview", "chat"] as const).map((each) =>
              html`
                <button
                  class="${view === each ? "on" : ""}"
                  aria-pressed="${view === each}"
                  title="${tip(
                    each === "overview" ? "Overview" : "Chat",
                    each === "overview" ? "go-overview" : "go-chat",
                  )}"
                  @click="${() => this.#setView(session.id, each)}"
                >${each === "overview" ? "Overview" : "Chat"}</button>
              `
            )}
          </div>
          <div class="session-facts ${this.#factsOpen ? "open" : ""}">
            <span class="dot ${session.status}"></span>
            ${needs
              ? html`
                <button
                  class="plain needs"
                  title="Show what it is asking"
                  @click="${this.#showHeld}"
                >${needsView(needs)}</button>
              `
              : html`<span>${STATUS_LABEL[session.status]}</span>`}
            ${session.status === "working" || session.status === "waiting"
              ? html`
                <button
                  class="plain parked-chip"
                  title="Stop its turn now, then give it your message"
                  @click="${() => this.#openInterrupt(session.id)}"
                >Interrupt…</button>
              `
              : nothing}
            ${session.parked
              ? html`
                <button
                  class="plain parked-chip"
                  title="Parked: out of Needs you and the next key${session
                      .parkedUntil
                    ? ` until ${parkedUntilLabel(session.parkedUntil)}`
                    : " until something new needs you"}. Unpark it."
                  ?disabled="${this.#busy.has(`park:${session.id}`)}"
                  @click="${() => this.#park(session, false)}"
                >Parked${session.parkedUntil
                  ? ` · until ${parkedUntilLabel(session.parkedUntil)}`
                  : ""} · Unpark ${keycap("park")}</button>
              `
              : nothing}
            ${session.private
              ? html`
                <button
                  class="plain parked-chip"
                  title="Private: no other session can find it, read it or message it, except to answer a message it sent. Let them find it again."
                  @click="${() =>
                    this.#command({
                      kind: "set-private",
                      sessionId: session.id,
                      private: false,
                    })}"
                >Private · Undo</button>
              `
              : nothing}
            ${session.parentId
              ? html`
                ${view === "overview" && this.#sessions.has(session.parentId)
                  // The family strip at the top of the overview names it.
                  ? nothing
                  : html`
                    <a
                      href="#/s/${session.parentId}"
                      title="${tip(
                        "The session that started this one over the bus",
                        "go-parent",
                      )}"
                      @click="${() =>
                        this.#viewChoice.set(session.parentId!, "overview")}"
                    >sub-agent of ${this.#sessions.get(session.parentId)
                      ?.title ??
                      session.parentId}</a>
                  `}
                <button
                  class="plain"
                  title="Make it a session of your own: it stops answering to the session that started it, which is told. It is not stopped."
                  ?disabled="${this.#busy.has(`detach:${session.id}`)}"
                  @click="${() => this.#detach(session)}"
                >Detach</button>
              `
              : nothing}
            ${this.#contextView(
              session,
            )} ${((load) => load ? this.#loadChip(load) : nothing)(
              heavyLoad(this.#load, session.id),
            )}
            <span class="facts-more">
            <span class="path" title="${session.cwd}">${shortPath(
              session.cwd,
            )}</span>
            ${helmsOwn
              ? html`<span title="${this.#accountTitle(session.profile)}">${
                this
                  .#accountLabel(session.profile) ?? session.profile
              }</span>`
              : this.#accountSelect(session)}
            ${this.#isReserve(session.profile)
              ? html`
                <span
                  class="badge reserve"
                  title="A reserve account, used only with your permission"
                >reserve</span>
              `
              : nothing}
            ${provider?.sandbox === false
              ? nothing
              : html`<span>${
                session.sandbox ? "sandboxed" : "no sandbox"
              }</span>`}
            ${helmsOwn
              ? html`<span>${this.#modelName(session)}</span>`
              : this.#modelSelect(session)}
            ${helmsOwn ? nothing : html`
              <select
                title="Permission mode"
                @change="${(event: Event) =>
                  this.#command({
                    kind: "set-mode",
                    sessionId: session.id,
                    mode: (event.currentTarget as HTMLSelectElement).value,
                  })}"
              >
                ${modes.map((mode) =>
                  html`
                    <option
                      value="${mode.id}"
                      .selected="${mode.id === session.mode}"
                      title="${mode.description}"
                    >${mode.label}</option>
                  `
                )}
                ${modes.some((mode) => mode.id === session.mode)
                  ? nothing
                  : html`<option selected disabled>${session.mode}</option>`}
              </select>
            `}
            <button
              class="plain"
              title="${tip(
                session.archived ? "Unarchive" : "Archive",
                "archive",
              )}"
              aria-keyshortcuts="e"
              @click="${() => this.#archive(session, !session.archived)}"
            >${session.archived ? "Unarchive" : "Archive"}</button>
            ${session.role !== null ? nothing : html`
              <button
                class="plain"
                title="${tip("Say what should change about helm", "feedback")}"
                aria-keyshortcuts="f"
                @click="${() => this.#openFeedback()}"
              >Feedback</button>
            `}
            </span>
            <button
              class="plain facts-toggle"
              aria-expanded="${this.#factsOpen}"
              aria-label="${this.#factsOpen ? "Fewer" : "More"} settings"
              @click="${() => {
                this.#factsOpen = !this.#factsOpen;
                this.requestUpdate();
              }}"
            >${this.#factsOpen ? "Less" : "More"}</button>
          </div>
          <button
            class="icon-button details-toggle ${this.#detailsRail.open
              ? "open"
              : ""}"
            aria-label="Details"
            aria-pressed="${this.#detailsRail.open}"
            title="${tip(
              `${this.#detailsRail.open ? "Hide" : "Show"} details`,
              "details",
            )}"
            aria-keyshortcuts="i"
            @click="${this.#toggleDetails}"
          >
            <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
              <rect
                x="2"
                y="3"
                width="12"
                height="10"
                rx="1.5"
                fill="none"
                stroke="currentColor"
                stroke-width="1.4"
              />
              <path
                class="rail"
                d="M9.5 3.7v8.6"
                fill="none"
                stroke="currentColor"
                stroke-width="1.4"
              />
              <rect
                class="rail-fill"
                x="9.5"
                y="3.7"
                width="3.8"
                height="8.6"
                fill="currentColor"
              />
            </svg>
          </button>
        </div>
        ${this.#quietBanner()} ${this.#checkoutBanner()} ${this.#updateBanner()}
        ${session.statusDetail
          ? html`
            <div class="banner ${session.status === "error" ? "error" : ""}">
              ${session.statusDetail}
            </div>
          `
          : nothing}
        <div class="session-body ${view}">
          ${this.#overviewOf(session, view)}
          <helm-transcript
            class="transcript"
            .working="${session.status === "working"}"
            .notes="${session.kind === "notes"}"
          ></helm-transcript>
        </div>
        ${session.overage === "held" ? this.#overageCard(session) : nothing}
        ${view === "chat" ? this.#decisionCards(session, view) : nothing}
        ${(held.length > 0 || panels.length > 0) && view === "chat"
          ? html`<div class="held-list">${
            held.map((act) => this.#heldCard(act))
          }${panels.map((panel) => this.#openPanelCard(panel))}</div>`
          : nothing}
        ${session.role === "claims"
          ? html`
            <div class="composer">
              <p class="muted">
                helm runs this session for its claims. It only proposes, and
                takes no messages: answer it on the
                <a href="#/claims">Claims page</a>.
              </p>
              ${active
                ? html`
                  <button
                    class="stop"
                    title="${tip("Stop this run", "stop")}"
                    @click="${command({
                      kind: "interrupt",
                      sessionId: session.id,
                    })}"
                  >Stop</button>
                `
                : nothing}
            </div>
          `
          : html`
            <div
              class="composer"
              @dragover="${dropTarget}"
              @drop="${(event: DragEvent) =>
                dropped(event, this.#target(attachments))}"
            >
              ${this.#chipsView(session.id)}
              ${attachedList(attachments)} ${attachButton(
                this.#target(attachments),
              )}
              <textarea
                rows="1"
                data-draft="message:${session.id}"
                placeholder="${active
                  ? `Message ${label} while it works…`
                  : `Message ${label}…`}"
                @input="${(event: Event) => {
                  this.#autosize(event.currentTarget as HTMLTextAreaElement);
                  this.#syncBell(session.id);
                }}"
                @keydown="${this.#composerKey}"
                @paste="${(event: ClipboardEvent) =>
                  pasted(event, this.#target(attachments))}"
              ></textarea>
              ${active
                ? html`
                  <button
                    class="stop"
                    title="${tip("Interrupt the turn", "stop")}"
                    @click="${command({
                      kind: "interrupt",
                      sessionId: session.id,
                    })}"
                  >Stop</button>
                `
                : nothing}
              ${session.kind === "question" ? nothing : this.#bellView(session)}
              <button
                class="primary"
                title="${tip("Send", "send")}"
                @click="${() => this.#send()}"
              >Send ${keycap("send")}</button>
            </div>
          `}
        ${session.role === "claims" ? nothing : commentPopover({
          selected: this.#selected?.sessionId === session.id
            ? this.#selected
            : null,
          commenting: this.#commenting?.sessionId === session.id
            ? this.#commenting
            : null,
          quote: () => this.#quoteSelected(),
          copy: () => this.#copySelected(),
          copied: this.#copied,
          start: () => this.#startComment(),
          ...(session.kind === "notes"
            ? { keep: () => this.#keepSelected() }
            : {}),
          send: () => this.#sendComment(),
          sending: this.#busy.has("comment-send"),
          add: () => this.#addComment(),
          cancel: () => this.#closeComment(),
        })}
        ${this.#subagent
          ? this.#subagentView(session, this.#subagent)
          : nothing}
      </main>
    `;
  }

  /**
   * Where the session sits among the others (family-view.ts): the sessions
   * above it, beside it and below it, each a link to its overview.
   */
  #familyStrip(session: SessionRecord): TemplateResult | typeof nothing {
    const teams = (this.#description?.teams ?? []).filter((team) =>
      !team.ended
    );
    const family = familyOf(session.id, this.#sessions, teams);
    if (!family) return nothing;
    return familyStrip({
      self: session,
      family,
      tone: (each) => each.archived ? "archived" : this.#toneOf(each),
      needsYou: (each) =>
        !each.archived && waitsOnYou(each, this.#heldCount(each)),
      open: this.#overviewOpen,
      toggle: (key) => {
        if (!this.#overviewOpen.delete(key)) this.#overviewOpen.add(key);
        this.requestUpdate();
      },
      go: (id) => this.#viewChoice.set(id, "overview"),
    });
  }

  /**
   * The overview: what the session is doing, its pitch, its family's work
   * and what waits on the user. In the chat view, on a wide window, it stays
   * behind the transcript's drawer, so held acts are drawn there instead.
   */
  #overviewOf(session: SessionRecord, view: SessionView): TemplateResult {
    const id = session.id;
    const spare = this.#spareMarks.get(id);
    return overviewView({
      session,
      spare: spare
        ? html`
          <p class="ov-spare">
            <span class="spare-mark">${icon("spark")}</span>
            ${spareText(
              spare,
              shortProfile(spare.profile),
              (ms) => resetGlance(ms / 1000),
            )}${spare.item
              ? html`
                · ${spare.item}
              `
              : nothing} ·
            <a href="#/dreams">Dreams →</a>
          </p>
        `
        : nothing,
      overview: this.#overviews.get(id) ?? null,
      sessions: this.#sessions,
      held: (each) =>
        view === "chat" && each === id ? [] : this.#held.get(each) ?? [],
      heldCard: (act) => this.#heldCard(act),
      panels: view === "chat"
        ? []
        : (this.#panels.get(id) ?? []).map((panel) =>
          this.#openPanelCard(panel)
        ),
      landing: this.#landing.get(id) ?? null,
      landingPending: this.#landingPending.has(id),
      reply: this.#currentId === id ? newestReply(this.#transcript) : null,
      pending: this.#currentId === id
        ? this.#transcript?.pendingMark() ?? null
        : null,
      heldBrief: this.#currentId === id
        ? heldStart(this.#transcript)?.brief || null
        : null,
      said: this.#currentId === id ? lastSaid(this.#transcript) : null,
      open: this.#overviewOpen,
      toggle: (key) => {
        if (!this.#overviewOpen.delete(key)) this.#overviewOpen.add(key);
        this.requestUpdate();
      },
      approve: (mark) => this.#approve(id, mark),
      pushBack: (mark, text, files) =>
        this.#pushBackWith(id, mark, text, files),
      replyFiles: (key) => this.#replyFiles(key),
      decisions: view === "overview"
        ? this.#decisionCards(session, view)
        : nothing,
      family: this.#familyStrip(session),
      since: !session.parentId && this.#overviews.get(id)
        ? sinceView(
          sinceItems(this.#overviews.get(id)!, session.visitFrom ?? null),
          session.visitFrom ?? null,
          this.#overviewOpen.has("since"),
          () => {
            if (!this.#overviewOpen.delete("since")) {
              this.#overviewOpen.add("since");
            }
            this.requestUpdate();
          },
        )
        : nothing,
      awaited: session.asks &&
          (session.awaits?.kind === "pitch" || session.awaits?.kind === "plan")
        ? session.awaits.mark
        : null,
      answer: async (question, answer, files) =>
        (await this.#command({
          kind: "prompt",
          sessionId: id,
          text: questionAnswer(question, answer),
          ...(files.length > 0 ? { files: sentFiles(files) } : {}),
        }, `answer:${id}`)).status === "succeeded",
      unkeep: (keeper) =>
        this.#command(
          { kind: "unkeep", sessionId: id, keeper },
          `keep:${keeper}`,
        ),
      dismiss: (mark) => this.#dismissMark(id, mark),
      ackAnswer: (end) =>
        this.#command(
          { kind: "ack-answer", sessionId: id, answer: end },
          `ack-answer:${end}`,
        ),
      say: async (text, files) =>
        (await this.#command({
          kind: "prompt",
          sessionId: id,
          text,
          ...(files.length > 0 ? { files: sentFiles(files) } : {}),
        }, `reply:${id}`)).status === "succeeded",
      restore: (mark) =>
        this.#command({
          kind: "dismiss-mark",
          sessionId: id,
          mark: mark.seq,
          dismissed: false,
        }, `dismiss:${mark.seq}`),
      lock: (assumption) =>
        this.#command({
          kind: "settle-assumption",
          sessionId: id,
          assumption: assumption.id,
          verdict: "lock",
        }, `assume:${assumption.id}`),
      acknowledge: (assumption) =>
        this.#command({
          kind: "settle-assumption",
          sessionId: id,
          assumption: assumption.id,
          verdict: "ack",
        }, `assume:${assumption.id}`),
      reject: async (assumption, words, files) =>
        (await this.#command({
          kind: "prompt",
          sessionId: id,
          text: words,
          ...(files.length > 0 ? { files: sentFiles(files) } : {}),
          rejects: assumption.id,
        }, `assume:${assumption.id}`)).status === "succeeded",
      claim: (assumption) => this.#claimFrom(assumption),
      setGoal: async (text) =>
        (await this.#command(
          { kind: "set-goal", sessionId: id, text },
          `goal:${id}`,
        )).status === "succeeded",
      refreshLanding: () => this.#askLanding(true),
      dismissLifecycle: (sessionId) =>
        this.#command(
          { kind: "set-read", sessionId, state: "done" },
          `read:${sessionId}`,
        ),
      refill: (sessionId) =>
        this.#command(
          { kind: "refill-bus-budget", sessionId },
          `refill:${sessionId}`,
        ),
      waitCommand: (action) =>
        this.#command(
          { kind: "wait", sessionId: id, action },
          `wait:${id}`,
        ),
      answerBurn: async (sessionId, detail, throttle) => {
        const key = `${sessionId}\n${detail}`;
        const busy = `burn:${sessionId}`;
        if (this.#burnAnswered.has(key) || this.#busy.has(busy)) return;
        const receipt = await this.#command(
          { kind: "answer-burn", sessionId, throttle },
          busy,
        );
        if (receipt.status !== "succeeded") return;
        this.#burnAnswered.set(key, throttle ? "throttled" : "dismissed");
        this.requestUpdate();
      },
      burnAnswered: (sessionId, detail) =>
        this.#burnAnswered.get(`${sessionId}\n${detail}`) ?? null,
      busy: (key) => this.#busy.has(key),
    });
  }

  /** The rail beside the open session: what is not in its header. */
  #detailsView(session: SessionRecord): TemplateResult {
    const details = this.#details.get(session.id);
    const checking = this.#detailsPending.has(session.id);
    const held = this.#heldCount(session);
    const needs = this.#needs(session);
    const tree = subagentTree(session.subagents);
    const { live, done } = splitPulls(details);
    const provider = this.#providerOf(session.provider);
    const pull = (pull: PullSummary) =>
      html`
        <li class="pull ${pull.state}">
          <a href="${pull.url}" target="_blank" rel="noopener"
            title="${pull
              .repo}#${pull.number}${pull.branch
              ? ` from ${pull.branch}`
              : ""}">
            <span class="pull-number">#${pull.number}</span>
            <span class="pull-title">${pull.title}</span>
          </a>
          <span class="badges">
            ${pullBadges(pull).map((badge) =>
              html`<span class="badge ${badge.tone}" title="${badge.title}">${badge.label}</span>`
            )}
          </span>
        </li>
      `;
    return html`
      <aside class="details-rail" aria-label="Session details">
        <header>
          <h2>Details</h2>
          ${session.kind === "notes" ? nothing : html`
            <button
              class="plain"
              title="Look up pull requests again"
              ?disabled="${checking}"
              @click="${() => this.#askDetails(true)}"
            >${checking ? "Checking…" : "Refresh"}</button>
          `}
          <button
            class="plain"
            aria-label="Hide details"
            title="Hide details"
            @click="${this.#toggleDetails}"
          >${icon("x")}</button>
        </header>

        <section>
          <h3>Status</h3>
          <p class="details-status">
            <span class="dot ${session.status}"></span>
            ${needs
              ? html`
                <button class="plain needs" @click="${this.#showHeld}">
                  ${needsView(needs)}
                </button>
              `
              : STATUS_LABEL[session.status]}
            ${held > 0
              ? html`<span class="held-count" title="Held acts">${held}</span>`
              : nothing}
          </p>
          ${session.statusDetail
            ? html`<p class="muted">${session.statusDetail}</p>`
            : nothing}
          ${session.running.length > 0
            ? html`
              <h4>Running in the background</h4>
              <ul class="details-list">
                ${session.running.map((item) =>
                  html`<li title="${item}">${item}</li>`
                )}
              </ul>
            `
            : nothing}
        </section>

        ${this.#contextSection(session)} ${this.#redCiOffLine(session)}

        ${session.kind === "notes" ? nothing : html`<section>
          <h3>
            Pull requests
            ${
          live.length > 0
            ? html`<span class="count">${live.length} open</span>`
            : nothing
        }
          </h3>
          ${
          live.length > 0
            ? html`<ul class="pulls">${live.map(pull)}</ul>`
            : nothing
        }
          ${
          done.length > 0
            ? html`<ul class="pulls done">${done.map(pull)}</ul>`
            : nothing
        }
          ${
          !details
            ? html`<p class="muted">${
              checking ? "Looking…" : "Not looked up yet."
            }</p>`
            : details.pulls.length === 0 && !details.pullsError
            ? html`<p class="muted">
              None from ${
              details.branch
                ? html`<code>${details.branch}</code>`
                : "this directory"
            }, and none linked in the session.
            </p>`
            : nothing
        }
          ${
          details?.pullsError
            ? html`<p class="muted">${details.pullsError}</p>`
            : nothing
        }
          ${
          details
            ? html`<p class="muted small" title="${details.checkedAt}">
              Checked ${ago(details.checkedAt)}
            </p>`
            : nothing
        }
        </section>`}

        <section>
          <h3>
            Sub-agents
            ${tree.length > 0
              ? html`<span class="count">${subagentCount(tree)}</span>`
              : nothing}
          </h3>
          ${tree.length > 0
            ? this.#detailsSubagents(session.id, railTree(tree, true).nodes)
            : html`<p class="muted">None started.</p>`}
        </section>

        <section>
          <h3>Where</h3>
          <dl class="facts">
            ${details?.branch
              ? html`
                <dt>Branch</dt>
                <dd><code>${details.branch}</code></dd>
              `
              : nothing}
            <dt>Directory</dt>
            <dd class="mono" title="${session.cwd}">${session.cwd}</dd>
            ${session.cwd === session.repoRoot ? nothing : html`
              <dt>Repository</dt>
              <dd class="mono" title="${session.repoRoot}">${session
                .repoRoot}</dd>
            `}
            ${session.group === session.repoRoot ? nothing : html`
              <dt>Listed under</dt>
              <dd class="mono" title="${session.group}">
                ${session.group}
                <button
                  class="plain"
                  title="List it under its own repository again"
                  @click="${() => this.#setGroup(session, null)}"
                >Reset</button>
              </dd>
            `}
            <dt>Account</dt>
            <dd title="${this.#accountTitle(session.profile)}">
              ${provider?.label ?? session.provider} · <span
                class="${this.#profileTone(session.profile)}"
              >${this.#accountLabel(session.profile) ?? session.profile}</span>
              ${this.#isReserve(session.profile)
                ? html`<span class="badge reserve">reserve</span>`
                : nothing}
            </dd>
            <dt>Model</dt>
            <dd>${this.#modelName(session)}</dd>
            ${session.templateId
              ? html`
                <dt>Template</dt>
                <dd>${this.#templateOf(session)?.name ?? "(deleted since)"}</dd>
              `
              : nothing}
            <dt>Started</dt>
            <dd title="${session.createdAt}">${ago(session.createdAt)}</dd>
            <dt>Last active</dt>
            <dd title="${session.updatedAt}">${ago(session.updatedAt)}</dd>
            <dt>Events</dt>
            <dd>${session.lastSeq.toLocaleString()}</dd>
          </dl>
          <p class="where-actions">
            ${session.role !== null ? nothing : html`
              <button
                class="plain"
                title="Its agent works in another directory from its next message"
                @click="${() => this.#openDirDialog(session.id, "move")}"
              >Move to directory…</button>
            `}
            <button
              class="plain"
              title="List it under another directory; it keeps working here"
              @click="${() => this.#openDirDialog(session.id, "group")}"
            >Show under…</button>
          </p>
        </section>
      </aside>
    `;
  }

  /**
   * A session's sub-agents in the rail, every level open, those cleared from
   * the sidebar included.
   */
  #detailsSubagents(
    sessionId: string,
    nodes: RailNode[],
    top = true,
  ): TemplateResult {
    const place = this.#place();
    const all = this.#sessions.get(sessionId)?.subagents ?? [];
    const fold = this.#fold(sessionId, nodes, `done-rail:${sessionId}`, top);
    return html`
      <ul class="subagents">
        ${fold.nodes.map((node) => {
          const { agent } = node;
          const dot = agent.state === "running" ? "working" : agent.state;
          return html`
            <li>
              <button
                class="subagent-row ${rowMark(
                  { sessionId, subagentId: agent.id },
                  place,
                  all,
                )} ${node.cleared ? "cleared" : ""}"
                title="${agent.description}"
                @click="${() => this.#openSubagent(sessionId, node)}"
              >
                <span class="dot ${dot}"></span>
                <span class="subagent-title">${agent.description}</span>
                <span class="subagent-state ${agent
                  .state}">${SUBAGENT_STATE_LABEL[
                    agent.state
                  ]}</span>
              </button>
              ${node.children.length > 0
                ? this.#detailsSubagents(sessionId, node.children, false)
                : nothing}
            </li>
          `;
        })}
        ${fold.toggle}
      </ul>
    `;
  }

  #subagentView(
    session: SessionRecord,
    subagent: OpenSubagent,
  ): TemplateResult {
    const close = () => this.#showSubagent(session.id, null);
    const agent = session.subagents.find((agent) => agent.id === subagent.id);
    const title = agent?.description || subagent.title || "Sub-agent";
    // The way back: the session, then each sub-agent down to this one's.
    const above = ancestors(session.subagents, subagent.id).reverse();
    const state = agent?.state;
    const transcript = this.#transcript;
    const loading = subagent.seq !== undefined && (!transcript ||
      transcript.hasMoreBefore && transcript.firstSeq > subagent.seq);
    return html`
      <div class="overlay" @click="${(event: Event) => {
        if (event.target === event.currentTarget) close();
      }}">
        <div class="overlay-panel">
          <nav class="crumbs" aria-label="Where this sub-agent is">
            <a href="${placeHash(
              session.id,
            )}" title="Back to the session">${session.title}</a>
            ${above.map((parent) =>
              html`<span aria-hidden="true">›</span><a href="${
                placeHash(
                  session.id,
                  parent.id,
                )
              }">${parent.description}</a>`
            )}
          </nav>
          <div class="pane-head">
            <h1>${title}</h1>
            ${state
              ? html`<span class="subagent-state ${state}">${
                SUBAGENT_STATE_LABEL[
                  state
                ]
              }</span>`
              : nothing}
            ${agent && !agent.promotedTo
              ? html`
                <button
                  class="plain"
                  title="Make it a top-level session that you talk to directly"
                  ?disabled="${this.#busy.has(`promote:${agent.id}`)}"
                  @click="${() => this.#promoteSubagent(session, agent.id)}"
                >Make it a session</button>
              `
              : nothing}
            <button class="plain" @click="${close}">Close</button>
          </div>
          ${loading
            ? html`<div class="banner">Loading its earlier messages…</div>`
            : nothing}
          ${agent?.promotedTo
            ? html`
              <div class="banner">
                This sub-agent is a session of its own now.
                <a href="#/s/${agent.promotedTo}">Open it</a>
              </div>
            `
            : nothing}
          <helm-transcript class="transcript"></helm-transcript>
          ${agent && !agent.promotedTo
            ? this.#subagentComposer(session, agent)
            : nothing}
        </div>
      </div>
    `;
  }

  /** Where the human writes to a sub-agent, and stops it. */
  #subagentComposer(
    session: SessionRecord,
    agent: SubagentSummary,
  ): TemplateResult {
    const running = agent.state === "running";
    // Claude lets only the session's agent address its sub-agents, so the
    // message goes through it; Codex's can be reached directly.
    const via = session.provider === "claude"
      ? " The session's agent passes it on."
      : "";
    return html`
      ${agent.messageable ? nothing : html`
        <div class="banner">
          ${running
            ? "This sub-agent cannot be sent messages yet."
            : "This sub-agent cannot be sent messages any more."} Make it
          a session to go on talking to it.
        </div>
      `}
      <div class="composer subagent-composer">
        <textarea
          rows="1"
          data-draft="subagent:${session.id}:${agent.id}"
          placeholder="${running
            ? `Message this sub-agent while it works…${via}`
            : `Message this sub-agent…${via}`}"
          ?disabled="${!agent.messageable}"
          @input="${(event: Event) =>
            this.#autosize(event.currentTarget as HTMLTextAreaElement)}"
          @keydown="${(event: KeyboardEvent) => {
            if (event.key !== "Enter" || event.isComposing) return;
            if (
              event.metaKey || event.ctrlKey ||
              (!event.shiftKey && !coarsePointer)
            ) {
              event.preventDefault();
              this.#sendSubagent(session.id, agent.id);
            }
          }}"
        ></textarea>
        ${running
          ? html`
            <button
              class="stop"
              title="Stop this sub-agent; the session goes on"
              @click="${() =>
                this.#command({
                  kind: "stop-subagent",
                  sessionId: session.id,
                  subagentId: agent.id,
                })}"
            >Stop</button>
          `
          : nothing}
        <button
          class="primary"
          ?disabled="${!agent.messageable}"
          @click="${() => this.#sendSubagent(session.id, agent.id)}"
        >Send</button>
      </div>
    `;
  }

  async #sendSubagent(sessionId: string, subagentId: string): Promise<void> {
    const box = this.querySelector<HTMLTextAreaElement>(
      ".subagent-composer textarea",
    );
    const text = box?.value ?? "";
    if (!box || !text.trim()) return;
    const draft = `subagent:${sessionId}:${subagentId}`;
    box.value = "";
    this.#autosize(box);
    this.#views()[1]?.scrollToEnd();
    const receipt = await this.#command({
      kind: "message-subagent",
      sessionId,
      subagentId,
      text,
    });
    const showing = box.isConnected && box.dataset.draft === draft;
    if (receipt.status === "succeeded") {
      if (this.#drafts.get(draft) === text && !(showing && box.value)) {
        this.#drafts.clear(draft);
      }
    } else if (showing && !box.value) {
      box.value = text;
      this.#autosize(box);
    }
  }

  /**
   * Takes a sub-agent over as a session of its own, and opens it. A running
   * one is stopped where it is and carries on there, which is worth a word
   * first.
   */
  async #promoteSubagent(
    session: SessionRecord,
    subagentId: string,
  ): Promise<void> {
    const agent = session.subagents.find((each) => each.id === subagentId);
    if (!agent) return;
    if (
      agent.state === "running" &&
      !confirm(
        "Stop this sub-agent where it is and carry on with it as a session " +
          "of its own? The session that started it is told not to wait " +
          "for it.",
      )
    ) return;
    const receipt = await this.#command(
      { kind: "promote-subagent", sessionId: session.id, subagentId },
      `promote:${subagentId}`,
    );
    const created = receipt.result?.sessionId;
    if (receipt.status === "succeeded" && typeof created === "string") {
      this.#subagent = null;
      location.hash = `#/s/${created}`;
    }
  }

  protected override updated(): void {
    this.#pushPanelData();
    this.#showTab();
    this.#paintComments();
    this.#markSeen();
    this.#markVisit();
    for (
      const field of this.querySelectorAll<HTMLElement>("[data-draft]")
    ) {
      if (!this.#drafts.fill(field as unknown as DraftField)) continue;
      if (field.matches(".composer textarea")) {
        this.#autosize(field as HTMLTextAreaElement);
      }
      // The choice is no longer offered: back to the one preset.
      if (field instanceof HTMLSelectElement && field.selectedIndex < 0) {
        const preset = [...field.options].findIndex((option) =>
          option.defaultSelected
        );
        field.selectedIndex = Math.max(preset, 0);
      }
    }
    // Opening a session puts the cursor in its composer, except on a phone,
    // where focus would raise the keyboard over the transcript.
    if (this.#focusComposer) {
      const box = this.querySelector<HTMLTextAreaElement>(".composer textarea");
      if (box) {
        this.#focusComposer = false;
        if (!coarsePointer) box.focus();
      }
    }
    if (this.#focusPrompt) {
      const prompt = this.querySelector<HTMLTextAreaElement>(
        ".new-session textarea[name=prompt]",
      );
      if (prompt) {
        this.#focusPrompt = false;
        prompt.focus();
      }
    }
    // The transcript elements are told what to show rather than bound, so
    // that streaming does not re-render the whole page.
    const [main, nested] = this.#views();
    if (main && main.transcript !== this.#transcript) {
      main.show(this.#transcript, MAIN_SCOPE);
    }
    const session = this.#currentId
      ? this.#sessions.get(this.#currentId)
      : undefined;
    const running = (session?.subagents ?? [])
      .filter((agent) => agent.state === "running").map((agent) => agent.id);
    // The offer to archive, under the closing words: redrawn when it changes.
    const tailKey = session && archiveAsk(session) !== null
      ? `${session.id}\n${archiveAsk(session)}\n${
        this.#busy.has(`archive-ask:${session.id}`)
      }`
      : "";
    if (main && main.tailKey !== tailKey) {
      main.tailKey = tailKey;
      main.tail = session ? this.#archiveLine(session) : nothing;
      main.requestUpdate();
    }
    for (const view of [main, nested]) {
      if (!view || [...view.runningCalls].join() === running.join()) continue;
      view.runningCalls = new Set(running);
      view.requestUpdate();
    }
    if (
      nested && this.#subagent &&
      (nested.transcript !== this.#transcript ||
        nested.scope !== this.#subagent.id)
    ) {
      nested.show(this.#transcript, this.#subagent.id);
    }
  }

  protected override render() {
    this.#spareMarks = spareMarks(
      this.#sessions.values(),
      this.#description?.spareRuns ?? [],
    );
    const session = this.#currentId
      ? this.#sessions.get(this.#currentId)
      : undefined;
    const showing = session
      ? "session"
      : this.#showClaims
      ? "claims"
      : this.#showDreams
      ? "dreams"
      : this.#showAllowed
      ? "allowed"
      : this.#showBrowser
      ? "browser"
      : this.#showNew
      ? "new"
      : "list";
    const details = session !== undefined && this.#detailsRail.open;
    return html`
      <div class="app showing-${showing} ${details ? "with-details" : ""}">
        ${this.#sidebar()}
        ${session
          ? html`${this.#sessionView(session)}${
            details ? this.#detailsView(session) : nothing
          }`
          : this.#showClaims
          ? this.#claimsPane.render()
          : this.#showDreams
          ? this.#dreamsPane.render(this.#description?.dreams ?? [], {
            spares: this.#spares(),
            runs: this.#description?.spareRuns ?? [],
            auto: this.#description?.spareAuto ?? false,
            offers: this.#description?.spareOffers ?? [],
            never: this.#description?.spareOfferNever ?? [],
            name: (profile) => shortProfile(profile),
            open: (sessionId) => location.hash = `#/s/${sessionId}`,
            now: Date.now(),
          })
          : this.#showBrowser
          ? html`
            <helm-browser-view></helm-browser-view>
          `
          : this.#showAllowed
          ? allowRulesPage(this.#description?.allowRules ?? [], {
            busy: this.#busy,
            remove: (rule) =>
              this.#command(
                { kind: "remove-allow-rule", ruleId: rule.id },
                rule.id,
              ),
          })
          : this.#showNew
          ? this.#newSession()
          : html`
            <main class="pane empty">
              ${this.#connection.locked
                ? html`
                  <p>
                    This page does not hold helm's local key. On the Mac
                    that runs helm, open it with
                    <code>deno task open</code>.
                  </p>
                `
                : this.#loaded
                ? "Pick a session, or start a new one."
                : "Connecting…"}
            </main>
          `}
        ${this.#showFeedback ? this.#feedbackPanel() : nothing}
        ${this.#runningPanel()} ${this.#spendPanel()} ${this
          .#interruptPanel()} ${this.#archiveFamilyPanel()} ${this
          .#dirDialogPanel()} ${this.#showHelp ? this.#helpPanel() : nothing}
        ${this.#quietSheet
          ? quietSheet(this.#sessions.values(), Date.now(), {
            close: () => {
              this.#quietSheet = false;
              this.requestUpdate();
            },
            start: (until, stop) => {
              this.#quietSheet = false;
              QuietAlerts.ask();
              this.#setQuiet(until);
              if (stop) {
                for (const session of this.#sessions.values()) {
                  if (session.status !== "working" || session.archived) {
                    continue;
                  }
                  void this.#command({
                    kind: "interrupt",
                    sessionId: session.id,
                  });
                }
              }
              this.requestUpdate();
            },
          })
          : nothing}
        ${this.#pendingKey
          ? html`
            <div class="key-pending" aria-live="polite">
              <kbd class="key">${this.#pendingKey.key}</kbd> …
            </div>
          `
          : nothing}
        ${this.#error ? nothing : this.#sending.size > 0
          ? html`
            <div class="toast sent" role="status">
              Sending to the orchestrator…
            </div>
          `
          : this.#sentTo
          ? html`
            <div class="toast sent" role="status">
              Sent to the orchestrator.
              <a href="#/s/${this.#sentTo}">Open</a>
            </div>
          `
          : nothing}
        ${this.#notice && !this.#error && !this.#sentTo
          ? html`
            <div class="toast sent" role="status">
              ${this.#notice}${this.#noticeButton()}
            </div>
          `
          : nothing}
        ${this.#error
          ? html`<div class="toast" role="alert">${this.#error}</div>`
          : nothing}
        ${this.#nudging && !this.#notice && !this.#error && !this.#sentTo &&
            this.#sending.size === 0
          ? html`
            <div class="toast sent nudge" role="status">
              Tip: press ${keycap("help")} for keyboard shortcuts
              <button
                class="plain nudge-close"
                aria-label="Don't show again"
                title="Don't show again"
                @click="${() => this.#endNudge()}"
              >${icon("x")}</button>
            </div>
          `
          : nothing}
        <helm-context-menu></helm-context-menu>
        <helm-switcher .sessions="${[
          ...this.#sessions.values(),
        ]}" .markOf="${this.#spareMarkOf}"></helm-switcher>
        <helm-quick-route .sessions="${this.#sessions}"></helm-quick-route>
      </div>
    `;
  }
}

customElements.define("helm-app", HelmApp);

/** The first-run tip waits this long after the page loads, then shows. */
const NUDGE_DELAY_MS = 5000;
/** And goes after this long, if not closed first. */
const NUDGE_SHOW_MS = 15000;

/** A value kept in localStorage, or null where storage is refused. */
function stored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function store(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private browsing may refuse it: the tip may then show again.
  }
}

/** Who said a chip's words, in a word or two. */
function chipWho(who: string | undefined): string {
  return !who || who === "agent" ? "agent" : who;
}

/** The forecast line's icon: a warning when a provider runs dry, a spark for spare quota. */
function forecastIcon(level: ForecastLine["level"]): TemplateResult | string {
  if (level === "warn") {
    return html`
      ${icon("warning")}
    `;
  }
  if (level === "spare") {
    return html`
      ${icon("spark")}
    `;
  }
  return "";
}

/** A usage bar's small tag: `5h` as text, the top tier as its spark. */
function tagView(tag: string): TemplateResult | string {
  return tag === TOP_TIER_MARK ? icon("spark") : tag;
}

/** A provider's mark as an icon, or its initial when it has none. */
function providerMark(provider: string): TemplateResult | string {
  return isIconName(provider) && provider in PROVIDER_MARK
    ? icon(provider)
    : providerGlyph(provider);
}

/** A draft to send drawn as bare HTML, for the clipboard's rich flavour. */
function draftHtml(text: string): string {
  const box = document.createElement("div");
  box.innerHTML = renderMarkdown(text, false);
  return cleanCopy(box).html;
}
