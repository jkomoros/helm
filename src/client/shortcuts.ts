/**
 * The page's keyboard shortcuts: one table, and the pure logic that reads
 * it. The key handler in `app.ts`, the `?` list and (later) the keycaps on
 * buttons and menus all come from `SHORTCUTS`, so they cannot drift apart.
 * See docs/keyboard-shortcuts.md.
 *
 * Gmail's way: single keys without modifiers, and `g` then a letter to jump.
 * Nothing fires while typing except Esc (leave the box, draft kept) and
 * ⌘↵ (send, handled in `keys.ts`). Any key held with ⌘, Ctrl or Alt goes
 * to the browser untouched.
 */

/**
 * Where a shortcut works. `page`: anywhere not typing. `session`: while a
 * session is open. `claims`: while Claims shows Next, where its keys win
 * over the page's (`j`/`k` move between cards, not sessions). `typing`: in
 * a text box; listed in help, handled by the box itself or the Esc chain,
 * never by `match`. A ⌘ chord that works even while typing (⌘K) is
 * `typing` too: `match` leaves every ⌘ key alone, and its own check
 * handles it.
 */
export type Scope = "page" | "session" | "claims" | "typing";

export type Group =
  | "Getting around"
  | "This session"
  | "Claims"
  | "Writing"
  | "App";

/** The order groups are listed in help. */
export const GROUPS: readonly Group[] = [
  "Getting around",
  "This session",
  "Claims",
  "Writing",
  "App",
];

export interface Shortcut {
  id: string;
  /** One key, or a sequence (`["g", "c"]`), each as `event.key` gives it. */
  keys: readonly string[];
  label: string;
  group: Group;
  scope: Scope;
}

export const SHORTCUTS = [
  // Getting around
  {
    id: "switch",
    keys: ["Mod", "k"],
    label: "Find a session by name and open it",
    group: "Getting around",
    scope: "typing",
  },
  {
    id: "route",
    keys: ["Mod", "j"],
    label: "Route what happened: send it to its session, or start one",
    group: "Getting around",
    scope: "typing",
  },
  {
    id: "next-session",
    keys: ["j"],
    label: "Next session",
    group: "Getting around",
    scope: "page",
  },
  {
    id: "previous-session",
    keys: ["k"],
    label: "Previous session",
    group: "Getting around",
    scope: "page",
  },
  {
    id: "next-needs",
    keys: ["n"],
    label: "Next session for you: needs you, then unread",
    group: "Getting around",
    scope: "page",
  },
  {
    id: "history-back",
    keys: ["["],
    label: "Back to the session viewed before",
    group: "Getting around",
    scope: "page",
  },
  {
    id: "history-forward",
    keys: ["]"],
    label: "Forward again through sessions viewed",
    group: "Getting around",
    scope: "page",
  },
  {
    id: "open-row",
    keys: ["o"],
    label: "Open the focused row",
    group: "Getting around",
    scope: "page",
  },
  {
    id: "go-needs",
    keys: ["g", "n"],
    label: "Go to Needs you",
    group: "Getting around",
    scope: "page",
  },
  {
    id: "go-list",
    keys: ["g", "l"],
    label: "Back to the list",
    group: "Getting around",
    scope: "page",
  },
  {
    id: "go-claims",
    keys: ["g", "c"],
    label: "Go to Claims",
    group: "Getting around",
    scope: "page",
  },
  {
    id: "go-dashboard",
    keys: ["g", "d"],
    label: "Dashboard: what needs you, what is working",
    group: "Getting around",
    scope: "page",
  },
  {
    id: "go-overview",
    keys: ["g", "o"],
    label: "Go to Overview",
    group: "Getting around",
    scope: "session",
  },
  {
    id: "go-chat",
    keys: ["g", "t"],
    label: "Go to Chat",
    group: "Getting around",
    scope: "session",
  },
  {
    id: "go-orchestrator",
    keys: ["g", "h"],
    label: "Go to the orchestrator",
    group: "Getting around",
    scope: "page",
  },
  {
    id: "go-parent",
    keys: ["g", "p"],
    label: "Go to the parent session",
    group: "Getting around",
    scope: "session",
  },
  {
    id: "go-usage",
    keys: ["g", "u"],
    label: "Go to Usage",
    group: "Getting around",
    scope: "page",
  },
  {
    id: "go-running",
    keys: ["g", "r"],
    label: "Running: see and stop what is running",
    group: "Getting around",
    scope: "page",
  },
  {
    id: "go-archived",
    keys: ["g", "a"],
    label: "Show / hide archived",
    group: "Getting around",
    scope: "page",
  },
  {
    id: "cycle-grouping",
    keys: ["G"],
    label: "Group the list by state, by project, or not",
    group: "Getting around",
    scope: "page",
  },
  {
    id: "unfold-row",
    keys: ["ArrowRight"],
    label: "Unfold the focused row's sub-agents",
    group: "Getting around",
    scope: "page",
  },
  {
    id: "fold-row",
    keys: ["ArrowLeft"],
    label: "Fold the focused row's sub-agents",
    group: "Getting around",
    scope: "page",
  },
  // This session
  {
    id: "reply",
    keys: ["r"],
    label: "Reply",
    group: "This session",
    scope: "session",
  },
  {
    id: "quote",
    keys: ["q"],
    label: "Add the selected words to your message",
    group: "This session",
    scope: "session",
  },
  {
    id: "archive",
    keys: ["e"],
    label: "Archive / unarchive",
    group: "This session",
    scope: "session",
  },
  {
    id: "park",
    keys: ["b"],
    label: "Park and go to the next for you / unpark",
    group: "This session",
    scope: "session",
  },
  {
    id: "park-for",
    keys: ["B"],
    label: "Park for a while…",
    group: "This session",
    scope: "session",
  },
  {
    id: "undo",
    keys: ["z"],
    label: "Undo",
    group: "This session",
    scope: "page",
  },
  {
    id: "menu",
    keys: ["."],
    label: "All actions…",
    group: "This session",
    scope: "session",
  },
  {
    id: "rename",
    keys: ["t"],
    label: "Rename",
    group: "This session",
    scope: "session",
  },
  {
    id: "toggle-view",
    keys: ["v"],
    label: "Overview / Chat",
    group: "This session",
    scope: "session",
  },
  {
    id: "details",
    keys: ["i"],
    label: "Details",
    group: "This session",
    scope: "session",
  },
  {
    id: "toggle-unread",
    keys: ["u"],
    label: "Mark unread / read",
    group: "This session",
    scope: "session",
  },
  {
    id: "mark-done",
    keys: ["D"],
    label: "Mark done",
    group: "This session",
    scope: "session",
  },
  {
    id: "stop",
    keys: ["S"],
    label: "Stop the turn",
    group: "This session",
    scope: "session",
  },
  {
    id: "move",
    keys: ["m"],
    label: "Move to account…",
    group: "This session",
    scope: "session",
  },
  {
    id: "fold",
    keys: [";"],
    label: "Fold / unfold its sub-agents",
    group: "This session",
    scope: "session",
  },
  // The decision card that asks the user something: its buttons carry
  // these keys, and only while it shows. An open question has neither.
  {
    id: "answer-yes",
    keys: ["y"],
    label: "Answer what it asks: Yes, Done, Approve or Archive",
    group: "This session",
    scope: "session",
  },
  {
    id: "answer-no",
    keys: ["x"],
    label: "Answer what it asks: No, or Stop waiting",
    group: "This session",
    scope: "session",
  },
  // The overview's answer cards: Got it on the oldest, the one read first.
  {
    id: "ack-answer",
    keys: ["a"],
    label: "Got it: acknowledge the oldest answer on the overview",
    group: "This session",
    scope: "session",
  },
  // Claims, on Next: the card shown is the one they act on.
  {
    id: "claims-yes",
    keys: ["y"],
    label: "Yes: the card's main answer",
    group: "Claims",
    scope: "claims",
  },
  {
    id: "claims-no",
    keys: ["x"],
    label: "No",
    group: "Claims",
    scope: "claims",
  },
  {
    id: "claims-next",
    keys: ["j"],
    label: "Skip to the next card; at a round's end, the next five",
    group: "Claims",
    scope: "claims",
  },
  {
    id: "claims-previous",
    keys: ["k"],
    label: "The card before",
    group: "Claims",
    scope: "claims",
  },
  {
    id: "claims-note",
    keys: ["r"],
    label: "Say more about the card",
    group: "Claims",
    scope: "claims",
  },
  // Writing
  {
    id: "send",
    keys: ["Mod", "Enter"],
    label: "Send",
    group: "Writing",
    scope: "typing",
  },
  {
    id: "send-flagged",
    keys: ["Mod", "Shift", "Enter"],
    label: "Send, and tell me when it is answered",
    group: "Writing",
    scope: "typing",
  },
  {
    id: "leave-box",
    keys: ["Escape"],
    label: "Leave the box, draft kept",
    group: "Writing",
    scope: "typing",
  },
  // App
  {
    id: "new-session",
    keys: ["c"],
    label: "New session",
    group: "App",
    scope: "page",
  },
  {
    id: "feedback",
    keys: ["f"],
    label: "Feedback",
    group: "App",
    scope: "page",
  },
  {
    id: "sounds",
    keys: ["M"],
    label: "Sounds on / off",
    group: "App",
    scope: "page",
  },
  {
    id: "quick-pass",
    keys: ["Q"],
    label: "Quick pass: a few timed minutes on Needs you",
    group: "App",
    scope: "page",
  },
  {
    id: "close",
    keys: ["Escape"],
    label: "Close the topmost thing",
    group: "App",
    scope: "typing",
  },
  {
    id: "help",
    keys: ["?"],
    label: "This help",
    group: "App",
    scope: "page",
  },
] as const satisfies readonly Shortcut[];

type Entry = (typeof SHORTCUTS)[number];

/** Every shortcut's id. */
export type AnyShortcutId = Entry["id"];

/** The shortcuts the page binds a handler to: those `match` can return. */
export type ShortcutId = Extract<
  Entry,
  { scope: "page" | "session" | "claims" }
>["id"];

/** A sequence waits this long for its second key. */
export const SEQUENCE_MS = 1500;

/** What the handler knows of where the page stands. */
export interface KeyState {
  /** The first key of a sequence pressed, and when, if one waits. */
  pending: { key: string; at: number } | null;
  /** Focus is in a text box. */
  typing: boolean;
  /** Which scopes are active; `page` always is. */
  scopes: ReadonlySet<Scope>;
  now: number;
}

/** The fields of a keydown `match` reads, so a test can pass a plain object. */
export interface KeyPress {
  key: string;
  code: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  isComposing: boolean;
  repeat: boolean;
  keyCode?: number;
}

export type Match =
  | { run: ShortcutId }
  | { pending: string }
  | { escape: true }
  | null;

/**
 * The key as the table names it. A layout without Latin letters (Cyrillic,
 * Greek, Hebrew…) gives the letter at the same place on a QWERTY board, as
 * Gmail does; any other layout's own character is kept, so `?` is wherever
 * the user types `?`.
 */
export function keyName(press: Pick<KeyPress, "key" | "code">): string {
  const { key, code } = press;
  if (key.length === 1 && /\p{L}/u.test(key) && !/[a-z]/i.test(key)) {
    const letter = /^Key([A-Z])$/.exec(code)?.[1];
    if (letter) {
      return key === key.toLowerCase() ? letter.toLowerCase() : letter;
    }
  }
  return key;
}

function bound(
  entry: Entry,
): entry is Extract<Entry, { scope: "page" | "session" | "claims" }> {
  return entry.scope !== "typing";
}

/**
 * What a key does, given where focus is and what is pending: run a
 * shortcut, wait for a sequence's second key, walk the Esc chain, or
 * nothing (null), and then the browser has it. A pending sequence ends with
 * whatever key comes next, matched or not.
 */
export function match(state: KeyState, press: KeyPress): Match {
  if (press.isComposing || press.keyCode === 229) return null;
  if (press.ctrlKey || press.metaKey || press.altKey) return null;
  if (press.key === "Escape") return { escape: true };
  if (state.typing) return null;
  const key = keyName(press);
  if (press.repeat && key !== "j" && key !== "k") return null;
  const pending = state.pending && state.now - state.pending.at <= SEQUENCE_MS
    ? state.pending.key
    : null;
  const live = (entry: Entry) =>
    bound(entry) && (entry.scope === "page" || state.scopes.has(entry.scope));
  if (pending) {
    const found = SHORTCUTS.find((entry) =>
      live(entry) && entry.keys.length === 2 && entry.keys[0] === pending &&
      entry.keys[1] === key
    );
    return found && bound(found) ? { run: found.id } : null;
  }
  // A narrower scope's key wins over the page's: Claims' `j` before the
  // sidebar's.
  const single = (entry: Entry) =>
    live(entry) && bound(entry) && entry.keys.length === 1 &&
    entry.keys[0] === key;
  const found =
    SHORTCUTS.find((entry) => single(entry) && entry.scope === "claims") ??
      SHORTCUTS.find(single);
  if (found && bound(found)) return { run: found.id };
  if (SHORTCUTS.some((entry) => live(entry) && entry.keys[0] === key)) {
    return { pending: key };
  }
  return null;
}

/** A key as a keycap shows it. */
export function keyGlyph(key: string, mac: boolean, chord = false): string {
  switch (key) {
    case "Mod":
      return mac ? "⌘" : "Ctrl";
    case "Enter":
      return "↵";
    case "Escape":
      return "Esc";
    case "Shift":
      return "⇧";
    case "ArrowRight":
      return "→";
    case "ArrowLeft":
      return "←";
  }
  // In a chord a letter shows as on the key: ⌘K, not ⌘k.
  if (chord && /^[a-z]$/.test(key)) return key.toUpperCase();
  // A capital letter is the letter with Shift.
  return /^[A-Z]$/.test(key) ? `⇧${key}` : key;
}

/** A shortcut's keys as plain text, such as `g c` or `⌘↵`, for a title. */
export function keycapText(id: AnyShortcutId, mac: boolean): string {
  const entry = SHORTCUTS.find((each) => each.id === id);
  if (!entry) return "";
  const chord = entry.keys[0] === "Mod";
  const glyphs = entry.keys.map((key) => keyGlyph(key, mac, chord));
  // A chord is pressed at once; a sequence one after the other.
  return chord ? glyphs.join("") : glyphs.join(" ");
}

export interface HelpGroup {
  group: Group;
  shortcuts: readonly Entry[];
}

/** The table grouped as help lists it. Labels shared by two keys are kept. */
export function helpGroups(): HelpGroup[] {
  return GROUPS.map((group) => ({
    group,
    shortcuts: SHORTCUTS.filter((entry) => entry.group === group),
  })).filter((each) => each.shortcuts.length > 0);
}

/** One thing Esc can close, from the topmost down. */
export interface EscapeLayer {
  name: string;
  open(): boolean;
  close(): void;
}

/**
 * The order Esc closes things in, topmost first. Context menus and info
 * bubbles handle their own Esc before this, and IME composition never gets
 * here (`match` ignores it).
 */
export const ESCAPE_ORDER = [
  "help",
  "fullscreen-panel",
  "directory-dialog",
  "archive-family-dialog",
  "interrupt-dialog",
  "running",
  "spend",
  "indicator-key",
  "feedback",
  "text-box",
  "subagent",
  "html-panel",
  "details-rail",
  "new-session",
] as const;

export type EscapeLayerName = (typeof ESCAPE_ORDER)[number];

/**
 * Closes the topmost open layer, one per press: `layers` in `ESCAPE_ORDER`.
 * Whether one was closed.
 */
export function escape(
  layers: Record<EscapeLayerName, Omit<EscapeLayer, "name">>,
): boolean {
  for (const name of ESCAPE_ORDER) {
    const layer = layers[name];
    if (layer.open()) {
      layer.close();
      return true;
    }
  }
  return false;
}

/** Text-like input types: focus in one of these is typing. */
const NOT_TYPED = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

/** The part of the focused element `isTyping` reads. */
export interface FocusNode {
  tagName: string;
  type?: string;
  isContentEditable?: boolean;
}

/** Whether focus in `element` means the user is typing. */
export function isTyping(element: FocusNode | null): boolean {
  if (!element) return false;
  const tag = element.tagName.toLowerCase();
  if (tag === "textarea" || tag === "select") return true;
  if (tag === "input") {
    return !NOT_TYPED.has((element.type ?? "text").toLowerCase());
  }
  return element.isContentEditable === true;
}

/**
 * The next or previous of `order` from `current`: the first (or last) when
 * none is current; null past the end, Gmail's way, rather than wrapping.
 */
export function step(
  order: readonly string[],
  current: string | null,
  forward: boolean,
): string | null {
  if (order.length === 0) return null;
  const at = current === null ? -1 : order.indexOf(current);
  if (at === -1) return forward ? order[0] : order[order.length - 1];
  return order[at + (forward ? 1 : -1)] ?? null;
}

/**
 * The next session that needs the user after `current`, wrapping round,
 * so `n` walks the whole list. Null when none does, or only the open one.
 */
export function nextNeeding(
  needing: readonly string[],
  current: string | null,
): string | null {
  const at = current === null ? -1 : needing.indexOf(current);
  const rest = [...needing.slice(at + 1), ...needing.slice(0, at + 1)];
  return rest.find((id) => id !== current) ?? null;
}

/**
 * The queue `n` walks: the sessions that need the user, then the unread
 * ones, each in the sidebar's order, with none listed twice.
 */
export function nextQueue(
  needing: readonly string[],
  unread: readonly string[],
): string[] {
  const seen = new Set(needing);
  return [...needing, ...unread.filter((id) => !seen.has(id))];
}

/** What `n` says when it has nowhere to go: the queue is empty, or only the open session is in it. */
export function caughtUpNote(
  queue: readonly string[],
  current: string | null,
): string {
  return queue.some((id) => id !== current)
    ? ""
    : queue.length === 0
    ? "All caught up."
    : "Nothing else needs you or is unread.";
}

/**
 * Where `b` goes after parking `parked`: the next in `n`'s queue (taken
 * before the park, so the parked one is still in it), wrapping round; null
 * to stay, when nothing else is queued.
 */
export function afterPark(
  queue: readonly string[],
  parked: string,
): string | null {
  return nextNeeding(queue, parked);
}

/** Whether keys are shown as on a Mac: ⌘ rather than Ctrl. */
export function isMacPlatform(platform: string): boolean {
  return /Mac|iPhone|iPad|iPod/.test(platform);
}

/**
 * A control's tooltip with its key, such as `Archive (e)`. The `title`
 * attribute cannot be styled, so the key is plain text.
 */
export function tipText(label: string, id: AnyShortcutId, mac: boolean) {
  const keys = keycapText(id, mac);
  return keys ? `${label} (${keys})` : label;
}

/** Where the first-run tip ("press ? for shortcuts") keeps its state. */
export const NUDGE_KEY = "helm.keys.nudge";

/** The tip shows on at most this many loads, unless dismissed sooner. */
export const NUDGE_TIMES = 3;

/**
 * Whether the first-run tip shows on this load, from what is stored:
 * nothing (never shown), how many times it has shown, or `done` (closed
 * with ✕, or `?` used). With what to store once it shows.
 */
export function nudge(
  stored: string | null,
): { show: false } | { show: true; store: string } {
  if (stored === "done") return { show: false };
  const shown = Number(stored ?? "0");
  if (!Number.isInteger(shown) || shown < 0 || shown >= NUDGE_TIMES) {
    return { show: false };
  }
  return { show: true, store: String(shown + 1) };
}

/**
 * Where `data-keyboard` is remembered: a keyboard has driven this device,
 * so its keycaps show even on a touch screen.
 */
export const KEYBOARD_KEY = "helm.keys.keyboard";

/**
 * How a title's rename field was opened: by a click (or Enter on the
 * focused title), or by the bare `t` shortcut.
 */
export type RenameOpener = "pointer" | "key";

/** How a rename field is left: Enter, focus moving away, or Escape. */
export type RenameEnd = "enter" | "blur" | "escape";

/**
 * The title a rename saves, or null to keep the old one. A field the `t`
 * shortcut opened saves on Enter only: `t` is often the first letter of a
 * sentence typed while focus was not in the composer, and the rest of the
 * sentence lands in the field; clicking into the composer then must not
 * make that fragment the title. A field opened by a click saves on blur
 * too, as a deliberate edit does.
 */
export function renameResult(
  opener: RenameOpener,
  end: RenameEnd,
  value: string,
  current: string,
): string | null {
  if (end === "escape") return null;
  if (end === "blur" && opener === "key") return null;
  const title = value.trim();
  return title && title !== current ? title : null;
}
