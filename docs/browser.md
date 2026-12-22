# helm's browser

## Why

Much of what an agent is asked for ends at a site the user is signed in to: read
the failing run, file the issue, check the dashboard. A provider's own fetch
tool sees such a site signed out. The vendors' own browser features do not fill
the gap for helm: they differ per provider, one provider has none that its
programmatic interface reaches, each keeps its own sign-ins, and none can be
seen by a user who is not at the Mac helm runs on.

So helm has one browser of its own. The user signs in to sites in it once; a
session they allow then acts there as them, whichever provider it runs on.

## What it is

- **A real Chrome.** The Chrome installed on the Mac, with a window, started by
  helm on a profile directory of helm's own (`browser.profileDir`). Not the
  user's everyday profile, not headless, not a bundled Chromium.
- **Driven over the debugging pipe** (`src/browser/cdp.ts`). A debugging port on
  loopback takes any local process, and whoever connects drives a browser the
  user is signed in to. The pipe belongs to the process that started Chrome.
- **By helm's own tools** (`src/host/browser-tools.ts`), which every provider
  gets the way it gets helm's other tools. They speak the DevTools protocol
  directly (`src/browser/page.ts`); there is no automation library.
- **Started behind what the user is doing.** Chrome is started with no window
  (`--no-startup-window`) and helm opens the one tab in the background, so the
  Mac's front app stays in front. A window Chrome opens by itself as it starts
  comes to the front.
- **Drawn when nobody can see it.** The Mac may be left with Chrome's window
  covered, or its display asleep, while agents work on. macOS then tells Chrome
  the window is hidden, and Chrome stops drawing the tab and slows its timers,
  so a page stalls and a screenshot waits for a frame that never comes. So
  Chrome is started with `CalculateNativeWinOcclusion` among its
  `--disable-features`, and with `--disable-backgrounding-occluded-windows`,
  `--disable-renderer-backgrounding` and
  `--disable-background-timer-throttling`. A screenshot not taken within 5 s is
  asked again under a screencast of 16×16 frames, which makes Chrome draw the
  tab, and the screencast is stopped once there is a picture; after 20 s in all
  the tool fails, and says why. A screencast the user's view has on is left as
  it is.
- **Off unless the config turns it on** (`"browser": { "enabled": true }`), and
  started only when a session first uses it.

helm starts Chrome and speaks to it. It never opens a file in the profile
directory: the cookies and sign-ins there are Chrome's. The directory is outside
helm's data directory by default, so that no backup of helm's data copies it.

## Authority

As with another machine (`docs/machines.md`):

- **Only the human lets a session use it**, per session. A session asks with
  `browser_request`, naming the sites it wants and why; the human sees a card
  ("Use your browser") and answers it, and a yes lets the session onto those
  sites only. Or the human turns it on themselves in the session's menu ("May
  use the browser"), which is every site. No tool grants it, and no other agent
  can answer the card. Taking it back, in the menu, takes effect at the agent's
  next call.
- **Named sites are kept on the network.** A site is a host name and covers the
  hosts under it (`src/browser/sites.ts`). While a session kept to sites holds
  the browser, Chrome holds every place the tab would go until helm says
  (`Fetch.enable` on documents, `src/browser/browser.ts`), so a redirect, a
  clicked link or a form cannot step around the list as a check of the tool's
  arguments could. Only where the tab itself goes is judged: what a page embeds
  or loads is the page's. A later request adds sites; it never narrows a session
  the human let onto every site.
- **A sign-in host brings its provider's hops.** An identity provider's sign-in
  passes the tab through other hosts of its own before it comes back (Google's
  sets its session on `accounts.youtube.com` and the country site's
  `accounts.google.*`). A grant kept to the one host named would stop it half
  way, and an agent cannot be expected to know them. So a grant that covers a
  provider's sign-in host covers that provider's hops too (`SIGN_IN_HOPS` in
  `src/browser/sites.ts`: Google, Microsoft, Apple; GitHub's stays on
  github.com), and the card lists them beside the sites, so the grant is widened
  only by what the user is shown.
- **A sign-in window a page opens is kept for the user**, where no session can
  see or act in it. A sign-in so often happens in a popup (Firebase's
  `signInWithPopup`, most "Sign in with Google" buttons) that closing it, as
  helm once did, left the page waiting on a sign-in that could never finish.
  While a session holds the browser, a window the tab (or a window it opened)
  opened, and that can reach its opener, is kept, attached, and shown to nobody,
  and the session is told once to hand it to the user with `browser_hand_over`;
  their take-over shows it first (the one with a dialog open, if one has). A
  sign-in that needs nobody posts back and closes by itself, and the session is
  told that too. It is kept until it closes, the user's take-over ends, or the
  session calls `browser_navigate` (the tab leaves the page that opened it) or
  lets go of the browser. At most 2 are kept. A window that cannot reach its
  opener is closed: a link's `target="_blank"` opens one so, and a sign-in
  popup, which posts its result back to the page, never is. While the user holds
  the browser, any window is theirs, and kept ("In the page"); every window but
  the tab is closed before a session acts again after a take-over.

  Until the user takes it over, a kept window is kept on the network as the tab
  is (`Fetch.enable`, attached as Chrome tells helm it opened), but to where a
  sign-in goes (`signInWindowAllows` in `src/browser/sites.ts`): the session's
  sites and the hops they bring, any known provider's sign-in host or hop, and
  Firebase's auth handler (`https://<any host>/__/auth/`, a path Firebase
  Hosting reserves wherever it serves, such as a project's
  `<project>.firebaseapp.com`). Its own frame is judged; a frame inside it is
  its page's. A window that would go anywhere else is stopped and closed, and
  the session told the host, which it may ask the user for with
  `browser_request`. A list of providers alone would not do: a sign-in's handler
  is on a host of the site's own. Nor would no fence: a window loaded top-level
  carries the user's cookies where a frame of the page does not
  (`SameSite=Lax`), so an unfenced window would step around the sites. What a
  window loads before Chrome reports it is beyond the fence; its first address
  is the page's choice, and judged as helm attaches.
- **A dialog a page opens is the user's to answer.** An agent's tool is told
  that a JavaScript dialog waits, and that the user can answer it in the Browser
  view, rather than waiting on it; no tool answers one.
- **The tools are there either way.** A live process cannot be given tools
  later, so every session has them; one the human has not let in is refused, and
  told to ask.
- **A sub-agent starts without it.** The grant is the session's own.
- **A sandboxed session is refused**: what it does in the browser happens
  outside its sandbox. **A session in a mode that asks for nothing is refused**:
  it would act as the user with nobody asked.
- **Acts ask, reads do not.** Opening a page, clicking, typing and pressing a
  key are held for the human as the session's permission mode has it; reading
  the page, scrolling and taking a picture run unasked.
- **Passwords are the user's to type.** `browser_type` refuses a password field,
  and the agent is told never to type a password or a one-time code, but to hand
  the step to the user (below, "A step that is the user's"). A snapshot never
  carries the value of a password or one-time-code field, nor of a field the
  user entered a secret in, even after the page shows it as text. The user
  enters one in a view of theirs, with **Enter a secret** ("In the page").
- **One session holds the browser at a time.** A second is refused, and told
  which session has it, until the first calls `browser_release`, loses its grant
  or is archived. The page it was on is cleared when it lets go. A tool's act
  runs whole before anything else acts in the tab.
- **The user outranks every session.** They can take the browser over from a
  view of theirs ("In the page"), and sessions are refused until they hand it
  back.

What this does not stand against is in README, "Permissions debt".

## What a page sees

A site that takes the browser for a bot refuses the user's sign-in, or puts a
challenge in front of every page. Tried against Chrome 159, a fingerprinting
test page, a Cloudflare challenge and a Google sign-in:

| How Chrome is started and driven                  | Taken for a bot |
| ------------------------------------------------- | --------------- |
| Pipe, nothing else                                | Yes             |
| Pipe, `AutomationControlled` off (what helm does) | No              |
| Loopback debugging port                           | No              |
| An automation library, however it is started      | Yes             |
| Headless                                          | Yes             |

Three things follow, and are kept by tests:

- Chrome is started with `--disable-blink-features=AutomationControlled`. The
  pipe alone sets `navigator.webdriver`, which is the whole difference between
  the first two rows. Nothing else about what a page can do or measure is
  changed.
- `Runtime.enable` is never sent. A page can tell when it is on, and that is how
  an automation library is recognised even in an ordinary Chrome.
- No headless mode, and no user-agent override to hide one.

Nor is anything sent that injects into a page or changes what it measures: never
`Emulation.*`, `Page.addScriptToEvaluateOnNewDocument` or
`Input.dispatchTouchEvent` (a touch on a desktop Chrome would itself be a tell).
What the user's view adds is the screencast, input as the agent's tools already
send it, a dialog's answer (the page sees the answer and when it came, as with
any human answer), attaching to a window a page opened while the user holds the
browser, with `Page.enable` and a screencast on it, and, after the user's tap,
asking what has focus (`DOM.getDocument`, `DOM.querySelector`,
`DOM.describeNode`, which inject nothing and need no `DOM.enable`). A test
drives all of it and checks none of those commands is ever sent.

helm does not go further than this. If a site comes to refuse a browser driven
this way, the answer is that the site is not used through helm, not a patch that
hides more.

## The tools

`browser_request`, `browser_navigate`, `browser_snapshot`, `browser_click`,
`browser_type`, `browser_key`, `browser_scroll`, `browser_screenshot`,
`browser_click_at`, `browser_hand_over`, `browser_release`.

A snapshot is the page's accessibility tree as an indented outline. A control
ends in `[ref=N]`, which `browser_click` and `browser_type` take; any model can
work from it. A screenshot comes back as a picture (`ToolOutcome.images`), for
what an outline does not carry, with `browser_click_at` for a model that works
from pixels.

A page renders only while the display is on and the screen unlocked. While keep
awake holds (README, `keep-awake.ts`), a browser tool's use also keeps the
display on, for the same grace as agents' work. A tool used while the screen is
locked still runs, and its result ends with a note that GUI apps, screen capture
and computer use won't work until the user unlocks it.

## A step that is the user's

A sign-in, a password, a one-time code or a captcha is the user's to do. A
session that holds the browser calls `browser_hand_over` with why, and is
refused if it holds no grant or does not hold the browser: it must open the page
first. The call:

- lists a need under Needs you, "Take over the browser on github.com: _why_"
  (the tab's host only), whose **Take over** opens the Browser view and takes it
  over at once, as the user's own tap. The wish to take over is kept in the
  page's memory, not its address, so no link can take the browser over. **Not
  now** tells the session so. Through `/api/v1`, a token may decline it but
  never take over: the take-over goes over the Browser view's socket, which a
  token does not reach;
- keeps the session's hold and the page: nothing is cleared;
- returns at once, telling the agent to park on the helm condition
  `browser-returned` and end its turn (`docs/self-park.md`). That park adds no
  card of its own: the hand-over's is the one.

When the take-over that answered it ends (handed back, or by itself), the
session's log has the end, the need clears, and the park wakes with why it ended
and the site the tab was left on: scheme and host, never the path, the query or
the title. It clears too, and the park wakes, if the session lets go of the
browser or loses it (the grant taken back, archived, or a restart of helm, which
ends Chrome and the lease). The need is worked out from the session's log and
the browser's lease, never held in memory alone (`docs/primitives.md`, 1).

### A wait on the page

Rather than wait for the hand-back, an agent can park beside it on the page
itself: `{"kind": "browser", "selector": "#account-menu", "url"?: ...}`
(`park_until`, docs/self-park.md), which wakes it as soon as the tab shows the
user has signed in, while they may still hold the browser. It is refused to a
session that does not hold the browser, and on a selector Chrome will not take.

helm looks at the tab the session holds, on each load or navigation of it and
every 5 s while such a wait is open, by `DOM.getDocument` at depth 1 and
`DOM.querySelector`: the same commands as the focus hint, which inject nothing
into the page and need no `DOM.enable`. No script runs in the page and no
mutation observer is put there: a watch of that kind is just what a page can
tell from an automation library (above, "What a page sees"), so a change between
loads is seen within the 5 s. Only whether an element matches is read, never
what it holds or what a field says. It is helm's own look, not the agent's tool,
so it runs while the user holds the browser; the wake says the site (scheme and
host) and the selector, never the path or the query. A wait whose session no
longer holds the browser fires, saying so.

## In the page

The header menu's **Browser** opens the tab in helm's page
(`src/client/browser-view.ts`): Chrome's own screencast of it, drawn as it
changes. So a user who is not at the Mac helm runs on can watch what a session
does there. Opening it starts Chrome if it is not running; watching is not
holding.

**A view watches until the user takes the browser over**
(`docs/design/browser-remote.md`). **Take over** waits for the tool already at
work in the tab, then:

- the user's mouse, keys and pasted text reach the tab. On a touch screen a tap
  is a click (a ring shows where it landed at once) and a drag scrolls, and a
  field under the address bar takes what is typed, since a picture raises no
  keyboard. A view that has not taken over sends nothing, and the server drops
  it if it did;
- a JavaScript dialog the page opens (`alert`, `confirm`, `prompt`, or asking
  whether to leave) is shown as a sheet over the picture, and the user answers
  it there (`Page.handleJavaScriptDialog`), in its turn. Input to the page is
  dropped while one waits, as Chrome's own dialog would block it;
- a window a page opens (a "Sign in with Google" popup) is kept, attached and
  shown: the view casts it and sends input there, a strip above the picture
  switches between the windows open, and the view goes back to the tab when the
  window closes itself;
- every session's browser tools are refused, reads included, and told the user
  has the browser. The session that held it keeps its hold, set aside;
- no site fence keeps the tab: the user goes where they like, and the address
  field shows the host the shown window is on. The session's sites are put back
  at its next act, which is refused on a tab left elsewhere but a way back;
- no other view is sent a frame, and none is kept for a view that opens.

**Enter a secret**, under the bar with Hand back, is for a password or a
one-time code. Before the phone's typing field takes focus it becomes the
phone's secure field (`type="password"`, with `autocomplete="current-password"`,
or `"one-time-code"` by a toggle), so the phone neither learns nor shows what is
typed, and its password manager, or a code from Messages, can fill it. Above the
field is the site it goes to: the shown window's committed origin, read as
secret mode starts. Each input event goes as it comes, and the field is cleared:
one character typed is that key, pressed and let go (`Input.dispatchKeyEvent`,
with its text), at the moment it is typed; a fill of several characters is one
committed text (`Input.insertText`), never split into made-up keystrokes.
Nothing is buffered, and nothing is sent until the view shows where it goes.
Before each, helm reads the page's origin again, and if the page went to another
site secret mode ends and nothing more is sent; so does showing another window,
or the view going away. The origin is the window's own, not a frame's: on a page
that takes a password in a frame of another site, what is typed goes to that
frame. After a tap, helm asks Chrome what has focus (`DOM.getDocument` at depth
1, `DOM.querySelector(":focus")`, `DOM.describeNode`, with no `DOM.enable`), and
a password or one-time-code field there highlights the button. That is a hint,
never the gate: it misses a field in a frame or a shadow tree.

Once secret mode is used, the hold is tainted. **Hand back** then asks, over the
page as it is: "A secret was entered here. Hand back this page?" The user hands
it back as it is, has it cleared first (`about:blank`), or keeps it. A tainted
hold that ends without them (idle, its time, its view gone) clears the tab
before the session it set aside can act, and the session is told the page was
cleared; if the clearing cannot be seen to work, every tool but
`browser_navigate` is refused until the tab has gone elsewhere. Windows the page
opened are closed at the end anyway. No secret, and no prompt's answer, is
written to a log, an event, the store, a transcript or an error: a CDP error on
the way is dropped whole (`test/browser_test.ts` drives a secret through a CDP
error, a dropped view and a restart, and finds none of its bytes in the data
directory or in helm's output). This keeps a secret from agents using helm's
tools, from other views and from helm's logs, not from an agent set on attacking
helm: one that reads `data/local-key` can open the view as the user (README,
"Permissions debt"). The view says so beside the button.

It ends when the user taps **Hand back**, after 5 minutes with no input, after
30 minutes in all, or 2 minutes after its view went away without coming back.
Every window but the tab is then closed, and helm waits to see Chrome list none
(2 s, looking again for any opened meanwhile) before a session acts again; if
one will not close, the tab is cleared to `about:blank` instead, and the session
told. The session it set aside then holds the tab again, on the page the user
left it, and is told once the site (scheme and host only) it is on. A session
kept to sites whose tab was left elsewhere may only navigate back to one of its
own until it is there. While the user holds it, every page of theirs shows a
**Browser: yours** pill, the indicator program is told, and the session it set
aside has the start and end in its log: who and the site, never what was typed
or seen.

A phone that switches to another app drops its socket. The view keeps, in
`sessionStorage`, a secret the server gave it as it took over, and a view of the
same user that presents it picks the hold up; the secret is replaced each time.
Another view of the user's can take the hold over too, after asking.

**The picture zooms in the page only** (`src/client/browser-zoom.ts`), held or
watching: two fingers pinch and pan it, a double tap zooms to 2× about the point
and the next back to fit, and a trackpad's pinch (a wheel with Control) zooms it
on a desktop. A double tap's second tap is the zoom's, not a second click. It is
a CSS transform on the canvas, and the point under a finger is mapped to the tab
through it by the one formula. Chrome's window, viewport and scale never change:
helm sends no `Emulation.*`, and the screencast's size and quality are as
before. Watching, one finger pans a zoomed picture, or scrolls helm's page.

A view that does not hold the browser is told a dialog's text only while nobody
holds it, and is told nothing of the windows; it cannot answer or switch.

It goes over a WebSocket of its own, `/browser`, which passes `authorize()` and
the local key as the page's own socket does, and an exact origin check (scheme,
host and port: HTTP on loopback, HTTPS through `tailscale serve`). It reaches
the browser through `HostApi.browserView()`. Out of it come frames and who holds
the browser; into it go a take-over, a resume, a hand-back, a dialog's answer, a
window to show and input, and nothing else (`parseViewControl`,
`parseBrowserInput`): there is no way to run script in the tab from the page.
Nothing that comes in is logged.

What a picture of the tab cannot carry, and so needs the Mac itself (or a remote
screen of it): a passkey or Touch ID prompt, a file picker, a permission prompt
and Chrome's own bubbles, and Chrome's own autofill or a password manager on the
Mac. A password or a code typed, pasted, or filled by the phone's own password
manager into **Enter a secret** works.

Only the window cast is drawn, which is why the browser has one tab that
sessions act in, and why a window a page opens is shown only to the user who
holds it.

## Not built yet

- **Sites from the menu.** The menu's grant is every site; only a session's own
  request names them.
- **Long press.** A finger taps, drags and zooms the picture; it does not open a
  context menu.
