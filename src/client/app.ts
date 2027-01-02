/**
 * The page: a sidebar of sessions and the open session beside it. All state
 * arrives over the WebSocket; this element holds the page's copy of it.
 */

import { keepTyping } from "./keep-typing.ts";
import { dismissKeyboard } from "./dismiss-keyboard.ts";
import { foldedAsks } from "../host/folded-asks.ts";
import { html, LitElement, nothing, type TemplateResult } from "lit";
import { HELD_WHY, PANEL_DATA_MAX, PROVIDER_IDS } from "../host/types.ts";
import { autosize, composerMax, formFieldMax } from "./autosize.ts";
import type {
  CheckoutReport,
  CliAlert,
  DirectoryInfo,
  FamilyLanding,
  HeldAct,
  HostDescription,
  IdleSweepStatus,
  KeepAwakeStatus,
  LoadStatus,
  ModelDescription,
  OpenPanel,
  OverviewAnswer,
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
  SessionArtifact,
  SessionArtifacts,
  SessionDetails,
  SessionOverview,
  SessionRecord,
  SessionTemplate,
  SubagentSummary,
  TemplateSuggestion,
} from "../host/types.ts";
import type { ClaimsSummary } from "../host/claims/types.ts";
import type { Dream } from "../host/dreams.ts";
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
  HTML_PANEL_EVENT,
  type HtmlPanelRequest,
  plainInline,
  setLinkedSessions,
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
  type RenameEnd,
  type RenameOpener,
  renameResult,
  SEQUENCE_MS,
  type ShortcutId,
  step,
} from "./shortcuts.ts";
import {
  type History,
  HISTORY_KEY,
  parseHistory,
  stepHistory,
  storeHistory,
  visit,
} from "./session-history.ts";
import { Connection, type NewCommand } from "./connection.ts";
import { patchOverview } from "../web/overview-diff.ts";
import { type ContextMenu, LongPress } from "./context-menu.ts";
import {
  clockWithDay,
  PARK_FOR,
  parkedAhead,
  parkedUntilLabel,
  parkRolledBack,
} from "../shared/park-time.ts";
import {
  ago,
  DetailsPreference,
  pullBadges,
  RAIL_BESIDE_MIN_WIDTH,
  splitPulls,
} from "./details.ts";
import { type DraftField, Drafts } from "./drafts.ts";
import { formModel } from "./form-model.ts";
import {
  formTemplate,
  matchModel,
  sessionTemplate,
  templateDrafts,
} from "./templates.ts";
import { rankSessions } from "../shared/session-match.ts";
import {
  openingDirectory,
  readLastDirectory,
  writeLastDirectory,
} from "./last-directory.ts";
import { rememberedWorktree } from "./worktree-choice.ts";
import { Tab } from "./tab.ts";
import { TouchIcon } from "./touch-icon.ts";
import {
  type BannerText,
  checkoutText,
  cliText,
  failureFixer,
  failureText,
  midTurnCount,
  updateText,
} from "../shared/banner-text.ts";
import { newlyRed, offFor, redCardText, redWaiting } from "../shared/red-ci.ts";
import {
  rowLabel,
  sweepHeadline,
  sweepRestLabel,
  sweepResult,
  sweepSections,
  sweepWaiting,
} from "./idle-sweep.ts";
import {
  type AwaitingRow,
  awaitingRows,
  awaitingView,
  replyText,
} from "./awaiting.ts";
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
} from "./held-model.ts";
import { fullScreenKey, needsView, panelDraft } from "./held-view.ts";
import { scrollAround } from "./panel-autoscroll.ts";
import { questionPanel, sheetOpenedKey } from "./panel-question.ts";
import {
  boardSessions,
  type DashboardNeed,
  dashboardView,
  recentSessions,
  ScreenWake,
  workingSessions,
} from "./dashboard-view.ts";
import {
  currentPage,
  navStack,
  pagePath,
  PANEL_NAV_MAX,
  panelNav,
  resolvePanelPage,
} from "./panel-nav.ts";
import {
  PANEL_CHECK_MS,
  readTag,
  refreshKey,
  refreshPlan,
} from "./panel-refresh.ts";
import { openPanelNote, panelState } from "./panel-view.ts";
import { artifactsSection, artifactView, flash } from "./artifacts-view.ts";
import {
  autoState,
  AutoWaits,
  parseShown,
  readOffer,
  type SendPlan,
  sendPlan,
  type ShownOffer,
  takeOffer,
} from "./panel-offer.ts";
import {
  type Home,
  homeHash,
  homePage,
  homeRow,
  homesOf,
  parseHome,
  repoName,
} from "./home.ts";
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
  withoutReference,
  withReference,
} from "./overview-model.ts";
import {
  type AnswerPager,
  type AnswerPagerState,
  commentPopover,
  type CommentSpot,
  overviewView,
  quoteRange,
} from "./overview-view.ts";
import { MAIN_SCOPE, Transcript } from "../shared/model.ts";
import { DreamsPane } from "./dreams-view.ts";
import { offerLine, type SpareOffer } from "../host/spare-offer.ts";
import { allowRulesPage } from "./allow-rules-view.ts";
import "./browser-view.ts";
import { shellCommand, shellCwd, suggestRule } from "../host/allow-rules.ts";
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
import { NOT_QUIET, quietHeld, quietSheet } from "./quiet-view.ts";
import { brand, instanceSheet } from "./instance-view.ts";
import { hasIdentity, type InstanceIdentity } from "../shared/instance.ts";
import {
  ANSWERING_KINDS,
  keepGoing,
  locked,
  noteAnswered,
  noteSeen,
  QUICK_PASS_KEY,
  type QuickPass,
  readPass,
  refuses,
  silenced,
  startPass,
  tallyLine,
  timeUp,
  visibleNeeds,
  writePass,
} from "./quick-pass.ts";
import {
  answeredLine,
  quickPassSheet,
  type QuickPassStrip,
  timesUpCard,
} from "./quick-pass-view.ts";
import "./quiet-banner.ts";
import { type QuietAction, QuietAlerts } from "./quiet-alerts.ts";
import {
  chooseProfile,
  current as currentLimit,
  type LoginState,
  loginState,
  nextReset,
  percentOf,
  type ProfilePick,
  resetGlance,
  shortProfile,
  tightest,
  UsagePreference,
  WINDOW_LABEL,
} from "../shared/usage.ts";
import {
  answerPending,
  answerUnread,
  archiveAsk,
  contextGauge,
  fullModelId,
  nextAfterArchive,
  offeredModel,
  serviceAndModel,
} from "./session-model.ts";
import { SeenWatcher } from "./seen.ts";
import { choiceLabel, isTopTier } from "../shared/top-tier.ts";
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
  type SpareMark,
  spareMarks,
  spareMarkView,
  spareText,
} from "./spare-mark.ts";
import { pauseAtResetItems, resetChoices, resetMark } from "./reset-mark.ts";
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
  asksOfYou,
  quiet,
  rowTone,
  TONE_LABEL,
  waitingCount,
  waitLine,
  waitsOnYou,
} from "./attention.ts";
import type { ReadingPlace, TranscriptView } from "./transcript-view.ts";
import "./transcript-view.ts";
import { plainCopyButton, writeClipboard } from "./copy.ts";
import { copyRange } from "./clean-copy.ts";
import type { Switcher } from "./switcher.ts";
import "./switcher.ts";
import { HEAVY_NOTE, runningPanel, runningRows } from "./running-view.ts";
import { spendPanel } from "./spend-view.ts";
import {
  indicatorKeyPanel,
  type IndicatorKeyState,
} from "./indicator-key-view.ts";
import type { BurnReport } from "../host/spend-types.ts";
import { isSwitchKey } from "./switch-rank.ts";
import {
  isRouteKey,
  type QuickRoute,
  type QuickRouteHost,
  type Routed,
} from "./quick-route.ts";
import "./quick-route.ts";
import { NeedsGrace } from "./needs-grace.ts";
import { heavyLoad } from "./load.ts";
import { icon } from "./icons.ts";
import {
  contextSection,
  contextView,
  cpuLineView,
  keepAwakeView,
  type LimitsCtx,
  limitsView,
  loadChip,
  quietChip,
  remoteCpuView,
  spares,
} from "./limits-view.ts";
import {
  archiveLine,
  decisionCards,
  type DecisionsCtx,
  heldCardView,
  needsOf,
  openPanelCardView,
  overageCard,
  steeringPanels,
} from "./decisions-view.ts";
import {
  type NewSessionCtx,
  newSessionView,
  OTHER_FOLDER,
} from "./new-session-view.ts";
import { whenShown } from "./resume.ts";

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
/** A reload waits until nothing has been typed for this long. */
const TYPING_PAUSE_MS = 1500;
/** And at most this long for commands already sent to be answered. */
const ANSWER_WAIT_MS = 10_000;
/** How long the socket is down before the Reconnecting line shows. */
const OFFLINE_SHOW_MS = 1500;

/** What the page was showing, kept across a reload beside the drafts. */
interface SavedView {
  hash: string;
  showNew: boolean;
  showArchived: boolean;
  showFeedback: boolean;
  renaming: boolean;
  /** How that rename was opened; missing in a view saved before it was kept. */
  renameOpener?: RenameOpener;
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
  /**
   * When the socket went down, while it is down. The Reconnecting line waits
   * `OFFLINE_SHOW_MS` before it shows, so a blink of the network shows
   * nothing.
   */
  #offlineSince: number | null = null;
  #loaded = false;
  #user = "";
  #description: HostDescription | null = null;
  #sessions = new Map<string, SessionRecord>();
  #held = new Map<string, HeldAct[]>();
  /** Each session's open panels, as helm last said. */
  #panels = new Map<string, OpenPanel[]>();
  /** The `dataSeq` each panel's frame was last given, by panel id. */
  #panelSeq = new Map<string, number>();
  /** When each panel's page was last let go to another, by panel. */
  #panelWent = new Map<string, number>();
  /**
   * How a live panel's page stands against its file (`panel-refresh.ts`):
   * the tag each frame said it loaded and whether its page says the user
   * is busy in it; then, by panel and page, the newer tag the server would
   * serve, and the tag helm last reloaded for; and by panel, how many
   * times its frame was loaded again.
   */
  #panelLoaded = new WeakMap<HTMLIFrameElement, string>();
  #panelBusy = new WeakMap<HTMLIFrameElement, boolean>();
  #panelNewer = new Map<string, string>();
  #panelReloadedFor = new Map<string, string>();
  #panelReloads = new Map<string, number>();
  /** Folded parts of held acts' cards the human opened. */
  #expandedHeld = new Set<string>();
  /** A phone's width: a page question opens as a sheet over its card. */
  #compact = matchMedia("(max-width: 760px)");
  #limits: ProfileLimit[] = [];
  #currentId: string | null = null;
  /** The sessions this tab has viewed, for `[` and `]`. */
  #history: History = parseHistory(tabStorage()?.getItem(HISTORY_KEY) ?? null);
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
  /**
   * The HTML page an agent's message named that the side panel shows, in
   * place of the details rail, while its session is open.
   */
  #htmlPanel: HtmlPanelRequest | null = null;
  /** Each session's artifacts, as helm last sent them (`artifacts-view.ts`). */
  #artifacts = new Map<string, SessionArtifacts>();
  /** The log's place each session's artifacts were last asked for at. */
  #artifactsAsked = new Map<string, number>();
  /** A wait before asking again, so a streaming turn asks once a while. */
  #artifactsTimer: ReturnType<typeof setTimeout> | null = null;
  /** Sessions whose every artifact is listed, not the newest few. */
  #artifactsAll = new Set<string>();
  /** Whether the details rail beside an open session is shown. */
  #detailsRail = new DetailsPreference(
    browserStorage(),
    innerWidth >= RAIL_BESIDE_MIN_WIDTH,
  );
  /** What the rail last heard about each session it was shown for. */
  #details = new Map<string, SessionDetails>();
  /**
   * The answer pager on each session's overview: the past answers loaded,
   * by their place in the whole history, and the one shown (null: closed).
   */
  #answerPages = new Map<string, AnswerPagerState>();
  /** Sessions whose details have been asked for and not yet answered. */
  #detailsPending = new Set<string>();
  /** Which view each session is shown in: its overview, or its chat. */
  #viewChoice = new ViewChoice(tabStorage());
  /** The open session's overview, as helm last sent it. */
  #overviews = new Map<string, SessionOverview>();
  /**
   * Answers of the open session acknowledged by being seen (`seen.ts`),
   * by `sessionId:end`: their cards stay, marked seen, until the user
   * leaves the session.
   */
  #seenAnswers = new Map<string, OverviewAnswer>();
  #seenWatcher = new SeenWatcher((key) => this.#answerSeen(key));
  /** The version of the newest overview this socket was sent and applied. */
  #overviewVersion: number | null = null;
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
  /** How the title's rename field was opened: `t` saves on Enter only. */
  #renameOpener: RenameOpener = "pointer";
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
  /** The reset whose confirm step is open, with its attempt's key. */
  #confirmingReset:
    | { profile: string; offerId: string | null; key: string }
    | null = null;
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
  /** The Status light key is open (indicator-key-view.ts). */
  #showIndicatorKey = false;
  /** The key, or why there is none, once the server answered. */
  #indicatorKey: IndicatorKeyState | null = null;
  #showClaims = false;
  /** The Dreams page (`#/dreams`) is showing. */
  #showDreams = false;
  /** The Allowed commands page (`#/allowed`) is showing. */
  #showAllowed = false;
  /** The repository whose home (`#/home/<repo>`) is showing, if one is. */
  #homeRepo: string | null = null;
  /** helm's browser (`#/browser`) is showing. */
  #showBrowser = false;
  /** The dashboard (`#/dashboard`) is showing (dashboard-view.ts). */
  #showDashboard = false;
  /** The dashboard's Needs you items unfolded to their cards, by session. */
  #dashOpen = new Set<string>();
  /** Holds the screen on while the dashboard shows. */
  #screenWake = new ScreenWake(() => this.requestUpdate());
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
  /** Providers whose CLI sessions wait on being updated. */
  #cli: CliAlert[] = [];
  /** Red default branches, and repositories the watch is off for. */
  #redCi: RedCiStatus = { cards: [], off: [] };
  /** The idle sweep's item (docs/idle-sweep.md). */
  #idleSweep: IdleSweepStatus = {
    enabled: false,
    running: false,
    lastRun: null,
    rows: [],
    deferred: 0,
  };
  /** The idle sweep's item is open to its rows. */
  #sweepOpen = false;
  /** The idle sweep's rows that do not need the user are shown. */
  #sweepRestOpen = false;
  /** Whether the sidebar's "Waiting on others" is unfolded. */
  #awaitingOpen = false;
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
  #touchIcon = new TouchIcon((message) => this.#connection.send(message));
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
      if (session && !quiet(session) && !silenced(this.#pass, id)) {
        this.#sounds.needs(id);
      }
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
  #instanceSheet = false;
  /** This helm's name, mark and colour; `{}` for none. */
  #instance: InstanceIdentity = {};
  /** The quick pass on this device, if one is on (quick-pass.ts). */
  #pass: QuickPass | null = readPass(stored(QUICK_PASS_KEY));
  /** The dialog a quick pass starts from is open. */
  #passSheet = false;
  /** Time's up, and Keep going asks "Sure?". */
  #passConfirming = false;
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
        if (connected) this.#offlineSince = null;
        else if (this.#offlineSince === null) {
          this.#offlineSince = Date.now();
          setTimeout(() => this.requestUpdate(), OFFLINE_SHOW_MS);
        }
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
    this.#compact.addEventListener("change", () => this.requestUpdate());
    addEventListener("pagehide", () => {
      this.#saveView();
      this.#autoWaits.flush();
    });
    document.addEventListener("visibilitychange", () => {
      // A phone may drop a hidden page without another word: what an auto
      // panel was about to send goes now.
      if (document.visibilityState === "hidden") {
        this.#saveView();
        this.#autoWaits.flush();
      } else {
        // Seen again: the open session is read, and its row says so.
        this.requestUpdate();
        this.#checkPanels();
      }
    });
    // A live panel's file may be written again while its page is open.
    setInterval(() => this.#checkPanels(), PANEL_CHECK_MS);
    addEventListener("focus", () => this.#checkPanels());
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
    // Scrolling the overview brings unread words on screen, or takes them off.
    this.addEventListener("scroll", () => this.#unreadPill(), {
      capture: true,
      passive: true,
    });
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
    this.addEventListener(HTML_PANEL_EVENT, (event) => {
      this.#htmlPanel = (event as CustomEvent<HtmlPanelRequest>).detail;
      this.requestUpdate();
    });
    this.addEventListener("open-subagent", (event) => {
      const { id, title } = (event as CustomEvent).detail;
      if (this.#currentId) this.#showSubagent(this.#currentId, id, title);
    });
    // Cmd- or Ctrl-Return sends from any box on the page.
    this.addEventListener("keydown", sendOnChord);
    // Every other key: the shortcuts, and Esc.
    addEventListener("keydown", (event) => this.#onKey(event));
    // A quick pass started or ended in another tab of this browser.
    addEventListener("storage", (event) => {
      if (event.key !== QUICK_PASS_KEY) return;
      this.#pass = readPass(event.newValue);
      this.requestUpdate();
    });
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
    /** The homes to put at the head of their repository's rows. */
    homes: readonly Home[] = [],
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
          ${homes.filter((home) => section.key === `project:${home.repo}`)
            .map((home) => this.#homeRow(home))}
          ${section.rows.map((session) => row(session, 0, section.named))}
        </section>
      `
    );
  }

  #homeRow(home: Home): TemplateResult {
    return homeRow(home, this.#homeRepo === home.repo, Date.now());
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

  /**
   * While the user has helm's browser in their hands, every page of theirs
   * says so, and opens it in a tap.
   */
  #browserHoldPill(): TemplateResult | typeof nothing {
    const hold = this.#description?.browserHold;
    if (!hold) return nothing;
    return html`
      <button
        class="pill current browser-hold-pill"
        title="You have taken over helm's browser (${hold.by}). Open it"
        @click="${() => location.hash = "#/browser"}"
      >
        Browser: yours
      </button>
    `;
  }

  #headerMore(): TemplateResult {
    const key = "header";
    const waiting = this.#claims?.next ?? 0;
    return html`
      <button
        class="icon-button header-more ${waiting > 0 ? "claims-waiting" : ""}"
        title="${waiting > 0
          ? `More: Dashboard, Claims (${waiting} waiting), sounds, link`
          : "More: Dashboard, Claims, sounds, link"}"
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
              openDashboard: () => location.hash = "#/dashboard",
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
              ...(this.#description?.indicatorKey
                ? { openIndicatorKey: () => this.#openIndicatorKey() }
                : {}),
              quickPass: this.#pass !== null,
              toggleQuickPass: () => this.#toggleQuickPass(),
              ...(this.#idleSweep.enabled
                ? {
                  tidy: () => this.#tidy(),
                  tidying: this.#idleSweep.running,
                }
                : {}),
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
              nameHelm: () => {
                this.#instanceSheet = true;
                this.requestUpdate();
              },
              named: hasIdentity(this.#instance),
              copyLink: () => this.#copy(location.href, "the link"),
              openInBrowser: inAppWindow()
                ? () => openInBrowser(location.href)
                : undefined,
              // The banner then asks when; a press while the socket is down
              // waits for it.
              restartHelm: () =>
                this.#connection.sendSoon({ type: "restart-helm" }),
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
      case "instance":
        this.#instance = message.instance;
        void this.#touchIcon.show(this.#instance);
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
        setLinkedSessions(this.#sessions.values());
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
        this.#cli = message.description.cli ?? [];
        this.#redCi = message.description.redCi ?? { cards: [], off: [] };
        if (message.description.idleSweep) {
          this.#idleSweep = message.description.idleSweep;
        }
        this.#quiet = message.description.quiet ?? NOT_QUIET;
        this.#quietAlerts.set(this.#quiet);
        this.#load = message.description.load ?? null;
        this.#keepAwake = message.description.keepAwake ?? null;
        this.#instance = message.description.instance ?? {};
        void this.#touchIcon.show(this.#instance, true);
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
      case "cli":
        this.#cli = message.cli;
        this.requestUpdate();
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
      case "idle-sweep":
        if (sweepWaiting(message.idleSweep) && !sweepWaiting(this.#idleSweep)) {
          this.#sounds.needs("idle-sweep");
        }
        this.#idleSweep = message.idleSweep;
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
        if (
          !quiet(message.session) && !silenced(this.#pass, message.session.id)
        ) {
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
        setLinkedSessions(this.#sessions.values());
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
      case "indicator-key":
        this.#indicatorKey = "key" in message
          ? { key: message.key }
          : { error: message.error };
        break;
      case "answers": {
        const { page } = message;
        const state = this.#answerPages.get(page.sessionId);
        if (!state) break;
        // A new answer since moves every place: start over from this page.
        if (state.total !== page.total) state.entries.clear();
        state.total = page.total;
        page.entries.forEach((entry, index) =>
          state.entries.set(page.offset + index, entry)
        );
        state.loading = false;
        if (state.at === null || state.at >= page.total) {
          state.at = page.total - 1;
        }
        break;
      }
      case "artifacts":
        this.#artifacts.set(message.artifacts.sessionId, message.artifacts);
        break;
      case "details":
        this.#details.set(message.details.sessionId, message.details);
        this.#detailsPending.delete(message.details.sessionId);
        break;
      case "overview":
        this.#overviews.set(message.overview.sessionId, message.overview);
        this.#overviewVersion = message.version;
        break;
      case "overview-diff": {
        // A diff applies only to the overview it was made from; anything
        // else, and the whole overview is asked for again.
        const before = this.#overviews.get(message.sessionId);
        let after: SessionOverview | null = null;
        if (before && this.#overviewVersion === message.base) {
          try {
            after = patchOverview(before, message.diff);
          } catch {
            after = null;
          }
        }
        if (after) {
          this.#overviews.set(message.sessionId, after);
          this.#overviewVersion = message.version;
        } else {
          this.#overviewVersion = null;
          this.#connection.send({
            type: "overview",
            sessionId: message.sessionId,
          });
        }
        break;
      }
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
          if (open.has(panel.id)) continue;
          this.#drafts.clear(`panel:${panel.id}:`);
          // A sheet it was shown in goes with it.
          this.#expandedHeld.delete(fullScreenKey(panel.id));
          this.#expandedHeld.delete(sheetOpenedKey(panel.id));
        }
        this.#panels.set(message.sessionId, message.panels);
        break;
      }
      case "panel-tag":
        this.#panelTag(message.panelId, message.page, readTag(message.tag));
        break;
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
      case "browser-hold":
        if (this.#description) {
          if (message.hold) this.#description.browserHold = message.hold;
          else delete this.#description.browserHold;
        }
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
      case "resets":
        if (this.#description) {
          const resets = { ...this.#description.resets };
          if (message.resets) resets[message.profile] = message.resets;
          else delete resets[message.profile];
          this.#description.resets = resets;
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
    const folds = foldedAsks([...this.#sessions.values()].map(asksOfYou));
    const held = this.#quiet.demo ? 0 : waitingCount(
      [...this.#sessions.values()].filter((session) =>
        this.#grace.settled(session.id) &&
        // Held back or done for a quick pass: not counted.
        !silenced(this.#pass, session.id) && !locked(this.#pass, session.id)
      ).map((session) =>
        // Asked once, below: counted there (folded-asks.ts).
        folds.has(session.id) && this.#sessions.has(folds.get(session.id)!)
          ? { ...session, asks: false }
          : session
      ),
      (id) => this.#held.get(id)?.length ?? 0,
    ) + redWaiting(this.#redCi).length +
      (sweepWaiting(this.#idleSweep) ? 1 : 0);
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
      this.#instance,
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
      this.#seenAnswers.clear();
      this.#keptUnread = null;
      this.#transcript = null;
      this.#renaming = false;
      if (id) {
        this.#keepHistory(visit(this.#history, id));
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
    const homeRepo = id ? null : parseHome(location.hash);
    if (homeRepo && homeRepo !== this.#homeRepo) this.#showNew = false;
    this.#homeRepo = homeRepo;
    const showBrowser = !id && location.hash === "#/browser";
    if (showBrowser && !this.#showBrowser) this.#showNew = false;
    this.#showBrowser = showBrowser;
    const showDashboard = !id && location.hash === "#/dashboard";
    if (showDashboard && !this.#showDashboard) this.#showNew = false;
    this.#showDashboard = showDashboard;
    this.#screenWake.want(showDashboard);
    if (
      !id && !showClaims && !showDreams && !showAllowed && !showBrowser &&
      !showDashboard && !homeRepo &&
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
    // Time's up: the page behind the card takes no keys.
    if (this.#passUp()) return;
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
      "indicator-key": {
        open: () => this.#showIndicatorKey,
        close: () => this.#showIndicatorKey = false,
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
      "html-panel": {
        open: () => this.#htmlPanelShown() !== null,
        close: () => this.#htmlPanel = null,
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

  #keepHistory(history: History): void {
    if (history === this.#history) return;
    this.#history = history;
    try {
      tabStorage()?.setItem(HISTORY_KEY, storeHistory(history));
    } catch {
      // A full or refused store: the trail lasts until a reload.
    }
  }

  /** `[` and `]`: the session viewed before (or after) the open one. */
  #walkHistory(forward: boolean): void {
    const found = stepHistory(this.#history, forward, (id) => {
      const session = this.#sessions.get(id);
      return session !== undefined && !session.archived;
    }, this.#currentId);
    if (!found) {
      return this.#note(
        forward ? "Nothing further forward." : "Nothing further back.",
      );
    }
    this.#keepHistory(found.history);
    this.#openByKey(found.id);
    const title = this.#sessions.get(found.id)?.title || "Untitled";
    this.#note(`${forward ? "Forward" : "Back"} to ${title}`);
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
    return this.#rowIds(
      ".sidebar .needs-you a.session-row:not(.child):not(.passed)",
    );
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
      // Not on a card whose box holds words: a key would approve without
      // them, and Approve never drops what the user wrote.
      `.pane.session .decision-card:not(.has-draft) ` +
        `button[data-key="${key}"]:not([disabled])`,
    );
  }

  /** Got it on the oldest answer card of the open session, if one shows. */
  #ackButton(): HTMLButtonElement | null {
    return this.querySelector<HTMLButtonElement>(
      ".pane.session .answer-card .answer-ack:not([disabled])",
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
    "history-back": {
      enabled: () => true,
      run: () => this.#walkHistory(false),
    },
    "history-forward": {
      enabled: () => true,
      run: () => this.#walkHistory(true),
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
        const selector =
          ".sidebar .needs-you a.session-row:not(.child):not(.passed)";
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
    "go-dashboard": {
      enabled: () => true,
      run: () => {
        location.hash = location.hash === "#/dashboard" ? "" : "#/dashboard";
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
    "ack-answer": {
      enabled: () => this.#ackButton() !== null,
      run: () => this.#ackButton()?.click(),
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
      run: () => this.#startRename("key"),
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
    "quick-pass": {
      enabled: () => true,
      run: () => this.#toggleQuickPass(),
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
    passReply: async (sessionId, seq, text) => {
      const session = this.#sessions.get(sessionId);
      const row = session?.awaitingReplies?.find((each) => each.seq === seq);
      if (!session || !row) return false;
      const sent = await this.#sendTo(
        session,
        replyText(row, text),
        this.#quickFiles,
      );
      if (sent) {
        await this.#command({
          kind: "awaiting-reply",
          sessionId,
          seq,
          why: "replied",
        }, `awaiting:${sessionId}:${seq}`);
      }
      return sent;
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

  /** helm's colours, as a panel's page is given them. */
  #themeVars(): Record<string, string> {
    const style = getComputedStyle(this);
    return Object.fromEntries(
      ["--bg", "--text", "--muted", "--accent", "--line", "--raised"].map(
        (name) => [name, style.getPropertyValue(name).trim()],
      ),
    );
  }

  /**
   * A message from a panel's frame. Only a frame of this page's own panels
   * is heard, matched by its window; anything else, or anything malformed,
   * is dropped.
   */
  #panelMessage(event: MessageEvent): void {
    // A page of helm's kit in the side viewer (a closed panel, a model) is
    // given helm's colours, and nothing else.
    const viewer = this.querySelector<HTMLIFrameElement>(
      ".html-panel iframe[data-viewer]",
    );
    if (viewer && viewer.contentWindow === event.source) {
      const message = event.data as Record<string, unknown> | null;
      if (message && typeof message === "object" && message.helm === "ready") {
        viewer.contentWindow?.postMessage(
          { helm: "theme", vars: this.#themeVars() },
          "*",
        );
      }
      return;
    }
    const frame = [
      ...this.querySelectorAll<HTMLIFrameElement>("iframe[data-panel]"),
    ].find((frame) => frame.contentWindow === event.source);
    const message = event.data as Record<string, unknown> | null;
    if (!frame || !message || typeof message !== "object") return;
    const id = frame.dataset.panel!;
    if (message.helm === "size" && typeof message.height === "number") {
      // Its border too (helm's boxes are border-box): a frame a pixel or
      // two short of its page scrolls within itself, and on a phone that
      // takes the swipe that should scroll helm's page.
      const border = frame.offsetHeight - frame.clientHeight;
      frame.style.height = `${
        Math.min(Math.max(message.height, 40), 4000) + border
      }px`;
    } else if (message.helm === "ready") {
      const vars = this.#themeVars();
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
      // Which text of its file it is, to tell when the file has changed.
      const tag = readTag(message.tag);
      if (tag) this.#panelLoaded.set(frame, tag);
      else this.#panelLoaded.delete(frame);
      this.#panelBusy.delete(frame);
      const panel = this.#openPanel(id);
      if (panel && this.#panelNewer.delete(this.#refreshKey(panel))) {
        this.requestUpdate();
      }
    } else if (message.helm === "busy") {
      // The user is in the middle of something in the page, or no longer.
      this.#panelBusy.set(frame, message.busy === true);
      const panel = this.#openPanel(id);
      if (panel) this.#settlePanel(panel, frame);
    } else if (message.helm === "reload") {
      // Its media's address is about to end (`src/web/panel-media.ts`): the
      // same page again, which brings a new one. What it saved comes back.
      const panel = this.#openPanel(id);
      if (panel) this.#panelReload(panel);
      else frame.src = frame.getAttribute("src")!;
    } else if (message.helm === "autoscroll") {
      // A part dragging near the edge of what is seen of the frame
      // (`panel-autoscroll.ts`): what holds it scrolls, a little.
      if (typeof message.y !== "number") return;
      const dy = scrollAround(frame, message.y);
      frame.contentWindow?.postMessage({ helm: "autoscrolled", dy }, "*");
    } else if (
      message.helm === "save" && typeof message.state === "string" &&
      message.state.length <= PANEL_DATA_MAX
    ) {
      this.#drafts.set(panelState(frame), message.state);
    } else if (message.helm === "go" && typeof message.to === "string") {
      // A live panel's page asks for another page under its root: this
      // page loads it, since a frame cannot (`panel-nav.ts`). A page that
      // asks again at once is not followed, so two cannot trade places
      // for ever.
      const panel = this.#openPanel(id);
      const stack = navStack(this.#drafts.get(panelNav(id)));
      const current = panel && currentPage(panel, stack);
      const last = this.#panelWent.get(id) ?? 0;
      if (!panel || current === undefined || Date.now() - last < 250) return;
      const next = resolvePanelPage(current, message.to, panel.live!.entry!);
      if (!next || next === current) return;
      this.#panelWent.set(id, Date.now());
      this.#panelGo(panel, [...stack, next].slice(-PANEL_NAV_MAX));
    } else {
      // What the page's answer is now: kept, and drawn in helm's own part
      // of the card, where the one Send is. Nothing is sent by it.
      const offer = readOffer(message, PANEL_DATA_MAX);
      if (offer === undefined) return;
      const key = panelDraft(id);
      const before = parseShown(this.#drafts.get(key));
      let kept = takeOffer(before, offer, Date.now());
      if (kept !== null) kept = this.#autoTake(id, kept, before, message);
      else this.#autoWaits.cancel(id);
      if (kept === null) this.#drafts.clear(key);
      else this.#drafts.set(key, kept);
      this.requestUpdate();
      // A page's own button (`helm.send`) sends nothing either: helm shows
      // where its Send is. The focus stays where it was, so a key meant
      // for the page cannot press it.
      if (message.helm === "send") {
        this.updateComplete.then(() => {
          const card = frame.closest<HTMLElement>(".held");
          const send = card?.querySelector<HTMLElement>(
            ".open-panel-send, .held-allow",
          );
          send?.scrollIntoView({ block: "nearest" });
          const shown = card?.querySelector<HTMLElement>(".panel-offer");
          shown?.classList.remove("pulse");
          void shown?.offsetWidth;
          shown?.classList.add("pulse");
        });
      }
    }
  }

  #openPanel(id: string): OpenPanel | undefined {
    return [...this.#panels.values()].flat().find((each) => each.id === id);
  }

  /** The page of a live panel this tab shows, less its query: its file. */
  #panelFile(panel: OpenPanel): string | undefined {
    const page = currentPage(
      panel,
      navStack(this.#drafts.get(panelNav(panel.id))),
    );
    return page === undefined ? undefined : pagePath(page);
  }

  #refreshKey(panel: OpenPanel): string {
    return refreshKey(panel.id, this.#panelFile(panel));
  }

  /**
   * Asks, for each live panel whose frame is in front, what its page would
   * be served as now (`panel-refresh.ts`). Nothing is asked of a hidden
   * tab, nor for a frame that is not drawn or is put away.
   */
  #checkPanels(): void {
    if (document.visibilityState !== "visible") return;
    const asked = new Set<string>();
    for (
      const frame of this.querySelectorAll<HTMLIFrameElement>(
        ".open-panel iframe[data-panel]",
      )
    ) {
      const panel = this.#openPanel(frame.dataset.panel!);
      if (!panel?.live || frame.getClientRects().length === 0) continue;
      const page = this.#panelFile(panel);
      const key = refreshKey(panel.id, page);
      if (asked.has(key)) continue;
      asked.add(key);
      this.#connection.send({
        type: "panel-check",
        panelId: panel.id,
        ...(page !== undefined ? { page } : {}),
      });
    }
  }

  /** The server's answer: what a panel's page would be served as now. */
  #panelTag(
    panelId: string,
    page: string | undefined,
    tag: string | undefined,
  ): void {
    const panel = this.#openPanel(panelId);
    // An answer about a page since left says nothing of the one shown.
    if (!panel || !tag || this.#panelFile(panel) !== page) return;
    const key = refreshKey(panelId, page);
    const frame = this.querySelector<HTMLIFrameElement>(
      `.open-panel iframe[data-panel="${CSS.escape(panelId)}"]`,
    );
    if (!frame) return;
    const was = this.#panelNewer.get(key);
    if (this.#panelLoaded.get(frame) === tag) this.#panelNewer.delete(key);
    else this.#panelNewer.set(key, tag);
    if (this.#panelNewer.get(key) !== was) this.requestUpdate();
    this.#settlePanel(panel, frame);
  }

  /** How a panel's frame stands against the newest tag known for its page. */
  #refreshPlan(panel: OpenPanel, frame: HTMLIFrameElement | null) {
    const key = this.#refreshKey(panel);
    return refreshPlan({
      loaded: frame ? this.#panelLoaded.get(frame) : undefined,
      current: this.#panelNewer.get(key),
      busy: frame ? this.#panelBusy.get(frame) === true : false,
      offer: parseShown(this.#drafts.get(panelDraft(panel.id))),
      words: String(this.#drafts.get(openPanelNote(panel.id)) ?? ""),
      reloadedFor: this.#panelReloadedFor.get(key),
    });
  }

  /**
   * Loads a panel's page again by itself if its file changed and the user
   * is in the middle of nothing there; otherwise the card offers Reload.
   */
  #settlePanel(panel: OpenPanel, frame: HTMLIFrameElement): void {
    const plan = this.#refreshPlan(panel, frame);
    if (plan === "reload") {
      const key = this.#refreshKey(panel);
      this.#panelReloadedFor.set(key, this.#panelNewer.get(key)!);
      this.#panelReload(panel);
    } else this.requestUpdate();
  }

  /**
   * Loads the page a panel's frame shows again: the same page of the panel,
   * at a new address. What the page saved is given back as it loads.
   */
  #panelReload(panel: OpenPanel): void {
    this.#panelReloads.set(
      panel.id,
      (this.#panelReloads.get(panel.id) ?? 0) + 1,
    );
    this.#panelNewer.delete(this.#refreshKey(panel));
    this.requestUpdate();
  }

  /**
   * Shows another page of a live panel. What the last page gave to send is
   * not the new page's, so it is dropped.
   */
  #panelGo(panel: OpenPanel, stack: string[]): void {
    // A change of the user's still waiting goes first, from the page it
    // was made on.
    if (this.#autoWaits.has(panel.id)) void this.#autoSend(panel.id);
    if (stack.length > 0) {
      this.#drafts.set(panelNav(panel.id), JSON.stringify(stack));
    } else this.#drafts.clear(panelNav(panel.id));
    this.#drafts.clear(panelDraft(panel.id));
    this.requestUpdate();
  }

  /** When the pointer went down on a panel's Send, and which panel's. */
  #sendPressed: { id: string; at: number } | null = null;

  // Panels that send by themselves (docs/agent-panels.md, "Edits that send
  // themselves"): the user's change waits AUTO_SETTLE_MS unchanged, then
  // goes as one message; a newer change starts the wait again, so a run of
  // drags is one message, and a value superseded before it went is never
  // sent.

  /** Each auto panel's wait for the user's change to settle. */
  #autoWaits = new AutoWaits((id) => void this.#autoSend(id));
  /** Auto panels with a send on its way. */
  #autoSending = new Set<string>();

  /**
   * Where an auto page's offer leaves its sending, kept with it: the
   * user's change waits to go; the agent's own, or one already sent, does
   * not. Only an open panel that is not the session's question sends by
   * itself; any other offer is kept as it came.
   */
  #autoTake(
    id: string,
    kept: string,
    before: ShownOffer | null,
    message: Record<string, unknown>,
  ): string {
    const shown = parseShown(kept)!;
    const panel = this.#openPanel(id);
    const session = panel && this.#sessions.get(panel.sessionId);
    const asks = !panel || !session ||
      questionPanel(session, this.#panels.get(session.id) ?? [])?.id === id;
    let state = autoState(shown, before, {
      user: message.user === true,
      asks,
      lastSent: panel?.sends.findLast((send) => send.data !== undefined)
        ?.data,
    });
    // A wait or a send that a reload of helm's page cut off goes on.
    if (
      state === "waiting" ||
      (state === "sending" && !this.#autoSending.has(id))
    ) {
      state = "waiting";
      if (!this.#autoWaits.has(id) || before?.at !== shown.at) {
        this.#autoWaits.wait(id);
      }
    } else this.#autoWaits.cancel(id);
    if (state) shown.auto = state;
    else delete shown.auto;
    return JSON.stringify(shown);
  }

  /** Sends an auto panel's waiting value: one message to its agent. */
  async #autoSend(id: string): Promise<void> {
    this.#autoWaits.cancel(id);
    const panel = this.#openPanel(id);
    const key = panelDraft(id);
    const shown = parseShown(this.#drafts.get(key));
    if (!panel || shown?.auto !== "waiting" || shown.offer.data === undefined) {
      return;
    }
    const data = shown.offer.data;
    const mark = (state: ShownOffer["auto"]) => {
      const now = parseShown(this.#drafts.get(key));
      if (now?.offer.data !== data || now.auto === "waiting") return;
      this.#drafts.set(key, JSON.stringify({ ...now, auto: state }));
      this.requestUpdate();
    };
    this.#drafts.set(key, JSON.stringify({ ...shown, auto: "sending" }));
    this.#autoSending.add(id);
    this.requestUpdate();
    // Read now, before a move to another page clears what was shown.
    const page = currentPage(
      panel,
      navStack(this.#drafts.get(panelNav(panel.id))),
    );
    const receipt = await this.#command(
      {
        kind: "panel-send",
        sessionId: panel.sessionId,
        panelId: panel.id,
        data,
        auto: true,
        ...(page !== undefined && page !== panel.live?.entry ? { page } : {}),
      },
      `auto:${id}`,
      undefined,
      // Not an answer of the user's: a quick pass does not hold it back.
      true,
    );
    this.#autoSending.delete(id);
    mark(receipt.status === "succeeded" ? "sent" : "failed");
  }

  /** `sendPlan` for a panel, from what its card shows now. */
  #planSend(id: string, words: string | undefined): SendPlan {
    const pressed = this.#sendPressed;
    this.#sendPressed = null;
    const now = Date.now();
    return sendPlan(
      parseShown(this.#drafts.get(panelDraft(id))),
      words ?? "",
      now,
      pressed?.id === id && now - pressed.at < 5000 ? pressed.at : undefined,
    );
  }

  // Reloading without losing anything

  #recordDraft(event: Event): void {
    this.#lastInput = Date.now();
    const field = event.target as HTMLInputElement;
    if (!field.dataset?.draft) return;
    // Words beside a panel change what its Send sends, and says.
    if (field.classList.contains("held-note")) this.requestUpdate();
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
      renameOpener: this.#renameOpener,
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
      // An old saved view does not say: take the safer way.
      this.#renameOpener = view.renameOpener ?? "key";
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
      // Never while hidden, nor in the moment the page shows again: an iOS
      // Home Screen app reloaded then can stay black (resume.ts).
      else whenShown(() => location.reload());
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

  /**
   * A provider's CLI too old for some session's turn (docs/cli-update.md):
   * one banner for all the sessions paused on it, with Update where helm
   * knows the vendor's own update command.
   */
  #cliBanners(): TemplateResult | typeof nothing {
    if (this.#cli.length === 0) return nothing;
    return html`${
      this.#cli.map((alert) => {
        const text = cliText(alert);
        const busy = `update-cli:${alert.provider}`;
        const updating = alert.updating || this.#busy.has(busy);
        return html`
          <div class="update checkout-alert cli-alert" role="alert">
            <span>${text.label}</span>
            ${this.#bannerInfo(text)} ${alert.update
              ? html`
                <button
                  class="primary"
                  title="Runs ${alert.update}"
                  ?disabled="${updating}"
                  @click="${() => this.#updateCli(alert.provider, busy)}"
                >${updating ? "Updating…" : "Update"}</button>
              `
              : html`<span class="cli-hint">update it, and helm resumes them</span>`}
          </div>
        `;
      })
    }`;
  }

  async #updateCli(provider: ProviderId, busy: string): Promise<void> {
    const receipt = await this.#command(
      { kind: "update-cli", provider },
      busy,
    );
    if (receipt.status !== "succeeded") return;
    const result = receipt.result as
      | { changed?: boolean; version?: string | null }
      | undefined;
    if (result?.changed) {
      this.#note(
        `Updated${
          result.version ? ` to ${result.version}` : ""
        }: the paused sessions resume.`,
      );
    }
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
   * landed, while its CI runs. Someone else's PR, or their claim on the
   * tracker, links out, with Fix anyway and Off for this repo in a menu only.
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
      : owner.claim
      ? html`
        (<a href="${owner.claim}" target="_blank" rel="noopener"
        >claimed</a>)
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
        // Its presses are commands, which wait out a dropped socket.
        disabled: false,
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
    // A press while the socket is down waits for it (connection.ts).
    const approve = (approved: boolean, now = false, whenIdle = false) => () =>
      this.#connection.sendSoon({
        type: "approve-update",
        commit: update.commit,
        approved,
        now,
        whenIdle,
      });
    const busy = midTurnCount(update.midTurn);
    const failure = update.failure;
    // A restart onto the code that runs now (Restart helm, or a changed
    // config) is answered as an update is, in its own words.
    const verb = update.restart ? "Restart" : "Update";
    const notNow = html`<button class="plain" @click="${
      approve(
        false,
      )
    }">Not now</button>`;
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
    return html`
      <div class="update" role="status">
        ${going
          ? html`<span class="spinner" aria-hidden="true"></span>`
          : nothing}
        <span>${text.label}</span>
        ${this.#bannerInfo(text)}
        ${update.problem !== null || !update.canRestart || update.restarting
          ? update.restart && !update.restarting ? notNow : nothing
          : update.configError
          ? notNow
          : !update.approved
          ? busy > 0
            ? html`
              <button class="primary"
                @click="${approve(
                  true,
                  false,
                  true,
                )}">${verb} when idle</button>
              <button @click="${approve(true, Boolean(update.restart))}">
                ${verb} now
              </button>
              ${update.restart ? notNow : nothing}
            `
            : html`<button class="primary" @click="${
              approve(
                true,
                Boolean(update.restart),
              )
            }">
            ${verb}
          </button>
          ${update.restart ? notNow : nothing}`
          : update.now
          ? update.checking
            ? html`
              <button class="plain"
                @click="${approve(
                  false,
                )}">Not yet</button>
            `
            : nothing
          : (update.whenIdle ? busy > 0 : waiting.length > 0)
          ? html`
            <button class="plain"
              @click="${approve(
                false,
              )}">Not yet</button>
            <button @click="${approve(true, true)}">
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
              ?disabled="${pressed}"
              title="Hand what the checks printed to the orchestrator, or with none to a new session in a worktree, to fix and land"
              @click="${() => {
                this.#fixPressed = failure.commit;
                this.#connection.sendSoon({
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

  /**
   * The one quiet sign that the socket is down: a thin strip above the app,
   * in flow so it covers nothing, with how many taps wait to go out. Not a toast per tap: what was tapped
   * waits and is sent on reconnect (connection.ts).
   */
  #reconnecting(): TemplateResult | typeof nothing {
    const since = this.#offlineSince;
    if (since === null || this.#connection.locked) return nothing;
    if (Date.now() - since < OFFLINE_SHOW_MS) return nothing;
    const queued = this.#connection.queued;
    return html`
      <div class="reconnecting" role="status" aria-live="polite">
        <span class="spinner" aria-hidden="true"></span>
        <span>Reconnecting…${queued > 0
          ? ` · ${queued} waiting to send`
          : ""}</span>
      </div>
    `;
  }

  async #command(
    command: NewCommand,
    busyKey?: string,
    quietCode?: string | Set<string>,
    /** The second half of one answer (a push back's decision): not refused. */
    followUp = false,
  ): Promise<Receipt> {
    // One answer each, in a quick pass: a session answered once waits.
    if (!followUp && refuses(this.#pass, command)) {
      this.#note("Answered this pass. Back to it when the pass ends.");
      return {
        commandId: "",
        sessionId: null,
        status: "failed",
        error: { code: "quick-pass", message: "Answered this pass" },
        updatedAt: new Date().toISOString(),
      };
    }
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
    if (
      receipt.status === "succeeded" && this.#pass &&
      ANSWERING_KINDS.has(command.kind) && "sessionId" in command &&
      typeof command.sessionId === "string"
    ) this.#setPass(noteAnswered(this.#pass, command.sessionId));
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
      ...(data.get("untilReset") === "on" ? { untilReset: true } : {}),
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
    dismissKeyboard();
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
    dismissKeyboard(box);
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
    else {this.#refer(
        spot.sessionId,
        this.#comments.list(spot.sessionId).length,
      );}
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
    dismissKeyboard(box);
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
    const added = this.#comments.add(
      spot.sessionId,
      this.#chip(spot, box.value),
    );
    if (!added) return box.focus();
    this.#closeComment();
    // The composer gets the chip's reference line, for the user's words.
    this.#refer(spot.sessionId, this.#comments.list(spot.sessionId).length);
  }

  /**
   * Puts the reference line "[N] " in the composer, for chip `number`, and
   * leaves the cursor after it: the user's words then point at that chip as
   * helm numbers it to the agent.
   */
  #refer(sessionId: string, number: number): void {
    this.updateComplete.then(() => {
      const box = this.#composerBox(sessionId);
      if (!box) return;
      const at = document.activeElement === box
        ? box.selectionStart
        : box.value.length;
      const next = withReference(box.value, at, number);
      box.value = next.value;
      box.focus();
      box.setSelectionRange(next.cursor, next.cursor);
      // As typing would: the draft is kept, the box sized, the bell guessed.
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  #composerBox(sessionId: string): HTMLTextAreaElement | null {
    return this.querySelector<HTMLTextAreaElement>(
      `.composer textarea[data-draft="message:${CSS.escape(sessionId)}"]`,
    );
  }

  /**
   * Takes chip `index` away, and its reference out of the composer: the
   * later chips move up one, and so do the "[N]" lines that point at them.
   */
  #removeChip(sessionId: string, index: number): void {
    const count = this.#comments.list(sessionId).length;
    this.#comments.remove(sessionId, index);
    const box = this.#composerBox(sessionId);
    if (box) {
      const next = withoutReference(box.value, index + 1, count);
      if (next !== box.value) {
        box.value = next;
        box.dispatchEvent(new Event("input", { bubbles: true }));
      }
    }
    this.requestUpdate();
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
    }${screenFacts()}`;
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
    dismissKeyboard();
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
              <button
                type="button"
                class="plain chip-number"
                title="Write about this one: puts [${index +
                  1}] in your message"
                aria-label="Write about passage ${index + 1}"
                @click="${() => this.#refer(sessionId, index + 1)}"
              >${index + 1}</button>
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
                @click="${() => this.#removeChip(sessionId, index)}"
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

  /** Opens the Status light key, and asks the light for it. */
  #openIndicatorKey(): void {
    this.#menu()?.close(false);
    this.#switcher()?.close();
    this.#showIndicatorKey = true;
    this.#indicatorKey = null;
    this.#connection.send({ type: "indicator-key" });
    this.requestUpdate();
  }

  #indicatorKeyPanel(): TemplateResult | typeof nothing {
    if (!this.#showIndicatorKey) return nothing;
    return indicatorKeyPanel(this.#indicatorKey, {
      refresh: () => this.#openIndicatorKey(),
      close: () => {
        this.#showIndicatorKey = false;
        this.requestUpdate();
      },
    });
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
    dismissKeyboard(box);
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
    // Above the iOS keyboard the composer's CSS caps it to the room there is.
    autosize(box, composerMax());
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
      // What the card shows, never what the page says after the press.
      const plan = this.#planSend(act.id, note);
      if (plan.kind === "refuse") {
        this.#fail(plan.why);
        return;
      }
      panelData = plan.data;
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
  /** A root's "until reset" or "paused at reset", in its row's meta. */
  #resetMark(session: SessionRecord): TemplateResult | typeof nothing {
    const mark = resetMark(session, Date.now(), (ms) => clockWithDay(ms));
    if (!mark) return nothing;
    return html`
      <span
        class="reset-mark ${mark.held ? "held" : ""}"
        title="${mark.title}"
      >${mark.text} · </span>
    `;
  }

  /**
   * In Details: the family's "pause at reset", read from its root, with
   * the button that sets it aside.
   */
  #resetLine(session: SessionRecord): TemplateResult | typeof nothing {
    let root = session;
    const seen = new Set<string>();
    while (root.parentId !== null && !seen.has(root.id)) {
      seen.add(root.id);
      const parent = this.#sessions.get(root.parentId);
      if (!parent) break;
      root = parent;
    }
    const mark = resetMark(root, Date.now(), (ms) => clockWithDay(ms));
    if (!mark) return nothing;
    return html`<p class="muted reset-line" title="${mark.title}">
      ${root.id === session.id ? "" : "Its family: "}${mark.text}
      ${
      mark.held || root.id !== session.id ? nothing : html`
        <button
          class="plain"
          @click="${() =>
            void this.#command({
              kind: "set-deadline",
              sessionId: root.id,
              at: null,
            })}"
        >Keep going after the reset</button>
      `
    }
    </p>`;
  }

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
    // An ancestor's ask passed on from a pitch or plan below is listed as
    // that one, once (folded-asks.ts).
    const folds = foldedAsks(sessions.map(asksOfYou));
    const alsoAsked = new Map<string, SessionRecord[]>();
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
      const folded = folds.get(session.id);
      const ownAsk = folded && this.#sessions.has(folded)
        ? { ...session, asks: false }
        : session;
      if (ownAsk !== session && session.asks) {
        alsoAsked.set(folded!, [...(alsoAsked.get(folded!) ?? []), session]);
      }
      if (
        (waitsOnYou(ownAsk, this.#heldCount(session)) &&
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
    // A quick pass's freeze: only what Needs you listed at its start.
    const frozen = visibleNeeds(this.#pass, needsYou);
    const heldBack = frozen.heldBack;
    needsYou.splice(0, needsYou.length, ...frozen.shown);
    if (this.#pass) {
      const seen = noteSeen(this.#pass, needsYou.map((each) => each.id));
      if (seen !== this.#pass) this.#storePass(seen);
    }
    // Spare-quota offers with something to start: one quiet line each.
    const offers = (this.#description?.spareOffers ?? []).filter((offer) =>
      offer.picks.length > 0
    );
    const parkedCount =
      sessions.filter((session) => session.parked && !session.archived).length;
    // A repository's home heads its project's rows where the rows are
    // grouped by project and it has a group; else it is listed above them.
    const homes = this.#homes();
    const grouped = new Set(
      this.#railView.group === "project" ? roots.map((root) => root.group) : [],
    );
    const homesInGroups = homes.filter((home) => grouped.has(home.repo));
    const homesAbove = homes.filter((home) => !grouped.has(home.repo));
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
      // helm holds its next turn (a drain, a demo): said, not a bare Idle.
      const statusLabel = session.held
        ? HELD_WHY[session.held].short
        : STATUS_LABEL[session.status];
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
        each.archived ? null : this.#needs(each) || each.status === "waiting" ||
            asksOfYou(each).asks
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
                  (child.held
                    ? HELD_WHY[child.held].short
                    : STATUS_LABEL[child.status]),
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
                      : session.held
                      ? HELD_WHY[session.held].text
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
                          class="parked-mark ${session.wait.limit ||
                              session.wait.network
                            ? "limit"
                            : ""}"
                          title="${session.wait.limit || session.wait.network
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
                      : nothing}${this.#resetMark(session)}${session.parked &&
                        session.parkedUntil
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
                      : session.held
                      ? html`<span class="held-status" title="${
                        HELD_WHY[session.held].text
                      }">${statusLabel}</span>`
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
                  ${load ? loadChip(load) : nothing}
                  ${quietChip(this.#quiet, session.id)}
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
        <header
          class="${this.#instance.color ? "instance-colored" : ""}"
          style="${this.#instance.color
            ? `--instance: ${this.#instance.color}`
            : ""}"
        >
          ${brand(this.#instance)}
          <span
            class="link ${this.#connected ? "up" : "down"}"
            title="${this.#connected ? "Connected" : "Reconnecting"}"
          ></span>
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
          ${this.#browserHoldPill()}
          ${this.#headerMore()}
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
        ${this.#passStrip()} ${this.#quietBanner()} ${this
          .#checkoutBanner()} ${this.#cliBanners()} ${this.#updateBanner()}
        ${this.#redCiCards()}
        <div class="groups">
          ${orchestrators.length > 0
            ? html`<section class="pinned">${
              // Fixed, not by activity: the orchestrator, then the gardener.
              [...orchestrators].sort((a, b) =>
                Number(a.role === "claims") - Number(b.role === "claims")
              ).map((session) => row(session))}</section>`
            : nothing}
          ${needsYou.length > 0 || parkedCount > 0 || offers.length > 0 ||
              heldBack > 0 || this.#idleSweep.rows.length > 0
            ? html`
              <section class="needs-you">
                <h2>Needs you</h2>
                ${this.#sweepItem()}
                ${offers.map((offer) => this.#offerItem(offer))}
                ${needsYou.map((session) =>
                  this.#needsItem(session, alsoAsked.get(session.id) ?? [])
                )}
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
                ${heldBack > 0
                  ? html`
                    <p class="quick-pass-held" title="Held back by the quick pass">
                      ${heldBack} new, after this pass
                    </p>
                  `
                  : nothing}
              </section>
            `
            : nothing}
          ${this.#awaitingGroup()}
          ${answers.length > 0
            ? html`
              <section class="needs-you answers">
                <h2>Answers</h2>
                ${answers.map((session) => this.#needsItem(session))}
              </section>
            `
            : nothing}
          ${this.#teamSections(teamed, row)}
          ${homesAbove.length > 0
            ? html`<section class="homes">${
              homesAbove.map((home) => this.#homeRow(home))
            }</section>`
            : nothing}
          ${roots.length > 0 ? this.#railViewControl() : nothing}
          ${this.#railSections(roots, spawned, row, homesInGroups)}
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
          ${((limits) =>
            html`${remoteCpuView(limits)} ${cpuLineView(limits)} ${
              keepAwakeView(
                limits,
              )
            } ${limitsView(limits)}`)(this.#limitsCtx())}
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
  /** Runs the idle sweep now, from the menu, and says what came of it. */
  #tidy(): void {
    void this.#command({ kind: "idle-sweep", action: "run" }, "idle-sweep")
      .then((receipt) => {
        if (receipt.status !== "succeeded") return;
        this.#note(sweepResult(this.#idleSweep));
        if (this.#idleSweep.rows.length > 0) this.#sweepOpen = true;
        this.requestUpdate();
      });
  }

  /**
   * The idle sweep's one item in Needs you (docs/idle-sweep.md): what it
   * archived and nudged, each with Undo, and the sessions it asks about,
   * each with Archive anyway and Keep. Only those asks make it wait on the
   * user; Clear puts it away.
   */
  /**
   * "Waiting on others": messages the user sent for an agent, whose reply
   * is not passed back yet (awaiting.ts). Folded; no count, no chime.
   */
  #awaitingGroup(open = this.#awaitingOpen): TemplateResult | typeof nothing {
    const busy = (row: AwaitingRow) => `awaiting:${row.session.id}:${row.seq}`;
    return awaitingView(awaitingRows(this.#sessions.values()), {
      open,
      toggle: () => {
        this.#awaitingOpen = !this.#awaitingOpen;
        this.requestUpdate();
      },
      busy: (row) => this.#busy.has(busy(row)),
      pass: (row, reply) => this.#passReply(row, reply, busy(row)),
      dismiss: (row) =>
        void this.#command({
          kind: "awaiting-reply",
          sessionId: row.session.id,
          seq: row.seq,
          why: "dismissed",
        }, busy(row)),
    });
  }

  /**
   * Passes on the reply to a message the user sent for a session, as the
   * draft card's box does, and takes it off "Waiting on others".
   */
  async #passReply(
    row: AwaitingRow,
    reply: string,
    busy: string,
  ): Promise<boolean> {
    const sent = await this.#tell(row.session, replyText(row, reply), busy);
    if (sent) {
      await this.#command({
        kind: "awaiting-reply",
        sessionId: row.session.id,
        seq: row.seq,
        why: "replied",
      }, busy);
      this.#note(`Passed ${row.to}'s reply to ${row.session.title}`);
    }
    return sent;
  }

  #sweepItem(): TemplateResult | typeof nothing {
    const status = this.#idleSweep;
    const headline = sweepHeadline(status);
    if (!headline) return nothing;
    const waiting = sweepWaiting(status);
    const answer = (
      action: "undo" | "archive" | "keep" | "clear",
      target?: string,
    ) =>
      void this.#command(
        { kind: "idle-sweep", action, ...(target ? { target } : {}) },
        `idle-sweep:${target ?? action}`,
      );
    const busy = (key: string) => this.#busy.has(`idle-sweep:${key}`);
    const { asks, rest } = sweepSections(status);
    // With nothing to answer, the rest is the whole item: show it.
    const restOpen = this.#sweepRestOpen || asks.length === 0;
    return html`
      <div class="session-entry needs-entry idle-sweep">
        <div class="rail-line">
          <button
            class="plain session-row needs-item sweep-head"
            aria-expanded="${this.#sweepOpen}"
            title="What helm's idle sweep did with sessions idle for a day or more"
            @click="${() => {
              this.#sweepOpen = !this.#sweepOpen;
              this.requestUpdate();
            }}"
          >
            <span class="dot ${waiting ? "asks" : "spare"}"></span>
            <span class="session-title">${headline}</span>
          </button>
        </div>
        ${this.#sweepOpen
          ? html`
            <ul class="sweep-rows">
              ${asks.map((row) =>
                html`
                  <li class="sweep-ask">
                    <a class="sweep-title" href="#/s/${row.sessionId}"
                      title="Open ${row.title}"
                    >${row.title}</a>
                    <div class="sweep-reason">${row.line}</div>
                    <div class="sweep-actions">
                      <button
                        class="pill"
                        ?disabled="${busy(row.sessionId)}"
                        @click="${() => answer("archive", row.sessionId)}"
                      >Archive anyway</button>
                      <button
                        class="pill"
                        ?disabled="${busy(row.sessionId)}"
                        title="Leave it; the sweep does not ask again until it moves"
                        @click="${() => answer("keep", row.sessionId)}"
                      >Keep</button>
                    </div>
                  </li>
                `
              )}
              ${rest.length === 0 ? nothing : html`
                <li class="sweep-fold">
                  <button
                    class="plain small flush"
                    aria-expanded="${restOpen}"
                    @click="${() => {
                      this.#sweepRestOpen = !this.#sweepRestOpen;
                      this.requestUpdate();
                    }}"
                  >${sweepRestLabel(rest)} · ${restOpen
                    ? "hide"
                    : "show"}</button>
                </li>
                ${restOpen
                  ? rest.map((row) =>
                    html`
                      <li class="sweep-row ${row.state}">
                        <a href="#/s/${row.sessionId}" title="${row.title}"
                        >${row.title}</a>
                        <span class="sweep-line" title="${rowLabel(row)}: ${row
                          .line}"
                        >${row.action === "archived" && row.state === "open"
                          ? row.line
                          : `${rowLabel(row)} · ${row.line}`}</span>
                        ${row.state === "open" && row.action === "archived"
                          ? html`
                            <button
                              class="plain small"
                              ?disabled="${busy(row.sessionId)}"
                              title="Bring it back; the sweep leaves it until it moves"
                              @click="${() => answer("undo", row.sessionId)}"
                            >Undo</button>
                          `
                          : nothing}
                      </li>
                    `
                  )
                  : nothing}
              `}
              <li class="sweep-foot">
                ${status.deferred > 0
                  ? html`<span>${status.deferred} more next sweep</span>`
                  : nothing}
                <button
                  class="pill"
                  ?disabled="${busy("clear")}"
                  title="Put this away. Asks not answered are left until they move."
                  @click="${() => answer("clear")}"
                >Clear</button>
              </li>
            </ul>
          `
          : nothing}
      </div>
    `;
  }

  #offerItem(offer: SpareOffer): TemplateResult {
    const until = clockWithDay(offer.resetsAt);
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
  #needsItem(
    session: SessionRecord,
    /** Sessions above whose ask folds into this one's pitch or plan. */
    also: SessionRecord[] = [],
  ): TemplateResult {
    const held = this.#heldCount(session);
    const needs = this.#needs(session);
    const tone = this.#toneOf(session);
    const ready = session.phase?.answer?.ready ?? 1;
    const answerReady = answerPending(session) && tone !== "asks";
    const toneLabel = answerUnread(session) && tone === "unread"
      ? "New answer"
      : answerReady
      ? ready > 1 ? `${ready} answers ready` : "answer ready"
      : tone === "asks"
      ? asksLabel(session) ?? TONE_LABEL[tone]
      : TONE_LABEL[tone];
    // The session it is under, if it is a sub-session: its parent, as near
    // as is in view (the root would say "in the orchestrator" of nearly
    // every one). The whole path is in the tooltip and on its overview.
    const parent = this.#shownParent(session);
    // Sessions above that passed its pitch on, other than the parent shown.
    const others = also.filter((each) => each.id !== parent?.id);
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
    const passed = locked(this.#pass, session.id);
    return html`
      <div class="session-entry needs-entry">
        <div class="rail-line ${this.#menuFor === key ? "menu-open" : ""}">
          <a
            class="session-row needs-item ${mark} ${passed ? "passed" : ""}"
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
              <span class="session-meta">${passed
                ? html`<span class="needs quiet">Answered this pass</span>`
                : needs
                ? html`<span class="needs">${needsView(needs, false)}</span>`
                : html`<span class="needs ${
                  answerReady && toneLabel?.endsWith("ready") ? "quiet" : ""
                }">${
                  toneLabel ??
                    STATUS_LABEL[session.status]
                }</span>`}${parent
                ? html`<span class="needs-in"> · ${
                  also.some((each) => each.id === parent.id)
                    ? "also asked by"
                    : "in"
                } ${parent.title}</span>`
                : nothing}${others.length > 0
                ? html`<span class="needs-also"> · also asked by ${
                  others.map((each) => each.title).join(", ")
                }</span>`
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
                  class="bare subagent-row ${mark} ${node.cleared
                    ? "cleared"
                    : ""}"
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
    const pause = pauseAtResetItems(
      session,
      resetChoices(this.#limits, session.profile, Date.now()),
      (ms) => clockWithDay(ms),
      (window) =>
        void this.#command(
          window
            ? {
              kind: "set-deadline",
              sessionId: session.id,
              at: null,
              reset: window,
            }
            : { kind: "set-deadline", sessionId: session.id, at: null },
        ),
    );
    if (pause.length > 0) items.push({ kind: "separator" }, ...pause);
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
        class="text-link flush link-button"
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
    // Its repository's home is listed only while it is not archived.
    const home = this.#homes().find((each) => each.session.id === session.id);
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
      }${home ? `. The home of ${repoName(home.repo)} went with it` : ""}`,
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

  /** What the limits area (limits-view.ts) reads, and how it acts. */
  #limitsCtx(): LimitsCtx {
    return {
      description: this.#description,
      limits: this.#limits,
      sessions: this.#sessions,
      load: this.#load,
      keepAwake: this.#keepAwake,
      remoteCpu: this.#remoteCpu,
      usageLevel: this.#usage.level,
      showingReserve: this.#showingReserve.has("usage"),
      openQueues: this.#openQueues,
      confirmingReset: this.#confirmingReset,
      busy: this.#busy,
      resets: (profile) => this.#description?.resets?.[profile] ?? null,
      askReset: (ask) => {
        // One key for each time the confirm step opens: a second click on
        // it, or a retry, is the same attempt to the provider.
        this.#confirmingReset = ask && { ...ask, key: crypto.randomUUID() };
        this.requestUpdate();
      },
      useReset: () => void this.#useReset(),
      resumeAll: (profile) =>
        void this.#command(
          { kind: "resume-limit-queue", profile },
          `resume-all:${profile}`,
        ),
      login: this.#login,
      isReserve: (profile) => this.#isReserve(profile),
      isPaused: (profile) => this.#isPaused(profile),
      profileName: (profile) => this.#profileName(profile),
      accountLabel: (profile) => this.#accountLabel(profile),
      accountTitle: (profile) => this.#accountTitle(profile),
      providerOf: (id) => this.#providerOf(id),
      showUsage: (level) => {
        this.#usage.set(level);
        this.requestUpdate();
      },
      toggleReserve: (show) => this.#toggleReserve("usage", show),
      toggleQueue: (profile) => {
        if (this.#openQueues.has(profile)) this.#openQueues.delete(profile);
        else this.#openQueues.add(profile);
        this.requestUpdate();
      },
      openSpend: () => this.#openSpend(),
      openRunning: () => this.#openRunning(),
      setPaused: (profile, paused) => this.#setPaused(profile, paused),
      checkProfile: (profile) => void this.#checkProfile(profile),
      spendSpare: (profile) =>
        void this.#command(
          { kind: "spend-spare", profile },
          `spend:${profile}`,
        ),
      revealSpare: (run) => this.#revealSpare(run),
      moveQueued: (id, action) =>
        void this.#command(
          { kind: "wait", sessionId: id, action },
          `wait:${id}`,
        ),
      lookIntoCpu: (prompt) => void this.#lookIntoCpu(prompt),
    };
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

  /** Spends the reset the user just confirmed, and says what came of it. */
  async #useReset(): Promise<void> {
    const ask = this.#confirmingReset;
    if (!ask) return;
    const receipt = await this.#command(
      {
        kind: "use-reset",
        profile: ask.profile,
        offerId: ask.offerId,
        key: ask.key,
      },
      `reset:${ask.profile}`,
    );
    if (this.#confirmingReset === ask) this.#confirmingReset = null;
    this.requestUpdate();
    if (receipt.status !== "succeeded") return;
    const result = receipt.result as
      | { outcome?: string; resumed?: number }
      | undefined;
    const name = this.#profileName(ask.profile);
    if (result?.outcome === "reset") {
      const resumed = result.resumed ?? 0;
      this.#note(
        `Reset used on ${name}.${
          resumed > 0
            ? ` ${resumed} paused session${resumed === 1 ? "" : "s"} resuming.`
            : ""
        }`,
      );
    } else if (result?.outcome === "nothingToReset") {
      this.#note(`${name} had nothing to reset: the reset was not used.`);
    } else {
      this.#note(`That reset on ${name} was already gone.`);
    }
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

  /** A provider this helm offers, by id; the first when the id is none. */
  #providerOf(id: string | null | undefined): ProviderDescription | undefined {
    const providers = this.#description?.providers ?? [];
    return providers.find((provider) => provider.id === id) ?? providers[0];
  }

  /** What the new-session area reads of the page, and the actions it offers. */
  #newSessionCtx(): NewSessionCtx {
    return {
      description: this.#description,
      sessions: this.#sessions,
      busy: this.#busy,
      newProvider: this.#newProvider,
      newProfile: this.#newProfile,
      showingReserve: this.#showingReserve,
      otherFolder: this.#otherFolder,
      folderNote: this.#folderNote,
      folderSuggestions: this.#folderSuggestions,
      choosingFolder: this.#choosingFolder,
      directoryAsked: this.#directoryAsked,
      directoryAnswered: this.#directoryAnswered,
      directory: this.#directory,
      onThisMachine: this.#onThisMachine,
      routed: this.#routed,
      routeTitle: this.#routeTitle,
      formKey: this.#formKey,
      newFiles: this.#newFiles,
      draft: (key) => this.#drafts.get(key),
      lastDirectory: () =>
        readLastDirectory(
          browserStorage(),
          this.#description?.directoryAliases,
        ),
      providerOf: (id) => this.#providerOf(id),
      pickProfile: (provider) => this.#pickProfile(provider),
      pickedTemplate: () => this.#pickedTemplate(),
      editedSuggestion: () => this.#editedSuggestion(),
      directoryFor: (cwd) => this.#directoryFor(cwd),
      isReserve: (profile) => this.#isReserve(profile),
      isPaused: (profile) => this.#isPaused(profile),
      accountLabel: (profile) => this.#accountLabel(profile),
      profileTone: (profile) => this.#profileTone(profile),
      modelTone: (model, models) => this.#modelTone(model, models),
      topTier: (model, models) => this.#topTier(model, models),
      profileOptions: (profiles, where, keep, option) =>
        this.#profileOptions(profiles, where, keep, option),
      limitsCtx: () => this.#limitsCtx(),
      target: (into) => this.#target(into),
      refresh: () => this.requestUpdate(),
      askDirectory: (cwd) => this.#askDirectory(cwd),
      toggleReserve: (where, show) => this.#toggleReserve(where, show),
      setProfile: (profile) => {
        this.#newProfile = profile;
        this.requestUpdate();
      },
      setModel: (model) => {
        this.#drafts.set("new:model", model);
        this.requestUpdate();
      },
      pickProvider: (id) => {
        this.#newProvider = this.#providerOf(id)?.id ?? null;
        this.#drafts.set("new:provider", id);
        const saved = this.#drafts.get(`new:profile:${id}`);
        this.#newProfile = typeof saved === "string" ? saved : null;
        this.requestUpdate();
      },
      start: (event) => void this.#start(event),
      close: () => {
        this.#showNew = false;
        this.requestUpdate();
      },
      routeNews: () => void this.#routeNews(),
      clearRoute: () => {
        this.#clearRoute();
        this.requestUpdate();
      },
      clearRouteTitle: () => {
        this.#routeTitle = null;
        this.requestUpdate();
      },
      startRouted: (proposed, related, go) =>
        void this.#startRouted(proposed, related, go),
      continueThere: (session) => void this.#continueThere(session),
      pickTemplate: (id) => this.#pickTemplate(id),
      useTemplate: async (id) => {
        this.#pickTemplate(id);
        await this.updateComplete;
        const box = this.querySelector<HTMLTextAreaElement>(
          ".new-session textarea[name=prompt]",
        );
        box?.focus();
        box?.setSelectionRange(box.value.length, box.value.length);
      },
      saveTemplate: () => void this.#saveTemplate(),
      deleteTemplate: (template) => void this.#deleteTemplate(template),
      makeTemplate: () => void this.#makeTemplate(),
      openAdvanced: (field) => {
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
      },
      suggestTemplates: () =>
        void this.#command({ kind: "suggest-templates" }, "suggest"),
      acceptSuggestion: (suggestion) => void this.#acceptSuggestion(suggestion),
      editSuggestion: (suggestion) => this.#editSuggestion(suggestion),
      dismissSuggestion: (suggestion) =>
        void this.#command(
          { kind: "dismiss-suggestion", suggestionId: suggestion.id },
          `suggestion:${suggestion.id}`,
        ),
      pickFolder: (value) => {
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
      },
      typeFolder: (cwd) => {
        // Stays a path to type even when it names a listed folder.
        this.#otherFolder = true;
        if (this.#folderNote) {
          this.#folderNote = null;
          this.requestUpdate();
        }
        this.#askDirectory(cwd);
      },
      chooseFolder: (cwd) => {
        this.#choosingFolder = true;
        this.#connection.send({
          type: "choose-folder",
          ...(cwd.trim() ? { near: cwd.trim() } : {}),
        });
        this.requestUpdate();
      },
      useFolder: (dir) => this.#useFolder(dir),
      setRepoWorktree: async (repoRoot, on, busy) => {
        const receipt = await this.#command(
          { kind: "set-repo-worktree", repoRoot, worktree: on },
          busy,
        );
        if (receipt.status === "succeeded" && this.#directory) {
          this.#directory = { ...this.#directory, worktreeDefault: on };
          this.requestUpdate();
        }
      },
    };
  }

  /** The template the new-session form was last given, if it is still saved. */
  #pickedTemplate(): SessionTemplate | null {
    const id = this.#drafts.get("new:template");
    return this.#description?.templates.find((each) => each.id === id) ??
      null;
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
        : this.#pickProfile(provider)?.profile ?? provider.defaultProfile);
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

  /** The colour of a session's dot in the sidebar: see `attention.ts`. */
  #toneOf(session: SessionRecord) {
    const needs = this.#needs(session);
    return rowTone(
      // What waits on its agent's answer to the user is not amber.
      asksOfYou(session),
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
   * Watches the open session's open answers, as cards on its overview and
   * as their messages in its Chat tab: one seen long enough acknowledges
   * itself.
   */
  #watchAnswers(): void {
    const targets = new Map<Element, string>();
    const id = this.#currentId;
    const answers = id ? this.#overviews.get(id)?.answers ?? [] : [];
    // In Chat, an answer is the agent's last words up to its turn's end
    // (its `seq` may be the turn end itself, which carries the words).
    const said = [
      ...this.querySelectorAll<HTMLElement>(
        '.item.md[data-quote-who="agent"][data-quote-seq]',
      ),
    ];
    for (const answer of answers) {
      const key = `${id}:${answer.end}`;
      if (this.#seenAnswers.has(key)) continue;
      for (
        const element of this.querySelectorAll(
          `.answer-card[data-answer-end="${answer.end}"]`,
        )
      ) targets.set(element, key);
      const words = said.findLast((element) =>
        Number(element.dataset.quoteSeq) <= answer.end
      );
      if (words) targets.set(words, key);
    }
    // And what it said unprompted that they have not read: the card, or in
    // Chat its turn's last words.
    const replies = id ? this.#overviews.get(id)?.replies ?? [] : [];
    for (const reply of replies) {
      if (!reply.unread || reply.end <= 0) continue;
      const key = `${id}:${reply.end}`;
      for (
        const element of this.querySelectorAll(
          `.ov-card.latest[data-reply-end="${reply.end}"]`,
        )
      ) targets.set(element, key);
      const words = said.findLast((element) =>
        Number(element.dataset.quoteSeq) <= reply.end
      );
      if (words) targets.set(words, key);
    }
    this.#seenWatcher.watch(targets);
    this.#unreadPill();
  }

  /** The open overview's unread words that are not on screen now. */
  #unreadOff(): HTMLElement[] {
    const pane = this.querySelector<HTMLElement>(".pane.session .overview");
    if (!pane || pane.offsetParent === null) return [];
    const box = pane.getBoundingClientRect();
    return [
      ...pane.querySelectorAll<HTMLElement>(
        ".answer-card:not(.seen), .ov-card.latest.unread",
      ),
    ].filter((card) => {
      const rect = card.getBoundingClientRect();
      return rect.top > box.bottom - 40 || rect.bottom < box.top + 20;
    });
  }

  /**
   * Shows the pill over the overview's foot while words the user has not
   * read are off screen, so a tall card above never hides that they are
   * there. Set on the element: nothing is drawn again.
   */
  #unreadPill(): void {
    const pill = this.querySelector<HTMLElement>(
      ".pane.session .overview .unread-pill",
    );
    if (!pill) return;
    const off = this.#unreadOff();
    pill.classList.toggle("show", off.length > 0);
    pill.textContent = off.length > 1
      ? `${off.length} unread replies ↓`
      : "Unread reply ↓";
  }

  /** An answer was seen: acknowledged as Got it does, its card kept. */
  #answerSeen(key: string): void {
    const at = key.lastIndexOf(":");
    const sessionId = key.slice(0, at);
    const end = Number(key.slice(at + 1));
    if (sessionId !== this.#currentId) return;
    const overview = this.#overviews.get(sessionId);
    const answer = overview?.answers?.find((each) => each.end === end);
    if (!answer && !overview?.replies?.some((each) => each.end === end)) {
      return;
    }
    // An answer's card stays, marked seen, until they leave the session.
    if (answer) this.#seenAnswers.set(key, answer);
    this.requestUpdate();
    this.#command(
      { kind: "ack-answer", sessionId, answer: end },
      `ack-answer:${end}`,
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
    return needsOf({
      held: this.#held,
      heldCount: (each) => this.#heldCount(each),
      isPaused: (profile) => this.#isPaused(profile),
    }, session);
  }

  /** What the Needs you cards read of the page, and the actions they offer. */
  #decisionsCtx(): DecisionsCtx {
    return {
      description: this.#description,
      sessions: this.#sessions,
      held: this.#held,
      overviews: this.#overviews,
      currentId: this.#currentId,
      transcript: this.#transcript,
      busy: this.#busy,
      overviewOpen: this.#overviewOpen,
      expandedHeld: this.#expandedHeld,
      sendEdits: this.#sendEdits,
      sendOpen: this.#sendOpen,
      sendEditing: this.#sendEditing,
      heldCount: (session) => this.#heldCount(session),
      isPaused: (profile) => this.#isPaused(profile),
      profileName: (profile) => this.#profileName(profile),
      replyFiles: (key) => this.#replyFiles(key),
      draft: (key) => this.#drafts.get(key),
      setDraft: (key, value) => this.#drafts.set(key, value),
      panelGo: (panel, stack) => this.#panelGo(panel, stack),
      panelRefresh: (panel) => ({
        reloads: this.#panelReloads.get(panel.id) ?? 0,
        updated: this.#refreshPlan(
          panel,
          this.querySelector<HTMLIFrameElement>(
            `.open-panel iframe[data-panel="${CSS.escape(panel.id)}"]`,
          ),
        ) === "ask",
      }),
      panelReload: (panel) => this.#panelReload(panel),
      alwaysAllow: (act) => this.#alwaysAllow(act),
      refresh: () => this.requestUpdate(),
      toggleOpen: (key) => {
        if (!this.#overviewOpen.delete(key)) this.#overviewOpen.add(key);
        this.requestUpdate();
      },
      toggleHeld: (key) => {
        if (!this.#expandedHeld.delete(key)) this.#expandedHeld.add(key);
        this.requestUpdate();
      },
      setSendEdit: (key, value) => {
        if (value === undefined) this.#sendEdits.delete(key);
        else this.#sendEdits.set(key, value);
      },
      toggleSendOpen: (key) => {
        if (!this.#sendOpen.delete(key)) this.#sendOpen.add(key);
        this.requestUpdate();
      },
      toggleSendEditing: (key) => {
        const editing = this.#sendEditing.has(key);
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
      },
      forgetSend: (key) => {
        this.#sendEdits.delete(key);
        this.#sendOpen.delete(key);
        this.#sendEditing.delete(key);
      },
      command: (command, busy) => this.#command(command, busy),
      tell: (session, text, busy, quoted, files, quick, answersApproval) =>
        this.#tell(
          session,
          text,
          busy,
          quoted,
          files,
          quick,
          answersApproval,
        ),
      archive: (session, busy) => this.#archive(session, true, busy),
      setRead: (session, state) => this.#setRead(session, state),
      note: (message) => this.#note(message),
      setView: (sessionId, view) => this.#setView(sessionId, view),
      approve: (sessionId, mark) => this.#approve(sessionId, mark),
      pushBack: (sessionId, mark, text, files) =>
        this.#decideWith(sessionId, mark, "revise", text, files),
      approveWith: (sessionId, mark, text, files) =>
        this.#decideWith(sessionId, mark, "approve", text, files),
      answer: (act, decision, card, always) =>
        this.#answer(act, decision, card, always),
      panels: this.#panels,
      compact: this.#compact.matches,
      panelSend: (panel, card) => this.#panelSend(panel, card),
      pressSend: (id) => {
        this.#sendPressed = { id, at: Date.now() };
      },
      closePanel: (panel) => {
        // A home is the repository's page, not a passing panel: asked first,
        // so a stray tap on a phone does not take it away.
        if (
          panel.home &&
          !confirm(
            `Close the home of ${repoName(panel.home.repo)}? Its agent is ` +
              "told, and can open a new one; the home's page offers to " +
              "bring this one back while there is none.",
          )
        ) return;
        void this.#command({
          kind: "panel-close",
          sessionId: panel.sessionId,
          panelId: panel.id,
        }, panel.id);
      },
    };
  }

  /**
   * On an open pull request's row: the user's go for merging it, given
   * ahead or answering the agent's card (`land-allow.ts`), or, once given,
   * "allowed to land" and a way to take it back.
   */
  #landControl(
    session: SessionRecord,
    pull: PullSummary,
    pulls: PullSummary[],
  ): TemplateResult | typeof nothing {
    if (pull.state !== "open" && pull.state !== "draft") return nothing;
    const key = `${pull.repo.toLowerCase()}#${pull.number}`;
    const allowed = session.landAllowed?.includes(key) ?? false;
    const busy = `land:${session.id}:${key}`;
    const send = (allow: boolean) => () =>
      void this.#command({
        kind: "allow-land",
        sessionId: session.id,
        repo: pull.repo,
        number: pull.number,
        allow,
        sole: pulls.filter((each) => each.number === pull.number).length === 1,
      }, busy);
    return allowed
      ? html`
        <span class="badge good" title="You gave your go for merging it"
        >allowed to land</span><button
          class="plain small land-control"
          title="Take back your go for merging it"
          ?disabled="${this.#busy.has(busy)}"
          @click="${send(false)}"
        >Take back</button>
      `
      : html`
        <button
          class="plain small land-control"
          title="Give your go for merging this pull request, and only this: its agent is told, and its card for the merge, if any, is approved"
          ?disabled="${this.#busy.has(busy)}"
          @click="${send(true)}"
        >Allow to land</button>
      `;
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
    /**
     * Sent from a standing Approve card, which it answers: true, or the
     * card's seq when the session may have several.
     */
    answersApproval: boolean | number | number[] = false,
  ): Promise<boolean> {
    // Several cards at once, from a paged card of decisions: the newest is
    // the one it answers, the rest go with it.
    const seqs = Array.isArray(answersApproval) ? answersApproval : [];
    if (Array.isArray(answersApproval)) {
      answersApproval = seqs.length ? Math.max(...seqs) : false;
    }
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
      ...(answersApproval !== false ? { answersApproval: true } : {}),
      ...(typeof answersApproval === "number"
        ? { approvalSeq: answersApproval }
        : {}),
      ...(seqs.length > 1
        ? { approvalSeqs: seqs.filter((seq) => seq !== answersApproval) }
        : {}),
      ...(flagged ? { flagged: true } : {}),
      ...(quoted
        ? { comments: forHelm([{ ...quoted, who: "agent", text: "" }]) }
        : {}),
    }, busy);
    return receipt.status === "succeeded";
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
   * Decides on a mark with the user's words, from its card: Approve with
   * notes, or Push back. One command, so helm writes the decision before
   * the words reach the agent, and frames them as it; a version replaced
   * meanwhile refuses it, and the words stay in the box.
   */
  async #decideWith(
    sessionId: string,
    mark: OverviewMark,
    verdict: "approve" | "revise",
    text: string,
    files: Attachment[] = [],
  ): Promise<boolean> {
    // A decision on the card, not a question: no answer card.
    const receipt = await this.#command({
      kind: "prompt",
      sessionId,
      text,
      ...(files.length > 0 ? { files: sentFiles(files) } : {}),
      quick: true,
      decides: { mark: mark.seq, verdict },
    }, `decide:${mark.seq}`);
    return receipt.status === "succeeded";
  }

  /** Each repository's home, as the sidebar lists them. */
  #homes(): Home<SessionRecord>[] {
    return homesOf(
      [...this.#panels.values()].flat(),
      (id) => this.#sessions.get(id),
    );
  }

  /** A repository's home, as a page. */
  #homeView(repo: string): TemplateResult {
    return homePage(
      repo,
      this.#homes().find((home) => home.repo === repo),
      (panel) =>
        openPanelCardView(this.#decisionsCtx(), panel, undefined, true),
      (id) => this.#sessions.get(id),
      Date.now(),
      {
        busy: this.#busy.has(`home-reopen:${repo}`),
        run: () =>
          void this.#command(
            { kind: "home-reopen", repo },
            `home-reopen:${repo}`,
          ),
      },
    );
  }

  /** Sends what an open panel gave, with the human's words, if any. */
  async #panelSend(panel: OpenPanel, card: HTMLElement): Promise<void> {
    const box = card.querySelector<HTMLInputElement>(".held-note");
    // What the card shows, never what the page says after the press.
    const plan = this.#planSend(panel.id, box?.value);
    if (plan.kind === "refuse") {
      this.#fail(plan.why);
      return;
    }
    const { data, note } = plan;
    const page = currentPage(
      panel,
      navStack(this.#drafts.get(panelNav(panel.id))),
    );
    const receipt = await this.#command({
      kind: "panel-send",
      sessionId: panel.sessionId,
      panelId: panel.id,
      ...(data !== undefined ? { data } : {}),
      note,
      // Which page of a live panel it is sent from.
      ...(page !== undefined && page !== panel.live?.entry ? { page } : {}),
    }, panel.id);
    if (receipt.status === "succeeded") {
      // The page's answer stands until the page changes it: it is marked
      // as sent, and can be sent again.
      const key = panelDraft(panel.id);
      const shown = parseShown(this.#drafts.get(key));
      if (shown && data !== undefined && shown.offer.data === data) {
        // An auto value Send took along has gone: its wait ends.
        if (shown.auto) this.#autoWaits.cancel(panel.id);
        this.#drafts.set(
          key,
          JSON.stringify({
            ...shown,
            sent: true,
            ...(shown.auto ? { auto: "sent" } : {}),
          }),
        );
      }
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

  #startRename(opener: RenameOpener): void {
    this.#renaming = true;
    this.#renameOpener = opener;
    this.requestUpdate();
    this.updateComplete.then(() =>
      this.querySelector<HTMLInputElement>(".rename")?.select()
    );
  }

  /**
   * The everyday profile the new-session form starts on (`chooseProfile`).
   * When the model the form would run there (the one chosen in it, else
   * the default) is top tier, that model's own weekly limit counts too.
   */
  #pickProfile(provider: ProviderDescription): ProfilePick | null {
    const pick = (topTier: boolean) =>
      chooseProfile(
        provider.profiles,
        this.#limits,
        (each) => this.#isReserve(each) || this.#isPaused(each),
        { preferred: provider.defaultProfile, login: this.#login, topTier },
      );
    const first = pick(false);
    if (!first) return null;
    const models = this.#description?.models[first.profile] ?? [];
    const model = formModel(models, this.#drafts.get("new:model")).id;
    // Every account refusing that model: the form still shows one.
    return this.#topTier(model, models) ? pick(true) ?? first : first;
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
    const panels = steeringPanels(this.#decisionsCtx(), session);
    const home = this.#homes().find((each) => each.session.id === session.id);
    const needs = this.#needs(session);
    const active = session.status === "working" || session.status === "waiting";
    const attachments = this.#chatAttachments(session.id);
    const command = (command: NewCommand) => () => this.#command(command);
    const view = this.#viewChoice.of(session.id);
    // Answered once in this quick pass: its cards and composer wait.
    const passLocked = locked(this.#pass, session.id);
    const rename = (event: Event, end: RenameEnd) => {
      // Taking the field off the page blurs it too, after Enter or Escape
      // ended it.
      if (!this.#renaming) return;
      const input = event.currentTarget as HTMLInputElement;
      this.#renaming = false;
      this.#drafts.clear(`rename:${session.id}`);
      const title = renameResult(
        this.#renameOpener,
        end,
        input.value,
        session.title,
      );
      if (title) {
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
                @blur="${(event: Event) => rename(event, "blur")}"
                @keydown="${(event: KeyboardEvent) => {
                  if (event.key === "Enter") rename(event, "enter");
                  if (event.key === "Escape") rename(event, "escape");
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
                @click="${() => this.#startRename("pointer")}"
                @keydown="${(event: KeyboardEvent) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    this.#startRename("pointer");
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
                  class="plain flush needs"
                  title="Show what it is asking"
                  @click="${this.#showHeld}"
                >${needsView(needs)}</button>
              `
              : session.held
              ? html`<span title="${HELD_WHY[session.held].text}">${
                HELD_WHY[session.held].short
              }</span>`
              : html`<span>${STATUS_LABEL[session.status]}</span>`}
            ${session.status === "working" || session.status === "waiting"
              ? html`
                <button
                  class="pill parked-chip"
                  title="Stop its turn now, then give it your message"
                  @click="${() => this.#openInterrupt(session.id)}"
                >Interrupt…</button>
              `
              : nothing}
            ${session.parked
              ? html`
                <button
                  class="pill parked-chip"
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
                  class="pill parked-chip"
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
            ${contextView(
              session,
            )} ${((load) => load ? loadChip(load) : nothing)(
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
        ${this.#passStrip()} ${this.#quietBanner()} ${this
          .#checkoutBanner()} ${this.#cliBanners()} ${this.#updateBanner()}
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
        ${session.overage === "held"
          ? overageCard(this.#decisionsCtx(), session)
          : nothing}
        ${passLocked ? answeredLine() : nothing}
        ${view === "chat"
          ? this.#passLock(
            passLocked,
            decisionCards(this.#decisionsCtx(), session, view),
          )
          : nothing}
        ${home && view === "chat"
          ? html`
            <a class="home-link" href="${homeHash(home.repo)}">
              <span aria-hidden="true">⌂</span>
              Home of ${repoName(home.repo)}: ${home.panel.title}
              <span class="muted">updated ${ago(home.panel.updatedAt)}</span>
            </a>
          `
          : nothing}
        ${(held.length > 0 || panels.length > 0) && view === "chat"
          ? html`
            <div class="held-list ${passLocked ? "pass-locked" : ""}"
              ?inert="${passLocked}">${held.map((act) =>
                heldCardView(this.#decisionsCtx(), act)
              )}${panels}</div>
          `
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
                    class="danger stop"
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
              class="composer ${passLocked ? "pass-locked" : ""}"
              ?inert="${passLocked}"
              @dragover="${dropTarget}"
              @drop="${(event: DragEvent) =>
                dropped(event, this.#target(attachments))}"
              @pointerdown="${keepTyping}"
              @mousedown="${keepTyping}"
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
                    class="danger stop"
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

  /** The overview's answer pager for a session: what it shows, and moves. */
  #answerPager(id: string): AnswerPager {
    const state = this.#answerPages.get(id);
    const at = state?.at ?? null;
    const ask = (before?: number) => {
      if (!this.#connected) return;
      this.#connection.send({
        type: "answers",
        sessionId: id,
        ...(before !== undefined ? { before } : {}),
      });
    };
    return {
      at,
      total: state?.total ?? 0,
      entry: at === null ? null : state?.entries.get(at) ?? null,
      loading: state?.loading ?? false,
      show: () => {
        // Always the newest page: answers may have come since it closed.
        this.#answerPages.set(id, {
          entries: new Map(),
          total: 0,
          at: null,
          loading: true,
        });
        ask();
        this.requestUpdate();
      },
      close: () => {
        this.#answerPages.delete(id);
        this.requestUpdate();
      },
      go: (index) => {
        if (!state || index < 0 || index >= state.total) return;
        state.at = index;
        if (!state.entries.has(index) && !state.loading) {
          // Pages load newest first: the one before the oldest loaded.
          const oldest = Math.min(...state.entries.keys());
          const end = state.entries.get(oldest)?.end;
          state.loading = true;
          ask(end);
        }
        this.requestUpdate();
      },
    };
  }

  /**
   * The overview: what the session is doing, its pitch, its family's work
   * and what waits on the user. In the chat view, on a wide window, it stays
   * behind the transcript's drawer, so held acts are drawn there instead.
   */
  /** Its overview, with the answers seen during this visit put back. */
  #withSeen(id: string): SessionOverview | null {
    const overview = this.#overviews.get(id);
    if (!overview) return null;
    const open = overview.answers ?? [];
    const kept = [...this.#seenAnswers].flatMap(([key, answer]) =>
      key.startsWith(`${id}:`) && !open.some((each) => each.end === answer.end)
        ? [answer]
        : []
    );
    if (kept.length === 0) return overview;
    return {
      ...overview,
      answers: [...open, ...kept].sort((a, b) => a.end - b.end),
    };
  }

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
      overview: this.#withSeen(id),
      seen: new Set(
        [...this.#seenAnswers.keys()].flatMap((key) =>
          key.startsWith(`${id}:`) ? [Number(key.slice(id.length + 1))] : []
        ),
      ),
      showUnread: () =>
        this.#unreadOff()[0]?.scrollIntoView({
          behavior: "smooth",
          block: "start",
        }),
      dropSeen: (end) => {
        this.#seenAnswers.delete(`${id}:${end}`);
        this.requestUpdate();
      },
      sessions: this.#sessions,
      held: (each) =>
        view === "chat" && each === id ? [] : this.#held.get(each) ?? [],
      heldCard: (act) => heldCardView(this.#decisionsCtx(), act),
      panels: view === "chat"
        ? []
        : steeringPanels(this.#decisionsCtx(), session),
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
        this.#decideWith(id, mark, "revise", text, files),
      approveWith: (mark, text, files) =>
        this.#decideWith(id, mark, "approve", text, files),
      replyFiles: (key) => this.#replyFiles(key),
      decisions: view === "overview"
        ? this.#passLock(
          locked(this.#pass, session.id),
          decisionCards(this.#decisionsCtx(), session, view),
        )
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
      pager: this.#answerPager(id),
      ackAnswer: (end, all = false) =>
        this.#command(
          {
            kind: "ack-answer",
            sessionId: id,
            answer: end,
            ...(all ? { all: true } : {}),
          },
          all ? "ack-answer:all" : `ack-answer:${end}`,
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
      openChat: () => this.#setView(id, "chat"),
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
      redirectBurn: (sessionId) => {
        const busy = `burn:${sessionId}`;
        if (this.#busy.has(busy)) return;
        this.#command({ kind: "redirect-burn", sessionId }, busy);
      },
      burnAnswered: (sessionId, detail) =>
        this.#burnAnswered.get(`${sessionId}\n${detail}`) ?? null,
      busy: (key) => this.#busy.has(key),
    });
  }

  /** The HTML panel's page, if one is open for the session on show. */
  #htmlPanelShown(): HtmlPanelRequest | null {
    const panel = this.#htmlPanel;
    return panel && panel.session === this.#currentId ? panel : null;
  }

  /**
   * An agent's HTML page beside its session, in a frame sandboxed to an
   * opaque origin, as its own headers sandbox it too (`LOCAL_FILE_CSP`).
   */
  #htmlPanelView(panel: HtmlPanelRequest): TemplateResult {
    const name = panel.title ?? panel.path.split("/").at(-1)!;
    return html`
      <aside class="html-panel" aria-label="Page ${name}">
        <header>
          <h2 title="${panel.path}">${name}</h2>
          ${panel.versions
            ? html`
              <select
                class="artifact-version"
                aria-label="Version"
                title="Its versions: switch to see an earlier one"
                @change="${(event: Event) => {
                  const chosen = panel.versions![
                    (event.target as HTMLSelectElement).selectedIndex
                  ];
                  if (!chosen) return;
                  this.#htmlPanel = {
                    ...panel,
                    href: chosen.href,
                    version: chosen.id,
                  };
                  this.requestUpdate();
                }}"
              >
                ${panel.versions.map((each) =>
                  html`<option ?selected="${
                    each.id ===
                      (panel.version ?? null)
                  }">${each.label}</option>`
                )}
              </select>
            `
            : nothing}
          <a
            class="icon-button"
            href="${panel.href}"
            target="_blank"
            rel="noopener noreferrer"
            title="Open in a new tab"
            aria-label="Open in a new tab"
          >${icon("external")}</a>
          <button
            class="icon-button"
            title="Reload"
            aria-label="Reload"
            @click="${(event: Event) => {
              const frame = (event.currentTarget as HTMLElement)
                .closest(".html-panel")?.querySelector("iframe");
              if (frame) frame.src = panel.href;
            }}"
          >${icon("refresh")}</button>
          <button
            class="icon-button"
            title="Close (Esc)"
            aria-label="Close"
            @click="${() => {
              this.#htmlPanel = null;
              this.requestUpdate();
            }}"
          >${icon("x")}</button>
        </header>
        <iframe
          src="${panel.href}"
          sandbox="allow-scripts"
          referrerpolicy="no-referrer"
          title="${name}"
          ?data-viewer="${panel.themed === true}"
        ></iframe>
      </aside>
    `;
  }

  /**
   * The open session's artifacts in its rail, asked for again (after a
   * short wait) once its log has moved since they were last asked for.
   */
  #artifactsView(session: SessionRecord): TemplateResult {
    this.#wantArtifacts(session);
    const shown = this.#htmlPanel?.session === session.id
      ? this.#htmlPanel.artifact
      : undefined;
    return artifactsSection(this.#artifacts.get(session.id), {
      all: this.#artifactsAll.has(session.id),
      showAll: () => {
        this.#artifactsAll.add(session.id);
        this.requestUpdate();
      },
      open: (artifact) => this.#openArtifact(session.id, artifact),
      versions: (artifact) => this.#openArtifact(session.id, artifact, true),
      goTo: (seq) => this.#goToMessage(session.id, seq),
      ago,
      ...(shown ? { showing: shown } : {}),
    });
  }

  #wantArtifacts(session: SessionRecord): void {
    if (!this.#connected) return;
    if (this.#artifactsAsked.get(session.id) === session.lastSeq) return;
    const first = !this.#artifacts.has(session.id);
    if (this.#artifactsTimer !== null && !first) return;
    const ask = () => {
      this.#artifactsTimer = null;
      const current = this.#currentId === null
        ? undefined
        : this.#sessions.get(this.#currentId);
      if (!current || !this.#connected) return;
      this.#artifactsAsked.set(current.id, current.lastSeq);
      this.#connection.send({ type: "artifacts", sessionId: current.id });
    };
    if (first) {
      if (this.#artifactsTimer !== null) clearTimeout(this.#artifactsTimer);
      this.#artifactsTimer = null;
      queueMicrotask(ask);
      this.#artifactsAsked.set(session.id, session.lastSeq);
      return;
    }
    this.#artifactsTimer = setTimeout(ask, 1500);
  }

  /** Opens an artifact again where it first opened. */
  #openArtifact(
    sessionId: string,
    artifact: SessionArtifact,
    versions = false,
  ): void {
    // An open panel's row goes to its card, unless its versions are asked.
    const toCard = artifact.kind === "panel" &&
      artifact.panelStatus === "open" && !versions;
    const view = toCard ? undefined : artifactView(sessionId, artifact, ago);
    if (view) {
      this.#htmlPanel = { ...view, artifact: artifact.key };
      this.requestUpdate();
      return;
    }
    // An open panel: its card is in the session's chat and overview.
    const find = () =>
      this.querySelector<HTMLElement>(
        `[data-open-panel="${CSS.escape(artifact.panelId ?? "")}"]`,
      );
    const reveal = (card: HTMLElement) => {
      if (innerWidth < RAIL_BESIDE_MIN_WIDTH && this.#detailsRail.open) {
        this.#detailsRail.toggle();
        this.requestUpdate();
      }
      card.scrollIntoView({ block: "start", behavior: "smooth" });
      flash(card);
    };
    const card = find();
    if (card) return reveal(card);
    this.#setView(sessionId, "chat");
    this.updateComplete.then(() => {
      const later = find();
      if (later) reveal(later);
    });
  }

  /** Shows a message of the open session in its chat, and flashes it. */
  #goToMessage(sessionId: string, seq: number): void {
    const find = () =>
      this.querySelector<HTMLElement>(
        `helm-transcript [data-quote-seq="${seq}"]`,
      );
    const reveal = (found: HTMLElement | null) => {
      if (!found) {
        this.#note(
          "That message is further back than the chat has loaded: " +
            "scroll up to load it.",
        );
        return;
      }
      if (innerWidth < RAIL_BESIDE_MIN_WIDTH && this.#detailsRail.open) {
        this.#detailsRail.toggle();
        this.requestUpdate();
      }
      found.scrollIntoView({ block: "center", behavior: "smooth" });
      flash(found);
    };
    const found = find();
    if (found) return reveal(found);
    this.#setView(sessionId, "chat");
    this.updateComplete.then(() => requestAnimationFrame(() => reveal(find())));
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
            ${this.#landControl(session, pull, details?.pulls ?? [])}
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
                <button class="plain flush needs" @click="${this.#showHeld}">
                  ${needsView(needs)}
                </button>
              `
              : session.held
              ? HELD_WHY[session.held].text
              : STATUS_LABEL[session.status]}
            ${held > 0
              ? html`<span class="held-count" title="Held acts">${held}</span>`
              : nothing}
          </p>
          ${session.statusDetail
            ? html`<p class="muted">${session.statusDetail}</p>`
            : nothing}
          ${this.#resetLine(session)}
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

        ${this.#artifactsView(session)}

        ${contextSection(session)} ${this.#redCiOffLine(session)}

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
            <dt>Session ID</dt>
            <dd class="session-id">
              <span class="mono" title="${session.id}">${session.id}</span>
              ${plainCopyButton(session.id, "id-copy")}
            </dd>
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
                class="bare subagent-row ${rowMark(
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
              class="danger stop"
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
    dismissKeyboard(box);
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
    this.#watchAnswers();
    this.#markVisit();
    for (
      const field of this.querySelectorAll<HTMLElement>("[data-draft]")
    ) {
      if (!this.#drafts.fill(field as unknown as DraftField)) continue;
      if (field.matches(".composer textarea")) {
        this.#autosize(field as HTMLTextAreaElement);
      } else if (field.matches(".new-session textarea")) {
        autosize(field as HTMLTextAreaElement, formFieldMax());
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
      main.tail = session
        ? archiveLine(this.#decisionsCtx(), session)
        : nothing;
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
      : this.#homeRepo
      ? "home"
      : this.#showBrowser
      ? "browser"
      : this.#showDashboard
      ? "dashboard"
      : this.#showNew
      ? "new"
      : "list";
    const htmlPanel = this.#htmlPanelShown();
    const details = session !== undefined && this.#detailsRail.open &&
      !htmlPanel;
    const passUp = this.#passUp();
    if (passUp) {
      // The card takes focus, so Enter is Done and nothing behind is typed in.
      this.updateComplete.then(() => {
        const card = this.querySelector<HTMLElement>(".quick-pass-card");
        if (card && !card.contains(document.activeElement)) {
          card.querySelector<HTMLButtonElement>("button.primary")?.focus();
        }
      });
    }
    return html`
      ${this.#reconnecting()}
      <div class="app showing-${showing} ${details
        ? "with-details"
        : ""} ${htmlPanel ? "with-html-panel" : ""}"
        ?inert="${passUp}">
        ${this.#sidebar()}
        ${session
          ? html`${this.#sessionView(session)}${
            htmlPanel
              ? this.#htmlPanelView(htmlPanel)
              : details
              ? this.#detailsView(session)
              : nothing
          }`
          : this.#showClaims
          ? this.#claimsPane.render()
          : this.#showDreams
          ? this.#dreamsPane.render(this.#description?.dreams ?? [], {
            spares: spares(this.#limitsCtx()),
            runs: this.#description?.spareRuns ?? [],
            auto: this.#description?.spareAuto ?? false,
            offers: this.#description?.spareOffers ?? [],
            never: this.#description?.spareOfferNever ?? [],
            name: (profile) => shortProfile(profile),
            open: (sessionId) => location.hash = `#/s/${sessionId}`,
            now: Date.now(),
          })
          : this.#homeRepo
          ? this.#homeView(this.#homeRepo)
          : this.#showBrowser
          ? html`
            <helm-browser-view></helm-browser-view>
          `
          : this.#showDashboard
          ? this.#dashboard()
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
          ? newSessionView(this.#newSessionCtx())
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
          .#indicatorKeyPanel()} ${this
          .#interruptPanel()} ${this.#archiveFamilyPanel()} ${this
          .#dirDialogPanel()} ${this.#showHelp ? this.#helpPanel() : nothing}
        ${this.#instanceSheet
          ? instanceSheet(this.#instance, {
            close: () => {
              this.#instanceSheet = false;
              this.requestUpdate();
            },
            save: (identity) => {
              this.#instanceSheet = false;
              this.requestUpdate();
              void this.#command({
                kind: "set-instance",
                name: identity.name ?? null,
                mark: identity.mark ?? null,
                color: identity.color ?? null,
              });
            },
          })
          : nothing}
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
          ? html`
            <div class="toast" role="alert">
              <span class="toast-text">${this.#error}</span>
              <button
                class="plain nudge-close"
                aria-label="Dismiss"
                title="Dismiss"
                @click="${() => {
                  clearTimeout(this.#errorTimer);
                  this.#error = null;
                  this.requestUpdate();
                }}"
              >${icon("x")}</button>
            </div>
          `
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
        ${this.#passSheet
          ? quickPassSheet(this.#needingNow().length, {
            close: () => {
              this.#passSheet = false;
              this.requestUpdate();
            },
            start: (options) => {
              this.#passSheet = false;
              this.#passConfirming = false;
              this.#setPass(
                startPass(options, this.#needingNow(), Date.now()),
              );
            },
          })
          : nothing}
      </div>
      ${passUp && this.#pass
        ? timesUpCard(this.#pass, this.#passHeldBack(), {
          confirming: this.#passConfirming,
          done: () => this.#endPass("Quick pass done"),
          ask: () => {
            this.#passConfirming = true;
            this.requestUpdate();
          },
          cancel: () => {
            this.#passConfirming = false;
            this.requestUpdate();
          },
          keepGoing: () => {
            this.#passConfirming = false;
            if (this.#pass) this.#setPass(keepGoing(this.#pass, Date.now()));
          },
        })
        : nothing}
    `;
  }

  // Quick pass (quick-pass.ts, docs/quick-pass.md)

  /** Whether a quick pass is on and its time is up. */
  #passUp(): boolean {
    return this.#pass !== null && timeUp(this.#pass, Date.now());
  }

  /** Keeps the pass in this browser, without drawing the page again. */
  #storePass(pass: QuickPass | null): void {
    this.#pass = pass;
    const value = writePass(pass);
    try {
      if (value === null) localStorage.removeItem(QUICK_PASS_KEY);
      else localStorage.setItem(QUICK_PASS_KEY, value);
    } catch {
      // Storage refused: the pass lasts as long as the page.
    }
  }

  #setPass(pass: QuickPass | null): void {
    this.#storePass(pass);
    this.requestUpdate();
  }

  /** Ends the pass, saying what the user got through. */
  #endPass(said: string): void {
    const pass = this.#pass;
    this.#passConfirming = false;
    this.#setPass(null);
    if (pass) this.#note(`${said}: ${tallyLine(pass)}.`);
  }

  /** The ⋯ menu's and ⇧Q's: the dialog, or End, which asks first. */
  #toggleQuickPass(): void {
    if (this.#pass) {
      const strip = this.querySelector<QuickPassStrip>(
        "helm-quick-pass-strip:not([hidden])",
      );
      if (strip) strip.askEnd();
      else this.#endPass("Quick pass ended");
      return;
    }
    this.#passSheet = true;
    this.requestUpdate();
  }

  /**
   * The dashboard (dashboard-view.ts): Needs you as the sidebar lists it,
   * each with its cards to answer here, and the rest of the page's state.
   */
  #dashboard(): TemplateResult {
    const now = Date.now();
    const needing = this.#needingNow();
    const ctx = this.#decisionsCtx();
    const needs: DashboardNeed[] = needing.flatMap((id) => {
      const session = this.#sessions.get(id);
      if (!session) return [];
      const held = this.#held.get(id) ?? [];
      const panels = steeringPanels(ctx, session);
      const decisions = decisionCards(ctx, session, "dashboard");
      const cards = session.overage === "held" || decisions !== nothing ||
          held.length > 0 || panels.length > 0
        ? html`${
          session.overage === "held" ? overageCard(ctx, session) : nothing
        }${decisions}${
          held.length > 0 || panels.length > 0
            ? html`<div class="held-list">${
              held.map((act) => heldCardView(ctx, act))
            }${panels}</div>`
            : nothing
        }`
        : nothing;
      return [{
        session,
        item: this.#needsItem(session),
        cards,
        open: this.#dashOpen.has(id),
      }];
    });
    const limits = this.#limitsCtx();
    return dashboardView({
      now,
      connected: this.#connected,
      needs,
      toggle: (id) => {
        if (!this.#dashOpen.delete(id)) this.#dashOpen.add(id);
        this.requestUpdate();
      },
      banners:
        html`${this.#quietBanner()} ${this.#checkoutBanner()} ${this.#cliBanners()} ${this.#updateBanner()} ${this.#redCiCards()}`,
      awaiting: this.#awaitingGroup(true),
      working: workingSessions(this.#sessions.values()),
      boards: boardSessions(this.#sessions.values()),
      recent: recentSessions(this.#sessions.values(), new Set(needing), now),
      health: html`${remoteCpuView(limits)} ${cpuLineView(limits)} ${
        keepAwakeView(limits)
      } ${limitsView(limits)}`,
      wake: this.#screenWake.state,
      close: () => location.hash = "",
    });
  }

  /** The sessions Needs you lists now: what a pass's freeze keeps. */
  #needingNow(): string[] {
    return [...this.#sessions.values()].filter((session) =>
      !session.archived &&
      ((waitsOnYou(session, this.#heldCount(session)) &&
        this.#grace.settled(session.id)) || answerPending(session))
    ).map((session) => session.id);
  }

  /** How many wait on the user that the pass holds back. */
  #passHeldBack(): number {
    return visibleNeeds(
      this.#pass,
      this.#needingNow().map((id) => ({ id })),
    ).heldBack;
  }

  /** The countdown under the header, while a pass is on. */
  #passStrip(): TemplateResult {
    return html`<helm-quick-pass-strip .state="${{
      pass: this.#pass,
      end: () => this.#endPass("Quick pass ended"),
      expired: () => this.requestUpdate(),
    }}"></helm-quick-pass-strip>`;
  }

  /** Cards a pass has locked: greyed, and taking no input. */
  #passLock(
    on: boolean,
    cards: TemplateResult | typeof nothing,
  ): TemplateResult | typeof nothing {
    return on && cards !== nothing
      ? html`<div class="pass-locked-wrap" inert>${cards}</div>`
      : cards;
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

/**
 * What a report about the page's fit needs beyond its size: the part of it
 * that shows (short while a keyboard is up), the insets the phone keeps
 * clear, and whether it runs from the Home Screen. Empty where all is plain.
 */
function screenFacts(): string {
  const facts: string[] = [];
  const view = globalThis.visualViewport;
  if (view && Math.abs(view.height - innerHeight) > 1) {
    facts.push(
      `showing ${Math.round(view.height)} from ${Math.round(view.offsetTop)}`,
    );
  }
  const probe = document.createElement("div");
  probe.style.cssText = "position:fixed;visibility:hidden;" +
    "padding:env(safe-area-inset-top) env(safe-area-inset-right) " +
    "env(safe-area-inset-bottom) env(safe-area-inset-left)";
  document.body.append(probe);
  const s = getComputedStyle(probe);
  const insets = [s.paddingTop, s.paddingRight, s.paddingBottom, s.paddingLeft]
    .map((v) => Math.round(parseFloat(v) || 0));
  probe.remove();
  if (insets.some((v) => v)) facts.push(`insets ${insets.join(" ")}`);
  if (matchMedia("(display-mode: standalone)").matches) {
    facts.push("home screen");
  }
  if (document.documentElement.dataset.softKeyboard !== undefined) {
    facts.push("keyboard up");
  }
  return facts.length ? `, ${facts.join(", ")}` : "";
}
