# Design: the user's hands in helm's browser, from anywhere

Status: design, not built. Builds on `docs/browser.md`, whose rules bind it.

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
  command the design adds and why each is unseen.
- **What reaches the page is what the human did.** A key the human pressed goes
  in as that key, at the moment they pressed it. A paste or a password manager's
  fill goes in as a paste. helm makes up no timing, no mouse path and no
  "human-like" jitter: that would be hiding more, which `docs/browser.md` rules
  out.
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
  ordinary one: `fromHuman()` passes, and an `external` token or an agent never
  does). It waits its turn in `#queue` like any call, so a tool call already
  under way finishes first. Then the human holds the tab. The agent's lease is
  **set aside, not ended**: its grant, its site list and the page all stay.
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
  is at `<url>` (`<title>`)." It is never told what was typed.
- **Sites, after a hand-back.** The human may go anywhere while they hold: the
  site guard (`Fetch.enable`) is lifted for them and put back on hand-back. If
  the tab is then on a site outside the session's list (a sign-in that ended on
  the identity provider), the session's **reads** are refused too, not only its
  navigations, until the tab is on an allowed site again. This is a new, general
  check: `onPage` compares `page.url()` with `sites()` before a read. It closes
  the gap the guard leaves anyway: today a page reached before the grant
  narrowed can still be read.
- **Ends by itself.** After 5 minutes with no input, or 30 minutes in all
  (configurable under `browser.takeOver`). Also when Chrome exits, or when the
  session it set aside is archived (the hold then simply ends: nobody resumes).
  **A closed socket does not end it at once.** Switching to the password manager
  app sends Safari to the background, and iOS drops its WebSocket. The hold
  waits 120 s for a page presenting the same take-over `id` to come back, then
  ends.
- **One human hold at a time.** A second device's Take over asks first ("Your
  other device has the browser. Take it here?"), then moves the hold, and the
  first view drops to watching. There is only ever one set of hands.
- **Audit, with no content.** Take-over start and end are appended to the event
  log of the session it set aside (or to helm's own log if none was set aside),
  with origin `human`: who, from when to when, and the URL it ended on. Never a
  key, never a frame. This is the "human's input is marked as the human's" of
  `docs/primitives.md`, kept at the level of acts and not keystrokes.

### Layer 2: input is off until taken (server and page)

- An open Browser view **watches only**. Its input is dropped by the server
  unless its socket is the one bound to the current take-over. The binding is
  made when the socket presents the take-over `id` on its first message, after
  `authorize()` and the key. The view shows **Take over** (one tap: the per-use
  start), and, while it holds, a coloured frame round the tab with **You have
  the browser · Hand back · 4:12 left**.
- This tightens today's behaviour. Today, every open view types. That is the one
  change a current user notices, and it is deliberate.
- The socket's own protection is unchanged: `authorize()`, same-origin and the
  local key. `/api/v1` gets no browser route, and an `external` origin cannot
  take over.

### Layer 3: seeing it well on a phone (page only)

- **Pinch to zoom and pan, in the page only.** The canvas is scaled with a CSS
  transform on the phone. Chrome's window, viewport and device scale factor
  never change (`Emulation.*` is never sent). One finger: tap clicks, drag
  scrolls the page, as now. Two fingers: pinch zooms and drags pan the image. A
  double tap zooms to 2× around the point, and again back to fit. Coordinate
  mapping stays the one existing formula, through the transform.
- **Sharper frames when zoomed.** The view tells the server its displayed width
  × devicePixelRatio × zoom. The server restarts the screencast with
  `maxWidth`/`maxHeight` to match: at least 800 px, at most 1600 px, never above
  the tab's real size. `startScreencast`'s size is an encoder setting and the
  tab never sees it. While frames arrive faster than the link drains them
  (`bufferedAmount` already drops stale ones above 2 MB), quality steps down
  from 70 to 45 and back.
- **Bandwidth and latency.** Frames are sent only on change, so a still page
  costs nothing. A 1170 px JPEG at q60 is about 40–120 KB. Scrolling bursts at
  10–20 frames/s, roughly 1–2 MB/s, and drops frames rather than queueing them
  on a weak link. Over Tailscale a tap's round trip is about 50–150 ms plus one
  frame. The view draws a small ring where a tap landed at once, so the touch
  feels taken before the frame confirms it.
- **The tab switcher, popups and dialogs** are layer 6.

### Layer 4: secrets

**Secret mode** is a state of the take-over. It turns on by itself when the
focused field is a password field (`type=password`), or a one-time-code field
(`autocomplete="one-time-code"`). The user can also turn it on by hand, for a
security answer, a recovery code, or an OTP field a site did not mark. How helm
knows what has focus: after each tap, `DOM.getDocument` (depth 1) and
`DOM.querySelector(":focus")` / `DOM.describeNode`. These are the DOM queries
`browser_type` already uses for `isPassword()`. They need no `DOM.enable` and
leave nothing in the page.

In secret mode:

1. **The phone's field becomes a secret field.**
   `<input type="password"
   autocomplete="current-password">`, or
   `autocomplete="one-time-code"` for a code. So iOS turns off prediction and
   learning, and offers the Passwords app or 1Password above the keyboard. Its
   suggestions are keyed to helm's own address, so the user picks "Passwords…"
   and searches for the site; a one-time code from Messages is offered on its
   own. Android's autofill works the same way. This is the "manage passwords" of
   the ask: the phone's own password manager fills helm's field, and helm passes
   it on.
2. **How it reaches the page.** A character the human types goes in as that key,
   `keyDown` (with its text) then `keyUp`, as they type it. The page sees real
   keystroke timing because it _is_ real. A fill or a paste (one input event
   carrying several characters) goes in as one `Input.insertText`, which is what
   a paste is to a page. Humans paste passwords from managers all the time, and
   sites accept it. Nothing is buffered: each event is forwarded and dropped.
3. **No agent sees it being typed.** The human holds, so every tool is refused,
   reads included (layer 1). When the hold ends while secret mode is on and the
   field still has content (the form was not sent), the view asks first: "There
   is still a secret in the page. Clear it, or hand back as it is?" Clearing is
   `Input.dispatchKeyEvent` select-all and Delete, which is the human's keys.
4. **No other viewer sees it.** While secret mode is on, frames go only to the
   socket bound to the take-over. Every other view (another device, a second
   tab) shows "The user is typing a secret" over a frozen, blurred last frame.
5. **helm never writes it.** The `/browser` socket's messages go into no log, no
   event, no store, no transcript, no error message. A parse failure logs the
   kind and length, never the text. A test drives a fake browser through a
   secret take-over and asserts the secret's bytes appear nowhere in the data
   directory or in helm's stdout and stderr.
6. **After the hold.** A password field's value is masked in Chrome's
   accessibility tree, and `outline()` drops the value of any node that
   `isPassword()` holds to be one. A test pins this, so a later snapshot cannot
   read a password left in a field. A one-time code is only as secret as the
   page leaves it. It is short-lived, which is the case the hold-end prompt
   covers.

What a secret still is not safe from, and the doc says so: an agent that reads
`data/local-key` could open `/browser` itself (README, "Permissions debt").
Point 4 keeps such a socket from seeing frames during a secret, but it could
take over. That needs the same fix as the debt's own (a key an agent cannot
read), not a browser-specific one.

### Layer 5: "hand me the browser at this step"

A new tool, `browser_hand_over({ why })`, for a session that holds the browser:

- It makes a **need** (`docs/primitives.md` #1), durable and worked out from the
  log: "Sign in to github.com in the browser: _why_", with one action, **Take
  over**. That opens the Browser view, already holding. On a phone it arrives
  through the ordinary Needs you, and through the indicator.
- The agent's lease stays (the page is not cleared). The tool's result tells it
  to park on a new helm condition, `browser-returned`, and end its turn. This is
  the existing `park_until` mechanism with one more `helm` action, and helm
  wakes it on hand-back with the URL and title it ended on.
- `browser_request` (sites) and `browser_hand_over` (hands) stay separate. The
  first is permission, the second is a step. An agent with no grant cannot hand
  over: it must hold the browser first.
- The instructions every session gets (`BROWSER_INSTRUCTIONS`) change from "say
  so and ask them to do it" to "call `browser_hand_over`".

### Layer 6: what Chrome draws outside the page

All of these use events and commands on the existing pipe, and none is visible
to the page:

- **JS dialogs.** `Page.javascriptDialogOpening` (Page is already enabled) shows
  the dialog's text as a sheet in the view. The human's answer is
  `Page.handleJavaScriptDialog`. When no human holds, the agent's tool result
  says a dialog is open, as now, and the agent cannot answer one; that is a
  separate decision, not made here.
- **Popups and new windows.** While the human holds, a window a page opens is
  **kept**, not closed. The OAuth popup is the common case. The view switches
  its screencast to the new target (`Target.attachToTarget`, flat session,
  `Page.enable`, `startScreencast`) and shows a strip of open windows to switch
  between. When the popup closes itself, the view goes back to the tab. On
  hand-back, any window still open but the tab is closed, so the session goes on
  with the one tab it knows and its site guard.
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

What the page can measure today stays exactly as it is. Every addition:

| Added                                                          | Seen by the page?                                                                                       |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `Page.startScreencast`, restarted at new sizes                 | No. An encoder setting; it changes no viewport or scale, and it is already on whenever someone watches. |
| CSS zoom and pan in helm's page                                | No. It happens on the phone.                                                                            |
| `DOM.getDocument` / `querySelector` / `describeNode` for focus | No. Already sent by `browser_type`, with no `DOM.enable`.                                               |
| Human keys as `dispatchKeyEvent`, a fill as `insertText`       | Same commands as today and as the agent's. Real cadence. No made-up timing.                             |
| `Page.handleJavaScriptDialog`                                  | No. Same as a click on the dialog.                                                                      |
| Popups kept and attached while the human holds                 | No. Attaching a target is the pipe's business; `Runtime.enable` is still never sent.                    |
| `Page.setInterceptFileChooserDialog` (later slice)             | To be tested before it ships.                                                                           |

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

Slice 1 re-runs the table in `docs/browser.md` ("What a page sees") with a view
open, a zoomed view and a take-over, against the same fingerprinting page,
Cloudflare challenge and Google sign-in.

## Security model

- **Who.** The principals of `/browser` today: the page of an allowlisted
  Tailscale login, or this Mac's page with the local key. Taking over is a
  human-origin command: `external` tokens and agents never pass. No new route,
  port, origin or listener. Nothing here touches `authorize()`.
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
- **Secrets.** See layer 4: never written, never read by agents mid-typing,
  never framed to another viewer, filled by the phone's own manager. The
  remaining hole is the existing `local-key` debt, named in README.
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
  hiding, which `docs/browser.md` refuses. A paste is honest and accepted.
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
- The detectability rule stays one line: _nothing reaches Chrome but the pipe's
  commands already in use, and the human's own acts_.

## Build plan

1. **View-only by default, with the human lease.** `TakeOver` in `Browser`;
   take-over and hand-back as human-origin commands; input dropped unless bound
   to the hold; tools refused while it is held; idle and total timeouts with a
   reconnect grace; indicators in the view, the header and the indicator state;
   audit events. The fingerprint table re-run with a view and a hold. Tests
   against `test/fake-driver.ts` and a fake `Launched`.
2. **Phone comfort.** Pinch and pan, double-tap zoom, screencast size and
   quality following the view, a tap ring. JS dialogs as sheets. Popups kept,
   attached and switchable while the human holds, and closed on hand-back. The
   reads-follow-sites check after a hand-back.
3. **Secrets.** Focus detection; secret mode with the phone's
   password/one-time-code field; per-key versus paste delivery; frames to the
   holder only; the hold-end clear prompt; `outline()` masking and its test; the
   no-bytes-anywhere test.
4. **Hand-over.** `browser_hand_over`, its need and its Take over action,
   `browser-returned` for `park_until`, and the new agent instructions.
5. **Later, each on its own:** file upload through the phone's picker (tested
   for detectability first); an opt-in read-only window capture for Chrome's own
   dialogs.
