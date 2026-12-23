# Agent panels

Status: steps 1 to 11 built (see [Step 1, as built](#step-1-as-built),
[Step 2, as built](#step-2-as-built), [Step 3, as built](#step-3-as-built),
[Step 4, as built](#step-4-as-built), [Step 5, as built](#step-5-as-built),
[Step 6, as built](#step-6-as-built), [Step 7, as built](#step-7-as-built),
[Step 8, as built](#step-8-as-built), [Step 9, as built](#step-9-as-built),
[Step 10, as built](#step-10-as-built) and
[Step 11, as built](#step-11-as-built)); the rest is design.

## Step 1, as built

Where step 1 differs from the design below, this section is what is true.

- **`show_panel {title, html}` always waits.** Instead of a `wait` flag, a panel
  that does not wait is a tool of its own, `open_panel` (step 2).
- **A panel is a held act, not `helm.panel.*` events.** The tool's call holds
  itself as a held act of helm's own (tool name `helm.panel`, `PANEL_ACT` in
  `src/host/types.ts`), so the provider is never asked: a panel reaches the
  human in every mode, also one that asks nothing. Everything held acts already
  have comes with it: the digest, "Needs you", the pinned card, the log's
  `helm.held_act` and `helm.held_act_resolved` events, and a restart that tells
  the agent what was dropped. The answer is the existing `answer-held-act`
  command with one new field, `panelData`.
- **The human sends, never the page.** The page's script is the agent's, so
  nothing it does sends. It says what its answer is (`helm.offer(value)`; step
  10 has the shape), helm draws that in its own part of the card, outside the
  frame, and the card's Send button, the only one, sends what helm drew, with
  whatever the human typed in helm's box. The box alone is enough: Send with no
  data from the panel tells the agent the user answered in words. Close tells it
  the panel was closed. A later offer replaces what is shown.
- **The call ends with the turn.** The MCP call's abort signal (an interrupt, or
  the call's time limit) withdraws the panel, and the agent's result says so.
  helm's tools may now run 24 hours (`TOOL_TIMEOUT_MS` in `claude-driver.ts`),
  since a human may be away for the night.
- **The page.** `/panel/<heldActId>`, served only while the act waits, and only
  to a request whose browser says it comes from helm's own page
  (`Sec-Fetch-Site: same-origin`). `src/web/panel-page.ts` puts the bridge first
  and holds the policy. Theme variables are sent when the frame says it is
  ready; the frame's height follows its content.
- **Offered to every Claude session but a claims call**, with or without the
  bus.

What the agent reads, for a send with a note:

```
The user sent from the panel "Rank the fixes". This was reported by the panel's own script, not typed by the user:
{"order":["Fold idle rows","Cache the model list","Retry lost sockets"],"dropped":["Rename the rail"]}
The user wrote in helm's own box beside the panel (their own words): "the first one matters most"
```

## Step 2, as built

Panels left open for steering. Where this differs from the design below, this is
what is true.

- **Three more tools.** `open_panel {title, html}` returns the panel's id at
  once. `update_panel {panel, html?, data?}` replaces the page (the frame
  reloads) or pushes a JSON value to the running page, or both.
  `close_panel {panel, reason?}` takes it down. A session may touch only its own
  panels, and have at most 5 open (`OPEN_PANELS_MAX`).
- **Each send is a message to the agent,** sent the way a message the user types
  is (`#prompt`): it reaches the running turn, or starts one. The page sends the
  `panel-send` command, with the data the panel gave, the user's words from
  helm's box, or both, confirmed by the user's Send as in step 1. What the agent
  reads:

  ```
  [helm panel] The user sent from your panel "Steer the refactor" (<id>). This was reported by the panel's own script, not typed by the user:
  {"speed":8,"testsFirst":true}
  The user wrote in helm's own box beside the panel (their own words): "faster, but keep tests"
  ```
- **The user can close an open panel** (`panel-close`), and the agent is told,
  as a message, so it stops writing to it.
- **The page's script receives data** with `helm.on("data", fn)`, and
  `helm.data` holds the newest value. A page that reloads (a new revision, or
  the page itself reloading) is given the newest data again.
- **Records.** Open panels are rows in a `panels` table (title, html, revision,
  the newest data, the newest 20 sends), so the page can be served and drawn.
  The log has `helm.panel.opened`, `helm.panel.updated` (with the data pushed)
  and `helm.panel.closed`; each send is the `helm.prompt` it was delivered as.
- **Where it shows.** Pinned above the composer in the chat, as held acts are,
  and in its own place in the overview, below what needs the user. An open panel
  does not count as "Needs you".
- **Not built:** the details rail's list of open panels.

## Step 3, as built

- **A panel's page keeps what the user did across a reload.** Its script saves
  with `helm.save(value)` (JSON, 64 KB at most) and draws from
  `helm.on("state", (saved) => ...)`, called once at load with what was saved or
  `null`; `helm.state` holds it after. The page keeps it in the tab's drafts, as
  every unsent input in helm is (`drafts.ts`): under the held act's prefix for a
  waiting panel, so an answer clears it, and under `panel:<id>:` for an open
  one, cleared when it closes. A frame is reloaded more often than it looks:
  when helm's page reloads for an update, and when a panel moves between the
  overview and the chat, which draws a new frame.
- **Full screen,** for either kind of panel, from a button in helm's part of the
  card. It is the same frame shown over the page, so nothing reloads; Escape
  puts it back.
- **The theme** was already sent in step 1.

## Step 4, as built

Ready-made parts, so an agent builds a common panel in a few lines
(`src/web/panel-kit.ts`, put in every panel's page after the bridge):

- `<helm-rank name items='[...]' removable?>`: put items in order, by dragging
  (a mouse, or a finger: see [A visual queue](#a-visual-queue)) or with up and
  down buttons. Its items may show an image, a 3D model's still, the agent's
  markup and meta text.
- `<helm-choices name options='[{label, description, preview}]' multiple>`:
  option cards, one or several, each with an optional preview in the agent's own
  markup.
- `<helm-checklist name items='[...]' checked='[...]'>` (`checked='true'` ticks
  all): tick items.
- `<helm-send label require?>`: says what the page's answer is: one object of
  every named part's and named input's value, by name. It draws no button (step
  10): it offers that object to helm each time a value changes, and helm's own
  Send takes its `label`.

Items are strings or `{id, label, description}`; the value is the ids. Each part
has `value` and fires `change`, and a named part keeps its value across a reload
by itself. The parts and the page's own `helm.save` are kept in one envelope,
`{u, k}`, so neither overwrites the other, and a save made at load, before the
saved state comes back, wins over it.

The question card stays helm's own drawing rather than becoming one of these:
`AskUserQuestion` is the provider's tool, and its card already answers one at a
time.

### A visual queue

`<helm-rank>` is enough for a queue the user keeps from their phone: what to
print next, which fix first. Each item may carry, beside `id`, `label` and
`description`:

- `image`: a picture of the session's, by path, loaded as `helm.media` loads it
  (lazily, as it scrolls into view).
- `model`: a 3D model by path (any format `<helm-model>` draws; name it, or its
  directory, in `files`). It is drawn once to a still, on one WebGL context
  shared by every still and given up a moment after (`snapshot()` in
  `vendor/helm-model@1/model.js`), so twenty models cost a phone one context,
  briefly. A tap on the still opens a live viewer under the row, one at a time;
  `up="z"` on the rank, or `up` on an item, turns it.
- `preview`: the agent's own markup, as in `<helm-choices>`.
- `meta`: short text beside the label, at the right (a duration, a filament
  colour), under it on a narrow screen.

`removable` adds a × to each row. What the user removes leaves the value and
waits under the list in a closed "Removed (n)", newest first, each with a
Restore that puts it back after the item it followed (else before the one it
preceded, else at the end); an Undo for the last removal shows until the next
move. The value is the ids in order, without those removed, offered by
`<helm-send>` as the user works. Use `removable` whenever the user may drop
items from the list, rather than a `<helm-checklist>` of what to keep beside it:
that repeats every item, and the two can disagree. It stays opt-in, because a
ranking where every item must stay (which first, of fixes all wanted) has
nothing to remove.

On a phone (a coarse pointer, or a screen 480px wide or less) the × grows to
36px and the small buttons answer a finger's width around them without taking
that room from the row.

```html
<helm-rank name="queue" removable up="z" items='[
  {"id":"lid","label":"Lid","image":"renders/lid.png","meta":"1h 20m"},
  {"id":"knob","label":"Knob","model":"out/knob.stl","meta":"35m"}]'></helm-rank>
<helm-send label="Use this order"></helm-send>
<script>
helm.on("data", (d) => document.querySelector("helm-rank").items = d.items);
</script>
```

Opened with `files: ["out"]`. To change the list, push `{"items": [...]}` with
update_panel `data`: the page sets the rank's `items`, and the rank keeps what
the user did. Until they move or remove anything, the agent's order is shown;
after, theirs, with a new item put after the one it follows in the agent's list,
an item the agent dropped gone, and one the user removed kept out while the
agent still lists it (`src/web/rank-merge.ts`). A list that arrives during a
drag waits for the drop. To put an order of the agent's over the user's, set the
rank's `value` to the ids.

**Dragging.** By pointer events, so a mouse, a pen and a finger alike. A mouse
drags from anywhere on a row. A finger drags at once from the grip (`⋮⋮`, which
takes no scroll), or from anywhere on a row after a long press (350 ms) without
moving; a finger that moves first scrolls the page, as it would anywhere. While
a drag is held near the edge of what is seen, the page scrolls: the panel's own,
if it scrolls (full screen), else helm's page around the frame, which the frame
asks for with a message of the kit's (`autoscroll`), answered with how far it
went (`src/client/panel-autoscroll.ts`); helm scrolls only what holds that
frame, a little at a time, and only while the frame's own edge is out of sight.
The up and down buttons stay, for a keyboard and a screen reader, and keep the
focus on the row moved.

An inline panel's frame used to be its border (2px) shorter than its page, so
the page scrolled within itself by those pixels, and on a phone that took the
swipe that should have scrolled helm. The frame now adds its border.

Seen by `scripts/panel-rank-check.ts`, in headless Chrome by real touch events
at 382×678 and by mouse at 1100 wide, on the fake driver: a swipe on a row
scrolls helm and moves nothing; a long press then a drag, and a drag from the
grip, move a row; held at the screen's edge, a drag scrolls helm's page and
carries the row to the end; images and a model's still show; a tap on the ×,
Undo, the closed "Removed (n)" and Restore from it, a pushed list (which keeps a
removed item in Removed), and the live viewer. Not seen on a real iPhone: Safari
is expected to behave the same (it honours `touch-action` and a cancelled
`touchmove`), but was not driven.

## Step 5, as built

A question whose body is a page, which outlives its turn. `show_panel` is a held
act on purpose (step 1), so it ends with the turn and after 24 hours at most:
right for an answer expected now, wrong for one the human gives two days later
from their phone. Nothing new was needed for that one, only a join of two things
that were already durable: an open panel (a row in `panels`, step 2) and a wait
(`docs/self-park.md`).

- **What the agent calls.** `open_panel {title, html}`, then
  `park_until {conditions: [{kind: "helm", action: "panel-sent", panel: <id>}], summary, deadline?}`,
  then it ends its turn. The panel must be one of its own, still open. Other
  conditions may stand beside it ("or in two days").
- **It is a wait on the user**, like every other: rebuilt from the log at start,
  with `park_until`'s deadline (7 days, 14 at most), listed in Needs you and in
  `GET /api/v1/needs` as an `action` item titled "Answer the panel “<title>”"
  whose `data.panel` is the panel's id (step 7 says what else `data` carries,
  and how its card draws the page), and not swept as idle while it stands.
  Archiving the session ends it.
- **The answer is the user's message.** The page, its sandbox and policy, and
  the confirmed send are step 2's, unchanged: `panel-send` is delivered as a
  `helm.prompt` with human origin, starting a turn (and the agent's process, if
  it was released, or helm restarted). A message of the user's ends a wait, so
  this one does; the agent reads the send as in step 2, with "(That answers it:
  the panel is closed.)" and the line that says which wait it ended. helm then
  closes the panel (`helm.panel.closed`, `by: "answered"`), so it is answered
  once.
- **In words instead.** Words in helm's box beside the panel are a send, and
  answer it. A message typed in the composer ends the wait as any does and
  leaves the panel open: the user may be asking what an option means, and the
  agent can answer and park on the same panel again.
- **At the deadline** the wait ends and the agent is not woken, as for any wait;
  the panel stays open and the ask stays in Needs you, and a send from it still
  reaches the agent and closes it.
- **A panel the agent closes itself** while parked on it fires the wait, saying
  the panel was closed with nothing sent.

## Step 6, as built

Video, sound and images in a page, loaded by path. A page is 256 KB at most and
could show only what the agent inlined, so it could not ask "which of these four
takes?" or "what is wrong with this cut?". Now a page shows media files that sit
where its session works, of any size, without holding them.

**What a page author writes.**

```html
<helm-choices
  name="take"
  options='[{"label":"Take A","media":"renders/take_a.mp4"},
            {"label":"Take B","media":"renders/take_b.mp4"}]'
></helm-choices>
<helm-send label="Use this take"></helm-send>
```

```html
<helm-media name="cut" src="renders/cut_3.mp4"></helm-media>
<input name="note" placeholder="What is wrong here?">
<helm-send label="Send comment"></helm-send>
```

The second offers `{"cut": {"t": 73.4}, "note": "too dark"}`: a comment at a
timecode, sent by helm's own Send as everything else is, with no primitive of
its own.

- A plain path in the `src` (or `poster`) of an `<img>`, `<video>`, `<audio>` or
  `<source>` loads as media: `<img src="renders/a.png">` just works, in the page
  and in an item's `preview` markup. See "Paths, and what is said when one will
  not load" below.
- `helm.media(path)` returns the address to put in a `src`, for a `<video>`, an
  `<audio>` or an `<img>` the page's script draws itself. A relative path is
  taken from the session's working directory.
- `<helm-media name src kind?>` draws the player (`kind` is `video`, `audio` or
  `image`; left out, the name's ending says). Its value is `{t}`, the seconds
  played to, kept across a reload, so a reloaded player is where it was. What is
  offered to send is the time as it stood when the page last changed: at a
  pause, a seek, or a keystroke in the note beside it. For an image it is
  `null`.
- An option of `<helm-choices>` takes `media`: a path, played above the card.
  Picking does not stop what plays.

**What is served** (`src/host/panel-media.ts`). A file whose path, with links
resolved, is inside the working directory or the repository of the panel's own
session, and whose own first bytes say it is media on the list: PNG, JPEG, GIF,
WebP, AVIF; MP4, QuickTime, WebM, Ogg; MP3, M4A, AAC, WAV, FLAC. The name
decides nothing alone, so an HTML file or an SVG named `take.mp4` is not served;
SVG is never served, since it can carry script. There is no limit on size. It is
streamed, whole or the range asked for (`Range`, answered `206`), which is what
lets a player seek and a phone play a long file; with the type the bytes gave
and `X-Content-Type-Options: nosniff`.

**Who may ask** (`src/web/panel-media.ts`). The route is
`/panel-media/<panel>/<capability>?path=…`, and like every route it is behind
`authorize()`: a tailnet device's request carries its Tailscale login, a local
one names a loopback host. That is all `authorize()` goes by; helm has no
cookie, so there are no credentials for a sandboxed frame to lose, in Chrome or
Safari, on a desktop or a phone, on loopback or over Tailscale. What a sandboxed
frame does lose is its origin: its request for a video says only that it comes
from another site (`Sec-Fetch-Site: cross-site`), exactly as one from any web
page open on an allowed device would, or from any process on this Mac, so the
rule that guards a panel's page and a transcript's images (only helm's own page
may ask) cannot guard this. The address itself carries the right instead:

- helm mints a **capability** each time it serves a panel's page, which it does
  only to its own page. It is a MAC over the panel's id and the time it ends, a
  day later, under a key made from this install's local key. Nothing is stored,
  so one minted before a restart holds after it.
- It reads media of **that panel's session** only, and only while the panel is
  on show: once it is answered or closed the same address reads nothing.
- A page still open near the end of the day asks helm's page to load it again
  (`{helm: "reload"}`, not while something plays), which mints a new one; what
  the page saved comes back as after any reload. So a panel left open for days
  (step 5) does not come to hold a dead address.
- It widens nothing else. No other route takes it, and it is no login: a request
  that `authorize()` refuses is refused before the capability is read.

Whoever holds the address can read that session's media for a day, so it is kept
where the page's own script already is: in the page, which is served `no-store`
with `Referrer-Policy: no-referrer`, to a frame that can send nothing out.

**What the page still cannot do.** The panel's policy gains one source, on
`img-src` and `media-src`: `http(s)://<the host asked>/panel-media/<panel>/`.
Not `'self'`, which would let in every helm route. Everything else is as it was:
no `connect-src`, so no fetch, socket or beacon.

- _Read the bytes._ The answer carries no `Access-Control-Allow-Origin`, so the
  page can show the file and not read it: a canvas it is drawn on is tainted,
  and `fetch` is blocked twice over. What its script does learn is what any page
  learns of media it shows: that it loaded, its duration and dimensions. The
  agent can read all of that file already.
- _Send something out._ The only place a request can go is this one route, so
  the only one who sees it is helm, which does nothing with a path but look for
  the file. Nothing is written, and nothing is passed on.
- _Probe outside its directories._ Every refusal is the same `404`, with the
  same body: a wrong or ended capability, a panel no longer on show, a missing
  file, one outside, one that is not media. A path that is not inside the
  session's directories as written is refused before the disk is touched, so not
  even the time taken tells whether it exists. A link inside the directories
  that leads out is resolved and refused; only the agent could have put it
  there, and it could ask the disk itself. (The page may ask its info route why
  a path of its own failed, which says only what is safe to say: "Paths, and
  what is said when one will not load", below.)

**Checked.** `test/panel_media_test.ts`: the types, the scope, ranges, the
capability (with, without, wrong, another panel's, ended), the policy, a
restart, and a closed panel. `scripts/panel-media-check.ts` does it in a
headless Chrome: a video over a page's size plays and seeks in the sandboxed
frame, cannot be read by the page's script, and plays again after the reload the
page asks for. In Safari and on a phone: "Safari and phones".

**Not built.** Full screen of the video itself (the frame has no
`allowfullscreen`: helm's own Full screen shows the whole panel); a poster or
thumbnail made by helm; media outside the session's directories, such as a
child's.

### Paths, and what is said when one will not load

A picker whose every card showed a broken-image icon taught this: the agent
wrote `"media": "models/x/renders/a.png"`, relative to the repository its shell
had gone into, while its session worked in the folder above. helm took the path
from the session's directory, found nothing, answered `404`, and the browser
drew its broken icon. Nobody was told why: not the user, not the agent.

So there is one rule for a path, and helm says when it is broken:

- **Where a path is taken from.** An absolute path is itself. A relative one is
  taken from the session's working directory (the `cwd` it started in, not where
  a shell has `cd`'d since), as `helm.media` always took it. The one exception
  is a plain `src` in a page given by `html_path`: it is taken from that page's
  own directory, as a browser takes a relative URL, so a page beside its
  `shots/` folder writes `<img src="shots/a.png">`. The page is told its
  directory (`dir` beside the capability) and resolves it before asking.
- **A plain `src` is media.** The bridge (`panel-page.ts`) rewrites a plain path
  in `src` or `poster` of an `<img>`, `<video>`, `<audio>` or `<source>` to
  `helm.media(path)`, as the parser and the page's script add them (a
  `MutationObserver`), and `preview` markup with it. A scheme (`data:`,
  `https:`), `//host`, `#…`, a helm route (`/panel-media/…`) or text a template
  has not filled in (`${…}`, quotes, spaces) is left alone. The test is one,
  `isMediaPath` in `panel-refs.ts`, and a test keeps the bridge's copy the same.
- **Checked as the agent gives the page** (`panel-refs.ts`). `show_panel`,
  `open_panel` and `update_panel` read the paths a page names where they can be
  read without running it: an item's `media` and `image` (and plain `src` in its
  `preview`), a `<helm-media>`'s `src`, a literal `helm.media("…")`, and plain
  `src`s in the markup. If any would not be served, the call is refused, before
  the user sees anything, with each path as helm took it and why:

  ```
  Not shown: a file this page shows by path would not load, so the user would
  see a broken picture:
  - not found: /Users/alice/Code/models/x/renders/a.png (named "models/x/renders/a.png")
  A relative path is taken from your session's directory, /Users/alice/Code ...
  ```

  A `<helm-live>` feed is not checked (its file may not be written yet), nor a
  path a script builds. A page that names no paths costs nothing: the host is
  not asked.
- **Said in words where it fails.** An `<img>` that will not load is hidden, and
  a dashed note in its place says why: `Image not found: /…/a.png`,
  `Image not allowed (outside the session's directories): /etc/x.png`,
  `Image not an image … helm serves`, or, for an address, that a panel loads no
  pictures from the network. The page learns why by asking its own info route
  with `why=1` (`/panel-info/<panel>/<capability>?why=1&path=…`), which answers
  a refusal with `{"missing": "<why>"}`.
- **The agent is told once.** What the info route said is kept for the panel,
  and the next send from it (the answer of a question, or a send from a panel
  left open) carries one line per path, after the user's:
  `(helm: the page
  showed these in words, not as pictures, …)`. Then it is
  forgotten.

What this tells, and to whom. Asked without `why=1` every refusal is still the
same bare `404`, and without the panel's capability nothing is said at all. With
both, the page is told why of a path it names itself: `outside` is decided
before the disk is touched, so it says nothing of what exists there, and inside
the session's directories the agent can look for itself. What may be served is
unchanged.

**Checked.** `test/panel_images_test.ts`: what is read from a page and what is
not; the reported page refused with where helm looked, and shown with the path
from the session's directory or an absolute one; a page that is a file taking a
plain `src` from its own directory; the info route's reason, only with `why=1`
and the capability; the reason reaching the agent with the answer; and the
bridge's path test against the host's. In a headless Chrome on the fake driver:
plain `src`s in a page and in `preview` markup load, and one that is missing
shows its note.

## Step 7, as built

The page question is answered where it is listed: its Needs you card is the
panel (`src/client/panel-question.ts`, `openPanelCard` in
`src/client/panel-view.ts`).

- **The card is the open panel's own card,** headed otherwise: the panel's
  title, "asks you", the session's title, how long it has waited (from the park;
  past the deadline, from when the panel was opened) and the park's summary. It
  takes the place of the plain "Waiting on you to: Answer the panel" card
  wherever decision cards are drawn: the session's overview, its chat, and the
  dashboard's Needs you. There is no second way to draw a panel: the frame, its
  sandbox and policy, and helm's one Send with what it would send drawn above
  it, are step 2's and step 10's.
- **On a wide screen** the page is in the card, with Full screen (step 3).
- **On a phone** (760px and narrower) the card is a few lines: the facts, an
  Answer button, and helm's box, so words alone answer it without opening the
  page. Answer opens the page over the card as a sheet the size of the visible
  screen, above the keyboard when one is up (`--app-top` and `--app-height`,
  `src/client/main.ts`; what the sheet keeps under an iPhone's keyboard is in
  "Safari and phones"): helm's header, the frame taking the room left and
  scrolling within itself, then what the page offers (two lines, the rest
  folded), the box and Send, always in view. Back (or Escape) puts the sheet
  away. The frame is made when the sheet first opens and is kept, hidden, when
  it is put away, so what was typed in the page is still there when it opens
  again, saved or not.
- **One frame for a panel.** A session's panel that is its question is drawn by
  that card and left out of the panels left open for steering (`splitPanels`),
  and helm's page shows one of a session's chat, its overview or the dashboard
  at a time; so a panel never runs twice in one page. Going from one to another
  draws a new frame, which is given what the last one saved (`helm.save`): the
  state's key is the open panel's wherever its card is (`panelState`). Two tabs
  are two pages: each keeps its own drafts, as for every unsent input, and the
  first confirmed send answers it and closes the panel in both.
- **After the confirmed send** the wait is met and the panel closes (step 5), so
  the card goes. "Close without answering" closes the page with nothing sent,
  which tells the agent so.
- **For another UI.** The need's `data` carries, beside `panel`, the panel's
  `panelTitle`, its `page` (the path of the frame's page, with its revision),
  `since` (when the session started waiting) and the park's `summary`
  (`panelQuestion` in `src/host/needs.ts`). The page itself is served only
  inside helm's own page, and a token is never the human, so it cannot send from
  a panel (`docs/api-tokens.md`): another UI lists the question and sends the
  human to helm to answer it. Its `reply` action is a message typed to the
  session, which ends the wait and leaves the panel open, as in step 5.
- **Where the two lists differ.** helm's page derives Needs you from session
  records, not from `NeedItem` (`docs/primitives.md`). Both read the same
  `awaits.panel`, so they agree on which session asks. They differ in two small
  ways: the page draws the card only while the panel is among the open panels it
  was sent (otherwise the plain card stands), where the need then carries
  `panel` alone; and the need's `createdAt` is the session's `updatedAt`, where
  the card counts from the park (`data.since`).
- **Checked** by `test/panel_question_card_test.ts` (the model) and, in a
  headless Chrome at a phone's and a desktop's width,
  `scripts/panel-question-check.ts`.

## Step 8, as built

A repository's home. Some work on helm is a long-running project with one
standing lead session and a human directing it, and the human wants one place to
see the project as a whole, say a project's plan and open decisions, without
opening the lead's chat. An open panel (step 2) is already a durable page the
agent keeps current; it was only ever drawn inside its session. A home is one
open panel that is also listed where the user looks for the repository. There is
no record above sessions, and helm does not know what the page is about.

- **What the agent calls.** `open_panel {title, html, home: true}`. The panel is
  then the home of the repository the session works in (its `repoRoot`, so a
  linked worktree counts as its repository). `update_panel` and `close_panel`
  work on it as on any panel. The pattern, which the tool's description gives in
  a line: when the project's state changes, as a turn ends, the lead pushes data
  or a new page. Nothing polls, nothing is scheduled, and the page reads no file
  itself: it is as current as the agent last made it.
- **Who may set one.** Only a session of the user's own: one no other session
  started, and that the user themselves has typed to (`#homeRefusal` in
  `src/host/host.ts`). Anything else is refused, with words telling the agent to
  open an ordinary panel or ask its parent. A home is put before the user
  outside the session that wrote it, so the rule is drawn where an agent cannot
  move it: a sub-agent has a parent whatever it does, and a session helm or a
  token started (a spare-quota run, a CI fixer, an outside program's) has no
  typing of the user's until the user chooses to speak to it. There is no
  one-tap yes for the others: a child that wants a home asks its parent, which
  is a session the user can see and judge.
- **One per repository.** A later home takes the earlier one's place: the
  earlier panel is closed (`helm.panel.closed`, `by: "replaced"`, in its own
  session's log, with who replaced it), and its agent is not woken for it. The
  user is shown it: the new session's log says whose home it took the place of,
  and so does a line above the home on its page, with a link to that session.
- **It is not one of the five.** `OPEN_PANELS_MAX` counts a session's other open
  panels, so a lead never chooses between its home and asking something. A
  session has at most one home per repository, since a new one replaces the old.
- **Where it shows.** A row, "Home · <repository>" with the panel's title and
  how long ago it was updated, in the sidebar: at the head of the repository's
  rows when the sidebar is grouped by project, else above the grouped rows. The
  sidebar is the phone's list too. The row opens the home as a page of its own
  (`#/home/<repository>`, `src/client/home.ts`): helm's head says when the agent
  last wrote to it, so a stale home shows as stale, and links to the session
  that keeps it; under it is the same card as any open panel's, with the frame
  given the room of the pane. The frame, its sandbox and policy, the confirmed
  send, helm's own box and the saved state are step 2's and 3's, unchanged, and
  a send reaches the owning session as the user's message. In that session the
  home is not pinned above the composer as well; a line there links to it.
- **What is kept.** A home is a row in `panels` like any open panel: its html,
  the newest data pushed, and now `updated_at` and `home` (the repository, and
  what it replaced). So it is served after helm restarts and while its session's
  process is released, and a send then starts the agent as any message does.
  Moving the session to another account or provider keeps it, since the session
  keeps helm's id. Moved to a directory in another repository, the session still
  keeps the home of the one it was set in, until it closes it.
- **Archiving.** A home is listed only while its session is not archived: it
  goes with the session (the page's notice and the log's line say so) and comes
  back if the session is unarchived. No successor adopts it: the next lead opens
  its own, which takes its place.
- **Closed only on purpose.** A home's card has no Close in its head, beside
  Full screen, where a thumb on a phone finds it by mistake: a quiet "Close this
  home…" sits at the card's foot, and asks first. A home closed anyway is kept,
  like any closed panel, so the page that says the repository has none offers
  "Bring back the last home" (`home-reopen`, the user's only): the home closed
  last opens again as it was, kept by its session, which is told. A home whose
  session is archived is put away, not closed: unarchiving brings it back.
- **As a question.** A lead may park on its home (`panel-sent`, step 5): the
  send answers it and ends the wait as any does, but the home is not closed by
  it. While it waits, the session's Needs you card draws the panel (step 7), as
  for any panel parked on.
- **For other programs.** `HostApi.homes()` and `GET /api/v1/homes` (scope
  `read`, within the token's workspace) list each home's `repo`, `sessionId`,
  `panelId`, `title` and `updatedAt`. The page itself is still served only to
  helm's own page.
- **Checked** by `test/project_home_test.ts`, `test/home_test.ts` and, in a
  browser at a desktop's and a phone's width, `scripts/home-check.ts`.

## Step 9, as built

A page or its data given as a file. A tool in the session's repository often
writes the page (a project home, a decision page) and its data to files, and the
agent then had to pass both inline: every byte emitted again as output, slowly,
and open to corruption. Now each of the two takes a path in its place.

- **What the agent calls.** `show_panel {title, html_path}`,
  `open_panel {title, html_path, home?}`,
  `update_panel {panel, html_path?, data_path?}`. `html_path` stands in place of
  `html`, and `data_path` in place of `data`: one of each pair, never both. The
  two pairs are independent, so a page from a file goes with inline data. The
  tools' descriptions name the path form first.
- **Read at the call, then as if inline.** helm reads the file when the tool is
  called (`readPanelFile` in `src/host/panel-file.ts`), and what it read is the
  panel's content: stored with the panel, under the same limits (256 KB for a
  page, 64 KB for data, which must parse as JSON), in the same sandbox, kept the
  same way. For `show_panel` that is all: what waits on the user is what was
  shown, under the held act's digest. An open panel's file is read again each
  time its page is served (step 11). Nothing watches a file.
- **Where the file may be.** The path is whole, or taken from the directory the
  session works in. With links resolved it must be inside that directory or the
  session's repository (its `repoRoot`, so a session in a linked worktree reads
  from the primary checkout too): the roots and the check of a panel's media
  (step 6), in one function both use (`placeInRoots` in
  `src/host/panel-media.ts`). It must be a regular file of UTF-8 text.
- **A refusal says which rule failed:** outside the session's directories as
  written, a link that leads out, no such file, not a regular file, too large,
  not UTF-8, not JSON, or both forms given. A path outside is refused before the
  disk is asked, so the answer is the same whether or not the file is there.
  Nothing of a refused call is done.

## Step 10, as built

One Send, helm's own. Until this step a page drew a send button of its own, and
pressing it only put the value under "Ready to send", where a second button,
helm's, sent it. The second press was the one that counted, and the first told
the user nothing: "I don't really get why I have to say "Send answer" and then
send answer again in the helm panel".

**The rule, unchanged.** What reaches the agent as the user's send is exactly
what the user saw in helm's own drawing and chose to send. A page the agent
wrote can never send for the user, nor change what is sent between the user
seeing it and sending it. So the step that stays is helm showing the value
outside the frame; the step that goes is the page's button, which carried no
authority.

**What a page author writes.** Nothing that sends.

```html
<helm-choices name="take"
  options='["Take A","Take B","Another round"]'></helm-choices>
<textarea name="why"></textarea>
<helm-send label="Use this take"></helm-send>
```

- `<helm-send>` draws no button, only a line saying where Send is. It gathers
  every named part's and input's value at each `input` and `change`, after the
  saved state comes back, and at load, and offers the object to helm when it
  differs from the last. Its `label` is what helm's Send says.
- The offer is **not ready** while every value is empty (so an untouched page
  cannot be sent; `allow-empty` lifts this), while a name listed in
  `require="why pick"` is empty (names apart by spaces, commas or both:
  `"why pick"`, `"why,pick"`; its reason, "Still needed: why, pick", lists only
  those still empty), or while the element's `check` gives a reason:

  ```js
  document.querySelector("helm-send").check = (values) =>
    values.take === "Another round" && !values.why
      ? "Say why another round"
      : null;
  ```

  A value set from script fires no event: call the element's `refresh()`.
- A hand-written page calls `helm.offer(value, {label?, missing?})` each time
  its answer changes. `missing` is the reason it is not ready; `helm.offer()`
  with no value takes the offer back.
- **An older page** that calls `helm.send(value)` from a button of its own still
  works: the call is an offer of that value, and helm scrolls its Send into view
  and marks what it now shows. That is two presses, as before, and never a send
  by the page. helm does not move the keyboard's focus to its Send: a key meant
  for the page would then press it.

**What the user sees** (`panelOffer` in `src/client/held-view.ts`, on the card
of `show_panel`, of an open panel, of a page question, of a home, and full
screen, which are all the same two cards). Under the frame, in helm's drawing:

- **What the page offers,** as it stands now: a name and its value a line for an
  object of named values, which is what the kit gives (a list joined by commas,
  `(nothing)` for none); one line of JSON for anything else. It is made from the
  value alone (`offerLines`): the page gives helm no labels for it, so what is
  read is what is sent. Two lines show; "Show all" unfolds the rest, scrolling
  within a part of the screen, so Send is never pushed off a phone's.
- **helm's box,** for words instead or as well.
- **One Send.** It says the page's `label` when the page's value goes, and
  helm's own word ("Send", "Send answer") when only words do. A line beside it
  says which goes whenever that is not plain: "Sends the page's answer and your
  words.", "Sends your words alone.", or, with the button off, why nothing can
  go yet: "Not ready to send: Say why another round". An offer that is not ready
  never rides along with words.

One press of that button sends the value helm is showing. An open panel's offer
stands after it is sent, marked as sent, since the page still says so; a
question's or a waiting panel's goes with its card.

**The press** (`sendPlan` in `src/client/panel-offer.ts`). The page is not asked
again after the press: what is sent is the offer helm kept and drew. A page
could still change its offer in the moment before the press, too late to be
read. So helm keeps when each offer was first shown (the same offer again keeps
its time), notes when the pointer goes down on Send, and sends only a value that
had been shown, unchanged, for 400 ms (`SETTLE_MS`) before that. Otherwise
nothing is sent and helm says "The page changed its answer as you pressed Send".
The guard is on the page's value alone; words go at once.

**Unchanged.** `panel-send` and `answer-held-act`, their validation, the log,
delivery with human origin, the labels the agent reads ("reported by the panel's
own script"), that a token cannot send from a panel, and `helm.save`. The offer
is kept in the tab's drafts, as the value waiting under "Ready to send" was.

**Checked.** `test/panel_offer_test.ts`: the offer, the incomplete offer, the
press, an older page's `helm.send`, how a value reads.
`scripts/panel-question-check.ts`, with real presses of the mouse in a headless
Chrome at 390 and 1200 wide: a kit page is answered by one click of helm's Send;
an incomplete answer is shown and cannot be sent; the preview stays short and
Send on screen; `show_panel`'s card does the same; a page that changes its offer
ten times a second sends nothing; an older page's own button sends nothing, and
helm's Send then sends its value.

**Not built.** helm does not capture a player's time at the press, since it
never asks the page after it: a page offers the time of its last change. An
older page is not rewritten: it keeps its own button, and its two presses.

## Step 11, as built

A panel opened from a path is live, and browsable. With step 9 alone every page
the human wanted to see was still a request to the agent: a whole turn, tens of
seconds and thousands of tokens, only to navigate. Now a tool writes a directory
of pages, the agent opens the first once, and the human browses with no turn of
the agent's and no tool call.

**What a page author writes.** Plain pages in one directory, the first opened
with `open_panel {title, html_path: "site/home.html"}`:

```html
<a href="docs/part-2.html?v=3">Part 2</a>
<button onclick="helm.go('docs/part-3.html')">Part 3</button>
<script>
const view = new URLSearchParams(location.search).get("v");
</script>
```

- **Live.** helm keeps the path (`PanelSource`, the `source` column of
  `panels`), and reads the file again each time it serves the panel's page
  (`panelPage` in `src/host/host.ts`): a tool that writes the file again
  refreshes the page on its next load. `data_path` is read again at the same
  moment, and data that changed is pushed to the running pages as `update_panel`
  would push it. What was read is kept as the panel's content, with no new
  revision (the page being loaded is the one that has it) and no line in the
  log. `html` or `data` given inline later takes that half back to what was
  given: each of the two is read from the file last named for it, or from none.
- **Stale.** If a file is gone, or now fails a rule of step 9, helm serves what
  it last read and says so in its own chrome, above the frame: "Not current",
  and which rule failed. The reason is in the panel's record
  (`OpenPanel.live.stale`), so every page showing the panel says it, also after
  a restart; it goes when a read succeeds.
- **The root, and other pages.** The directory holding `html_path` is the
  panel's root. A page asks for another with `helm.go(to)`, or with a plain
  relative link, which the bridge turns into the same ask. `to` is taken from
  the page it is on (from the root if it starts with `/`), and may carry a query
  and a fragment, which are the address's own, so the page reads them from
  `location`: one generated page shows many things. Only names ending `.html`
  are pages; media still goes through `helm.media`. There is no listing of a
  directory.
- **Who loads the next page.** helm's own page, never the frame. The frame only
  posts `{helm: "go", to}`; helm's page resolves it (`resolvePanelPage` in
  `src/client/panel-nav.ts`), refuses another site and a way out by `..`, and
  sets the frame's address to `/panel/<id>/<revision>/<page>`. A frame that goes
  there by itself is refused as before: the route serves only a request from
  helm's own page (`Sec-Fetch-Site: same-origin`), and a sandboxed frame's is
  cross-site. Nothing was granted for this: the frame has no
  `allow-top-navigation`, and helm's `frame-src` is unchanged.
- **What is served.** The file must be under the root as written, and with links
  resolved inside both the root and the session's directories (the same checker
  as media, twice: `readPanelFile` with `within`), a regular file of UTF-8 text
  within the page limit. Anything else is one `404`, "Not found". A page is
  served exactly as the entry page is: the same bridge and parts, the same
  policy, a media capability of its own. Only the entry page is kept as a
  fallback; another page that fails is not found.
- **helm's chrome.** Once the human has left the entry page, a line above the
  frame names the page they are on and has **Back** and **First page**. They are
  helm's, outside the frame, so they work whatever the page does. The same line
  is in the home's page (step 8), the question's card and its sheet on a phone
  (step 7), and full screen (step 3): one drawing of a panel.
- **What is remembered.** Where the human has gone (at most 50 pages back) is
  kept by the tab, as every unsent input is (`drafts.ts`, under the panel's
  prefix, cleared when it closes): after a reload, or a restart of helm, the
  frame is on the page they were on. Two tabs, or a phone and a desktop, each
  have their own place.
- **Per page.** `helm.save` state is kept per page and query (the entry page's
  is the panel's, as before). Going to another page drops what the last one gave
  to send: an offer is of the page that made it.
- **A send says where from.** `panel-send` carries the page the frame showed,
  when it is not the entry page, and the agent reads
  `[helm panel] The user
  sent from your panel "Site" (<id>), from its page "docs/part-2.html?v=3".`
  It is helm's page that says which, not the panel's script.

**What changes in what is trusted.** Before, a panel's content changed only by a
tool call of the session that owns it, which the log records. Now anything that
can write the file changes what the human sees, with no turn and no record: the
session's own tools, sub-agents and other sessions that work in the same
directories, and any process with the user's rights. For a home (step 8) that
reaches a page the user opens outside the session. This is accepted, for these
reasons:

- _What a page can do does not depend on who wrote it._ The sandbox, the policy,
  the opaque origin and the bridge are those of every panel. No content can
  reach helm's page, its key or its socket, send anything out, or read a file.
- _The one effect a page has is a send, and the human confirms it._ helm's own
  drawing shows exactly what will be sent before it is, and the agent reads it
  as "reported by the panel's own script", now with the page it came from. A
  page that lies can only mislead the person looking at it, which was already so
  (see Containing the agent's HTML): the parts helm vouches for are outside the
  frame.
- _A writer in those directories already has more than this._ It can change the
  code the agent runs, the instructions it reads and the tool that makes the
  page. The owning agent could always show anything with `update_panel`. A live
  file gives such a writer no new power, only a shorter way.
- _The owner chose it._ A panel is live only when its session names a file, and
  a home only when a session of the user's own does (the rule of step 8 is
  unchanged). Naming a file hands the page to whatever writes that file, as
  naming a tool's output does.
- _What is lost is a record,_ not a guard: the log no longer holds what the
  human saw between two calls. It holds the path, and each send with its page;
  helm's chrome names the file a page is, so the human can look at it. An answer
  that must be to exactly what was shown is `show_panel`, which stays read once.

Navigation adds one thing a page could not do before: bring another file's text
into the frame. The file is an `.html` file under the panel's own root, which
the agent can read anyway; the page that asked is replaced by it, so its script
never sees the answer; and a file that may not be served answers as one that is
not there.

**Checked.** `test/panel_live_test.ts`: the re-read, the fallback and each
reason it is stale, data, each rule of what is served (by the host and by the
route), a restart, the send's page, and the page's own model of where to go and
what it remembers. `scripts/panel-live-check.ts` browses a three-page panel in a
headless Chrome, as a home, in full screen and as a question's sheet on a phone,
with no turn of the agent's.

**Not built.** A live `show_panel`. A place shared between tabs or devices.
Pages that are not `.html`. (A page that refreshes while it is open is step 12.)

## Step 12, as built

An open live panel refreshes itself when its file changes. With step 11 a file
written again showed only on the next load, so a home left open on a phone went
stale until the human reloaded it.

- **Who notices.** helm's own page, and only while it shows the panel. Every
  four seconds (`PANEL_CHECK_MS`), and when the tab is looked at or focused
  again, it asks over its socket what each live panel's frame in front would be
  served now (`panel-check`, with the page of the panel it is on). The server
  answers by doing what serving the page does (`panelPage` in
  `src/host/host.ts`: the files read again under every rule of steps 9 and 11,
  what was read kept, a failed read said as "Not current") and gives back a
  **tag**: a short hash of the text it would serve (`pageTag` in
  `src/web/panel-page.ts`). Nothing watches a file, nothing runs on a timer in
  the host, and nothing is asked for a panel no page shows, a hidden tab, or a
  frame put away (a phone's sheet gone back to its card).
- **Who compares.** Each page helm serves tells helm's page its own tag as it
  loads (`{helm: "ready", tag}`, written into the bridge). A tag that differs
  from the answer means the file changed. The page's word is not trusted for
  anything else: a page that lies about its tag can only get itself loaded
  again, once (`reloadedFor` in `refreshPlan`), or not.
- **What happens** (`refreshPlan` in `src/client/panel-refresh.ts`). The frame
  is loaded again, on the same page of the panel with its query, and given back
  what it saved (`helm.save`, the parts' own state), as after any reload. Its
  address is new each time (`panelFrameSrc` counts reloads beside the revision,
  which the server reads no more than before), since the same address set again
  is no load at all when it ends in a fragment; the reload a page asks for
  before its media's address ends (step 6) goes the same way.
- **Never under the user.** The frame is left as it is, and helm's own chrome
  says "Updated. This page's file has changed." with a **Reload** button, when:
  the page's answer is ready and not yet sent; there are words in helm's box; or
  the page says the user is busy in it. The bridge says that (`{helm: "busy"}`)
  while a field of the page has the keyboard, once a field or a part
  (`<helm-rank>`, `<helm-choices>`, `<helm-checklist>`) was changed by hand,
  while a video or sound plays, and while the page itself says so:
  `helm.busy(true)`, taken back with `helm.busy(false)`. When that ends (the
  field is left, the video stops), the next check loads the page.
- **Data** is not a reload: `data_path` is read at the same check, and data that
  changed is pushed to the running page (`helm.on("data")`), as step 11 already
  did at each load.
- **Two tabs, a phone and a desktop** each ask for themselves, and each reloads
  its own frame.

**What changes in what is trusted:** nothing. The check serves no text, only a
hash of a file helm's own page could already load into the frame; it reads the
files the page's address would, by the same function; and the socket is helm's
page's own, behind `authorize()`.

**Checked.** `test/panel_refresh_test.ts`: the plan, the tag, the address, and
the check over a socket (the page, another page, data, a file that is gone, what
is never served). `scripts/panel-webkit-check.ts`, in every browser below: a
page and the entry page written again show by themselves with their query and
saved state; data arrives with no reload; a page that says the user is busy is
left, with helm's Reload, which loads it; a file that is gone leaves the page
with "Not current". That a field with the keyboard holds the page back is the
bridge's own rule, and was not seen in a browser: none here lets a script put
the keyboard in a sandboxed frame's field.

**Not built.** A push from the host when a file changes (it would need a watcher
that outlives the view). The reload is of the whole page: a page that wants to
change without one reads `data_path`.

## Step 13, as built

A feed that shows its true age. An agent's home often shows a file a background
process of its keeps writing: a camera's latest frame, a status file. Pages
labelled it by when they fetched it ("LIVE", "now", "2 s ago" from the last
image load), so when the writer hung (its process still alive, its input
stalled) the panel kept saying "now" over a frame an hour old. The page could
not know better: an `<img>` cannot read a response's headers, and nothing told
it when the file was written.

- **Each file's mtime, from helm.** The media and declared-file routes send
  `Last-Modified`, a weak `ETag` (size and mtime) and `X-Helm-Mtime` with each
  file, and answer `304` to an `If-None-Match` that matches, so asking again is
  cheap and nothing stale is kept (`private, no-cache` for media, `no-store` for
  files read by script, as before). A declared file exposes those headers to the
  page's script.
- **`helm.fileInfo(path)`** resolves to `{mtime, size, now}` (ms since the
  epoch, `now` by helm's clock, so a phone whose clock is off still reckons the
  right age), or `null` where helm will not say. It asks a route of its own,
  `/panel-info/<panel>/<capability>?path=`, with the same capability as media
  (`PANEL_INFO` in `src/web/panel-media.ts`), for a media file the page may show
  or a file its agent declared, under exactly those rules (`host.panelMedia`,
  then `host.panelFile`), and answers with those three numbers only, never the
  file's bytes.
- **`<helm-live src every? live? stale? kind? label? alt?>`** (`Live` in
  `src/web/panel-kit.ts`). Every `every` (default `1s`) it asks the file's info,
  and loads the file again only when its mtime or size changed. An image is
  shown with a badge in one of three states, none of which counts seconds (a
  healthy feed's age, ticking 1 s, 2 s, 1 s, read as trouble):
  - **`● LIVE`**, on red, while the file was written within `live` (default
    `3s`; set it longer for a slower feed, `live="15s"`). LIVE is judged on
    helm's answers only, not on the age counted between them, and given up only
    when two answers in a row are older than `live`, so a writer every second or
    two never flaps; a writer that stops reads as not live within `live` plus
    two `every`s. A page that opens on an old file is never LIVE at all, and
    neither is one whose questions go unanswered.
  - **`Paused`**, on grey, past `live` and within `stale`; once the file is a
    minute old, `Paused · last frame 2 min ago`.
  - **`Stale · last frame 1 h 10 min ago`**, on grey, past `stale` (default
    `30s`), the image dimmed and greyed, and the element gets a `data-stale`
    attribute.

  An age is in whole minutes or coarser (`under a minute ago`, `2 min ago`,
  `1 h 10 min ago`, `2 d 3 h ago`), so the badge changes at most once a minute
  while not live. The element has a `data-live` attribute while LIVE. A `.json`
  file (or `kind="json"`), which the agent declares in `files`, is read into the
  element's `data` property, with a `data` event each time it changes. Nothing
  is asked while the page is hidden; it asks at once when seen again. A file
  that goes missing says "Feed gone"; one never there, "No feed". `value` is
  `{mtime, age, live, stale}`, and `change` fires when `live` or `stale` flips.
  Durations take `ms`, `s`, `m` or `h`.

```html
<helm-live src="live/frame.jpg" stale="30s"
  alt="Printer camera"></helm-live>
<helm-live id="status" src="live/status.json" live="10s" stale="1m"></helm-live>
<script>
document.getElementById("status").addEventListener("data", (event) => {
  /* event.detail is the parsed file */
});
</script>
```

**For the agent.** Never write a LIVE badge or a "now" of your own: a page knows
when it fetched, not when the file was written. The file's mtime is the
heartbeat: have the writer replace or touch the file more often than `live` (3
s, unless set), so it reads LIVE while it works, and a writer that died or hung
shows as stale. A writer with nothing new to write (a camera pointed at a still
scene still writes frames; a status that did not change does not) touches the
file anyway.

**What changes in what is trusted.** A page's script may now learn when a media
file it may show was written, and its size, which before it could not read. Its
bytes stay unreadable. The page's `connect-src` gains only its own info route; a
page with no capability (a past panel) has none.

**Checked.** `test/panel_media_test.ts`: the headers, the `304`, the info route
and its refusals, a rewritten file's new mtime, and the policy.
`scripts/live-check.ts`, headless Chrome at phone and desktop sizes on the fake
driver: a file rewritten every second shows `LIVE`; left alone past `stale`, the
badge turns `Stale` and the image dims.

**Not built.** helm telling the agent that a feed its home shows went stale, so
it can restart its writer: the page knows, the host does not, and a host-side
watch of files would outlive any view.

## Step 14, as built: edits that send themselves

Reordering a `<helm-rank>` queue on a home changed only the value waiting under
the page: nothing reached the agent until the user pressed Send. That surprises,
for direct manipulation in a page left open: the row moved, so the user takes it
as done.

- **Which pages.** In a panel left open, or a home, a page sends the user's
  edits by itself when its `<helm-send>` says `auto`, or when it says neither
  `auto` nor `manual` and every named value on the page is a `<helm-rank>`'s or
  a `<helm-checklist>`'s. Those are standing state whose every arrangement is a
  whole answer, so each change is one to act on. Words may be half typed, and a
  choice or a timecode is a commitment the user makes on purpose, so pages with
  them still wait for Send unless they say `auto`; `manual` keeps even a rank
  for Send. A page of its own says it with `helm.offer(value, {auto: true})`.
  **A question never sends by itself**: show_panel's held card never does, and
  an open panel the session parked on (`panel-sent`) is drawn as a question and
  keeps its Send, since sending answers and closes it. The host refuses an auto
  send to one (`panel-asks`).
- **Only the user's change.** The bridge marks an offer `user` when the user
  changed a field or a part by hand in the last 1.5 s (`touched`, or a trusted
  `input`/`change`). An auto offer without it (data the agent pushed, a merge of
  a new list, a restore after a reload) is the agent's own and is not sent back:
  it would start a turn to tell the agent what it just said.
- **One message for a run of changes.** helm's page waits until the user's
  change has stood `AUTO_SETTLE_MS` (2.5 s) unchanged (`AutoWaits` in
  `panel-offer.ts`); a newer change starts the wait again, so a run of drags is
  one message, and a value superseded before it went is never sent. A tab hidden
  or closed, or a move to another page of the panel, sends what waits at once. A
  change undone before it went (back to the value last sent) sends nothing.
- **Quota.** Each message to an idle session starts a turn; to a working one it
  joins the running turn, as any message does. On the host, auto sends queued
  behind a session's other commands give way to the newest from the same panel
  (`#autoNewest` in `host.ts`), and the value last sent from a panel is not sent
  again (another tab, a reload), so neither stacks turns.
- **What the agent gets.** One message, from the user, as a Send's:
  `[helm panel] The user changed your panel "Queue" (p-1). helm sends such
  changes by itself once the user's edits settle, so this is where it stands
  now (newer than any you had from it). This was reported by the panel's own
  script, not typed by the user:`
  and the value. It is kept in "Show what you sent".
- **What the user sees.** No "To send" and no value (the page shows it): a quiet
  word under the page, "Will send in a moment", "Sending…", "Sent to the agent",
  or, if it failed, "Not sent. Send sends it." helm's box and Send stay, for
  words; Send takes along a change still waiting, as one message. The kit's own
  "Send with … below this page" line is not drawn on an auto page.

**What changes in what is trusted:** nothing an agent may do. What goes is the
same value, labelled the same way, that the user's Send would have sent from the
same page; it is sent only after the user's own edit; the command is the user's
page's, behind `authorize()`, and the host takes it only from the user
(`fromHuman`), data alone, never words.

**Checked.** `test/panel_auto_offer_test.ts`: what an offer leaves of its
sending, Send beside it, and three quick changes as one send.
`test/panel_auto_test.ts`, on the fake driver: an idle agent gets one message
and the same value again is nothing; three auto sends queued behind a slow
delivery are one message, the newest; a working agent gets it in its turn; a
question refuses it. `scripts/panel-auto-check.ts`: in headless Chrome at phone
and desktop sizes, reorders on a home reach the agent as one message, with
helm's word under the page.

## Safari and phones

Until this section everything above was seen in headless Chrome and the Mac app
only. `scripts/panel-webkit-check.ts` now runs one set of scenarios, from inside
helm's page, in any browser that can open an address, on loopback and by a name
that is not loopback's with the headers `tailscale serve` adds:

| Where       | What it is                                                                                                                                                          |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `chrome`    | headless Chrome, at 1200 and 390 wide                                                                                                                               |
| `webkit`    | the system's WebKit (a `WKWebView`, `scripts/webkit-runner.swift`), at both                                                                                         |
| `safari`    | Safari on macOS, by `safaridriver` (needs "Allow remote automation")                                                                                                |
| `simulator` | Safari in an iOS Simulator, by `simctl`                                                                                                                             |
| `touch`     | the same Safari under real fingers and the soft keyboard: an XCUITest taps Answer, types in helm's box and turns the phone, while the page watches where things are |

**Seen to work** in all of them (Safari 26 on macOS, Safari on iOS 27 in the
Simulator), on loopback and by the other name:

- _Video._ An H.264 MP4 loads from the capability address in the sandboxed,
  opaque-origin frame; WebKit asks in ranges (`bytes=0-1` first) and is answered
  `206`; it seeks; `<helm-media>` reports the time; the page can show the file
  and read neither its pixels nor its bytes, nor any other helm route; a file
  outside and a missing one fail alike. The player is inline (`playsinline`), a
  muted video plays with no tap, and the frame's request says `cross-site` in
  Safari as in Chrome. The policy's media source, spelled from the host asked
  for, is right by a name that is not loopback's.
- _The home and its pages._ Links, `helm.go`, helm's Back and First page, a way
  out refused, per-page saved state, the page kept across a reload of helm's
  page, and step 12.
- _The question._ The card, the sheet the size of the visible screen, the frame
  scrolling within itself, the two-line preview, the sheet put away and opened
  again with what was done in it, and one press of helm's Send.
- _The soft keyboard_ (`touch`, upright). helm's box and Send are above the
  keyboard as soon as it is up, with the frame and what it would send.
- _Turned on its side_ with no keyboard, the sheet keeps clear of the notch,
  with helm's box and Send on screen.

**What was broken, and fixed here.**

- With the keyboard up, the sheet did not fit the half screen left, and iOS left
  helm's box and Send below its fold until the first key was typed. Now a
  full-screen panel under an iPhone's keyboard is only its title and Back, the
  frame, what it would send, and helm's box and Send on one line
  (`:root[data-soft-keyboard]` in `styles.css`), and the field the keyboard came
  for is brought into view (`main.ts`). A phone on its side is as short, and put
  helm's box and Send below the fold the same way: a screen 420px high or less
  gets the same sheet.
- Full screen of a panel that is not a question (a home, an open panel) ignored
  the keyboard and the notch: it now follows the visible screen and keeps inside
  the safe area, on every side.
- An iPhone draws no picture for a video that has not played: four takes were
  four black boxes. A kit player's address now ends `#t=0.001`, which makes iOS
  draw the first frame. iOS then goes there after the file's facts load, over a
  seek made as they did, so `<helm-media>` puts a restored time back
  (`restore`).
- A video in a format the browser lacks, or a missing file, was a black box with
  dead controls. The kit's player now says so in words, and says when only the
  sound of a video can be played.
- A reload of a frame whose address ends in a fragment was no reload (step 12).

**Known not to work.**

- _An iPhone on its side with the keyboard up._ Safari's bars and the keyboard
  are taller than the screen: the page is told it has no height at all, and
  there is nothing to lay out in. Type upright.
- _A video with sound cannot start without a tap_ in Safari, on a phone or a
  desktop (`play()` is refused). The check's browsers are driven, which lifts
  that rule, so it was not seen here; it is WebKit's documented policy.
- _Full screen of the video itself_ is still not offered (step 6): the frame has
  no `allowfullscreen`.
- _Formats._ Safari plays H.264 and HEVC in MP4 or QuickTime, and AAC, MP3, WAV,
  FLAC. WebM (VP9) plays in Safari on macOS and was refused by the Simulator;
  Ogg video (Theora) plays nowhere current. Give a phone H.264 MP4.

**Not seen, and why.** No real iPhone was driven, only the Simulator: the Home
Screen web app (standalone, where the safe area's top is not Safari's bar),
cellular or Low Power Mode (where iOS may load nothing of a video until it is
tapped), a locked phone coming back, and a real `tailscale serve` over https
(the check's proxy speaks http, though the policy names both schemes) rest on
reasoning. Safari's tracking prevention has nothing to act on: helm sets no
cookie, and the media address carries its own right.

**What a page author must do.**

- Use `<helm-media>` or an option's `media` for a player: it is inline, shows
  its first frame, says when it cannot play, and keeps its place. A `<video>` of
  the page's own needs `playsinline` (else an iPhone plays it full screen, over
  helm), `controls`, and `src = helm.media(path) + "#t=0.001"` for a first
  frame; on an iPhone a time set as the file's facts load is then undone, which
  the kit's player mends and a page's own must.
- To move a kit player, set its `value` (`{t: 12.5}`), not the video's time.
- Do not rely on autoplay with sound; a muted video may play by itself.
- Encode video as H.264 in MP4 (`-pix_fmt yuv420p -movflags +faststart`).
- Keep typed text in a `name`d field beside `<helm-send>`, or `helm.save` it: a
  page is loaded again when its file changes, unless the user is busy in it, and
  `helm.busy(true)` says they are when helm cannot tell.
- Give inputs a 16px font: an iPhone zooms the page for a smaller one.

## Why

An agent that needs the human's direction can only ask `AskUserQuestion`: up to
four questions, a few options each, and text. Much steering does not fit that.
Some examples: ranking twelve candidate fixes, choosing between three layouts by
looking at them, marking which lines of a diff to keep, setting a budget with a
slider, pruning a tree of follow-up tasks. The agent knows the shape of the
decision. It should be able to draw that shape and get back what the human did
with it.

A **panel** is a small HTML page an agent writes and helm shows. The human uses
it, and what they do goes back to the agent as structured data. A panel can be
used once, like a form, or kept open so the human can steer a running agent with
it again and again.

For now helm trusts that the panel reports what the human did. The panel's
script is the agent's own, so the agent could make it report anything. Later
panels will run on a runtime helm owns and helm will vouch for what was sent
(see [Later](#later-integrity)). The design keeps that path open: everything a
panel sends is labelled as reported by the panel, never as words the user typed.

## What the agent sees

Three tools, beside the bus tools, offered by the same in-process `helm` MCP
server:

| Tool           | What it does                                                                                                                                                                                     |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `show_panel`   | Shows `html` under a `title`. With `wait: true` (the default) it blocks until the human sends from the panel or closes it, and returns that. With `wait: false` it returns the panel id at once. |
| `update_panel` | Replaces a panel's `html`, or pushes `data` to its running script without reloading it.                                                                                                          |
| `close_panel`  | Takes a panel down, with an optional line saying why.                                                                                                                                            |

`wait: true` replaces a question: the turn pauses until the human answers, as
with `AskUserQuestion`. `wait: false` is for steering. The agent goes on
working, and each send arrives as a message. Like a bus message, it reaches the
running turn, or starts a turn if the session is idle. The tool description
tells the agent which mode to use for what.

What arrives:

```
[helm panel <mark>] The user sent from your panel "Rank the fixes" (p_7f3a):
reported by the panel's own script, not typed by the user.
{"order": ["fix-3", "fix-1", "fix-2"], "drop": ["fix-4"]}
Note the user wrote beside it: "fix-2 only if cheap"
```

The mark works like the bus's: random, made for that one delivery, and never
shown to the sender. Only helm can write a line that starts with it.

## What the panel's script can do

The panel runs with a tiny API, `helm`, that helm injects before the agent's
HTML:

- `helm.send(data, { final })`: sends a JSON value (64 KB at most).
  `final:
  true` closes the panel after sending. In `wait: true` mode the first
  send is final.
- `helm.on("data", fn)`: receives what `update_panel` pushes.
- `helm.go(to)`: in a panel opened from a path, shows another page under its
  root (step 11).
- `helm.busy(on)`: the user is in the middle of something in the page, so helm
  does not load it again when its file changes (step 12).
- `helm.fileInfo(path)`: when a file the page shows or reads was written, its
  size, and helm's clock, for a feed's true age (step 13; `<helm-live>` uses
  it).
- `helm.state` / `helm.save(value)`: state kept across a reload of the page, in
  the tab's drafts, like every other unsent input in helm (`drafts.ts`). helm
  reloads its pages when it updates, so a half-done ranking must survive that.
- `helm.theme`: the page's colours and fonts, so a panel looks like part of
  helm. They are also set as CSS variables.

The bridge is `postMessage` between the panel's frame and the page. The page
checks that each message comes from that frame's own `contentWindow`, and drops
anything it does not recognize.

## What the human sees

A panel is mostly the agent's page. helm's own chrome around it is as little as
lets the user act, and a part of it is drawn only while it says something:

- **Head:** the title (its tooltip says who made it and where a send goes), Full
  screen, and Close. A home has a small "home" badge, and its Close is at the
  foot, asking first (#233). A question has an "asks you" badge, and a line of
  facts: the session, how long it has waited, "sending answers and closes it",
  and what it waits for.
- **Body:** the agent's page in a sandboxed frame.
- **Foot:** helm's one-line box and Send. "To send", with the value as lines,
  appears only once the page offers a value it calls ready; "Sent; can be sent
  again" after it went. A page that is not ready shows only its reason beside
  Send. A page that never offers (a camera, a chart) has nothing of helm's under
  it but the box. "Show what you sent (n)" folds the sends away. A page whose
  edits send themselves (step 14) shows no value and no "To send": only a quiet
  word on where the user's last change stands, and Send is for words.

What else may appear, each only while it is true:

| Condition                                | What helm shows                                     |
| ---------------------------------------- | --------------------------------------------------- |
| The page offers nothing                  | nothing; Send is off until words are typed          |
| The page offers a ready value            | "To send" and the value, above Send                 |
| The page's value is not ready            | "Not ready to send: _why_" beside Send              |
| Words typed beside a ready value         | "Sends the page's answer and your words."           |
| Words typed, page not ready              | "Sends your words alone." (and why)                 |
| The file could not be read again         | "Not current", with why (`panel-stale`)             |
| The file changed while the user typed    | "Updated", with Reload (`panel-updated`)            |
| The user went to another page of it      | Back, First page, and the page's file               |
| A question (show_panel, or a park on it) | "asks you", the facts line, Close without answering |
| A question on a phone                    | the card is a few lines; the page opens as a sheet  |
| An auto page: the user's change settling | "Will send in a moment" (no "To send", no value)    |
| An auto page: its change on its way      | "Sending…"                                          |
| An auto page: its change has gone        | "Sent to the agent"                                 |
| An auto page: the send failed            | "Not sent. Send sends it."                          |

The rest does not change the chrome, by design:

- **Kinds.** An open panel, a home and a question are one drawing
  (`panel-view.ts`; show_panel's held card shares `panelOffer`). A page read
  from a file and an inline one differ only in "Updated" and "Not current",
  which a file alone can give. Pages built of the kit's parts and pages that
  call `helm.offer` themselves both reach helm as an offer, drawn the same. A
  closed panel reopened from Artifacts is shown read-only, as an artifact, not
  in this card.
- **The session's state.** A send is a message, as one from the composer: it
  reaches a working session's turn and starts an idle one's, by the composer's
  own path. Its state is shown where the session's always is, not on the panel.
- **Where it is drawn.** Needs you, the overview, the chat and the side viewer
  draw the same card; full screen is the same frame, larger.
- **Providers.** Claude, Codex and Antigravity sessions all get the panel tools
  from helm's tool server, and a panel looks and sends the same whichever made
  it.

A `wait: true` panel counts as a held act: the session shows "Needs you: use
panel _title_", sits in the sidebar's "Needs you" group, and is pinned above the
composer as held acts are. A `wait: false` panel stays in the transcript, and
the session's details rail lists its open panels so the human can jump back to
one.

On a phone the frame takes the transcript's full width. A panel that needs more
can offer "Open full screen", which helm draws in its own overlay.

This also covers the request that questions be answerable one at a time and open
to clarification. The question card does that now (helm-drawn). A panel does it
by design: it sends as often as it likes, and the text box is always there.

## Containing the agent's HTML

The page holds the local key and a WebSocket that can drive every session. The
agent's HTML must not reach either. Nor may it load anything from elsewhere,
because a transcript may carry text from anywhere, and so may a panel.

- The frame's `src` is a helm route, `/panel/<sessionId>/<panelId>/<revision>`,
  never `srcdoc`. A `srcdoc` frame inherits the page's CSP
  (`script-src
  'self'`), which would block the agent's inline script.
- That route goes through `authorize()` like every request. Its response carries
  its own CSP:
  `sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline';
  style-src 'unsafe-inline'; img-src data: blob:; font-src data:;
  form-action 'none'; base-uri 'none'; frame-ancestors 'self'`.
  The CSP `sandbox` gives the document an opaque origin even when the URL is
  opened on its own. `default-src 'none'` with no `connect-src` means no fetch,
  no WebSocket and no beacon. Even if one got out, its origin is `null`, which
  `sameOrigin()` already refuses for an upgrade.
- The frame element has `sandbox="allow-scripts"`. It does not have
  `allow-same-origin`, `allow-top-navigation`, `allow-popups` or `allow-forms`.
- The page's own CSP gains `frame-src 'self'` and nothing else.
- Outside data reaches a panel only through the agent. If the panel needs an
  image, the agent inlines it as a data URL; a media file of the session's own
  loads by path, from the one route step 6 adds to `img-src` and `media-src`.

What this does not stop: a panel that looks like helm's own chrome and asks for
something. helm's header and footer sit outside the frame, and the frame has a
visible border, so the parts helm vouches for are always the parts outside it.

## Records

Everything is in the session's event log, append-only, as helm events:

- `helm.panel.opened {panelId, title, html, wait, toolUseId}`
- `helm.panel.updated {panelId, revision, html? , data?}`
- `helm.panel.sent {panelId, data, note?, final, issuedBy}`, written before
  delivery. Delivery uses the bus's ledger, so a send that arrives as helm dies
  is given once at the next start.
- `helm.panel.closed {panelId, by: "agent" | "user" | "turn", reason?}`

A panel's HTML is also in the provider's own `tool_use` event, stored verbatim.
The `helm.panel.*` events are what the page folds. The `/panel/` route serves
the newest revision from them.

The web half sends one new command,
`panel-send {sessionId, panelId, data,
note?, final}`, through `HostApi`, and
`panel-close`. `protocol.ts` validates `data` as JSON of bounded size and depth.

A `wait: true` panel whose turn ends (the user stopped it, or an error) is
closed `by: "turn"`. A send for a closed panel is refused with a receipt saying
so, as is an answer to a held act that is no longer pending.

## Providers

The tools ride helm's tool server, which every provider's session is given
(Codex's `mcp_servers`, ACP's `mcpServers`), so Claude, Codex and Antigravity
sessions all have them, and their panels are drawn alike.

## Built in steps

1. `show_panel` with `wait: true` only, a single send, the sandboxed route, and
   the card with helm's footer and sent-data tree. That already covers "richer
   than questions". Test it against `test/fake-driver.ts`.
2. `wait: false`, repeated sends as messages, `update_panel` with `data`, and
   the details rail's list of open panels.
3. `helm.state` across reloads, the full-screen overlay, and theme variables.
4. A small library of helm-provided building blocks the agent can pull in by
   name instead of writing them (ranked list, option cards with previews,
   checklist, diff picker). The question card becomes one of them.

## Later: integrity

Today the panel's script reports what the human did, and helm can only show the
human the report. A runtime helm owns would let helm vouch for it. The agent
would describe the panel in components and bindings rather than script, helm
would render them, and helm would record each input event itself. A send would
then be helm's account of what the user did, carried with the same standing as a
relayed message. The labels above ("reported by the panel's own script") are
there so the agent never learns to treat today's reports as more than that, and
so moving to the new runtime changes one label instead of every agent's habits.

## Provisional defaults

Chosen to keep going, not decided by the user. Change any of them freely.

- A `wait: false` panel's send reaches a running turn, as a bus message does.
- At most 5 open panels per session, beside its repository's home, and 256 KB of
  HTML per panel.
- A sub-agent's panel shows in its own session, with a "Needs you" entry like
  any held act. It does not show in the session above it.
