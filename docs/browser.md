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
- **Off unless the config turns it on** (`"browser": { "enabled": true }`), and
  started only when a session first uses it.

helm starts Chrome and speaks to it. It never opens a file in the profile
directory: the cookies and sign-ins there are Chrome's. The directory is outside
helm's data directory by default, so that no backup of helm's data copies it.

## Authority

As with another machine (`docs/machines.md`):

- **Only the human lets a session use it**, per session, in the session's menu
  ("May use the browser"). No tool grants it. Taking it back takes effect at the
  agent's next call.
- **The tools are there either way.** A live process cannot be given tools
  later, so every session has them; one the human has not let in is refused, and
  told that only the human can change that.
- **A sub-agent starts without it.** The grant is the session's own.
- **A sandboxed session is refused**: what it does in the browser happens
  outside its sandbox. **A session in a mode that asks for nothing is refused**:
  it would act as the user with nobody asked.
- **Acts ask, reads do not.** Opening a page, clicking, typing and pressing a
  key are held for the human as the session's permission mode has it; reading
  the page, scrolling and taking a picture run unasked.
- **Passwords are the user's to type.** `browser_type` refuses a password field,
  and the agent is told never to type a password or a one-time code.
- **One session holds the browser at a time.** A second is refused, and told
  which session has it, until the first calls `browser_release`, loses its grant
  or is archived. The page it was on is cleared when it lets go.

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

helm does not go further than this. If a site comes to refuse a browser driven
this way, the answer is that the site is not used through helm, not a patch that
hides more.

## The tools

`browser_navigate`, `browser_snapshot`, `browser_click`, `browser_type`,
`browser_key`, `browser_scroll`, `browser_screenshot`, `browser_click_at`,
`browser_release`.

A snapshot is the page's accessibility tree as an indented outline. A control
ends in `[ref=N]`, which `browser_click` and `browser_type` take; any model can
work from it. A screenshot comes back as a picture (`ToolOutcome.images`), for
what an outline does not carry, with `browser_click_at` for a model that works
from pixels.

## Not built yet

- **The browser in helm's page.** Today the window is on the Mac helm runs on,
  and the user signs in there. A panel in the page (Chrome's screencast, with
  the page's mouse and keys sent back) is what lets a user elsewhere watch and
  sign in. A passkey, a Touch ID prompt or a native dialog will still need the
  Mac itself.
- **Sites.** The grant is for the whole browser. Naming the sites a session may
  use has to be kept on the browser's network traffic, where a redirect or a
  clicked link cannot step around it.
- **Asking.** A session cannot yet ask for the browser with a card; the human
  turns it on in the menu.
- **Focus.** Chrome takes focus on the Mac when it starts.
