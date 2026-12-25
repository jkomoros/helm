# Keyboard shortcuts

Phases 1 to 3 are built (`src/client/shortcuts.ts`, `keycaps.ts`); the later
phases are a design. The goal, in the user's words: comprehensive, easy to use
keyboard shortcuts for everything, easy to discover, Gmail as the gold standard
(single keys without modifiers), and a way to escape a text box.

The design comes down to four rules:

1. **Single keys, Gmail's where Gmail has one.** `j`/`k`, `e`, `c`, `r`, `z`,
   `.`, `?`, and `g` then a letter to jump somewhere. `u` marks unread rather
   than going back to the list, as the user marks unread often; `g l` goes back.
2. **Nothing fires while typing.** In a text box only `Esc` and `⌘↵` do
   anything. `Esc` leaves the box with the draft kept.
3. **Focus a card, then act on it.** Anything that approves, denies or decides
   on the user's behalf (a held permission, a question, a pitch, a claim) takes
   two steps: a key that focuses the card, then a key on it. A stray `y` can
   never run a command.
4. **One table.** One registry lists every shortcut. The key handler, the `?`
   overlay, the menu keycaps and the button hints all read it, so they cannot
   drift apart.

## Quick switcher (⌘K)

Built (`src/client/switcher.ts`, ranking in `switch-rank.ts`). ⌘K (Ctrl-K off a
Mac), from anywhere including a text box, or the magnifier in the sidebar header
(for a phone), opens a box over the page. Each word typed must appear in a
session's title, directory, repository, goal or id. Live sessions are listed
first: a title equal to the query, then one starting with it, then one with a
word starting with it, then any other match, ties by most lately active. Once
typing pauses for 300 ms, archived sessions join below an "Archived" divider. ↑
↓ (or Ctrl-N / Ctrl-P) move, ↵ opens, Esc or a press outside closes. The page
already holds every session, archived ones too, so it asks the server nothing.

## Quick router (⌘J; ⌘N in the Mac app)

Built (`src/client/quick-route.ts`, pure part in `quick-route-model.ts`). ⌘J
(Ctrl-J off a Mac) from anywhere, including a text box, or the arrow in the
sidebar header, opens a box over the page. In the Mac app ⌘N opens it too, and
New Window moves to ⇧⌘N; a browser keeps ⌘N for itself and never gives it to the
page. Type or paste what happened (words, a link, a screenshot; files paste,
drop or attach). As the words are typed (a 120 ms pause behind), up to five
sessions they match are listed under the box, from the page alone, with no
server or model call (`localMatches`): the ⌘K switcher's match first, every word
in a session's title, directory, repository, goal or id; failing that, as a
sentence usually does, the sessions sharing a word with it (the word overlap the
router starts from). Links are left out, so a pasted link or screenshot alone
lists nothing. The top row, "Ask the router", is selected: ↵ there asks the
router that the new-session form's "Find its session" uses which session should
hear it, or to propose a new one, a model call. ↓ to a match and ↵ sends it
there at once, files and all, as the user's message. Once the router answers,
its answer replaces the matches: ↑ ↓ choose; ↵ sends it there as the user's
message and opens that session, or moves the words and files to the new-session
form and starts it (or leaves it there, with Edit). Editing the words drops the
answer and brings the matches back: ↵ asks again. Esc closes, and what was typed
and attached stays for next time.

## What exists today

From reading `src/client`:

- `app.ts` has one global `keydown` listener, which handles Escape only. Escape
  closes, in order: the directory dialog, then Feedback, then the sub-agent
  panel, then the details rail (narrow screens only), then the new session form.
- The composer, the sub-agent composer and Feedback send on Return, but only
  with a keyboard. Shift-Return makes a new line, and ⌘/Ctrl-Return always
  sends. The new session prompt starts on ⌘/Ctrl-Return. Another sub-agent is
  making ⌘↵ send everywhere, including the Claims box.
- The rename fields (pane head and sidebar row) take Enter to save and Escape to
  cancel. Opened with a click, leaving the field saves too; opened with `t`, it
  does not.
- A held card (`held-view.ts`) can take focus. Enter on the card allows; Escape
  moves focus to Deny.
- `context-menu.ts` has full arrow-key navigation: ↑ ↓ Home End → ← Enter Space
  Esc Tab. It stops propagation of the keys it handles.
- `info-bubble.ts` closes on Escape.
- The nodes of the claims graph open on Enter.
- Drafts (`drafts.ts`) persist every field with a `data-draft` key on each
  keystroke, so blurring or closing loses nothing.
- There is no search or filter, and no theme setting: the theme follows the
  system through `prefers-color-scheme`.

## Inventory of actions

Every action the page offers, and where it lives now:

| Area              | Actions                                                                                                                                                                                                                                                                                                                        |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Sidebar header    | Feedback, Claims next (when waiting), ⋯ menu (Claims, Sounds, Keyboard shortcuts, Copy link, Open in browser), + New                                                                                                                                                                                                           |
| Sidebar           | Pinned (orchestrator), Needs you, groups by repository, Show/Hide archived, row → open, row ⋯/right-click → session menu, sub-agent fold (count + chevron), dots per folded sub-agent, inline rename                                                                                                                           |
| Session menu      | Open, Open in new tab, Mark read/unread/done, Rename, Stop, Make it a session of your own, Permission mode ▸, Model ▸, Move to account ▸, Move to directory…, Show under ▸, Machines ▸, Clear finished sub-agents, Show/Hide cleared, Copy session ID, Copy working directory, Feedback about this session…, Archive/Unarchive |
| Sub-agent menu    | Open transcript, Open its session, Stop, Make it a session, Show in/Clear from sidebar, Copy description, Copy ID                                                                                                                                                                                                              |
| Session pane head | Sessions (back), Rename, Overview / Chat, Needs (→ shows held card), sub-agent of… (parent), Detach, account, model, mode selects, Archive, Feedback, Details (panel icon, top right)                                                                                                                                          |
| Session body      | Overview sections (expand), pitch/plan Approve / Push back…, "what changed", reviews, pulls refresh; held cards (allow/deny, note, question options, raw input), overage card, decision cards (answers, box, quiet links)                                                                                                      |
| Composer          | Attach, textarea, Stop, Send; sub-agent panel with its own composer and Stop                                                                                                                                                                                                                                                   |
| Banners           | Update / Not yet / Now, checkout alert, ⓘ info bubbles                                                                                                                                                                                                                                                                         |
| Footer            | Usage (expand, per profile detail)                                                                                                                                                                                                                                                                                             |
| New session       | Templates, directory, worktree option, prompt, Start                                                                                                                                                                                                                                                                           |
| Claims            | Tabs (Next, Told, Waiting, Not a claim; More: On record only, Questions, Hotspots, Gone, Gardener, Instructions), Graph/List, per card: Affirm (tell agents) / Affirm outward (record) / Tweak / No, Apply answer, Not worth asking, Take it back, notes, Add claim/link                                                       |
| Overlays          | Feedback (attach, send), directory dialog                                                                                                                                                                                                                                                                                      |

## The shortcut map

`⇧` means Shift. `g c` means press `g`, then `c` within 1.5 s. `⌘` is shown as
Ctrl off a Mac. **Bold** marks the 80/20 set that lands first (phases 1–3).

### Anywhere (not typing)

| Keys      | Does                                                        | Notes                                                   |
| --------- | ----------------------------------------------------------- | ------------------------------------------------------- |
| **`?`**   | Shortcut help                                               | Toggles                                                 |
| **`Esc`** | Close the topmost thing / leave the box                     | See the Esc order below                                 |
| **`c`**   | New session                                                 | Gmail's compose                                         |
| `⇧C`      | New session here                                            | Not bound: `c` already prefills the open session's repo |
| **`/`**   | Filter sessions                                             | New: a filter field at the top of the sidebar (phase 5) |
| `f`       | Feedback                                                    | About the open session, if one is open                  |
| `⇧M`      | Sounds on/off                                               | "Mute"                                                  |
| `⇧Q`      | Quick pass: start one, or end it (asks first)               | docs/quick-pass.md                                      |
| `⇧T`      | Theme: system → light → dark                                | New: a theme setting; until then not bound              |
| `!`       | Press the update banner's primary button (Update, then Now) | Only while the banner offers it                         |

### Moving through sessions

| Keys          | Does                                              | Notes                                                                                                |
| ------------- | ------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| **`j` / `k`** | Open the next / previous session in sidebar order | Visible rows only, sub-agent rows skipped. Like Gmail in conversation view: opening is cheap here    |
| **`n`**       | Next session for you: needs you, then unread      | Walks Needs you, then unread sessions, in sidebar order, and wraps. See docs/parking.md              |
| `[` / `]`     | Back / forward through the sessions viewed        | This tab's trail (sessionStorage, last 50), skipping archived or gone ones. Sessions only, unlike ⌘[ |
| `o` / `↵`     | Open the focused row                              | When a row has keyboard focus (Tab, `g l`)                                                           |
| `→` / `←`     | Unfold / fold the focused row's sub-agents        | Tree keys, on a focused row                                                                          |
| `;`           | Fold / unfold the open session's sub-agents       | Gmail's `;` expands a thread                                                                         |
| `⇧G`          | Group the list by state, by project, or not       | Cycles; the sidebar's "State · Recent" control also sorts. Kept in this browser                      |

### Jumps (`g` then a letter)

| Keys      | Goes to                                                                                     |
| --------- | ------------------------------------------------------------------------------------------- |
| **`g n`** | Needs you: focus its first row                                                              |
| **`g l`** | Back to the list: focus the open session's row, or the first row; on a phone, show the list |
| **`g c`** | Claims                                                                                      |
| `g d`     | The dashboard (`#/dashboard`); again, back to the list                                      |
| `g h`     | The orchestrator, pinned at the top                                                         |
| **`g o`** | The open session's Overview                                                                 |
| **`g t`** | The open session's Chat (transcript)                                                        |
| `g p`     | The parent ("sub-agent of …")                                                               |
| `g u`     | Usage: unfold it in the footer and scroll to it                                             |
| `g r`     | Running: what every session is running, with Stop, Interrupt…, Park and Open                |
| `g a`     | Show/hide archived                                                                          |

### The open session

| Keys     | Does                                                                                    | Protection                                                                                                                    |
| -------- | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| **`r`**  | Reply: focus the composer                                                               | —                                                                                                                             |
| `q`      | Add the selected words to your message                                                  | Only while Add to message shows by a selection                                                                                |
| **`e`**  | Archive / unarchive                                                                     | Toast with Undo; `z` undoes. With live sub-sessions, asks: just this one, or it and all. Never the orchestrator               |
| **`b`**  | Park and go to the next for you (`n`); on a parked session, unpark and stay             | Toast "Parked · Undo"; `z` undoes. Gmail's snooze key. See docs/parking.md                                                    |
| **`⇧B`** | Park for a while: opens the menu on "Park for" (30 min, 1 hour, 5 hours, 1 day, 1 week) | Arrows and Enter pick one. See docs/parking.md, "Park for a while"                                                            |
| **`z`**  | Undo the last archive, park or read-state change                                        | Only within the toast's life (8 s)                                                                                            |
| **`.`**  | Open its session menu                                                                   | Everything else (mode, model, account, directory, show under, machines, copy ID…) is reached here, with the menu's arrow keys |
| `t`      | Rename (edit its title)                                                                 | Enter saves; Esc or clicking away cancels, so a sentence begun outside the composer cannot become the title                   |
| `v`      | Toggle Overview / Chat                                                                  | —                                                                                                                             |
| `i`      | Details rail                                                                            | —                                                                                                                             |
| **`u`**  | Mark unread / read (a toggle)                                                           | Undo with `z`. Bare, as it is common; "back to the list" is `g l`                                                             |
| `⇧D`     | Mark done (clear its question unanswered)                                               | Undo with `z` where the host can reverse it                                                                                   |
| `⇧S`     | Stop the turn                                                                           | Shifted so it is deliberate; a toast says it stopped. Not undoable, but cheap: the next message resumes                       |
| `m`      | Session menu, opened on "Move to account ▸"                                             | A move takes two more keys in the menu                                                                                        |
| `h`      | Focus the first held card (permission or question)                                      | Same as the "Needs" button                                                                                                    |
| `p`      | Focus the latest pitch or plan in Overview                                              | —                                                                                                                             |
| `a`      | Got it on the oldest answer card in Overview                                            | That card alone; ✕ and Got all are by click                                                                                   |

`Esc` never stops a turn. Someone who uses Claude Code in a terminal will expect
it to; here Esc only ever leaves or closes, so it is always safe to press. Stop
is `⇧S`, or the Stop button.

### Cards: held permissions, questions, pitches, claims

The safety model: these keys act only on the card that has focus, and a card
gets focus only from a deliberate key (`h`, `p`, `j`/`k` on the Claims page) or
a click. The focused card shows its own keycaps on its buttons (see the
mockups).

| Keys       | Held permission                    | Question                                  | Pitch / plan                | Claim (Claims, Next) |
| ---------- | ---------------------------------- | ----------------------------------------- | --------------------------- | -------------------- |
| `y` or `↵` | Allow (Run command, Apply edit, …) | Send answers                              | Approve                     | Yes, teach agents    |
| `⇧Y`       | —                                  | —                                         | —                           | Yes, just record it  |
| `x`        | Deny / Keep planning / Decline     | Skip all                                  | Push back… (opens the note) | No                   |
| `1`–`9`    | —                                  | Choose option _n_ of the current question | —                           | —                    |
| `t`        | —                                  | —                                         | —                           | Tweak the words      |
| `↹` (Tab)  | Into the note field                | Into the note field                       | —                           | Into "Say more"      |
| `j` / `k`  | Next / previous card               | same                                      | same                        | Next / previous card |
| `Esc`      | Leave the card (back to page keys) | same                                      | same                        | same                 |

Changes to what exists: on a focused held card, Esc now leaves the card rather
than moving focus to Deny. `x` is the way to deny.

On the Claims page, `j`/`k` move between cards in the current tab, and the first
`j` focuses the first card. `[` / `]` move to the previous / next tab. `y`, `⇧Y`
and `x` all have "Take it back", which stays the undo.

**As built for Claims (claims audit, phase 3).** Next shows one card at a time,
so that card is the focused one: no focusing key is needed, and the keys live in
their own scope, `claims`, active only while Next shows. There they win over the
page's keys of the same letter; every other page key still works.

| Keys | On Claims' Next                                                     |
| ---- | ------------------------------------------------------------------- |
| `y`  | The card's main answer (Yes, Apply, Drop it, Carry on, Accept)      |
| `x`  | No (No, Dismiss, Keep it, Not worth asking)                         |
| `j`  | Skip to the next card in the round; at a round's end, the next five |
| `k`  | The card before                                                     |
| `r`  | Into the card's note box ("Say more")                               |

Each key presses the button on the card that carries its `data-key`, so the
card's template stays the one place that says what "yes" means there, and the
button shows its keycap. A card with no such button (a question with several
answers) takes no `y`. `⇧Y` (the other kind of yes) and `t` (edit the words) are
not bound: the second yes is on the quiet row, a press away.

**As built for the decision card.** One roomy card says what a session waits on
the user for (`src/client/decision-view.ts`): the question its last words asked,
a `waiting_on_user` action, a pitch or plan to decide on, a wait that ran out,
or a request to be archived. On the overview it sits under the goal (a pitch or
plan is its own mark card there, headed "Waits on your decision"); in the chat,
above the composer. It is the one thing asked, as Claims' Next card is, so it
needs no focusing key: while it shows, in the `session` scope,

| Keys | On the decision card                                       |
| ---- | ---------------------------------------------------------- |
| `y`  | The main answer: Yes / Done / Approve / Wake now / Archive |
| `x`  | The other: No / Stop waiting                               |

Each presses the card's button that carries its `data-key`, as on Claims. A
question is read by `readQuestion` (`src/client/answers.ts`): when it offers
choices ("A or B", "…: A, B, or something else", or a numbered list) the card
shows those and "Something else…" instead of Yes and No, and neither key is
bound; an open question ("How should…?", "What…?") gets no quick answer at all,
only the box, so `y` never answers one. Every card has a box, always shown, to
tell the agent something else; `⌘↵` sends it. A question's answer goes with the
question quoted (the quote-chip framing). `x` was free in a session, and `y` is
Claims' only on its own page, so neither clashes.

### Typing (in any text box)

| Keys      | Does                                                                                                                 |
| --------- | -------------------------------------------------------------------------------------------------------------------- |
| **`⌘↵`**  | Send / start / save, in every box (already being added)                                                              |
| **`⌘⇧↵`** | In the session's composer: send, and tell me when it is answered (ticks the bell; `docs/overview.md` item 8)         |
| `↵`       | Sends in the composers with a keyboard, as now. On a phone it makes a new line                                       |
| `⇧↵`      | New line                                                                                                             |
| **`Esc`** | Leave the box. The draft stays (`drafts.ts` keeps every keystroke). In a rename field Esc cancels the rename, as now |

### What is deliberately not bound

- **Space and Backspace** keep scrolling and their browser meaning.
- **Tab and Shift-Tab** keep normal focus order.
- **Any key held with ⌘, Ctrl or Alt/⌥** goes to the browser and the OS
  untouched (⌘L, ⌘W, ⌘[, ⌥-arrows, Ctrl-Tab…). The only exception is ⌘↵ in a
  text box.
- **The `'` key**, which is Firefox's quick find for links, is not used. `/` is
  used, but default is prevented only when helm handles it.
- **Selection keys** (Gmail's `x`, `*`): helm has no multi-select. If it ever
  does, `x` moves to cards only.

## Escape and focus

### Shortcut mode and typing mode

The page is in **typing mode** whenever focus is in an `input` (one that takes
text, not a checkbox, radio or button), a `textarea`, a `select` or anything
`contenteditable`. In typing mode the dispatcher handles only `Esc` and `⌘↵`,
and leaves `⌘↵` to the field's own handler where it has one. Everything else is
**shortcut mode**.

The dispatcher also ignores:

- events during IME composition (`event.isComposing`, or `keyCode === 229`);
- repeats of a key held down (`event.repeat`), except `j`/`k`;
- any key held with Ctrl, ⌘ or Alt (see above).

### The Esc order

The topmost thing goes first, one per press:

1. IME composition in progress: ignored, so the IME cancels its own composition.
2. A context menu or submenu: closes one level. `context-menu.ts` already does
   this and stops propagation.
3. An info bubble: closes. `info-bubble.ts` already does this.
4. The help overlay: clears its search if there is any, else closes.
5. A modal overlay (Feedback, the directory dialog): closes in one press, even
   with focus in its text box. The draft is kept, so nothing is lost and a
   second press is not needed.
6. A text box (the composer, the Claims notes, a held note): blurs. Focus goes
   to the box's nearest card or pane, so that `j`/`k` and `y`/`x` work from
   there and Tab resumes from a sensible place. A rename field cancels.
7. A focused card: blurs to its pane.
8. Then today's chain: the sub-agent panel, the details rail (narrow screens),
   the new session form.

All of this becomes one `escape()` in the dispatcher that walks a list of
`{ open(): boolean, close(): void }` layers in that order. Today's if/else-if
becomes items in that list.

### Keyboard layouts and IME

- Keys match on `event.key`, the character the layout produced, not on
  `event.code`. On Dvorak or AZERTY, `j` is wherever the user's `j` is, and `?`
  is whatever they press to type `?`.
- Fallback for layouts without Latin letters (Cyrillic, Greek, Hebrew…): if
  `event.key` is a single non-ASCII letter, use the letter from `event.code`
  (`KeyJ` → `j`). Shortcuts then still work in a Russian layout, on the physical
  QWERTY positions, as in Gmail.
- Shifted shortcuts match on the produced character (`U`, `?`, `!`), so shifted
  punctuation follows the layout too.
- The `g` sequence times out after 1.5 s. While it is pending, a small `g …`
  keycap shows bottom-left. An unknown second key cancels it silently.

## Discoverability

### One keycap style

One visual everywhere: a small key with a slightly heavier bottom edge, in the
muted colour, so it reads as a key and not as text.

```css
kbd.key {
  display: inline-block;
  min-width: 1.4em;
  padding: 0 0.35em;
  font: 500 0.72em/1.5 ui-monospace, SFMono-Regular, Menlo, monospace;
  text-align: center;
  color: var(--muted);
  background: var(--raised);
  border: 1px solid var(--line);
  border-bottom-width: 2px;
  border-radius: 4px;
  vertical-align: 0.1em;
}
.key-seq {
  white-space: nowrap;
} /* "g" "c" with a thin gap */
.key-seq kbd.key + kbd.key {
  margin-left: 0.2em;
}
button.primary kbd.key {
  /* faint on an accent button */
  color: inherit;
  background: transparent;
  border-color: color-mix(in srgb, currentColor 35%, transparent);
  opacity: 0.75;
}
/* Hidden on touch, unless a keyboard has been used on this device. */
@media (hover: none), (pointer: coarse) {
  :root:not([data-keyboard]) kbd.key {
    display: none;
  }
}
```

- **Glyphs:** `⇧` for Shift, `⌘` on a Mac and `Ctrl` elsewhere, `↵` for Return,
  `Esc`. A sequence is two caps with a small gap (`g` `c`); the help overlay
  says "then" between them.
- **Rendering:** a single helper renders keycaps, `keycap(id)` (or
  `keys(["g","c"])`), so there is no hand-written `<kbd>` anywhere.

### Where hints appear

| Place                  | What it shows                                                               | Rule                                                                      |
| ---------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| **Tooltips** (`title`) | `Archive (e)`, `New session (c)`                                            | Every control with a shortcut. Plain text, since `title` cannot be styled |
| **Menus**              | A right-aligned keycap on each item that has a shortcut                     | The session menu, the ⋯ menu. `MenuItem` gets `shortcut?: ShortcutId`     |
| **Primary buttons**    | A faint inline keycap after the label: `+ New c`, `Send ⌘↵`, `Start ⌘↵`     | Only the main button of each area, to keep the page quiet                 |
| **Focused card**       | Keycaps on its own buttons: `Run command y` `Deny x` `1` `2` `3` on options | Only while the card has focus, so they appear exactly when they work      |
| **The update banner**  | `Update !`                                                                  | While it shows                                                            |
| **Sidebar footer**     | A small `?` keycap button, "Shortcuts"                                      | Always (keyboard devices); opens the overlay                              |
| **⋯ menu**             | "Keyboard shortcuts ?" and "Shortcuts on/off"                               | Always                                                                    |

On a phone or tablet the keycaps are hidden. The first `keydown` that the
dispatcher handles sets `data-keyboard` on `<html>` (and remembers it in
`localStorage`), so an iPad with a keyboard shows them from then on.

### The `?` overlay

```
┌──────────────────────────────────────────────────────────────┐
│ Keyboard shortcuts                           [ Show all ]  ✕ │
│ ┌──────────────────────────────────────────────────────────┐ │
│ │ 🔍 Filter…                                                │ │
│ └──────────────────────────────────────────────────────────┘ │
│                                                              │
│ GETTING AROUND                  THIS SESSION                 │
│  [j] [k]   Next / previous       [r]     Reply               │
│  [n]       Next that needs you   [e]     Archive             │
│  [u]       Back to the list      [.]     All actions…        │
│  [g] [n]   Go to Needs you       [t]     Rename              │
│  [g] [c]   Go to Claims          [v]     Overview / Chat     │
│  [g] [o]   Go to Overview        [⇧][S]  Stop the turn       │
│  [/]       Filter sessions       [⇧][U]  Mark unread         │
│                                  [h]     Go to what it asks  │
│ WRITING                                                      │
│  [⌘][↵]    Send                 APP                          │
│  [Esc]     Leave the box,        [c]     New session         │
│            draft kept            [f]     Feedback            │
│                                  [⇧][M]  Sounds              │
│                                  [?]     This help           │
│ ─────────────────────────────────────────────────────────────│
│ Not here: Cards (3), Claims (6). Show all to see them.       │
└──────────────────────────────────────────────────────────────┘
```

- **Groups:** Getting around, This session, Cards, Claims, Writing, App. Two
  columns on desktop, one on a narrow screen.
- **Context:** by default it lists only what works here and now. A shortcut's
  `when` decides: no "This session" without an open session, no Cards without a
  held card or pitch. The footer names what is hidden, and "Show all" (or `?`
  pressed again inside the overlay) shows everything, with what does not apply
  dimmed. People learn keys they cannot use yet, so the full list must stay one
  press away.
- **Search:** the filter box has focus on open, so typing filters at once. It
  matches labels and keys: "arch" finds Archive, and typing "e" finds the `e`
  shortcut. Esc clears it, then closes.
- **From the overlay:** clicking a row runs that shortcut.
- **Look:** it is the existing `.overlay` / `.overlay-panel`, the same as
  Feedback, so it costs no new chrome.

### The first-run nudge

```
┌───────────────────────────────┐
│ Tip: press [?] for shortcuts ✕│
└───────────────────────────────┘
```

- **When:** once, on a keyboard device (`pointer: fine`), about 5 s after the
  first load, as the existing toast in the bottom corner.
- **Gone for good:** after ✕, after any use of `?`, or after it has been shown
  three times. Stored as `helm.keys.nudge` in `localStorage`.
- **Optional, later:** a one-time "next time, press `e`" toast after the user
  clicks the same button three times. Only if the first four phases leave people
  still clicking.

### Mockups

The session menu, with keycaps right-aligned:

```
┌──────────────────────────────┐
│ Open in new tab              │
│ ──────────────────────────── │
│ Mark as unread          ⇧ U  │
│ Mark as done            ⇧ D  │
│ ──────────────────────────── │
│ Rename                    t  │
│ Stop                    ⇧ S  │
│ Permission mode            ▸ │
│ Move to account          m ▸ │
│ ...                          │
│ Feedback about this…      f  │
│ Archive                   e  │
└──────────────────────────────┘
```

A focused held card (the focus ring is the accent outline helm already uses):

```
┏━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
┃ Run a command                                     Bash     ┃
┃ deno task test                                             ┃
┃ [ Note to the agent (optional)          ] ⇥                ┃
┃                        ( Deny  x )  ( ▶ Run command  y )   ┃
┃ j/k next card · Esc leave                                  ┃
┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
```

The sidebar header and composer, with inline keycaps on the primary buttons
only:

```
helm   💬 ⋯                    [ + New  c ]
...
┌────────────────────────────────────────────┐
│ 📎  Message Claude…                         │ [ Send ⌘↵ ]
└────────────────────────────────────────────┘
```

## Architecture

### The registry: `src/client/shortcuts.ts`

A pure module with no DOM, so it can be tested like `menu.ts`:

```ts
export type Scope = "page" | "session" | "card" | "claims" | "banner";

export interface Shortcut {
  id: ShortcutId;            // "archive", "next-session", "go-claims", …
  keys: string[];            // ["e"], ["g", "c"], ["U"], ["?"]
  label: string;             // "Archive"
  group: "Getting around" | "This session" | "Cards" | "Claims"
       | "Writing" | "App";
  scope: Scope;
  /** For the overlay and inline hints only; the handler is bound elsewhere. */
  about?: string;
}

export const SHORTCUTS = [ … ] as const satisfies readonly Shortcut[];
export type ShortcutId = typeof SHORTCUTS[number]["id"];

/** Pure: what a key does given where focus is and what is pending. */
export function match(
  state: { pending: string | null; typing: boolean; scopes: Set<Scope> },
  key: { key: string; code: string; ctrl: boolean; meta: boolean;
         alt: boolean; composing: boolean; repeat: boolean },
): { run: ShortcutId } | { pending: string } | { escape: true } | null;

export function keycapText(id: ShortcutId, mac: boolean): string;  // "⇧U"
export function helpGroups(context: Set<Scope>, enabled: (id) => boolean,
                           query: string, all: boolean): HelpGroup[];
```

### The binding

The handlers are bound in `app.ts`, typed so that none can be missing:

```ts
const bindings: Record<ShortcutId, { run(): void; enabled(): boolean }> = {
  archive: { run: () => …, enabled: () => !!this.#currentId },
  …
};
```

`deno task check` then fails if a shortcut has no handler, or a handler has no
shortcut. The table and the code cannot drift.

### One dispatcher

- **One listener.** A single `keydown` listener on `window` replaces the current
  Escape-only one. It works out typing mode and the active scopes (`card` if
  `document.activeElement.closest("[data-card]")`, `session` if a session is
  open, `claims` on `#/claims`, `banner` while the update banner offers an
  action), calls `match`, then calls `bindings[id].run()` if `enabled()`. It
  calls `preventDefault` only when it handles the key.
- **Card handlers.** Cards (`.held`, the pitch `article`, a claim card) carry
  `data-card` and `tabindex="0"`. For `y`/`x`/digits/`t`, a card's handler
  clicks the button carrying `data-key="y"` (and so on) inside the focused card.
  The card templates stay the single place that knows what "yes" means for that
  card, and the keycaps shown on the buttons come from the same attribute.
- **Own keys.** `context-menu.ts` and `info-bubble.ts` keep their own key
  handling. They already stop propagation, so the dispatcher never sees those
  keys.

### Hints from the same table

- `MenuItem` (action) gains `shortcut?: ShortcutId`. `context-menu.ts` renders
  `keycap(item.shortcut)` right-aligned.
- `tip("Archive", "archive")` returns `"Archive (e)"` for `title` attributes.
- `keycap(id)` is a Lit template helper
  (`html\`<kbd class="key">…\``). It
  fits the house style: light DOM, no new element, manual`requestUpdate()`
  only when the overlay or nudge toggles.
- The overlay is a function `helpOverlay(context)` rendered by `app.ts`, like
  `#feedbackPanel()`. It is not a new custom element.

### Tests (`test/shortcuts_test.ts`, pure, no browser)

- No two shortcuts in overlapping scopes share keys. A sequence's first key
  (`g`) is never also a shortcut of its own.
- Every shortcut has a label and a group, and the map in this doc's tables
  matches `SHORTCUTS`. A snapshot of `helpGroups(all)` is diffed in review.
- `match`:
  - does nothing while typing, except Esc and ⌘↵;
  - lets every Ctrl, ⌘ and Alt combination through;
  - ignores keys during composition;
  - completes sequences, and cancels on an unknown second key and on timeout
    (with an injected clock);
  - maps Cyrillic `о` with code `KeyJ` to `j`;
  - matches `?` whatever the layout.
- `keycapText` on a Mac and elsewhere.
- `helpGroups`: context filtering, "show all", and search by label and by key.
- `menu_test.ts`: the session menu's items carry the expected `shortcut` ids.
- The Esc order is a list, `ESCAPE_ORDER`, tested by giving it fake layers.

There is no DOM test harness in the repo today. These tests keep the logic out
of the DOM so none is needed. Each phase also gets a manual check in the running
page.

## Phased plan

Each phase lands on its own and is useful by itself.

### 1. Registry, dispatcher, Esc, the core keys

- **What:** `shortcuts.ts`, the one listener, typing mode and the Esc order
  (folding in the existing handler), plus `j` `k` `n` `u` `o`, `r`, `c`, `.`,
  `e` with an Undo toast and `z`, `g n` `g l` `g c` `g o` `g t`, and a plain `?`
  overlay listing everything from the table, grouped, with no search yet.
- **Tests:** `match` (typing, modifiers, IME, sequences, layouts), the conflict
  and completeness checks, the Esc order list.
- **Value:** the user can triage the whole sidebar without the mouse, and Esc
  out of the composer.
- **As built, where the code argued for a change:**
  - A session opened by a shortcut (`j` `k` `n` `o`, `e`'s advance, `z`) does
    not put the cursor in its composer, as a click still does: otherwise the
    next `j` would be typed. `r` puts it there.
  - `z` undoes what the toast offers to undo, which today is only an archive.
  - The help list sits above everything in the Esc order, a full-screen panel
    included. An info bubble's Esc now marks the key handled, so one press
    closes only the bubble. A held card keeps its own Esc until phase 4.
  - ⌘↵ and Esc are in the table (scope `typing`) so help lists them, but `match`
    returns only Esc; ⌘↵ stays in `keys.ts`.

### 2. Make them visible

- **What:**
  - the `kbd.key` style and the `keycap`/`tip` helpers;
  - `MenuItem.shortcut` and keycaps in menus;
  - titles on every control that has a shortcut;
  - inline keycaps on + New, Send and Start;
  - `data-keyboard` detection and hiding on touch;
  - the sidebar footer `?` button, the ⋯ menu entries (with Shortcuts on/off),
    and the first-run nudge.
- **Tests:** `keycapText`, menu shortcut ids, nudge state as a pure function of
  what is stored.
- **As built, where the code argued for a change:**
  - Hints show only for keys that exist. Phase 1 binds few of the menu's keys,
    so the session menu shows `e` on Archive, and only for the open session, the
    one `e` acts on; the ⋯ menu shows `g c` on Claims and `?` on a new "Keyboard
    shortcuts" item. Phase 3's keys bring their own keycaps.
  - No "Shortcuts on/off": nothing fires while typing or with a modifier, so a
    switch would guard against little and add a setting. Left out until missed.
  - `data-keyboard` is set by a shortcut that ran, not any keydown, so typing on
    a phone's on-screen keyboard does not set it. The footer `?` button hides
    with the keycaps on touch.
  - The tip shows on up to three loads, 5 s in, for 15 s, and only while no
    other toast is up.
  - Phase 1's keycap and help styles had been nested by a lost `}` inside a
    lifecycle rule, so none applied; they are top level now.

### 3. The rest of the session

- **What:**
  - `t` rename, `v` view, `i` details, `⇧U`/`⇧I`/`⇧D` read state (with undo),
    `⇧S` stop, `m` move;
  - `;` and `→`/`←` for sub-agents;
  - `f` feedback, `⇧M` sounds;
  - `g h` `g p` `g u` `g a`, and `⇧C` new session here.
- **Tests:** bindings completeness (by type), menu keycaps for these.
- **As built, where the code argued for a change:**
  - No `⇧C`: `c` already opens the form on the open session's repository, so a
    second key would do the same thing.
  - `t` edits the title in the pane head, as its Rename button does. `f` opens
    Feedback as the header's button does; it is about what is open.
  - `⇧U` and `⇧I` offer Undo (and `z`) only when they changed something. `⇧D`
    works only while the session asks something, and its Undo marks it unread,
    which brings the question back.
  - `m` opens the session menu with "Move to account" open and focused; with no
    other account to move to, there is no such submenu and nothing happens.
  - Later, with parking: bare `u` replaced `⇧U` and `⇧I`, toggling the open
    session between unread and read, as the user marks unread often. "Back to
    the list" moved to `g l` alone, which on a phone shows the list.
  - `→` / `←` act only on a focused session row that has something to unfold or
    fold; anywhere else the arrows stay the browser's. `;` does the same for the
    open session, wherever focus is.
  - `⇧S` says "It is not working on anything." when there is no turn to stop,
    and "Stopped …" once the host has stopped it.
  - The session menu shows its keycaps only for the open session, since the keys
    act on that one alone. The ⋯ menu's Sounds shows `⇧M`.
  - The sound toggle left the sidebar header for the ⋯ menu, where Sounds
    already was, so the header fits on one row with Claims waiting. The `?`
    Shortcuts button is a compact row under usage, not a column beside it, so
    the account names keep their width.

### 4. Card mode

- **What:**
  - `data-card` on held cards, pitches and claim cards, and `data-key` on their
    buttons;
  - `h` and `p` to focus, `y` `⇧Y` `x` `t` `1`–`9` `j`/`k` on a card, and Esc to
    leave;
  - keycaps on the focused card's buttons;
  - Claims `j`/`k` and `[`/`]`;
  - `!` for the update banner.
- **Tests:** the mapping from a card's key to its `data-key` button (a pure
  function over the button list), digits mapping to options in `held-model.ts`,
  and scope precedence (card over session).
- **Review:** worth a fresh adversarial review, because these keys approve
  things.

### 5. Search and polish

- **What:**
  - the overlay's search, context filtering and "Show all";
  - `/` with a sidebar filter field (new);
  - `⇧T` with a theme setting (new, only if wanted);
  - optionally, the "next time, press `e`" hint.
- **Tests:** `helpGroups` filter and search, and the sidebar filter as a pure
  function over the session list.
