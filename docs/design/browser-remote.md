# Design: the user's hands in helm's browser, from anywhere

Status: slices 1 to 4 built (`docs/browser.md`, "In the page" and "A step that
is the user's"). Builds on `docs/browser.md`, whose rules bind it.

## The ask

> Is there a way to allow remote visibility into the browser helm is
> controlling? Ideally so I could do clicks and key presses remotely to manage
> passwords etc. Design carefully and cleverly. The way helm does browser
> automation was picked very carefully based on what would work for scraping on
> sites.

## What already exists

Most of the plumbing is built (#43, #58, `docs/browser.md`, "In the page"):

- **Frames out.** The header menu's **Browser** opens
  `src/client/browser-view.ts`. It opens a WebSocket, `/browser`, that goes
  through `authorize()`, the same-origin check and the local key. Host-side,
  `Browser.watch()` (`src/browser/browser.ts`) runs `Page.startScreencast` over
  the existing debugging pipe (JPEG q70, at most 1600 px). Chrome sends a frame
  only when the tab changes, and stops casting when the last viewer leaves.
- **Input back.** Mouse, keys, pasted text, typed text (one field under the
  address bar, since a picture raises no keyboard), back, forward, reload, go
  to. All of it is parsed by `parseBrowserInput()` and carried out with
  `Input.dispatchMouseEvent`, `Input.dispatchKeyEvent`, `Input.insertText` and
  `Page.navigate`. A finger's tap is a click and a drag is a wheel scroll.
  Coordinates are scaled from the canvas to the frame's CSS size, so Chrome's
  window is never resized.
- **No script from the page.** Nothing that comes in can run script in the tab.

So the answer to "is there a way" is already yes, for watching and for plain
typing. What is missing is what makes it safe and comfortable to use for
**secrets**, and with an agent at work in the same tab:

1. **No idea of who is acting.** "Watching is not holding": the user's input and
   an agent's tool calls interleave in one tab. An agent can call
   `browser_screenshot` or `browser_snapshot` while the user types a one-time
   code, or click away from the field mid-password.
2. **Input is always on.** Any open Browser view, on any of the user's devices,
   drives the signed-in browser, with nothing on screen to say so and no end.
3. **The phone's typing field is a plain text field.** iOS learns from it,
   predicts it and shows it. It is `autocomplete="off"`, so neither the phone's
   password manager nor an SMS one-time code can fill it.
4. **What Chrome draws outside the page is invisible.** That covers a JS
   `alert`/`confirm`, a sign-in popup ("Sign in with Google" opens a window, and
   today helm closes it while a session holds the browser), a file picker and a
   permission prompt.
5. **An agent cannot hand the user the browser at a step.** It can say "please
   sign in", but nothing ties that to the browser view, the agent's lease or its
   wake-up.
6. **Small screen.** A desktop-sized tab on a phone is small, and pinch does
   nothing.

## Principles

- **Nothing new for the page to see.** Every byte that reaches Chrome goes over
  the pipe helm already owns. No new launch switch, no emulation override, no
  script injected or evaluated, no `Runtime.enable`, no change of window size,
  device scale factor or user agent. Section "Detectability" lists every CDP
  command the design adds, what a page could observe of it, and how it is
  tested.
- **What reaches the page is what the human did.** A key the human pressed goes
  in as that key, at the moment they pressed it. A paste or a password manager's
  fill goes in as committed text, as Chrome's own autofill would put it. helm
  makes up no timing, no mouse path and no "human-like" jitter: that would be
  hiding more, which `docs/browser.md` rules out.
- **The human's hands are a holder.** The existing one-holder lease gains a
  second kind of holder, the human, who outranks any session. Holding is
  explicit, shown everywhere, and it ends.
- **A secret is the human's alone.** It is never written by helm, never readable
  by an agent while it is typed, and never shown to another viewer.
- **Reach stays exactly where it is.** The same principals can reach it as can
  reach `/browser` today: helm's own page, as an allowlisted Tailscale login or
  on this Mac with the local key. Never an `/api/v1` token, never an agent's
  tool. Nothing in this design widens who can reach helm. It narrows what an
  open page does by default.

## The design, in layers

### Layer 1: the human lease (host, `src/browser/browser.ts`)

`Browser` holds `#holder: string | null` (a session id). It gains a
**take-over**:

```ts
interface TakeOver {
  id: string; // random, 128 bits; the page keeps it to resume
  by: string; // the authorized user (Tailscale login or "local")
  since: number;
  lastInput: number;
  secret: boolean; // see layer 4
  paused: string | null; // the session whose lease it set aside, if any
}
```

- **Take over** (a command through `HostApi.execute()`, so the gate is the
  ordinary one: `fromHuman()` passes, and an `external` token or a bus message
  never does). The agent's lease is **set aside, not ended**: its grant, its
  site list and the page all stay.
- **Ownership is an operation lock, not only an acquisition.** Today
  `Browser.page()` queues only the _getting_ of the tab; the tool then acts in
  `drive()` outside the queue, the user's `input()` bypasses the queue
  altogether (including the async continuation of back and forward), and
  `browser_release` skips `onPage()`. So "a queued take-over waits for the tool
  in flight" would be false today. Slice 1 makes every whole operation (a tool's
  act from start to result, a human input, a release, a take-over, a hand-back)
  run under one lock, stamped with the owner and a **generation**. Work stamped
  with an old generation is refused when it reaches the tab, not when it was
  queued. The view says **You have the browser** only once the agent's operation
  in flight has drained.
- **While the human holds**, every browser tool of every session is refused
  before it touches the tab, with what the agent can do about it:

  > The user has taken over the browser (since 14:02). Your hold on it is kept.
  > To wait for them, park on the helm condition `browser-returned` and end your
  > turn.

  It is refused, not blocked: a tool call held for minutes runs into providers'
  own tool timeouts (Antigravity cuts at 180 s), and a refusal says why. Reads
  are refused too (snapshot, screenshot), which is what keeps layer 4 sound.
- **Hand back.** The human taps **Hand back**, or the take-over times out
  (below). The paused session holds the tab again _on the page the human left it
  on_. That is the point: it continues signed in. It is told once, in its next
  tool result or as a wake (layer 5): "The user handed the browser back. The tab
  is on `<origin>`." That is the scheme and host only: a full URL can carry an
  OAuth code, and a title can carry anything. It is never told what was typed.
- **Before the lease goes back, the tab is made safe, and it fails closed.** In
  this order, each step confirmed: popups the human opened are closed and their
  closure confirmed (layer 6); the session's current grant is read again (it may
  have changed during the hold); the site guard (`Fetch.enable`) is put back;
  the committed document's URL is read. Only then is the lease published. If any
  step fails, the tab goes to `about:blank` and the session is told why.
- **Sites, after a hand-back.** The human may go anywhere while they hold: the
  guard is lifted for them, as it is when no session holds and the user browses
  from the view today. If, after hand-back, the committed document is outside
  the session's list (a sign-in that ended on the identity provider), **every**
  tool is refused, acts as well as reads, except a `browser_navigate` to an
  allowed site. The check runs under the operation lock, so a navigation cannot
  slip between check and act. This is a new, general check, and it also closes
  an existing gap: today a page reached before the grant narrowed can still be
  read and clicked. As before, the guard judges where the tab goes, not what an
  allowed page embeds.
- **Ends by itself.** After 5 minutes with no input, or 30 minutes in all
  (configurable under `browser.takeOver`). Also when Chrome exits, or when the
  session it set aside is archived (the hold then simply ends: nobody resumes).
  An unattended end after secret entry is handled differently (layer 4, point
  5).
- **A closed socket does not end it at once.** Switching to the password manager
  app sends Safari to the background, and iOS drops its WebSocket. The hold
  waits 120 s for its view to come back. The take-over `id` is a name and
  carries no authority. Resuming takes a **per-view secret**: 32 random bytes
  the server gives only to the socket that took over, which the page keeps in
  memory (and `sessionStorage`, for a reload). It is bound to the same
  authorized principal (the same Tailscale login, or local with the key). It is
  rotated on every resume, and the old socket and any input it had queued are
  dropped.
- **One human hold at a time.** A second device's Take over asks first ("Your
  other device has the browser. Take it here?"), then moves the hold. The first
  view's secret is revoked, and that view drops to watching. There is only ever
  one set of hands.
- **Audit, with no content.** Take-over start and end are appended to the event
  log of the session it set aside (or to helm's own log if none was set aside),
  with origin `human`: who, from when to when, and the origin it ended on. Never
  a key, a frame, a full URL or a title. This is the "human's input is marked as
  the human's" of `docs/primitives.md`, kept at the level of acts and not
  keystrokes.

### Layer 2: input is off until taken (server and page)

- An open Browser view **watches only**. Its input is dropped by the server
  unless its socket holds the current take-over's per-view secret. The view
  shows **Take over** (one tap: the per-use start), and, while it holds, a
  coloured frame round the tab with **You have the browser · Hand back · 4:12
  left**.
- **Other views see nothing while a human holds.** Spectator frames are paused
  server-side for the whole hold, not only during a secret: a focus check after
  a tap races rendering, and an overlay drawn by the client cannot take back a
  frame already sent. Holding starts a new **capture generation**. The replay
  cache (`#lastFrame`, sent at once to a view that opens) is cleared at the
  start and the end of a hold, and frames of an earlier generation are dropped.
  Other views show "The user has the browser", with no picture.
- This tightens today's behaviour. Today, every open view types. That is the one
  change a current user notices, and it is deliberate.
- **The socket's checks get stricter.** `/browser` passes `authorize()`, then
  `sameOrigin()`, then the local key (for a local request). `sameOrigin()`
  compares hosts only: it ignores the scheme and accepts `X-Forwarded-Host`.
  Slice 1 makes `/browser` (and the take-over command) require the exact
  canonical origin: scheme, host and port, from the loopback address or the
  served tailnet name. Tests cover a token-only request, a foreign origin and a
  login not on the list. `/api/v1` gets no browser route, and an `external`
  origin cannot take over.

### Layer 3: seeing it well on a phone (page only)

- **Pinch to zoom and pan, in the page only.** The canvas is scaled with a CSS
  transform on the phone. Chrome's window, viewport and device scale factor
  never change (`Emulation.*` is never sent). One finger: tap clicks, drag
  scrolls the page, as now. Two fingers: pinch zooms and drags pan the image. A
  double tap zooms to 2× around the point, and again back to fit. Coordinate
  mapping stays the one existing formula, through the transform.
- **The screencast stays as it is** (q70, at most 1600 px) at first. Following
  the view's size and quality is a later step, with its own acceptance test,
  because restarting the cast is a new pattern to check (see "Detectability").
- **Bandwidth and latency.** Frames are sent only on change, so a still page
  costs nothing. A 1600 px JPEG at q70 is about 80–200 KB. Scrolling bursts at
  10–20 frames/s, a few MB/s, and drops frames rather than queueing them on a
  weak link (`bufferedAmount` over 2 MB already skips). Over Tailscale a tap's
  round trip is about 50–150 ms plus one frame. The view draws a small ring
  where a tap landed at once, so the touch feels taken before the frame confirms
  it.
- **The tab switcher, popups and dialogs** are layer 6.

### Layer 4: secrets

**Secret mode** is a state of the take-over, **started explicitly**: a key
button in the view, **Enter a secret**. Before the phone's field takes focus,
the view switches it to its secure form, so no character of a secret ever passes
through the ordinary typing path. helm also _suggests_ secret mode (highlights
the button) when it sees focus on a password or one-time-code field. It finds
this after a tap with `DOM.getDocument` (depth 1) and
`DOM.querySelector(":focus")` / `DOM.describeNode`, which need no `DOM.enable`.
That is only a hint, since `:focus` in the main document misses iframes, shadow
trees and replaced fields. It is never the gate.

In secret mode:

1. **The phone's field is a secret field.**
   `<input type="password"
   autocomplete="current-password">`, or
   `autocomplete="one-time-code"` for a code. So iOS turns off prediction and
   learning, and offers the Passwords app or 1Password above the keyboard. Its
   suggestions are keyed to helm's own address, so the user picks "Passwords…"
   and searches for the site; a one-time code from Messages is offered on its
   own. Android's autofill should work the same way (to verify on devices, slice
   3). Above the field, the view shows **the origin it goes to** (the tab's
   committed origin, read just before), so the user sees which site receives
   what they fill. The field is cleared after each send. This is the "manage
   passwords" of the ask: the phone's own password manager fills helm's field,
   and helm passes it on.
2. **How it reaches the page.** A character the human types goes in as that key,
   `keyDown` (with its text) then `keyUp`, as they type it. The page sees real
   keystroke timing because it _is_ real. A fill (one input event carrying
   several characters) goes in as one `Input.insertText`. To the page that is
   text committed with no key events, as an IME or Chrome's own autofill commits
   it. It is **not** a paste: no `paste` event, and no clipboard. It is what
   `browser_type` already sends for an agent. A site that watches keystroke
   rhythm on a password field may notice it. If one does, the user types the
   password out instead: real keys, real timing. helm never splits a fill into
   made-up keystrokes. Nothing is buffered: each event is forwarded and dropped.
3. **No agent sees it being typed.** The human holds, so every tool is refused,
   reads included (layer 1), and spectators get no frames (layer 2).
4. **No agent sees it after.** Once secret mode has been used in a hold, the tab
   is _tainted_ until the user, at **Hand back**, says the page is clean. The
   view shows the tab one last time and asks: "A secret was entered here. Hand
   back this page?" Clearing a field by keys is not offered, since it can hit
   another field, and copies of the secret can sit in a reveal widget, a
   validation message or another frame. A sign-in that went through has usually
   left the page anyway. The user's yes is what lets reads resume.
5. **An unattended end after a secret** (idle, the time limit, the grace running
   out) cannot ask. So it resets the tab to `about:blank` before the session's
   lease is published, and the session is told: "The user's take-over ended
   without a hand-back; the page was cleared."
6. **Snapshots never carry a password.** `outline()` emits every node's value
   today. Slice 3 makes `snapshot()` look up, for each textbox that has a value,
   whether its DOM node is a password field (`isPassword()`, batched), and drop
   the value if it is. Tests pin it twice: the outline of a page with a filled
   password field, and a screenshot of it (Chrome draws bullets).
7. **helm never writes it.** The `/browser` socket's messages go into no log, no
   event, no store, no transcript, no error message, no client telemetry. A
   parse failure or a CDP error logs the kind and length, never the text or the
   CDP params. A test drives a fake browser through a secret take-over, then a
   CDP error, a disconnect and a helm restart. It asserts the secret's bytes
   appear nowhere in the data directory or in helm's stdout and stderr.

**Where this stops, honestly.** helm's own guarantees hold against agents that
go only through helm. An agent running as the user can read `data/local-key`,
open `/browser` as the human, and take over. It can also start its own Chrome on
the profile directory (README, "Permissions debt";
`docs/design/tool-pipe-key.md`, which concedes the same ceiling: helm's line
there is the provider's sandbox and the user's approvals). No browser-specific
measure fixes that, and no design for a key that agents cannot read exists yet.
So secret mode protects a secret from agents using helm's tools, from other
viewers and from helm's own logs, but not from an agent set on attacking helm.
That is still far better than today, where the user types passwords into the
same view with an agent free to take a screenshot mid-word. The view says so in
one line beside **Enter a secret**.

### Layer 5: "hand me the browser at this step"

A new tool, `browser_hand_over({ why })`, for a session that holds the browser:

- It makes a **need** (`docs/primitives.md` #1), durable and worked out from the
  log: "Sign in to github.com in the browser: _why_", with one action, **Take
  over**. That opens the Browser view, already holding. On a phone it arrives
  through the ordinary Needs you, and through the indicator.
- The agent's lease stays (the page is not cleared). The tool's result tells it
  to park on a new helm condition, `browser-returned`, and end its turn. This is
  the existing `park_until` mechanism with one more `helm` action, and helm
  wakes it on hand-back with the origin the tab ended on.
- `browser_request` (sites) and `browser_hand_over` (hands) stay separate. The
  first is permission, the second is a step. An agent with no grant cannot hand
  over: it must hold the browser first.
- The instructions every session gets (`BROWSER_INSTRUCTIONS`) change from "say
  so and ask them to do it" to "call `browser_hand_over`".

### Layer 6: what Chrome draws outside the page

All of these use events and commands on the existing pipe. None injects anything
into a page, but some change what a page can observe of its own action (a
dialog's answer, a popup's life), so each is tested on controlled pages before
it ships:

- **JS dialogs.** `Page.javascriptDialogOpening` (Page is already enabled) shows
  the dialog's text as a sheet in the view. The human's answer is
  `Page.handleJavaScriptDialog`. The answer and its timing are the human's, as a
  click on Chrome's own dialog would be. While a secret is being entered,
  spectators get no dialog text either. Today an agent is not told that a dialog
  is open (its tool simply stalls); telling it is a small separate fix, and
  letting it answer one is a separate decision, not made here.
- **Popups and new windows.** While the human holds, a window a page opens is
  **kept**, not closed. The OAuth popup is the common case. The view switches
  its screencast to the new target (`Target.attachToTarget`, flat session,
  `Page.enable`, `startScreencast`) and shows a strip of open windows to switch
  between. When the popup closes itself, the view goes back to the tab. On
  hand-back, any window still open but the tab is closed, and its closure
  confirmed, before the lease goes back (layer 1). The session goes on with the
  one tab it knows and its site guard. A popup kept open, and its `opener`, are
  what a human's Chrome would show the page anyway. A popup a page opens while a
  session holds the browser was closed at first; it is now kept for the human
  too, shown to nobody until they take over (`docs/browser.md`, "Authority").
- **File pickers** (a later slice). `Page.setInterceptFileChooserDialog` while
  the human holds; the view offers the phone's own file picker, the file travels
  over the socket into a temporary file outside the profile, and
  `DOM.setFileInputFiles` sets it. To be checked against the fingerprint pages
  before it ships, since interception is the one command here that changes what
  happens on a page's own action.
- **Not reachable, said plainly in the view:** passkeys and Touch ID (WebAuthn
  is drawn by Chrome and the OS; a virtual authenticator would be a fake one and
  is rejected), permission prompts, and Chrome's own bubbles. The view names the
  Mac for these. A site with a password or one-time-code fallback works.

## Detectability

Claims here are specific and each is tested, not asserted: slice 1 re-runs the
table in `docs/browser.md` ("What a page sees"), and each slice adds controlled
test pages for what it adds (key and composition events, focus, popups,
dialogs). Every addition:

| Added                                                          | Seen by the page?                                                                                                                                 |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Page.startScreencast`, as today, while someone watches        | Not seen today (the fingerprint table was run with it). Restarting it at new sizes is deferred until tested.                                      |
| CSS zoom and pan in helm's page                                | No. It happens on the phone.                                                                                                                      |
| `DOM.getDocument` / `querySelector` / `describeNode` for focus | Expected not: no `DOM.enable`, nothing in the page. `describeNode` is already sent by `browser_type`; the query sequence is new, so it is tested. |
| Human keys as `dispatchKeyEvent`, a fill as `insertText`       | Same commands as today and as the agent's. Real cadence for keys. A fill is text with no key events (not a paste event).                          |
| `Page.handleJavaScriptDialog`                                  | The page sees the answer and when it came, as with any human answer.                                                                              |
| Popups kept and attached while the human holds                 | The popup lives, as in any Chrome. Attaching injects nothing; `Runtime.enable` is still never sent. Focus and visibility to be tested.            |
| `Page.setInterceptFileChooserDialog` (later slice)             | To be tested before it ships.                                                                                                                     |

Not sent, ever: `Emulation.*`, `Runtime.*`,
`Page.addScriptToEvaluateOnNewDocument`, `Input.dispatchTouchEvent` (a touch on
a desktop Chrome whose `maxTouchPoints` is 0 would itself be a tell),
`WebAuthn.*`, new launch switches.

One signal CDP input carries already, for the agent's clicks as for the human's:
a synthesized mouse event's screen coordinates come from the tab, not the
screen, and a phone's tap arrives with no mouse path before it. This design
neither adds nor hides that. A desktop browser's view sends the real mouse
moves, and a phone sends taps. If a site comes to refuse that, the rule in
`docs/browser.md` stands: the site is not used through helm.

The fingerprint re-run covers a view open, a zoomed view and a take-over,
against the same fingerprinting page, Cloudflare challenge and Google sign-in.

## Security model

- **Who.** The principals of `/browser` today: the page of an allowlisted
  Tailscale login, or this Mac's page with the local key. Taking over is a
  human-origin command: `external` tokens and bus messages never pass. No new
  route, port, origin or listener. `authorize()` is unchanged; `/browser`'s
  origin check becomes exact (layer 2). Resuming a hold takes a rotating
  per-view secret bound to the principal, never the take-over's id alone.
- **When.** Only during an explicit take-over, started per use, shown in the
  view (frame and countdown), in helm's header on every device ("Browser: you,
  from iPhone"), in the session the hold set aside, and to the indicator program
  as a state field, so a lamp can show it. It ends on idle (5 min), on the whole
  limit (30 min), or a short grace after the socket goes.
- **Not an indicator inside Chrome.** Anything drawn in the page would be
  injected into the page, and that is a signal. Chrome's own window on the Mac
  shows the page changing; the indicator and helm's page carry the rest.
- **What an open page could do before, and can do now.** Before: drive the
  browser silently, from any open view. Now: watch, and drive only after a
  visible take-over. The page was always able to grant a session the browser and
  approve its acts, so the browser was never reachable by anyone who could not
  already reach everything. This is why the design widens nothing, and so asks
  no reach decision.
- **The site guard.** The human goes anywhere while holding, as from the view
  today. The session they set aside gets the tab back only after its current
  grant and guard are back and the document is on an allowed site, or else can
  only navigate to one. It fails closed.
- **Secrets.** See layer 4: entered only in an explicit secure field, never
  written, never readable by agents' tools during the hold or after it until the
  user hands back the page, never framed to another viewer, filled by the
  phone's own manager, with the receiving origin shown. The remaining hole is
  the existing `local-key` debt: an agent set on attacking helm can act as the
  human.
- **A lost or unlocked phone.** It is the same risk as helm's page itself, which
  can do far more. The take-over timeout bounds a forgotten hold, not a stolen
  phone. A future `browser.takeOverConfirm` (a second tap from another of the
  user's devices) is possible, and not proposed.

## Rejected

- **OS screen capture of Chrome's window (ScreenCaptureKit) with injected OS
  input (CGEvent).** Its one advantage is that it shows Chrome's own dialogs
  (passkey QR, permission prompts). The costs: Screen Recording and
  Accessibility permissions for helm (a machine change); nothing at all on a
  locked screen or with the display asleep, which is exactly when helm works
  unattended; the real cursor moves and focus is stolen from someone at the Mac;
  and input lands in whatever window is in front. The pipe's screencast has none
  of these problems. A read-only window capture, for Chrome's own dialogs only,
  could be a later addition, behind its own opt-in.
- **VNC, Screen Sharing, Chrome Remote Desktop.** The whole desktop, a second
  authentication system (and for CRD a Google account and a relay), and the same
  locked-screen problem. They open far more than one tab.
- **A debugging port, or Chrome's DevTools screencast front end.** Ruled out by
  `CLAUDE.md`: any local process could drive the signed-in browser.
- **A second Chrome, or a headless one, for the remote view.** Sign-ins would
  not be shared, which is the point of the browser. Headless is taken for a bot
  (`docs/browser.md`).
- **A mobile-sized view by emulation** (`Emulation.setDeviceMetricsOverride`, a
  touch-enabled emulation). It changes `innerWidth`, DPR, media queries and
  touch support mid-session, which is a fingerprint change, and a site gets a
  different layout from the one the agent sees. Zooming the picture is enough.
- **Synthesized human cadence for a password manager's fill.** That would be
  hiding, which `docs/browser.md` refuses. A fill goes in as committed text, as
  autofill does; the user can type it out if a site minds.
- **Faking a paste** (a `paste` event with clipboard data). Only by script in
  the page, which is a signal and is ruled out.
- **Clearing a secret by keys at hand-back.** It can hit another field and
  misses copies; the taint rule (layer 4) replaces it.
- **Blocking (not refusing) agents' calls during a take-over.** Tool timeouts,
  and an agent that cannot say why it is stuck.
- **A browser-only login list** (`browser.remoteLogins`). helm's page is already
  the whole authority. A narrower list for one feature is cheap to add later if
  `allowedLogins` grows past the owner.

## Why it will not be regretted in six months

- It adds no transport and no new kind of input. It is the screencast and
  dispatch already in use and tested, plus a holder. If the screencast is ever
  swapped (say, for WebRTC), the lease, secrets and hand-over layers do not
  change.
- The lease extension is the existing one-holder rule with a human ranked first.
  It is what "the user can always say who is acting as them" already meant, and
  it removes today's interleaving instead of adding a mode.
- Secrets ride on the phone's own password manager and one-time-code autofill.
  There is no vault in helm, nothing to sync and nothing to breach.
- Hand-over is a need plus a park condition: two existing primitives, durable
  across a restart, with one new action each.
- The detectability rule stays one line: _nothing reaches Chrome but the pipe,
  nothing is injected into a page, nothing about the window or device changes,
  and every input is an act the human did_.

## Build plan

1. **View-only by default, with the human lease.** The operation lock and
   generations; `TakeOver` in `Browser`; take-over and hand-back as human-origin
   commands; the exact-origin check on `/browser`; input taken only from the
   socket with the per-view secret, with the reconnect grace; spectators paused
   and the replay cache cleared during a hold; tools refused while it is held;
   the fail-closed hand-back (popups closed, grant read again, guard back,
   document on an allowed site) and the navigate-only rule; idle and total
   timeouts; indicators in the view, the header and the indicator state; audit
   events with origins only. The fingerprint table re-run with a view and a
   hold. Tests against `test/fake-driver.ts` and a fake `Launched`. _As built
   (#231):_ the limits are constants (5 min, 30 min, 2 min), not yet config; a
   take-over with no session set aside is in no log, only shown; the fingerprint
   table was not re-run, since slice 1 sends Chrome nothing it did not send
   before (the cast is stopped and started, as when a view opens).
2. **Phone comfort.** Pinch and pan, double-tap zoom, a tap ring. JS dialogs as
   sheets. Popups kept, attached and switchable while the human holds. Each
   tested on controlled pages. _As built:_ the zoom math is
   `src/client/browser-zoom.ts`, pure and unit-tested; a double tap's second tap
   zooms and is not sent as a click (the first is, at once: no tap waits to see
   if a second comes); a wheel with Control (a trackpad's pinch) zooms the
   picture too, where before it reached Chrome as a page zoom. A dialog that
   opens mid-act ends the act's turn at once, and the rest of the act is refused
   at the pipe (a gated `Page`), so it cannot act later; the human's input that
   opened one ends its turn the same way, and input is dropped while a dialog
   waits, so a modal dialog cannot hold the operation lock. The Page domain is
   now enabled on the tab when Chrome starts, so a dialog is seen with no view
   open. Watchers are told a dialog's text while nobody holds the browser (they
   see the page then anyway), and see it without the buttons. Any new page
   target is kept during a hold, not only one with an opener (a `noopener`
   sign-in window too). At hand-back, helm closes every page target Chrome lists
   but the tab (`Target.getTargets`, not only those it attached) and looks again
   until none is left, for at most 2 s; failing that, the tab goes to
   `about:blank` and the session is told, whether or not one was set aside. Each
   look lists every window anew, so one opened during the closure is closed too;
   the whole settling has deadlines well inside one turn's, and no session takes
   the tab until it is done. A dialog carries an id, and an answer is given only
   to the dialog it names. A dialog in any window ends the human's input turn,
   since a window of the same site shares the tab's process. "Each tested on
   controlled pages" is against the fake Chrome only: no live fingerprint
   re-run, since nothing new reaches a page but a dialog's answer and a popup
   kept alive, as in any Chrome.
3. **Secrets.** **Enter a secret** with the secure phone field and the receiving
   origin shown; the focus hint; per-key versus fill delivery; the taint rule
   and the unattended reset; `snapshot()` dropping password values, with its
   outline and pixel tests; the no-bytes-anywhere test across errors,
   disconnects and restart. Checked on a real iPhone (Passwords, 1Password, SMS
   code) and, if one is to hand, an Android phone. _As built:_ secret mode is
   two messages of the view's socket, a `secret-mode` control and a `secret`
   input, apart from ordinary typing, and the server drops a `secret` unless the
   view holding the browser is in secret mode. The phone's one typing field
   becomes the secure field in the tap that starts it, before it is focused (a
   phone raises its keyboard only for a focus a tap makes). Which of key or fill
   is decided on the host by the character count of one input event
   (`secretCommands`); a typed key carries a code and key code only for letters
   and digits. Beyond the design, the receiving origin is not only shown but
   held to: the host reads the page's origin before each secret input and, if it
   changed, ends secret mode and sends nothing more; a window switch, or the
   window closing, ends it too. Taint starts when secret mode starts, not at the
   first character. Hand back after a secret offers three answers: hand back
   this page, clear it then hand back, or keep it; the server refuses a
   hand-back of a tainted hold that carries neither yes nor clear. An unattended
   end after a secret clears the tab whether or not a session was set aside (any
   session could take the tab next), and a clearing that cannot be seen to land
   leaves every tool but `browser_navigate` refused (`BrowserUnclean`). The
   session's log notes a clearing. A snapshot asks every valued text field's
   node at once, and also drops the value of one whose node cannot say. It drops
   too the value of a one-time-code field, and of any field that had focus while
   a secret was entered (kept by backend id, so a site's "show password" cannot
   reveal it to a snapshot). The view sends nothing until it shows the origin,
   and secret mode ends when the view goes away; a resumed view starts it again.
   A clearing that failed is lifted only once the tab is at another address (a
   jump within the page does not count). Whether `DOM.getDocument` turns on
   Chrome's DOM tracking for the nodes it returns, and so sends DOM events over
   the pipe, is to be checked live; they are not logged either way. The focus
   hint runs after every mouse release while held, desktop click or tap. The
   sentinel test drives the host with a file-backed store through a secret
   take-over, a fill Chrome refuses with the secret in its error, a malformed
   message carrying it, a prompt's answer, a dropped and resumed view, Chrome
   quitting and a restart, with console and stdout/stderr captured. Not done
   here: the pixel test of a filled password field (the fake Chrome draws
   nothing), and the real iPhone and Android checks (no phone here; proposed as
   a live check).
4. **Hand-over.** `browser_hand_over`, its need and its Take over action,
   `browser-returned` for `park_until`, and the new agent instructions. _As
   built (#235):_ the need is the hand-over's own `waiting_on_user` event,
   carrying the origin and why, so the page's Needs you and `NeedItem` (kind
   `browser`) read one record; it is open while the session holds the browser,
   nothing has been said to it since, and no take-over has ended after it. Its
   line reads "Take over the browser on _site_: _why_" rather than "Sign in to
   …", since the step may be a code or a captcha. Besides Take over it has **Not
   now**, which a token may also send; Take over has no command at all, so
   nothing but the page's own tap reaches it. A park on `browser-returned` also
   wakes when the session no longer holds the browser (released, taken back, or
   a restart of helm, which ends the lease), and is a wait on the user only when
   a hand-over is open: parked after a take-over of the user's own, it lists
   nothing.
5. **Later, each on its own and with its own detectability test:** screencast
   size and quality following the view; file upload through the phone's picker;
   an opt-in read-only window capture for Chrome's own dialogs.
