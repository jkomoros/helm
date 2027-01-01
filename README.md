# helm

helm is a harness built for exactly one person: its author. It isn't a product,
and it isn't trying to work for anyone else. If it looks useful, take it as a
departure point: fork it, point your agents at it, and turn it into your own.

It drives each vendor's own CLI on your own accounts. Don't use it to share them
or resell them.

## Why

Its author runs several Claude Code sessions at once in the Claude desktop app.
That app can only run Claude, can only be used at the Mac it runs on, and cannot
be changed from inside. helm is their own harness for the same work: one web
page that lists every running agent session, reachable from any device on the
tailnet, which interleaves Claude with Codex and Antigravity (Gemini) and grows
its own features.

v0 is the "move-in" milestone: small and solid enough to run real Claude and
Codex sessions in. Sessions of every provider have helm's own tools (the agent
bus, panels, other machines), so any of them can lead or be a child. There is no
rollback of a self-update that goes wrong.

The design is worth revisiting when any of these stops being true:

- **One person, one home.** There is one operator, and every allowed login has
  the same full power; a second person needs real per-user authority. Sessions
  all run on the Mac helm runs on. They can act on another Mac
  ([docs/machines.md](docs/machines.md)), but running them there is designed and
  not built.
- **The vendor's binary does the work.** helm drives the installed, unmodified
  Claude Code through the Claude Agent SDK, the installed Codex CLI through
  `codex app-server`, and the installed Antigravity CLI through `agy acp`, each
  on the subscription login already on the machine. If a vendor's terms or
  interface change, the driver changes; helm must never read credential files,
  call the vendor API itself, or use an API key.
- **The provider's permission system is the enforcement.** helm records and
  relays permission decisions; it does not decide what is dangerous. See
  [Permissions debt](#permissions-debt).
- **Sessions are few and long.** A dozen live sessions, thousands of events
  each. One SQLite file and one process are sized for that.

## Run it

Needs [Deno](https://deno.com) 2.9 or later and a logged-in Claude Code
(`claude` on this machine). Codex is offered too wherever a logged-in Codex CLI
(`codex`) is installed; helm looks for it in the usual places, on PATH and under
nvm, or takes `codexExecutable` from the config. Antigravity is offered wherever
its CLI (`agy`, signed in with `agy login`) is, or at `antigravityExecutable`.

```sh
deno task dev     # serve on http://127.0.0.1:4780; restart on a server change,
                  # rebuild the page in place on a page change
deno task start   # the same, without watching
deno task open    # open it in this Mac's browser (at its tailnet address if served)
deno task test
deno task check   # fmt, lint, type-check
```

There is no build step: the server bundles the page's TypeScript when it starts,
and again whenever an update changes the page alone. A page that finds the
server on a different version than it was loaded from reloads itself.

On the Mac itself, open helm with `deno task open`. Once helm is
[on the tailnet](#on-the-tailnet), that opens its tailnet address, which works
the same from any other device on the tailnet: copy it across. Until then it
opens the loopback address, once in each browser. A page there must present this
install's local key (`data/local-key`, made on first start, readable only by
you) to open its WebSocket; the task puts the key in the address's fragment, and
the page keeps it and takes it out of the address. Without the key the page says
so and does nothing.

Configuration is optional. Copy `helm.config.example.json` to `helm.config.json`
(not committed) to change it; `src/config.ts` documents every field. The one
that matters for use from another device is `allowedLogins`.

No agent edits `helm.config.json`, and none hands you a script to. An agent that
wants a change calls `propose_config_change` with JSON-path edits
(`{"path": "browser.enabled", "value": true}`, or `"remove": true`) and a
one-line reason (`src/host/config-change.ts`). helm checks that helm would start
on the result, and Needs you shows a card: the reason, a before/after of just
the changed keys, and a plain warning for any key that loosens what agents may
do or who can reach helm (`allowBypassPermissions`, `defaultMode`,
`defaultSandbox`, `allowedLogins`, `allowedOrigins`, `port`, `dataDir`,
`browser`, `bus`). Nothing is written until you tap **Apply**: helm copies the
file into `<dataDir>/config-backups/` (the newest 20 are kept; never beside the
config, where the checkout would show it as stray), writes the change to a
temporary file beside it and renames it over, tells the agent "Applied" as your
words, and restarts to load it once no session is mid-turn, holding new work
meanwhile as Update when idle does. **Apply and restart now** restarts at once,
cutting off the sessions mid-turn (the card counts them); each resumes after.
**Decline** tells the agent no. helm reads its config only as it starts, so
every change restarts it.

### On the tailnet

helm listens on 127.0.0.1 only, always. To use it from another device:

1. Put your Tailscale login in `allowedLogins` in `helm.config.json`.
2. `scripts/tailscale-serve.sh add` puts one tailnet-only HTTPS port (4780) in
   front of it, without touching other `tailscale serve` entries.
   `scripts/tailscale-serve.sh remove` takes it away.
3. `deno task open` now opens `https://<this Mac's tailnet name>:4780/`. Use
   that address on every device, this Mac included: Tailscale names your login
   on requests from this Mac too, so no key is needed.

`tailscale serve` adds a `Tailscale-User-Login` header to what it forwards. A
request with that header must name an allowed login, and needs no key. A request
without it is accepted only when it is plainly local: no proxy headers and a
loopback `Host`. WebSocket upgrades get the same check, must come from the
page's own origin, and from the local user must carry the local key.

### As an app

Optional: helm can have windows of its own, with a Dock or home-screen icon, so
the system's window management treats it as any other app.

- **Mac:** `scripts/mac-app.sh install` builds `apps/macos` (Swift; needs
  Xcode's command line tools) into `~/Applications/helm.app`. It only shows the
  helm already running, finding it as `deno task open` does. While helm is
  restarting (no answer, or `tailscale serve`'s 502) it shows "helm is
  restarting…" and reloads what was open once helm answers. File › Copy Link and
  Open in Browser give the address of what is open. A link to one of helm's own
  pages opens in the same window, even one meant for a new tab (File › New
  Window alone makes another); a link anywhere else, and an attached image,
  opens in the default browser. Its Dock icon carries a pill in helm's amber
  with how many things wait on you, the count the tab's title shows. When macOS
  asks it to quit for a restart, logout or shutdown (or on ⌘Q) while agents are
  working, it holds the quit and asks "N agents are working in helm. Restart
  anyway?", naming a few; it asks helm's `/working` on loopback with the local
  key, and lets the quit go if helm does not answer within two seconds. Safari's
  File › Add to Dock does nearly as well without building anything.
- **iPhone and iPad:** open helm's tailnet address in Safari, then Share › Add
  to Home Screen. It opens full screen, with no browser around it.

In any of these the sidebar's ⋯ menu has **Copy link**, and **Open in browser**.

A browser gets the same on a reload during a restart from a small service worker
(`src/web/service-worker.ts`): it caches nothing, and only stands in for a page
load that helm cannot answer.

### Phone

The desktop page comes first; on a phone (up to 760px wide) every flow still
works, one pane at a time: the list, then a session, then back. The list scrolls
as one page with usage at its foot. A session's header shows its status,
**More** (account, model, mode, Archive, Feedback) and, at its top right, the
details rail's panel icon; the rail lies over the whole screen. Overview and
Chat are one or the other, never side by side. A long press on a row opens its
menu; a selection in a reply offers Comment and Add to message; wide tables and
code scroll sideways in place. Where a finger presses, text buttons answer a
finger's width around them.

Deliberately desktop-only:

- Keyboard shortcuts and their keycaps (they come back on a tablet with a
  keyboard), and hover tooltips.
- The chat as a drawer beside the Overview, and the details rail beside the
  session (below 1100px it lies over the session instead).
- Right-click menus: a long press or a row's ⋯ does the same.

### Keep it running

`scripts/launchd.sh install` installs a launchd agent that starts helm at login
and restarts it if it exits; `scripts/launchd.sh uninstall` removes it. It
starts the last commit that passed helm's checks, from the checkout's deploy
directory, or the checkout itself until there is one
([docs/deploy-dir.md](docs/deploy-dir.md)). An agent installed before that
starts the checkout: install it again to move it.

### Other Macs

A Mac can be linked to helm so that agents can run commands on it: with helm on
a Mac that stays on, they can still install an app on the laptop you are at, or
look after what runs there.

```sh
curl -fsSL https://<helm's tailnet address>:4780/join | bash   # on that Mac
```

No session may use it until you say so, in the session's menu under **Machines
it may use**; then each command is subject to the session's permission mode.
[docs/machines.md](docs/machines.md) has the design, how to move helm itself to
another Mac, and what comes next.

### More than one helm

A helm can carry a name ("work", "cloud"), a mark (one emoji or a short glyph)
and an accent colour, each optional, so that two helms open side by side are
told apart at a glance. The sidebar's header shows the mark and name in place of
"helm", with a swatch and a rule in the colour; the tab's title leads with the
mark and ends with the name ("W Fix scroll · work"); the tab's icon takes the
colour; the Mac app's Dock icon carries the mark (or the name's first letter) on
a disc of the colour, opposite the count of what waits on you; and an app added
to a phone's Home Screen is labelled with the name (iOS keeps the icon it saved
when the app was added, so only the label says which). Set them in the config:

```json
"instance": { "name": "work", "mark": "W", "color": "#3a7be0" }
```

or from the page, under **More → Name this helm…**. What the page sets is kept
in the data directory and wins over the config; saving it all empty goes back to
the config's. With none set, helm looks as it always has.

### A browser

helm can keep a Chrome of its own, which you sign in to and a session you allow
then uses as you: for the sites a fetch sees signed out. It is off until the
config has `"browser": { "enabled": true }`.

**Browser**, in the header's menu, shows it in helm's page, where you sign in to
sites and can watch a session at work, from wherever you have helm open. Take it
over to act there; **Enter a secret** types or fills a password or one-time code
from your phone's own password manager, unseen by sessions and unkept by helm.

No session may use it until you say so. A session that needs it asks, with a
card naming the sites it wants and why; your yes keeps it to those sites. Or
turn it on yourself in the session's menu, under **May use the browser**, for
every site. Each act there is then subject to the session's permission mode.
When a step is yours (a sign-in, a code, a captcha), the session hands it to
you: Needs you shows the site and why, with **Take over**, which opens the
browser in your hands on the page it left. Hand it back and the session carries
on from there. [docs/browser.md](docs/browser.md) has the design and what is not
built yet.

### Back it up

Set `backupRemote` in `helm.config.json` to a **private** git repository made
for this, and restart helm. The data directory becomes a checkout of that
repository. At start and every `backupIntervalMinutes` (5) after the last one
finished, helm commits what changed and pushes it; `deno task backup` does one
now. Failures go to helm's log, and the next backup catches up.

Everything in the data directory goes, except:

- `local-key`, which lets a page drive helm. A restored install makes its own.
- `helm.db`, which goes as text in `db/` instead: one line per row, in files
  that stay small, so a backup adds the rows that are new and not another copy
  of the database. Copies of it named `helm*.db` stay local too.
- Logs, and any file over 95 MB, which GitHub would refuse. Each backup names
  the files it left out for size.

Files attached to feedback (`attachments/`) go to Git LFS, so screenshots do not
bloat the history; the backup writes the `.gitattributes` that says so and sets
the repository up for LFS itself. That needs [git-lfs](https://git-lfs.com)
(`brew install git-lfs`) where helm runs: on the PATH helm was started with, or
in `/opt/homebrew/bin` or `/usr/local/bin`. Without it attachments are not
backed up at all, never as ordinary git files, and each backup's log line says
how many it left out. The first backup after git-lfs is installed takes them. An
attachment over 2 GB, GitHub's LFS limit, is left out and named like any other
file too large.

The event log holds whatever sessions read and printed, secrets included, and
git history keeps it. Anyone who can read the repository can read all of it.

To restore, stop helm, clone the repository as the data directory, and run
`deno task restore` **before** starting helm. It will not replace a `helm.db`
that is already there. Restoring attachments needs git-lfs: without it the clone
holds small pointer files in their place, which `deno task restore` points out.
Install it, then run `git lfs install && git lfs pull` in the data directory.

## Architecture in brief

Two halves with a narrow boundary between them, in one process for now.

[docs/primitives.md](docs/primitives.md) states the five concepts the code is
built on (need, origin, start, address, kind), the invariant of each, and where
the code falls short of it.

**The agent host** (`src/host/`) owns sessions and never knows about HTTP.

- `store.ts`: one SQLite file. Sessions, events, commands, receipts and held
  acts are separate records. Events are an append-only log per session with a
  per-session sequence number, so a page asks for "everything after N". Each
  event keeps the provider's event verbatim beside a small normalized view
  (kind, role, text, tool). The one thing ever removed is a streaming delta,
  once the complete message it was building is in the log; a sub-agent's message
  removes only its own thread's deltas.
- `driver.ts`: the provider boundary. It follows the shape of an agent
  connector's `AgentDriver`, plus a callback for streamed events and one for
  permission requests, named as that connector's streaming sketch names them.
  How helm moves onto that connector, and what it waits on there, is
  `docs/labs-glidepath.md`. The host addresses every session by helm's own id; a
  provider that picks its own id returns it, and the host keeps it beside helm's
  to resume by.
- `claude-driver.ts`: the Claude Agent SDK driver. One long-lived `query()` in
  streaming-input mode per active session, so a message can be sent mid-turn.
  Sessions resume by id after a restart or an idle release. The models a session
  can start on or switch to are the ones Claude Code lists for its profile; helm
  keeps no list of its own. A new session is started on a named model, preset to
  the one Claude Code calls its default, so the form shows what will run.
- `codex-driver.ts`: the Codex driver. It speaks JSON-RPC over stdio to
  `codex app-server`, the interface Codex's own IDE extension uses: one
  app-server process per active session, so releasing an idle session frees
  exactly its process. A session is a Codex thread (`thread/start`, then
  `thread/resume` by the thread id Codex chose), each message a turn
  (`turn/start`, or `turn/steer` while one runs), and Stop is `turn/interrupt`.
  The models offered are the ones `model/list` returns for the profile, with the
  profile's configured model (else Codex's default) preselected; models Codex
  hides from its own picker are left out. Every notification is stored verbatim,
  and `normalize.ts` gives each its small normalized view under the same kinds
  Claude's use (`delta`, `assistant`, `tool_use`, `tool_result`, `result`), so
  status, the log's delta clean-up and the transcript work alike.
- `src/keeper/`: the keeper, a small process that owns Antigravity's agent
  processes so that they outlive a restart of helm, relaying their lines without
  knowing their protocol; and the client that hands a driver a kept process as
  an `RpcProcess`. `docs/keeper.md` has the design.
- `acp-driver.ts`: the driver for an agent that serves the Agent Client Protocol
  (ACP) on stdio, one process per active session. What is particular to one
  agent is an `AcpAgent`; `antigravity.ts` is the only one, for `agy acp`. This
  is the usual division in an ACP client (an `acp` driver, with Antigravity as
  one source), and events are stored as it hands them on: the ACP object,
  without its JSON-RPC envelope. ACP leaves two things to the driver. It streams
  a message in chunks and never sends it whole, so the driver puts the message
  together when it ends, as the one update `agy` itself replays such a message
  as, marked `_meta.helm.assembledFrom`; that replaces the chunks in the log.
  And a message sent in mid-turn steers the turn, upon which `agy` answers the
  earlier prompt with `end_turn` at once and works on: only the newest prompt's
  answer ends the turn. The models, the account and the usage limits come from
  `agy`'s own subcommands, because asking over ACP would leave an empty
  conversation in the user's list each time.
- `providers.ts`: what helm knows of each provider that is not behaviour: its
  names, its login's directory, and its modes with how wide each is, on the one
  scale that lets a mode of one provider be compared with another's. Adding a
  provider is an entry here, a driver, a normalizer and a case in `AgentHost`'s
  event dispatch.
- `acp.ts` and `dialect.ts`: reading ACP's objects, for the driver, the
  normalizer and the page alike, and telling whose protocol a logged event is in
  (a moved session's log has more than one). `json-rpc.ts` and `child-env.ts`:
  the stdio transport the Codex and ACP drivers share, and what no provider's
  process may see of helm's environment. `tool-socket.ts` and `tool-pipe.ts`:
  helm's own tools for a Codex or Antigravity session, as an MCP server the
  provider runs over stdio, a pipe to a loopback socket in the host that serves
  one session's tools for each per-process key.
- `host.ts`: turns commands into driver calls and receipts, provider events into
  log entries and session status, and permission requests into held acts. It
  holds one driver per provider and routes each session to its own. The
  orchestrator always runs on Claude. A session started without a title is
  titled from its prompt at once, then renamed in the background with a few
  words from Haiku (one tool-less query on the Claude login, a little quota;
  `nameSessions: false` turns it off), unless the human has renamed it first.
- `bus.ts`: the agent bus. One session spawns, messages, awaits and stops
  another through tools helm gives every Claude session, so a sub-agent is a
  helm session with its own log and its own row in the sidebar. It carries the
  user's own words between sessions by reference, stamped by the host, keeps a
  delivery ledger in the log, refuses a message between two sessions that have
  traded three round trips with no work on either side (`bus.chatterRounds`),
  and parks a family that has spent its 300 unattended turns
  (`bus.unattendedTurns`). There is no cap on sessions at work, helm-wide or per
  parent: a burn watch flags a family burning suspiciously fast (turns, spawns
  or an account's usage climbing within the hour) for the user to throttle or
  let be, and throttles it by itself at twice a threshold (`bus.burn*`).
  Claude's built-in sub-agents stay beside it, and each session's system prompt
  says which to use for what (a convention, not enforced). A Claude session may
  start a child of another provider (a Gemini critic, say); a Codex or
  Antigravity session has no bus tools yet and keeps its own sub-agents. A
  session done with its work can ask to be archived; its parent may archive it
  if it is done and clean, and otherwise the user is offered a button.
  `list_sessions` and `read_session` say when the user last spoke to a child and
  whether after the caller's last message, and the system prompt tells a parent
  not to retell what the overview already shows, not to steer a child the user
  is working in, and never to re-ask a child's question. `docs/agent-bus.md` has
  the design, the limits (`bus` in the config file) and the reasons.

- `coordinator.ts`: the resource coordinator, a source for the bus's burn watch.
  It meters the tokens each request spends (what one thing the user typed to a
  family's root set going), read from the providers' own usage reports. Each
  time a request passes `coordinator.hotBurn`, then twice that, one tool-less
  call asks a model whether the user would think it worth it; the first
  "wasteful" nudges the busiest working session and raises the burn flag, the
  second throttles the family and stops its running turns. `docs/coordinator.md`
  has the design.

- `quiet.ts`: quiet mode. The user says "quiet for a demo until 3:30" from the
  header's ⋯; helm stops chiming, updating, testing and polling, and holds
  agents' new work and wakes until it ends. The Claude command guard defers an
  agent's heavy or disruptive commands (tests, builds, `open`, simulators). A
  family the user types to during the demo runs as usual. On a low battery,
  updates and backups wait and agents are told to defer heavy commands.
  `docs/quiet.md` has the design.

- `src/client/quick-pass.ts`: quick pass, the page's alone. The user gives Needs
  you a few timed minutes (⋯ or `⇧Q`): one answer per session, and nothing new
  shows until the pass ends; when time is up the page says so until they choose
  Done or a confirmed Keep going. `docs/quick-pass.md` has the design.

- `keep-awake.ts`: keep awake. While an agent is working (or was in the last
  `keepAwake.graceMinutes`), the Mac is on a charger of at least
  `keepAwake.minWatts` and its battery is charged or at `keepAwake.minPercent`,
  helm holds `caffeinate -i -w <helm's pid>`: the Mac does not idle-sleep, the
  display still sleeps and locks, and the hold ends with helm. It starts only on
  an unlocked screen; a later lock keeps it. Nothing of the machine's settings
  changes. The user's switch is "Keep Mac awake" in the header's ⋯, kept across
  restarts; a line in the sidebar says when it holds, and `helm_status` tells
  agents. Wi-Fi is not a condition: macOS hides the network's name from tools
  without Location permission. GUI work is the exception to "the display still
  sleeps": while it holds and an agent has driven helm's browser within the same
  grace, the hold is `caffeinate -d -i`, so the display stays on (the line says
  "· display on for browser work"), and drops back to `-i` when that ends. A
  browser tool used on a locked screen tells the agent so, and `helm_status`
  says whether the screen is locked.

- Stopping what runs. The user can interrupt any working session with a message
  (its menu, the header's Interrupt…, ⇧↵ in ⌘K): its turn stops now and their
  words are given. An agent may do the same with `send_message`'s
  `interrupt: true`, only with `relay` of the user's words typed in the last 15
  minutes; that stops even a session that is not its child, and its message
  passes the holds of a turn the user started, quiet and a spent allowance. The
  Running panel (header ⋯, `g r`, ⌘K "running", or the CPU line) lists every
  session at work with what it runs (`load.ts`) and what quiet holds, with Stop,
  Interrupt…, Park, Open, and Stop all heavy work or all turns. **Quota spend
  (24h)** (the Usage panel's detail, or header ⋯) says which sessions and
  families spent each provider's quota in the last day, what started the turns
  that spent it (the user, other sessions, restarts, wake-ups), and flags
  restarts, a permission asked again and again, and the top effort tier
  (`spend.ts`, docs/spend.md).
- Other machines' load. Where the work runs on a machine elsewhere, a small chip
  for each in the sidebar's footer graphs its CPU, memory pressure and disk
  latency over the last half hour, each line green, amber or red by how bad it
  was, with the latest values, so a glance says when something there looks off;
  clicking it opens the new-session form to look into it. Each is a command in
  config (`cpuWatch.remotes`) that keeps running and prints a line like
  `cpu=34 mem=1.2 io=8.5`; helm restarts it with a backoff (`cpu-watch.ts`,
  docs/remote-watch.md).
- An indicator. helm tells a program of the user's its state as it changes, so
  something outside the page can show it: an LED strip, a lamp, a status bar.
  `indicator.command` in config names the program; helm writes newline-delimited
  JSON to its stdin (the whole picture on every change and every 30 seconds, and
  events such as something new needing the user, a PR landing, main going red)
  and restarts it with a backoff (`indicator.ts`, docs/indicator.md). helm knows
  no device: `scripts/sidepulse/` is a program for a SidePulse LED strip.

- `waits.ts`: self-park. An agent blocked on something that will happen later
  calls `park_until` with what would let it continue (a time, another session's
  turn, the user, a pull request, a deployment the user configured), and ends
  its turn; helm watches, and wakes it with a prompt saying which. Its row is
  quiet meanwhile, the user's message ends the wait, and a deadline asks the
  user rather than waking the agent. `waiting_on_user` is a wait on the user.
  `ask_user_to_send` is one too, with a message the agent drafted for the user
  to send someone else (a note for a collaborator, an email, a chat message):
  any text meant for someone other than the user goes through it, never a plain
  reply, one call per message, and a corrected draft replaces the one before.
  Needs you shows it as a card with the draft to edit (a long one folded, with
  **More**), **Copy** (the whole text), **Open** (a link the agent gave to the
  app or thread) and **Sent**, and a box that passes the reply back as the
  user's own message. helm never sends it, and holds the session's request to be
  archived until the draft is marked Sent. Once Sent, it waits on the reply
  under **Waiting on others**, a folded group below Needs you that counts toward
  nothing and makes no sound (`src/host/awaiting-replies.ts`, read from the log,
  so older drafts list too): who it went to, the session, when, its first line,
  a box to pass the reply on, and **No reply needed**. ⌘J offers a reply to the
  session waiting on the person its words name. It leaves when the reply is
  passed, a wait of the session's naming the person fires, a newer message to
  them is sent, or the session is archived. `request_approval` is one too, for
  an act the agent stopped short of because it needs the user's go (merge,
  deploy, send): Needs you shows an **Approve** card for it, even for a child,
  and Approve gives the agent the user's words "Approved: <act>", which widen no
  permission. The card stands until answered from it, Done, or the agent
  replaces or takes it back: a message about something else leaves it, and the
  agent is told so (docs/self-park.md). `ask_decision` is the same card for a
  choice among options: it carries its own brief (the decision, why, and what
  each option means), so it reads cold, and words from its box are discussion
  that leave it standing (docs/asks.md). A turn of a session the user started
  that ends on a prose question reading as a decision is sent back once to put
  it on such a card (`bus.askGate`). A turn that ends saying it "needs your go"
  in prose alone gets the same card, guessed from its words (`awaitingGo` in
  `attention.ts`). One that hands the user a step to do by hand ("copy this
  brief to your agents", "run this on your machine"; `awaitingStep`) gets a
  "Seems to wait for you" card: **Done**, a box, **Not waiting on me**, and for
  a brief left to copy, **Propose as a session**, which asks the agent to
  propose it with `spawn_session` instead. `suggest_model` is one too, for a
  model the agent thinks suits the work ahead better (stronger, cheaper, or the
  one the user asked for): a "Switch to <model>?" card with its reason, where
  **Switch** does what the header's model picker does and then tells the agent
  "Switched you to
  <model>", and **Keep** tells it the user kept the one it is on. It never
  switches without the user's tap, and a newer suggestion replaces an older one.
  `propose_config_change` is one too, for a change to `helm.config.json` (below,
  "Configuration"). `docs/self-park.md` has the design.

- `cli-update.ts`: a vendor CLI too old. A turn that fails because the
  provider's CLI is too old for it ("Claude Code 2.1.207 does not support this
  model; version 2.1.280 or newer is required") pauses its session until the
  binary on disk changes, and lets go its process, which runs the old binary
  whatever is on disk. One banner per provider names the binary helm runs and
  its version, with **Update** where helm knows the vendor's own update command
  (`claude update`). helm looks at each binary every 5 minutes; when one
  changes, every process of that provider is let go once its turn is over, and
  the paused sessions resume on their own. `docs/cli-update.md` has the design.

- `network-stop.ts`: a lost network connection. A turn that ends on a
  connectivity error ("Can't reach the API server (ENOTFOUND)", "stream
  disconnected", "fetch failed") pauses its session, and helm resumes it with a
  carry-on prompt after 1, 2, 5, then 10 minutes and longer, held while the
  machine has no network at all, up to 10 stops in a row. A parent is told of
  the resumed turn, not of the error. `docs/network-stop.md` has the design.

- `spare.ts`, `dreams.ts`, `spare-run.ts`: spare quota. Usage shows how much of
  each account would go unused at its reset even if the user came in now with
  their busiest stretch of work ("✦ Gemini ~90% spare until 6:42p"). Dreams
  (`#/dreams`) is the ranked backlog to spend it on: the user's, and what agents
  propose with `propose_dream` as they wrap up, which waits for the user's
  Accept. **Spend it** starts a spender on that account, its family pinned
  there, told to wrap up before the reset and stopped at it. It may work on any
  item, but lands only those the user accepted; the rest stop at open pull
  requests (helm refuses `gh pr merge` for them) until the user accepts them.
  With the user's switch on, helm presses Spend it itself, at most 4 runs a day.
  `docs/spare-quota.md` has the design.

- `idle-sweep.ts`: the idle sweep. About daily, and from the header's ⋯ (**Tidy
  idle sessions**), helm looks at families idle and untouched for a day
  (`idleSweep.afterHours`). Rules archive what asked to be archived, an answered
  and read question, or merged and clean work; one tool-less Haiku call judges
  the rest in a batch: archive, nudge once, ask or leave. helm archives only
  what the archive gate passes and is clean, and shows one Needs-you item with
  Undo, Archive anyway and Keep. Each decision is a `helm.idle-sweep` event, and
  a session is not looked at again until its log moves. `docs/idle-sweep.md` has
  the design.

- `reap.ts`: when a session is archived, helm removes the linked worktree it
  worked in, and its branch, if that loses nothing: clean, nothing untracked,
  its commits on a remote or its pull request merged, and no other live session
  in it. Otherwise it is kept, and the log says why (`helm.reaped`). Not in a
  trial start.

- `artifacts.ts`: a session's artifacts, what its agent showed the user to look
  at (pages, images and models its messages name by path, and its panels, open
  and closed), derived from its log and panels and listed in the details rail,
  each opened again in one tap; a closed panel read-only. `docs/artifacts.md`
  has the design.

- `handoff.ts`: what a session's agent is given to go on after the session is
  moved to another account or directory. See
  [Moving a session](#moving-a-session-to-another-account).

**The web half** (`src/web/`, `src/client/`) talks to the host through `HostApi`
(`src/host/types.ts`) only: describe, list, execute a command, read events,
subscribe. That interface is the seam along which the host can move to its own
process.

- `api-v1.ts`: `/api/v1`, for other programs, with scoped tokens (`tokens.ts`).
  What a token sends is an outside program's input, never the user's:
  [docs/api-tokens.md](docs/api-tokens.md).

- `server.ts`: the shell page, the bundled script, and one WebSocket per page.
  Nothing polls.
- `assets.ts`: the page as served (script, styles, icons) under one version,
  which can be rebuilt and swapped while the process runs, and which files count
  as the page's: those under `src/client/` that the server's own module graph
  (`deno info main.ts`) does not reach.
- `auth.ts`: the login allowlist and origin checks.
- `client/`: Lit elements without a framework. `model.ts` folds the event log
  into transcript items; `transcript-view.ts` renders a window of the newest
  items and grows it as the reader scrolls back.
- Icons: helm's own UI draws every icon (a bell, a lock, a close ✕, a status
  mark) with `icon()` from `src/client/icons.ts`, one family of monochrome
  inline SVGs in `currentColor`, sized to the text. Never an emoji or a symbol
  glyph standing in for one: an emoji renders in the platform's colour font, and
  a glyph in whatever font has it. `test/no_emoji_ui_test.ts` enforces it. Text
  stays text where no SVG can go (a native `<option>`, a tooltip), and agents'
  own words are theirs.

**The backup** (`src/backup/`) is in neither half. `schedule.ts` starts
`scripts/backup.ts` as its own process on a timer; that reads the database file
directly, read-only, and runs git.

### Feedback, and how helm changes itself

**Feedback** in the page sends a message about helm to the orchestrator: one
long-lived session, pinned at the top of the sidebar, that works on this
checkout. The first feedback starts it. It is an ordinary session in every other
way, so it can be opened, talked to and interrupted, except that it is never
archived: the host refuses that whoever asks, the page offers no Archive for it,
and it neither asks to be archived nor hands its work off. (One archived before
that rule can be brought back, and the next feedback starts a fresh one while
none is live.) The orchestrator in use adopts every live session an archived
orchestrator left (when it is made, and at each start), with any report it owed;
`helm.bus.adopted` in both logs keeps the parent each had.
`src/host/orchestrator.ts` holds its standing instructions.

Archiving any session that has live (unarchived) sessions below it asks first:
**Archive just this one**, which makes its live sub-sessions sessions of the
user's own (as "Make it a session of your own" does) so they go on working in
view; **Archive it and all N**, which archives each of them through the same
archive, stopping any turn it runs; or Cancel. Undo brings back all that one
archive put away. Without the choice (an agent's `archive_child`, the idle
sweep, a page that did not ask), a sub-session that still has work in hand (a
turn, a background command, a wait of its own) becomes the user's own, as
**Archive just this one** makes it, with a line in its log saying why; the rest,
at rest, are put away with it. Stopping it would not do: a background command
that ends starts a new turn, which would run out of sight and report to a
session nobody reads, and a restart would then drop it.

Feedback, and any message to a session, can carry files, pasted, dropped or
chosen (on a phone, from the camera or photo library too): up to 10, 20 MB in
all. They are written to `attachments/` in the data directory, which the backup
includes, and the agent is given their paths: Claude opens them with its Read
tool, which scales an image down to what the model takes, and Antigravity with
its own. Codex is given each image as an image as well (`localImage`, which
Codex reads and scales itself). The log keeps each file's name and place, not
its bytes, and the transcript shows the images, which helm serves only to its
own page. Nothing deletes them. Each composer's files outlive a reload, kept per
session like its draft (`src/client/attachments.ts`).

It coordinates rather than writing changes itself: each feature goes to a
sub-agent of its own (a session spawned over the bus, listed under the
orchestrator), which helm starts in a new linked worktree, and which designs,
implements and tests it there and lands it through a pull request on GitHub,
squash-merged, which the checkout helm serves then takes by a fast-forward from
origin (the steps are in `CLAUDE.md`). Only the orchestrator works in that
checkout itself (see [helm's own checkout](#helms-own-checkout)). The
orchestrator need not wait: each sub-agent's report starts a turn of its own, in
which it tells the user what landed. Deploying is helm's part, because the
orchestrator is a child of the process that has to restart.

**Sub-agents in the sidebar.** A session that has started sub-agents has an
expander on its row, listing each with its state (running, done, failed,
stopped); a sub-agent that started its own expands the same way, to any depth.
Choosing one opens its transcript over its session's. The host folds each
session's log for this (`src/host/tasks.ts`): Claude's `system.task_*` events
and Agent calls, and Codex's collaboration calls and the sub-agent threads they
start. It sends the result with each session, so the sidebar needs no session's
events. Which rows are open is kept in the tab. A finished sub-agent can be
cleared from the sidebar (one by one, or all of a session's at once): helm keeps
which in its own table, so it holds on every device, and nothing leaves the log
or the transcript. "Show cleared" brings them back into view.

A row is folded by default: under it, one dot for each session or sub-agent
directly below and a line of counts, "4 sub-agents · 1 failed · 2 running", a
failure in red, so it is seen without opening the row. Bus children and native
sub-agents count alike. Opening a row is kept in the tab.

**The phase chip.** Each session's row starts its second line with one small
chip naming where its work stands, its whole reason in its tooltip. Highest
first: something needs the user ("approve pitch v2" for a pitch it stopped on,
"3 assumptions open"), "CI failing", plan progress ("plan 3/7"), CI running ("CI
12/30"), how far its change got ("landed", "deployed", "active"), and a pitch
not decided while it works on ("pitch v2"); else no chip. A need the row already
says (a held act, a question, a pitch it awaits, a held message) is not
repeated. The host folds this with each session's record (`phase`, from
`phaseFacts` in `src/host/overview.ts`), and pushes the record again when a
mark, progress, decision or assumption changes it; the page picks the chip
(`phaseChip` in `src/client/phase.ts`) and fetches no overview for it. CI and
lifecycle are read only from the newest landing the host already looked up for
an overview, never looked up for a row, so they are as fresh as the last time an
overview showed that session's family; the tooltip says as of when. CI seen more
than ten minutes ago, or on a closed pull request, is not shown, and lifecycle
chips are gone after helm restarts until an overview looks again.

**Row menus.** Right-clicking a row in the sidebar, a long press on a phone, or
its "⋯" button opens a menu of what helm can do with that session or sub-agent
(`src/client/menu.ts` lists it, `src/client/context-menu.ts` shows it): open it
here or in a new tab, rename it, stop it, change its permission mode or model,
move it to another account or another directory, list it under another group,
copy its id or directory, send feedback about it, archive it, and clear its
finished sub-agents.

**Which group a session is in.** The sidebar groups sessions by the repository
their directory belongs to. "Show under" lists one under another group (an
existing one, or the repository of a directory typed in) without changing where
its agent works; "Its own directory" puts it back (`set-group`, kept in the
session's `group_root`). The details rail offers the same under Where.

**A new session in a repository starts in a worktree.** The new-session form
asks helm about the directory typed in. In a repository's primary checkout it
offers "New worktree", ticked, with a branch named from the first prompt: helm
runs `git worktree add -b <branch>` from the commit the checkout has checked
out, beside the repository's other linked worktrees (`git worktree list`), or in
`~/Code/worktrees/<repository>/<branch>` for its first (`worktreesRoot` in the
config). The session starts there and is listed under the repository, and a
provider trusted in the repository is trusted there. Untick it to work in the
checkout itself, except in helm's own. A bus child inherits its parent's
directory, so the children of a session in a worktree work there too, and
`spawn_session` takes a `worktree` to give a child one of its own.

A repository whose sessions belong in the checkout itself (one whose work is
committed on main by something else) can say so: untick "New worktree" there and
press **Make default for this repo**, and the form starts its sessions unticked
from then on (`set-repo-worktree`, kept in helm's database), or list it in the
config as `"repos": { "~/Code/notes": { "worktree": false } }`. The form's
setting wins over the config's, and a box ticked by hand wins over both. helm's
own checkout always takes a worktree.

**A notes repository.** Some repositories hold notes and ideas, not code: their
sessions riff and write, and open no pull requests. A session's menu, under Show
under, says so for its whole repository with **<repo> is a notes repo**
(`set-repo-kind`, kept in helm's database), or the config lists it as
`"repos": { "~/Code/notes": { "kind": "notes" } }`; the page's setting wins. Its
sessions carry `kind: "notes"`: they wear the ✎ mark and a green accent on their
rows, header and overview, are listed by state under **Ideas** (by project,
their project's heading wears the mark), start with no worktree unless
`worktree` says otherwise, and show no pull requests or CI: the lifecycle watch
skips them, and no CI notice puts them in Needs you. Questions, the bus and
archive offers work as for any session.

**Three kinds of session.** Every session is code, notes or a question
(`src/host/kinds.ts`). It starts as its repository's kind; its agent may set its
own once, in its first turns (`set_kind`: a question when the user asked it to
explain or find out, not to change anything), and the user may set it at any
time from the menu's **Kind**. Each change is a `helm.kind` event in the
session's log, saying who made it; the newest wins over the repository's, and
the user's over the agent's. A **question** session is a conversation, not a
job: it wears a **?** mark, shows no pull requests or CI, and its overview shows
its latest answer whole above the reply box, with no pitch, plan or report. Its
agent's `request_archive` is refused until the user's newest message stands it
down (thanks, that's all, stop), and a question in its words does not put it in
Needs you: while its answer is unread its row is listed under **Answers**, above
the fold, as well as in its place. Once the user has read it and a day has
passed idle, the page offers the archive itself (`questionSettled`); "not now"
starts the day again.

**Picking the directory.** A path typed in the new-session form is offered the
folders it could go on to (`folderSuggestions` in `src/host/folders.ts`, shown
as the field's autocomplete). One that is not there is said so at the field,
with near matches to click: a folder whose name holds the last part, or one a
typo away. **Choose…** opens the Mac's own folder dialog (`osascript`, run only
when pressed, one at a time) and fills in the folder chosen. It is offered only
to a page on helm's own Mac: a local one, or a tailnet one whose address is one
of the Mac's own (`onThisMachine` in `src/web/auth.ts`). A phone never pops a
dialog on an unattended Mac.

**How full the context is.** A session's header shows how much of its model's
context window its own thread used on its newest call ("62% context"; hover for
the exact tokens), in the warning colour from 80% and the error colour from 95%,
so compaction can be seen coming; the sidebar row shows the figure from 80%.
Compaction itself is Claude Code's and Codex's, not helm's. The host folds it
from the log (`src/host/context.ts`): for Claude, input plus cache read and
cache written of the newest main-thread assistant message, against the window
the turn's `result` reports for that model in `modelUsage` (unknown, and said to
be, until the first turn ends); for Codex, the last call's tokens and the window
from `thread/tokenUsage/updated`; for Antigravity, what `usage_update` says. A
compaction drops it to what Claude says it left, or to unknown until the next
call; a move leaves it unknown until the new agent's first call.

**Talking to a sub-agent.** The sub-agent's transcript has a composer of its own
(`message-subagent`), a Stop that stops it and leaves the session's turn running
(`stop-subagent`), and **Make it a session** (`promote-subagent`).

- Codex lets a client address a sub-agent's thread, so helm steers or interrupts
  it there directly, while the session's process is live.
- Claude Code lets only the session's agent address its sub-agents. Stop goes to
  Claude Code's own `stopTask`, but a message is given to the session's agent
  with the request to pass it on unchanged with `SendMessage`. That takes a turn
  of the session's agent, and the sub-agent has the words from that agent, not
  from the human. The log keeps the message in the sub-agent's scope
  (`helm.to_subagent`), with `origin` and `via` saying which.
- Making it a session stops it if it is running, tells the session's agent not
  to restart or wait for it (quietly, without a turn, where Claude can), and
  creates a top-level session in the same directory, profile and mode, marked
  `helm.promoted` with a link back. A Codex sub-agent's own thread is resumed
  there, so it remembers. A Claude sub-agent cannot be resumed, so the new agent
  starts from helm's record of the sub-agent's work, as a moved session does
  (`promotionPrompt` in `handoff.ts`). One that was running carries on at once;
  one that was not costs nothing until spoken to. Its row under the old session
  then says "own session" and links there.

This is the provider's sub-agents. The agent bus (`docs/agent-bus.md`) makes a
sub-agent a helm session, and there the same three actions are the child's own
composer, its Stop, and detaching it from its parent (`detach-session`). The
words of an input keep the bus's `origin` shape.

Antigravity reports a sub-agent as one call that is over at once, and nothing of
its work, so its sub-agents are drawn as that call and are not listed, messaged
or stopped apart from the session. Their permission requests are held acts.

Not done yet: a Codex sub-agent's thread stays loaded in its old session's
process after it is made a session, and that session's agent can still write to
it; and a Claude sub-agent can be messaged only once it has said its id.

**The details rail.** Beside an open session, a rail (the panel icon at the top
right of the session's header, or `i`, opens and closes it) shows what the
header has no room for: status and background work, how much context is left,
the session's pull requests with their checks and review, its sub-agents, and
where it runs. It is open by default where the window is wide enough to sit
beside the transcript, and lies over it where it is not; the choice is kept in
the browser. Pull requests are those whose head is the branch checked out in the
session's directory (not the repository's default branch), and those the agent
links in its own messages or a `gh pr create`, `gh pr view` or `git push` it ran
printed, newest first (`src/host/pulls.ts`); links in files it read, pages it
fetched or the human's prompts do not count. helm asks GitHub through the `gh`
CLI, on the GitHub login already on this Mac, in the session's directory; a link
that leads nowhere is left out, and without `gh`, or logged out, the rail says
so. Nothing polls: a page asks when it shows the rail, when the session's turn
ends, and on Refresh, and an answer is reused for 30 seconds otherwise.

**The overview.** A session opens on its overview, not its chat: at the very
top, its **goal**, a short paragraph of what must be true before the session is
done, which the agent sets with the bus tool `set_goal` and the user can rewrite
in place (the agent is told on helm's channel, and the user's words stay theirs
to relay); helm reminds the agent of it when it resumes or wakes it, never on an
ordinary turn (`src/host/goal.ts`). Then a status line (what it is doing now,
from its newest open tool call, and which session below it is working), then
what the agent marked for the user (the pitch, the plan, the report), then its
assumptions, the work below it with each sub-agent's state, report and landing
in git, and what needs the user anywhere in the family (held acts answered in
place); at the bottom, above the composer, the user's newest message until it is
answered and the latest reply, clamped to a few lines, when no mark already
shows it. A plan's list items are ticked off as the agent says with the bus tool
`mark_progress` (`helm.mark.progress`). The user can select any words of a mark,
the latest reply or any message in the chat and comment on them, sent at once,
or add them to the message as a chip above the composer, kept with its draft, to
go with more. helm frames each quote with who said it and when, and counts only
what the user typed as theirs. `Overview | Chat` in the header opens the
transcript: a drawer on a wide window, the whole pane on a phone, kept per
session in the tab. The agent marks its own pitch, plan or report with the bus
tool `mark_message`, which marks its turn's final message when the turn ends;
the user can override from a message's quiet "⋯" menu in the transcript, and
alone marks what done means. A mark is a `helm.mark` event holding helm's copy
of the message and who marked it, and Approve and Push back record a
`helm.decided`, the user's alone. Approve also tells the agent, once per mark,
in a note drawn as helm's words; words from the card's box go with the decision
the user pressed (Approve with notes, or Push back), framed by helm as it, so no
agent has to tell from the words alone whether it is approved. While a pitch or
plan waits, helm says under every other message of the user's that it does not
approve it. A mark the user decided on folds to one quiet line below the open
ones ("pitch v1 · you pushed back · 2 turns ago ▸"), and ✕ on any mark dismisses
it from the overview, with Undo for a few seconds: a `helm.mark.dismissed`
record of the user's view, of which the agent is told nothing. A session that
makes no mark shows its latest reply. A child the agent starts with
`spawn_session`'s `reviews: "pitch"` reviews the draft that becomes the next
pitch, or the current one; the card says who reviewed this version before and
since it was marked, how each stands and what each reported, or that it is not
reviewed since an earlier version. Under the pitch, **Assumptions** lists the
judgement calls the agent noted with the bus tool `note_assumption`, one
sentence each: the user locks one (✓, a record, and a note to the agent on
helm's channel) or rejects one (✗, with a message of their own saying why), and
an agent can neither settle one nor replace one the user locked
(`src/host/assumptions.ts`). The host folds each session's share from its log
(`src/host/overview.ts`) and looks landing up in git on demand
(`src/host/landing.ts`). `docs/overview.md` has the design and what is not
built.

**One question, one place.** Something the user answered in one session shows as
a question in no other. A descendant's pitch leaves the family's Needs you once
the user has typed to that session. When a session asks the user (a held
`AskUserQuestion` or panel, or a turn that ends asking) while a session below it
has a question of its own open, helm links the two (`src/host/relays.ts`). When
the user answers the one below, the one above is resolved: its held question is
withdrawn, and its agent is told the answer and not to ask again; or its turn's
question is done. When the user answers the held question above, the one below
has its held questions withdrawn with the answer, and its pitch or plan is
dismissed from the overview. helm cannot tell whether two questions are the
same, so it treats them as one. A wrong link costs one withdrawn question, which
the agent is told to ask again if it was another. Links are kept in memory, as
held acts do not outlast a restart.

**Intentions.** helm reads as intentions, what the user wants achieved: a new
one starts from "What do you want?" and "How", with a steward's brief as its
system prompt; a root session's overview opens with what happened since the user
last looked; the sidebar lists root sessions as Moving, Open, Stalled and Done
(or, as the user switches it, by project or in one list). An intention is a
family's root session, not a record of its own. `docs/intentions.md` has the
design.

**Lifecycle.** Under the status line, and small on each Work row, a change reads
left to right as stages: PR → CI → landed → deployed → active, each ✓ done, ○
not yet or ✗ failed (red, with why), and left out where it does not apply (no
CI, no pull request). PR, CI and landed come from the pull request and landing
above. What deployed and active mean is the user's to say per repository, in
`helm.config.json`'s `lifecycle`, never in a file in the repository: each stage
is a command helm runs itself with no shell, once the change has landed, with
the landed commit in `HELM_COMMIT`, the repository in `HELM_REPO`, and a
session's stripped environment. Exit 0 is done, 1 not yet, anything else or a
timeout failed; the first line it prints is shown. Each runs at most once per
repository and commit a minute, when a page asks for landing, or when the
lifecycle watch below looks. helm's own repository needs nothing: it is deployed
once the running helm's live commit has the landed one
(`src/host/lifecycle.ts`).

```json
"lifecycle": {
  "~/Code/app": { "stages": [
    { "name": "deployed", "command": ["~/bin/app-installed"] },
    { "name": "active", "command": ["~/bin/build-has"], "timeoutSeconds": 30 }
  ] }
}
```

**The lifecycle watch: polling, on purpose.** Like the red CI watch below, it is
a bounded exception to "nothing polls". But the user wants to hear when a change
ships, or when its CI breaks, without watching for it, and GitHub and a deploy
tell helm nothing by themselves. So helm looks again, now and then, at changes
in flight: a session's change (or a sub-agent's, not archived) with an open pull
request, or landed and not yet at its last stage
(`src/host/lifecycle-watch.ts`). Every 3 minutes while CI runs (backing off to
6), every 10 while the pull request waits (to 30), every 15 once landed and
waiting on deployed or active (to 30). A session's turn ending looks again soon.
It stops at the last stage, a closed pull request, archiving, or 24 hours with
no change. At most 20 changes are watched (`lifecycleWatch.max`; 0 turns it
off). A session with no pull request and no landing is never looked at, and a
look reuses the pull-request and check caches. When a watched change's furthest
stage moves forward (landed, deployed, active) or its CI settles failing or
passing, helm writes `helm.lifecycle.changed` to that session's log, once: what
it last saw is kept, so a restart does not tell anything again. The line shows
in the transcript and on the session's row. Good news ("Change deployed: v1.4.2
installed", quiet) stays on the row until the user opens the session; it is no
item of **Needs you**, as nothing there is owed. A failure ("CI failing on #34:
lint", red) is in **Needs you**, with a card on the session's overview (and its
parent's) whose Done clears it; opening the session does not, nor does anything
but Done or the change's next news. **Sounds**: the error tone for a CI failure,
the soft done chime for landed or shipped, none for CI passing; muted with the
sound toggle, and silent for a session the user is watching. The agent is not
woken. An idle one whose CI failed is told so on helm's channel, without a turn
of its own, to fix it on its next turn (`lifecycleWatch.tellAgent`, on by
default).

```json
"lifecycleWatch": { "max": 20, "tellAgent": true }
```

### Red CI

When the default branch of a repository your sessions are landing into goes red
on GitHub Actions, helm offers one card at the top of the sidebar, counted in
the tab and chimed: "owner/name main is red · lint · since abc1234, 14:02", with
**Fix it**, **Not now** and **Off for this repo**. Fix it starts one root
session, "Fix red main: owner/name", in a `red-ci-<sha>` worktree on the least
used account; the click is the user's approval, for that break only, of what it
does outward: it checks the tracker and open PRs for someone already on it,
claims or files a ticket there, fixes the cause (or reverts the breaking commit
if the fix is not clear in about 30 minutes), and merges its own PR once green
where the repo's rules allow. helm reads `gh run list`, every 5 minutes per
active repository, and its open PRs to say who is on a break; the fixer, not
helm, writes the tracker. If `redCi.claimCheck` names a command (its words may
use `{repo}`, `{sha}`, `{workflows}`, `{since}`; exit 0 with
`claimed <who> <url>`, exit 1 for none), helm asks it when a break is first seen
and at most every 10 minutes after, and a claim makes the card a quiet "<who> is
on it (claimed)". The is the repository's GitHub issues unless `redCi.tracker`
says, in words for an agent, what it is and how to search, comment on and file
there. A break is offered once; a main gone green before the fixer has a PR
stops it. Turn it off per repository from the card (back on from the details
rail of a session there), or in config:
`"redCi": {"enabled": true, "pollMinutes": 5, "off": ["owner/name"]}`.
`docs/red-ci.md` has the design and what is not built (`src/host/red-ci.ts`).

A red main does not wait on the user. A session that owns one (its merge broke
it, or it took the fix) merges the fix itself, a fix forward or a revert and
nothing else, as soon as the fix's required checks are green and its open review
threads are addressed, then watches main until it is green behind the fix. The
agents' guidance and the fixer's brief say so, and `request_approval` for that
merge raises no card: it answers that the merge is pre-authorized (`redMainFix`
in `bus.ts`), when the red CI watch has the session on that repository's red
main, or the act itself says it fixes a red main or reverts. Every other merge
still waits on the user's Approve.

### Claims

helm keeps what you have said about how agents should work as claims, each with
the words you typed behind it, ranks them by how much rides on each times how
likely it is to be wrong, asks you about the ones at the top, and tells new
sessions the settled ones in a generated document. It never writes to a
hand-written `CLAUDE.md`, a claim never answers a permission card, and nothing a
model words reaches an agent until you have said yes to it. Open it from the
count in the sidebar header, or **Claims** in its "⋯" menu (`#/claims`): the
**Next** tab is a short queue of things to affirm, a few at a time.
`deno task claims:import` loads the seed in `data/claims-seed`, held: a load
tells agents nothing. helm runs no agent for claims unless the config has
`"claims": {"agents": true}`. `docs/claims.md` has the rules and what is not
built.

### Updating

**What landed elsewhere.** On the install where sessions land helm's pull
requests, each landing fast-forwards the checkout. A second install, on a Mac
where nothing lands, would never move, so helm also asks origin where its main
is, at start, every `upstreamCheckSeconds` (60; 0 turns it off; the older
`upstreamFetchMinutes` is honoured when it is not set), and whenever a page of
helm comes to the front (at most every 15 s). It asks with `git ls-remote`: one
small round trip, nothing downloaded, no GitHub API (`src/upstream.ts`). Only
when origin's main differs from the checkout's copy does helm fetch it. A failed
look backs off, doubling up to ten minutes, and the next good one resets it;
quiet mode skips looks. On the install where it lands, a session's own `pull`
moves the checkout and helm notices at once (`watchHead`). When origin is ahead
and the checkout is clean, on main and has no commits origin lacks, helm
fast-forwards it, and the rest follows as below. It never does anything but a
fast-forward: a checkout with changes, on another branch or diverged is left
alone, and `helm_status` and the checkout's banner say that origin has new
commits and why they wait. A session's own `pull --ff-only` racing it is safe:
git locks the ref and index, and whichever loses finds nothing to do or tries
again next time.

helm watches the commit of the checkout it serves (`src/deploy.ts`). When that
moves, whoever moved it, and has stayed put for a few seconds, helm looks at
which files changed since the code that is live, and takes one of two lanes.
Either way it checks a copy of that commit in the deploy directory
(`.deploy/<commit>`, [docs/deploy-dir.md](docs/deploy-dir.md)), not the
checkout, and what passes is what runs. It does not wait for the orchestrator's
turn to end: the orchestrator stays mid-turn for as long as its sub-agents are
landing, and a check changes nothing.

**The page alone.** When every changed file is the page's (under `src/client/`,
or its icons) or not run by helm at all (`test/`, `scripts/`, `docs/`, `*.md`),
and none is a module the server process loads, helm runs `deno task check` and
`deno task test`, rebuilds the page in its own process and serves it under a new
version. Every open page is told and reloads onto it, keeping what it was
showing and what was typed (below). Nothing restarts and nobody is asked, even
without `updateAutomatically` or launchd: sessions do not notice. It takes about
as long as the checks. A failure is handled as in the other lane, and the old
page stays. A page file the server also imports (`src/client/model.ts`, through
`handoff.ts`) is server code, and `deno.jsonc`, `deno.lock` and the config
restart too. A later restart lists only the commits since the last update of
either kind.

**Everything else** restarts helm onto the new code. helm:

1. runs `deno task check` and `deno task test`, then starts the new code on a
   spare port against a copy of the database;
2. on a failure, keeps running the old code, says so in the page, and sends the
   output to the orchestrator if there is one;
3. otherwise shows **Update available** in every page, with how many sessions
   are mid-turn, by provider: each one a restart cuts off is resumed after it,
   re-reading its context, which is what a restart costs. With any mid-turn, the
   page offers **Update when idle**, which restarts as soon as none is (a
   session only waiting for the user's answer does not count: see "Agents carry
   on"), beside **Update now**. **Update** (now) restarts helm at once: it does
   not wait for sessions that are working, waiting on an answer or running
   background work, because the next start picks them up (below). It waits only
   while the orchestrator has a sub-agent running: those are landing code, and
   each landing brings another update anyway. While it waits, the page names
   them and offers **Now**, which does not wait, and **Not yet**. launchd starts
   helm again on the new code: the deploy directory's `current`, which helm
   points at what passed just before it exits. When more lands while an update
   is offered, the update offered stays on offer while the newer code is
   checked, and **Update** restarts onto it at once; once the newer code passes
   it is offered instead, and an answer already given stands for it (a failed
   check clears it). An answer from a page showing an update that is no longer
   offered is refused, and the page says why. With a launchd agent installed
   before the deploy directory, launchd starts the checkout itself, so only its
   own commit can be offered: the page says newer code is being checked and
   waits for it, and a commit that lands during a check throws that check away.

**Draining.** Waiting for idle only converges if nothing new starts. So once the
user picks **Update when idle** (or **Now** waits behind a check), helm holds
every turn that would start by itself (`setDraining` in `src/host/host.ts`): a
bus message or a child's brief to a session that is not mid-turn (a message into
a running turn still joins it), a wait's wake and a usage-limit resume, a
spare-quota run, red CI's fixer. What the user types still goes through. Nothing
held is lost: the next start gives it, and **Not yet** lets it all go at once.
Waiting for idle does not also wait for the orchestrator's sub-agents: one
mid-turn is waited for anyway, and one parked or asking the user is kept across
the restart. The banner reads "Holding new work · 3 still running", naming them
in its bubble. After 15 minutes still draining it says "Still not idle" with the
sessions still running (a session listening on a long background command never
goes idle); it never restarts by itself, and **Now** and **Not yet** stay.

Agents see the same picture with the read-only bus tool `helm_status`
(`src/host/helm-status.ts`), built from the status the banner is and quoting its
words, so an orchestrator need not guess whether helm has restarted. A session
parks on `{"kind": "helm", "action": "update-applied"}` to wake once helm runs a
commit the user already accepted (`update-accepted` is the same wait, counted as
one on the user).

`updateAutomatically` in the config takes away the question, not the checks or
the wait for the orchestrator's sub-agents. Without the launchd agent nothing
would start helm again, so the page says to restart by hand.

**Agents carry on.** An Antigravity session's process runs under helm's keeper
([docs/keeper.md](docs/keeper.md)), so a restart does not stop it: its turn runs
on, what it said meanwhile is taken up once, and a permission request it made
stays open and is answered to the same process. The rest of this paragraph is
for every other session, and for one whose keeper was gone. A session that was
mid-turn when helm stopped, for an update or a crash, is resumed at the next
start: helm tells the agent that it was cut off, with any message it may not
have received, and the agent continues. A command that was running is killed,
and an open permission request is dropped; the agent decides whether to repeat
them. One exception: a session whose turn only waited for the user's answer (its
own permission request or question, nothing running) is not resumed, since that
would re-read its whole context only to ask again. Its request stays in Needs
you across the restart, and the answer resumes it once, told what the user said;
an allow lets that exact call (same digest) run once unasked within 15 minutes,
so it is not asked twice. A message to the session instead drops the request,
and the agent is told. Background work does not survive its process either: helm
records it as stopped in the session's log (`helm.tasks_stopped`), so the
session does not stay busy for ever, and a turn that is resumed is told what
stopped. A session that was only listening (its turn over, background work
running) is resumed too: helm tells the agent which of its background commands
and sub-agents stopped, and to start again those it still needs. A session the
user archived is not resumed; one cut off under an archived session (as a helm
from before the rule above could leave one) becomes the user's own and is
resumed, since nothing else would ever wake it. The agent's instructions prefer
park_until to a background watcher for a pull request or CI, since only a park
outlasts a restart: `{"kind": "pr", "state": "checks-done"}` wakes it when every
check on the pull request's head has finished. A permission request a restart
drops is recorded as abandoned, and the resumed agent is told which it was, so
it can ask again. After two resumes in a row with no word from the agent, helm
leaves the session for a human. A start on port 0 is a trial and resumes
nothing: never start a second helm on a copy of the live database with any other
port.

**A checkout with changes is noticed.** helm looks at its checkout before it
tries a new commit, and every 15 seconds besides. Changes to tracked files,
untracked files that are not ignored, or a branch other than `main` mean
something worked there rather than in a worktree. Every page then shows "helm's
checkout has changes outside a worktree", with the files and the sessions whose
logs name them in a call that writes (a file edit, or a command; best-effort).
Updates go on: they run copies of commits, which the changes are not in. Only
while launchd still starts the checkout itself is the update held, since what
would start is not what was landed, saying so in plain words rather than with
the checks' output. **Move to a worktree** (`rescue-checkout`) moves each
session's files into a new worktree on a branch `helm-wip-<its title>`, and
those of nobody's into one more: tracked changes by `git stash`, staged and
unstaged as they were, untracked files by moving them, never over another file.
Each worktree starts from the commit the checkout had. The checkout goes back to
`main`; a branch it was on that has commits of its own is left as it is. Each
session involved gets a line in its log saying where its files went, and the
held update is tried at once. Nothing is discarded.

**Pages carry on.** Every field names itself with `data-draft`, and each
keystroke is stored in the tab as it is typed (`src/client/drafts.ts`); a new
field has to do the same. Files attached to unsent feedback are kept in the
browser's IndexedDB (`src/client/attachments.ts`). The open session, panels,
cursor and reading position are kept too. A page waits for a pause in typing
before it reloads.

### What makes a helm session behave like `claude` in a terminal

Set in `claude-driver.ts`: the `claude_code` system prompt preset;
`settingSources: ["user", "project", "local"]`, so CLAUDE.md, hooks, skills, MCP
servers and permission rules load as they do in the CLI (the built-in Agent tool
stays unless `bus.nativeSubagents` is false); the installed binary as
`pathToClaudeCodeExecutable`; and the session's profile as `CLAUDE_CONFIG_DIR`.
A profile is a Claude configuration directory (`~/.claude`, `~/.claude-work`),
each its own login with its own rate limits, which the sidebar shows as the
provider reports them.

Unless the config lists them (`profiles`, `codexProfiles`), helm finds profiles
by their directories' names: `~/.claude` and any `~/.claude-*` that Claude Code
has used, and the same for `~/.codex`. It looks only at names and whether the
directory has been used, never inside a file. Found profiles are listed in
ordinal order, `-primary` (or `-first`), `-second`, `-third`, `-fourth` and on,
then any other name alphabetically. The bare `~/.claude` is left out when
`~/.claude-primary` exists, because it is the CLI's own default and usually a
second copy of one of the others. `ignoreProfiles` in the config names other
directories to leave out. A session already on a profile that is left out still
shows, resumes and moves to another directory. A `defaultProfile` of `~/.claude`
then means `~/.claude-primary`; any other default that is left out gives way to
the first profile found.

Wherever the page names a profile (the sidebar's limits, the new-session form, a
session's header) it shows the account the profile is signed in to, beside it.
helm asks the provider, in the same probe that lists the profile's models: the
SDK's `accountInfo()` for Claude, app-server's `account/read` (never with a
token refresh) for Codex, `agy login --status` for Antigravity. It reads no file
of any of them to find out.

A profile the provider says plainly is not signed in (Claude with no account,
key or token; Codex with no account where one is required; `agy login --status`
failing), or one whose session was refused for its login (Claude's
`authentication_failed`, Codex's `unauthorized`), shows in the usage panel as
**Sign in**. Opened, it gives the provider's own command to run in a terminal,
with a copy button (`CLAUDE_CONFIG_DIR=~/.claude-x claude auth login`,
`CODEX_HOME=~/.codex-x codex login`, `agy login`; the variable left out for the
provider's default directory), and **Check again**. helm never runs a login
itself, though Codex's app-server offers one, so a login stays between the human
and the provider. helm looks again at a signed-out profile every ten minutes.

The panel's figures come from the provider: from its events as a session runs,
and read with no prompt sent, so no usage spent, at start, after each turn where
events do not report them (Antigravity), and on **Refresh**: the SDK's
experimental `/usage` call for Claude (a binary without it gives no figures,
nothing worse), app-server's `account/rateLimits/read` for Codex, `agy usage`
for Antigravity. A profile signed in with no figures yet says "no usage yet".

The same answers say which accounts hold a usage-limit reset: a credit the
provider granted, which refills the account's limits before they reset by
themselves. The panel marks such an account (`↺2`), lists each reset with its
kind and expiry, and for Codex spends one on the user's confirmation; for Claude
and Antigravity, which offer that only in their terminal UIs, it gives the
command to run. See [docs/limit-resets.md](docs/limit-resets.md).

### And like `codex` in a terminal

Set in `codex-driver.ts`: `codex app-server` started in the session's directory,
so Codex loads its own `config.toml`, `AGENTS.md`, MCP servers and rules as the
CLI does there; the session's profile as `CODEX_HOME` (left unset for
`~/.codex`, Codex's own default); and the mode's sandbox and approval policy on
`thread/start` and `thread/resume`. Codex profiles are `~/.codex` and any
`~/.codex-*` directory Codex has used (or `codexProfiles` in the config). Codex
reports its usage windows (weekly, on a Pro plan) as a session runs, and the
sidebar shows them under the profile beside Claude's.

### And like `agy` in a terminal

`agy acp` is started in the session's directory, so Antigravity loads its own
settings, rules, skills, hooks and MCP servers. helm's standing instructions are
appended to its system prompt. `agy` keeps one login, in `~/.gemini`, so
Antigravity has one profile. The models offered are all that `agy models` lists,
Claude's among them, which run on the Google account's limits. The sidebar shows
those limits, read with `agy usage` after each turn. Not used: its `--sandbox`,
and `--dangerously-skip-permissions`, which helm does not offer even with
`allowBypassPermissions` set.

### Moving a session to another account

The account in a session's header is a choice: pick another profile, of the same
provider or the other, and the session moves there (the `move` command). It
stays one helm session with one log, so the transcript, the title and the place
in the sidebar do not change; a line in the transcript records the move.

What changes is the agent. Each login keeps its own record of a conversation, so
the agent in the new place is a new session to its provider. What it has to go
on depends on where it came from.

**Between Claude profiles, it keeps its memory.** Claude Code has no interface
that hands a conversation to another login, so helm copies the session's
transcript itself: `projects/<project>/<id>.jsonl` and the directory beside it
(sub-agents' transcripts, saved tool output), from the old profile's directory
to the new one's. The new session starts there as a fork of that copy, under an
id of its own. This is the one place helm reads or writes inside a profile
(`carrySession` in `claude-driver.ts`). It touches nothing but those transcript
files, changes nothing in the profile it copies from, and leaves the copy in the
new profile, where Claude Code's own clean-up removes it in time. Undo history
is not carried, and neither is the memory Claude Code keeps per profile. The
same copy, within one profile, moves a session to another directory (below).

**Otherwise, it reads helm's record.** Across providers, between Codex profiles
(`thread/resume` takes a thread id and nothing else), and whenever a transcript
cannot be copied or the new agent ends in error before taking it up, helm starts
the agent from its own record of the session, rendered from the event log
(`src/host/handoff.ts`): everything the user and the agent said, and each act
the agent took with the start of its result, up to about 40,000 tokens. A longer
record keeps the first request and the newest work. The whole of it is written
to `handoffs/` in the data directory and the agent is told where, so it can read
what the prompt left out. The earlier agent's thinking is not carried.

Either way:

- **It asks nothing of the account being left.** No summary is requested from
  the old agent, so a session can be moved off an account that has run out.
- **It spends nothing until the session is spoken to.** A session moved in
  mid-turn is the exception: the turn is cut off, with any background work and
  open permission request, and the new agent is told to carry on at once.
- **The same move crosses providers.** The mode becomes the nearest one the
  other provider has that asks at least as often (Claude's Ask and Plan become
  Codex's Read only and Antigravity's Ask), never one that asks for nothing; the
  model is the provider's choice until one is picked. A provider's first time in
  the session's repository needs the same confirmation as a new session there.
  The orchestrator may change account but not provider.
- **The log says which.** The `helm.moved` event names both places, the
  provider's session id in each, and what was carried (`transcript`, `record`,
  or for a Codex session moved to another directory `thread`).

Do not use the Agent SDK's `sessionStore` to carry a transcript: its resume
copies the profile's credentials file into a temporary configuration directory
(0.3.347), which helm must never cause.

**A reserve account is never chosen for you.** A profile in `reserveProfiles` in
the config, or a Claude profile that Claude Account Handoff gives a positive
priority (`profilePriorities` in its `desktop/config.json`), is a fallback used
only with the user's say-so. It is marked "reserve" in every picker, in the
usage panel, the session header and the details rail, and it is never the
default profile, the starting choice in a picker, a sub-agent's profile (a child
of a session on one runs on the everyday profile `chooseProfile` picks, as every
child does) or the profile helm's own calls (naming, claims) run on. Starting a
session on one, or moving one there, is refused unless the command says the user
agreed (`useReserve`), which the page sends only after asking "… is a reserve
account, used only with your permission. Use it for this session?". A session
already there needs no new question for each message.

**A paused account gets nothing new unasked.** Each account in the open usage
panel has Pause / Resume (`set-profile-paused`, kept in the `paused_profiles`
table; only the user's own command changes it). A paused account is shown
"paused" (dimmed when the panel is folded), and is passed over as a reserve one
is: it is never the default profile, the form's starting choice, an automatic
pick or a sub-agent's profile while its provider has an active account. You can
still pick it by hand, with no question, and sessions already running there go
on. Where every everyday account of a provider is paused, `spawn_session`
refuses a child there unless the agent named the provider; named, the child is
made with its brief held (`helm.bus.vet` with `paused`), and Needs you asks
"start on a paused account?": **Start it** gives the brief, **Don't start**
archives the child and tells its parent.

**An agent proposes a session in another project; the user starts it.** A child
works in its parent's repository. Asked for a directory outside it (another
project), `spawn_session` does not refuse: helm makes the session as a child of
the proposer, with its brief held (`helm.bus.vet` with `proposed`), and nothing
starts. Needs you asks "start a proposed session?", and the card under the brief
names the proposer and the directory: **Start it** gives the brief, and it runs
as a child that reports back, in its parent's mode and sandbox, on the usual
account rules; **Don't start** archives it and tells the proposer. The yes is
also the user's trust of that directory, as the first start of a session there
would ask; a held or declined proposal trusts nothing (`repoKnown` counts no
child that never started). A proposal makes nothing in the directory beforehand
(no `worktree`), is not refused for depth, and a held brief holds back every
later message to the session too, so nothing outside the repository starts
without the user's tap. Agents are told to propose such a session rather than
ask the user to paste a brief into one.

**A new session starts on the account least likely to run out before its week
ends.** Left unchosen, the new-session form's profile, and the profile of a
session started without one (every sub-agent spawned over the bus, on its
parent's provider or another), is the provider's everyday profile with the most
projected headroom at its weekly reset: `chooseProfile` in
`src/client/usage.ts`, one rule for the page and the host. Each profile's week
is projected to its reset, `used + rate × hours left`, at its own pace (the
forecast's `rate`, else the week's average so far, docs/quota-forecast.md), and
the one projected to end with the most room left wins. That one score covers
both low use (more room) and a near reset (less time left to burn), so there is
no other ordering to weigh. For work on Claude's top-tier model, that model's
own weekly limit (`seven_day_scope`, `src/host/usage-scope.ts`) is projected
too, and the tighter of the two weeks binds; for any other model it is left out.
A profile with no week running counts its room as it stands. Before all of that,
quota about to go unused is spent: a profile with spare quota (what the Usage
panel offers to spend, docs/spare-quota.md) and room that lasts takes new work
while fewer sessions work there than its spare can keep busy (one for each 10%
of it, `spareRoom`), the one whose spare resets soonest first. Ordinary work
(what the user starts, and agents' children) comes first: a spare-quota run's
own sessions are not counted there, and an account a run paces on is as open to
ordinary starts as any other. Where the two meet, the run yields: it starts no
more members, and its sessions no children, while ordinary work there uses what
is spare, unless the user started that run themselves. The form marks such a
pick "Spare quota". Past that, in order: profiles with room (every window still
running under 80%, a refusing window counting as full and one past its reset as
spent) projected to end their week with room, one signed in with no figures
counting as unused; then those helm knows nothing of, neither figures nor login
(fresh, used elsewhere, or signed out: it cannot tell); then those projected to
run dry before their reset, and those whose 5-hour window is on pace to hit its
limit before it resets (the pace of its last 45 minutes,
docs/quota-forecast.md), the most headroom first; then those at 80% or more,
least used first. One blocked by its limit, or known to be signed out, is never
chosen. Ties go to the configured default, then to the order profiles are listed
in, so with no figures at all the configured default stands. A reserve profile
is never chosen. The form marks its pick "Most headroom", or "Default" when it
knew nothing; its hover gives the numbers ("claude-third: on pace to end its
week at 40% (resets Fri 1p)"). It keeps a profile chosen by hand. A sub-agent is
picked for afresh, so a family's work goes where the quota is; spawn_session
cannot name a profile. The provider's own in-process sub-agents (Claude's Agent
tool, Codex's collaboration threads) run inside their session and stay on its
profile.

In the sidebar each profile has one usage bar, read the same on every row: the
all-models week fills it and gives its percentage and reset (`primary` in
`src/client/usage.ts`; a provider with no weekly figure shows its fullest
window, tagged with its kind). Every other window is a tick on the same scale
(the 5-hour hanging from the top, the top-tier model's tall and violet). One at
80% or more turns its tick amber or red and adds its small tag (`5h`, `✦`) after
the percentage, without taking the main number. An account on pace to hit its
5-hour limit before that window resets says `5h limit ~11:40a` in amber where
its reset would be, and the Usage head warns of it too, open or folded.

Where this should grow:

- Choosing the account. The picker shows each profile's fullest usage window;
  helm does not yet suggest, or make, a move when a limit is reached.
- Codex's own transcript between Codex profiles, if app-server gains a way.

### Moving a session to another directory

"Move to directory…" in a session's menu (or the details rail) makes its agent
work in another directory from its next message, and lists the session under
that directory's repository. It is the same `move` command, with a `cwd` and the
session's own provider and profile, and it follows the same rules: a turn
running is cut off and carried on at once, nothing is spent otherwise until the
session is spoken to, and the `helm.moved` event names both directories. Files
are not moved; the agent is told it now works elsewhere, and that paths in the
conversation so far are in the old directory.

- **Claude** resumes a session only from the project folder named after the
  directory it runs in: under the profile's `projects`, the directory's path
  with every character but a letter or digit made `-` (`/Users/me/app` is
  `-Users-me-app`). So helm copies the transcript, as between profiles, from the
  folder it is found in to the new directory's folder in the same profile, and
  starts a fork of it there. The folder copied from is not changed.
- **Codex** keeps its threads apart from any directory, and `thread/resume`
  takes a `cwd`, so the same thread is resumed in the new directory. Nothing is
  copied.
- **Antigravity** takes a directory on `session/resume` and goes on working in
  the old one (checked live, `agy` 1.5.31), so the agent is started anew there
  from helm's record, as across providers.
- A provider's first time in the new repository needs the same confirmation as a
  new session there.
- The orchestrator always works in helm's checkout, so it cannot be moved to
  another directory; it can be listed under another group.

### A directory that is gone

A session's directory is most often a linked worktree, and archiving it removes
it (`src/host/reap.ts`), so a landed session that is spoken to again would have
nowhere to start. Before helm starts or resumes an agent it checks the directory
(`src/host/heal.ts`). If it is gone and was a linked worktree of a repository
that is still there, helm makes it again at the same path: on its branch if that
branch still exists, else detached at what the primary checkout has checked out.
The same path keeps Claude's transcript where Claude looks for it, so the
conversation goes on with nothing moved. The log says so (`helm.healed`), and
the agent is told that uncommitted work from before is gone. Anything else that
is gone (a folder inside a repository, a repository moved or deleted) is not
made up: the session waits under Needs you for the human to Move it to a
directory.

Every five minutes, and at start, helm also looks for sessions in error whose
directory is gone (they failed on it), heals them the same way and sets them
idle. An idle session is healed only when next spoken to, so the worktrees of
landed sessions are not all brought back. Removing a worktree a session still
works in is not refused: the landing steps do exactly that, and the heal makes
it harmless.

### Something happened

A message from someone, a screenshot, a link: news that some session should
hear. Type or paste it in the new-session form, attach any files, and press
**Find its session**. helm cuts the sessions down by word overlap (any
repository; archived ones only while recent) and the most lately active, to
twelve, and a router agent on a cheap model (`src/host/route.ts`) reads each
one's title, goal, newest marked pitch, plan or report and last words. It picks
the session the news is for, with a reason and up to two runners-up, or says
none owns it and proposes a new session's directory and title. The router is a
call with no tools, archived from the start, on an everyday Claude account that
is not blocked, not on pace to be and not on usage credits; with none, or no
answer, the word match stands in and the card says so.

The router only answers. **Send** delivers what was typed, and the files, to
that session as the user's own message (bringing it back if archived) and opens
it; **New session instead**, or **Start** on a proposal, starts one as the form
does, told of the sessions offered.

### Session templates

A template is a saved start for a session: directory, agent, profile, model,
permission mode, sandbox, new worktree or not, and a system prompt. Picking one
in the new-session form fills those fields in; a field it leaves unset keeps
what the form has. The human still writes the first prompt, and can change any
field before starting. Templates are rows in `helm.db` (`templates`), so they go
with the backup.

The system prompt is the session's own (`instructions` on the session), appended
after helm's standing instructions at its start and at every resume, and it is
not changed when the template is changed later.

"Make one with an agent" starts a Claude session in the form's directory with
`makesTemplates` set. That session is told what a template is and gets two
tools: `template_options` (what this helm offers, and the templates already
saved) and `save_template`, which asks permission as the agent's own commands
do. A template saved by an agent is checked as one from the form is, and is only
a suggestion until the human picks it and presses Start; the permission mode it
names is still checked at the start, so `bypassPermissions` still needs
`allowBypassPermissions`.

Once there are templates, **+ New** in the sidebar has a ▾ beside it (or a
right-click on it) listing them: one opens the form with it put in, and **Blank
form** with none.

A session's menu has **Save as template…**, which saves where and how that
session works: its directory (its repository, with a new worktree, for a session
in a linked worktree), agent, profile, model (as the form names it, not the full
id the provider reported), permission mode, sandbox and system prompt. Never its
prompt, which was that session's own.

A session started from a template remembers it (`template_id`): its details show
it, and its menu offers **Update “…” from this session…**, which writes the
session's setup back over the template, keeping its name, description and
prompt. The look for suggested templates is told which template each session
came from.

Templates are also suggested. After the human has started five sessions of their
own since the last look (not spawned, not helm's, not ones made to make
templates), and at least six hours after it, helm makes one call to a small
model (`src/host/template-suggest.ts`), the way claims calls an agent: no tools,
no settings, on the default Claude profile, never on usage credits, and archived
out of the sidebar. It is shown the last 40 such sessions' settings and the
first ten messages the human typed to each themselves (no bus message, none of
helm's words, no button's reply without a note of theirs), each cut short: the
first prompt to 600 characters, the rest to 200, 1,500 a session and 30,000 in
all, past which older sessions are left out. The follow-ups show what the human
keeps telling agents once they run, which it may bake into a template's
instructions. It is also shown the saved templates, and what it suggested
before, and answers with at most three templates, each checked as any other.
They wait at the bottom of the new-session form: **Add template** saves one as
it is, **Edit first** puts it in the form so that Save as template saves it as
changed, and **Dismiss** puts it away, and the next look is told so. **Look for
patterns now** asks for a look at once. `suggestTemplates: false` in the config
stops the looks helm takes of itself; a trial start never takes one.

## Permissions debt

What v0 enforces in its own code, and what it leaves to the provider.

### helm's tools in another process

A Codex or Antigravity session reaches helm's tools through a program its
provider runs (`tool-pipe.ts`), which connects to a socket on 127.0.0.1 at a
port the system picks and presents a key. The socket is not HTTP, is not what
`tailscale serve` forwards, and reaches no `HostApi`.

- **Enforced:** a key is 32 random bytes made when the session's process starts,
  held in memory only, given to the pipe in its environment (never argv), good
  for one connection at a time, and dead when the process ends. It grants that
  session's tools under that session's own checks, nothing else.
- **Not enforced:** an agent running as the same user can read another process's
  environment and so a sibling's key, as it can read `data/local-key` (`ps -E`
  shows it). A plan to make that key dead once the pipe has connected:
  [docs/design/tool-pipe-key.md](docs/design/tool-pipe-key.md).
- **Approval:** helm's tools run unasked, as for Claude, except one that asks
  the human itself (`run_on_machine`). For Codex that is helm's own server's
  `default_tools_approval_mode`, set by `-c` and written to no file, and in
  `auto` one that asks goes to Codex's auto-review, as Claude's auto sends it to
  Claude's classifier; for Antigravity the ACP driver answers `agy`'s permission
  request for those of helm's tools itself, and no other.
- **Known gaps:** Antigravity's own sub-agents cannot be turned off, and a call
  of theirs to helm's tools runs as their session's. `agy` cuts off any MCP tool
  call at 180 s, so a long `wait_for_session` or a panel left open ends in its
  timeout error; the fix is designed, not built
  (`docs/design/agy-tool-timeout.md`).

### What "auto" lets each provider do

helm's `auto` is meant to mean one thing whatever runs the session: routine acts
go ahead, judged by the vendor's own reviewer, and the rest ask. Each is set
through the vendor's official interface; nothing is written to a profile.

- **Claude:** Claude Code's auto mode. Its classifier approves or refuses each
  act; edits in the working directory and read-only commands need none.
- **Codex:** the `workspace-write` sandbox, `on-request` approvals, and
  `approvalsReviewer: "auto_review"` on the thread, so an escalation (a command
  leaving the sandbox, the network, a write outside the workspace, one of helm's
  tools that asks) goes to Codex's own reviewer sub-agent rather than to the
  human. Each decision is a line in the log. `read-only` sends them to the human
  whatever the profile's config says.
- **Antigravity:** `agy`'s own `auto` session mode, which asks about what its
  auto-review escalates. helm answers for its own tools that do not ask, and no
  others.
- **Allow rules** ("Always allow…", `allow-rules.ts`) read a command through a
  shell wrapper (`/bin/zsh -lc '…'`, as Codex runs every command), so a rule
  names the command; a rule for a shell alone covers nothing.

### helm's browser

A session the human allows acts in a Chrome they are signed in to
(`docs/browser.md`).

- **Enforced:** the grant, at every call of a browser tool; the sites a session
  asked for and was given, on where the tab goes, by the browser's own network
  layer; one holder at a time; no debugging port, so nothing reaches the browser
  but through helm; a password field is not typed into; a sandboxed session, and
  one in a mode that asks for nothing, cannot have it. A view of the browser
  only watches until the user takes it over; meanwhile sessions are refused and
  no other view is sent a frame. A session hands a step over to the user
  (`browser_hand_over`); only the user's own tap in helm's page takes the
  browser over, never a token or another agent, and the session is told only the
  site the tab was left on. A secret entered with **Enter a secret** goes key by
  key (or as one fill) to the site the view showed, and only while the page is
  still there; it is written to no log, event, store or error, no snapshot
  carries a password field's value, and a page it was entered in goes back to a
  session only on the user's yes, or cleared.
- **Not enforced:** an agent running as the same user can start a Chrome of its
  own on the profile directory, as it can read `data/local-key` and so open the
  Browser view as the user and take it over. The grant stops an agent that does
  not go looking, and secret mode keeps a secret from agents using helm's tools,
  from other views and from helm's logs, not from an agent set on attacking
  helm. Sign in there only to accounts you would let these agents use.
- **Known gaps:** the menu's grant is for every site. Named sites bound where
  the tab goes, not what a page there loads or sends to. An allowed site is
  itself somewhere to send things, and a page the agent reads can try to talk it
  into that; in a mode that asks about little, nobody sees it. What the agent
  read and typed there is in the event log, as every tool call is.

### Always allow, for Codex and Antigravity shell commands

A Codex or Antigravity session in a sandboxed mode asks before every command
that steps outside the sandbox, and the drivers answer only "allow once" or
"deny once", so the same command-line tool can ask again and again. A permission
card for such a shell command offers **Always allow…**: the user confirms or
edits the words commands must begin with (`deno task -q tool`, the varying tail
trimmed) and, optionally, a directory they must run in. The act is allowed and
the rule saved (`src/host/allow-rules.ts`).

- **Enforced:** rules are helm's own, in its store (`allow_rules`); nothing is
  written to a provider's settings. Only the user's own answer to a held act
  adds one, and only the user's command removes one (More → Allowed commands): a
  command a session issues is refused. Claude sessions are never matched; they
  keep Claude's own permission rules.
- **Enforced:** matching is conservative. The command is split on `&&`, `||`,
  `;`, `|`, `&` and new lines; every part must be a plain `cd <dir>` or begin
  with a rule's words, whole words only, in its directory if it names one.
  Command substitution, variables, escapes, subshells, groups, comments and any
  redirection but to `/dev/null` or between streams are never matched: they are
  asked about as before.
- **Visible:** a request a rule allowed is still a held act in the log, resolved
  at once, "allowed by rule “…”".
- **Not enforced:** a rule allows the command whatever its arguments, and
  whatever the program does with them. A rule for a task runner trusts the task
  file in the directory it runs in, which an agent might edit; a directory scope
  narrows that, and does not remove it.

### helm's own checkout

The checkout helm serves is where landed code arrives, and holds the deploy
directory helm runs from and launchd starts after a crash; work left in it
half-done gets in the way of both. Two sessions once worked there, one on a
branch of its own, because nothing but instructions said not to. Now:

- **Enforced:** no session starts in it, moves into it, or is made of a
  sub-agent there, except the orchestrator, which stays there. The host refuses,
  pointing at "New worktree" (or `worktree` for a bus child).
- **Enforced, for Claude sessions:** a PreToolUse hook helm passes through the
  Agent SDK (`hooks`, beside the settings' own) refuses Edit, Write, MultiEdit
  and NotebookEdit of a path inside it, resolved through `..` and symbolic
  links, in every session and every permission mode, the orchestrator and
  Claude's own sub-agents included (`src/host/guard.ts`).
- **Best-effort, for Claude sessions:** the same hook reads Bash commands as a
  shell would split them. One that is in the checkout (it starts there, `cd`s
  there, or names it with `git -C`) may run only read-only git (status, log,
  diff, show, rev-parse, fetch, worktree list, add and remove, branch listing
  and `-d`, `pull --ff-only` and `merge --ff-only` from origin's main, push of
  another branch) and reading tools (cat, ls, grep, rg, find without `-exec` or
  `-delete`, sed without `-i`, and the like). From anywhere, a redirection into
  it, `rm`, `mv`, `touch`, `mkdir`, `tee`, `sed -i` and the like naming a path
  in it, a copy into it, and `rm` or `mv` of a directory it is in are refused.
  What runs inside `$(...)`, backticks, `<(...)`, an unquoted here-document,
  `eval`, `bash -c` (and `-lc`, `sh`, `zsh`), `xargs`, `find -exec`, loops and
  `if`, `{ ...; }`, and wrappers (`env`, `sudo`, `timeout`, `nice`) is judged as
  a command of its own. Variables the command sets (`X=…`, `export`) are
  followed. It fails closed where it cannot read a path: one with a variable it
  does not know, a substitution's output or a glob in it counts as in the
  checkout when what can be read of it leads there or to a directory above it
  (`~/Code/$X`, `~/Code/hel*`, `~/Code/{helm,x}`), or when the command starts in
  the checkout, names it (by a path, or through `--git-common-dir`,
  `worktree list` or `${PWD%…}`); a branch name it cannot read counts as main.
  So `cat <checkout>/README.md > "$OUT"` is refused, and ordinary work in a
  worktree (`cd "$(git rev-parse --show-toplevel)"`, `"$(mktemp -d)"`,
  `$TMPDIR`, `for f in src/*.ts`, `xargs rm` there) is not. Not seen: a path
  assembled at run time from pieces that never name the checkout or a directory
  above it, a script (`./x.sh`, `source`, `bash x.sh`: its file is not read, and
  may not exist until the command makes it), a program piped to a shell from
  outside the checkout without naming it, a link made to it and then used
  (`ln -s <checkout> h`), a `case` pattern's `)` inside `$(...)`, `env -S`, the
  checkout spelled in another case on a case-insensitive disk, and programs that
  write files on their own (`deno eval`, `python -c`, a build tool, git's own
  hooks).
- **Best-effort, for Claude sessions: main moves only by pull request.** In
  helm's repository, the checkout or any linked worktree of it (known by the
  files git keeps there), the hook refuses a `git push` that would move main:
  `push origin main`, `HEAD:main` and the like, `+…:main`, `--delete main`,
  `--all`, `--mirror`, a glob, and a bare `push` with main checked out. It
  refuses `update-ref`, `branch -f` and `fetch …:main` that would move main
  locally, and in the checkout a commit, a merge of anything but origin's main,
  and `gh pr merge` without `--repo` (gh would switch and pull branches there).
  Pushing other branches goes ahead, and other repositories are not judged.
  helm's own git (the backup, "Move to a worktree") does not go through the
  hook. On GitHub a ruleset on main asks for a pull request, with no review
  required, so a session can merge its own (see
  [Landing on GitHub](#landing-on-github)).
- **For Codex:** since no session starts in the checkout, a session in "Auto"
  (workspace-write) or "Read only" cannot write it: Codex's sandbox lets it
  write only its own directory and temporary ones, and asks the human (a held
  act) to go further, unless its own exec-policy rules let a command through.
  "Full access", behind `allowBypassPermissions`, is not confined, and a Codex
  session that already worked there before this keeps it until it is moved.
- **For Antigravity:** only the refusal to start or move there. Its commands are
  unconfined unless its own sandbox is on.
- **Noticed:** if the checkout has changes anyway, every page says so and offers
  to move them (see [Updating](#updating)).

helm runs from a directory only it writes, `.deploy` inside the checkout
([docs/deploy-dir.md](docs/deploy-dir.md)), so work left in the checkout no
longer starts after a crash. The rules above still hold for all of it.

### Landing on GitHub

main on GitHub takes changes only through a pull request: a repository ruleset,
"main: pull requests only", requires one (no approvals, so a session merges its
own), allows squash merges (and a merge commit, for carrying commits the
checkout has that origin lacks), and refuses deleting main or a force-push to
it. It has no bypass: sessions push as the owner's own login, so a bypass for
the owner would be one for every session too. The owner can change or disable it
under the repository's Settings, Rules. No status checks or "up to date" rule
yet: there is no CI. The repository deletes a merged branch itself, and a squash
commit takes the PR's title and body, so main's history carries each PR's
account.

Each piece of work opens its PR as a draft when it starts, from an empty commit,
and marks the same PR ready to land. Other helms (the user's other machines)
work on helm too, and the open drafts are how they see what is in flight: the
orchestrator reads `gh pr list --state open` before it starts a feature, and
starts none another helm already has.

**Enforced by helm**

- Who may connect: a page on this Mac that holds the local key, or an
  allowlisted Tailscale login. Everything a connected page can do, any allowed
  login can do.
- What another program may do: one that reaches helm through `/api/v1` holds a
  scoped token (`deno task token`), bound to a workspace and to scopes, and
  confined: it starts a session, or moves one, only inside the directories named
  for it when it was minted, no wider than its mode ceiling, and it cannot trust
  a directory or turn the sandbox off. No scope lifts that.
  [docs/api-tokens.md](docs/api-tokens.md) has the rule.
- Trusting a directory: the first session of each provider in a repository helm
  has not run that provider in needs a confirmation, because that repository's
  own settings, hooks, instructions and MCP servers will load and can run
  commands without asking. Claude Code and Codex ask the same in a terminal;
  their programmatic interfaces do not, so helm does. Trusting a directory for
  one provider does not trust it for the other, for the user's own sessions. A
  bus child of any provider is not asked about: it works in its parent's
  repository, which the user trusted when the session above it first ran there,
  and its parent could already make that repository's settings and hooks load in
  a child of its own provider. One an agent proposes outside it starts only on
  the user's tap, which is that trust.
- Which modes can be asked for: Claude's `bypassPermissions` and Codex's "Full
  access" (no sandbox, approval policy `never`) are both refused unless
  `allowBypassPermissions` is set in the config file. Nothing in the UI sets it.
- Which profiles a session may use: only those listed (or discovered) in the
  config, and only the session's own provider's. A move obeys the same list, and
  asks before a provider first works in the session's repository, or in the
  repository of the directory it is moved to.
- Reserve profiles: a session starts on one, or moves to one, only on a command
  of the user's own that says they agreed (`useReserve`); an agent's command or
  helm's own is refused even with it. helm never chooses one: not as a default,
  not for a sub-agent, not for its own calls. See
  [Moving a session to another account](#moving-a-session-to-another-account).
- Usage credits (pay-as-you-go use past a plan's limits: Claude's "extra usage",
  Codex's credits). When a provider reports that a session is spending them and
  the user has not allowed that for the session, helm interrupts the turn at
  once, logs a `helm.overage` event with the provider's report, and holds the
  session as "Needs you" with a card: "This session started using usage credits
  (extra usage). Allow it for this session?" Nothing reaches it (the user's
  messages, bus messages, a resume after a restart) until it is answered.
  Allowing is remembered for that session on that profile and carries the turn
  on with a short note; denying leaves it stopped. A move to another profile
  starts afresh, with nothing allowed. helm's own calls (claims, naming) keep
  off a profile seen spending credits for an hour, or until the window it
  reported resets. What is read:
  - Claude: `rate_limit_event`'s `isUsingOverage` or `overageInUse` true, the
    `overage` window reported as allowing, or a window of the plan refusing
    while `overageStatus` allows (the next request would be on credits).
  - Codex: `account/rateLimits/updated` with a window at 100% (or
    `rateLimitReachedType` `rate_limit_reached`) while `credits` says the
    account has credits to draw on. Codex has no "using credits" flag, so this
    is helm's reading of its report.
- Usage-limit resets: spending one (`use-reset`) and letting an account's paused
  sessions go early (`resume-limit-queue`) are the user's own commands only, as
  pausing an account is. Each spend is recorded in the store, and helm never
  spends one by itself (docs/limit-resets.md).
- Held acts: every permission request the provider makes is stored before it is
  shown, and stays pending until a human answers or the provider withdraws it.
  An answer names the digest of the act the page displayed; a mismatch releases
  nothing. An act is resolved at most once. What runs on "allow" is the stored
  input, not anything the page sent back; the one addition is answers to an
  `AskUserQuestion`, limited to the questions asked. Its card shows several
  questions one at a time; each can be answered, asked about, or left, and the
  answer text tells the agent which, so it can reply and ask again. The card
  shows the whole input, never a summary. Requests and outcomes are in the
  session's event log.
- Panels (`docs/agent-panels.md`): a Claude session's `show_panel` is held as an
  act of helm's own, never decided by the provider; one it leaves open with
  `open_panel` sends to the agent as messages, each confirmed by the human. The
  agent's HTML runs in a frame from `/panel/<id>`, under its own policy: an
  opaque origin (CSP `sandbox` without `allow-same-origin`), nothing it may load
  or send out, and served only to helm's own page while the act waits or the
  panel is open. The one thing it loads is media of its own session's
  directories, by path, from `/panel-media/<id>/<capability>`: only files that
  are media by their own bytes, which the page can show and not read, under a
  capability minted for that panel for a day. A page may also read the files its
  agent declared for it (`files` on the panel tools: 3D models, inside the
  session's directories, never behind a dot), from
  `/panel-files/<id>/<capability>/` under the same capability, and import the
  pinned libraries helm carries in `vendor/` from `/vendor/` (three.js, by an
  import map helm writes); its policy names those two places and no other, and
  only a page given files may `fetch` at all (`docs/rich-views.md`). A model a
  message names opens in helm's own viewer, `/model-view/`, under the same
  policy and served only to helm's page; it reads from `/model-files/`, under a
  capability for that session and the model's directory, models and textures
  only, inside the session's directories. The main page's policy allows frames
  from itself and nothing else. What the panel sends is shown to the human
  before it goes, and the agent is told the panel's script reported it; only the
  text in helm's own box is passed on as the user's words. helm does not yet
  vouch for what a panel reports. One open panel may be a repository's **home**
  (`home: true`): the same frame and policy, reached from that repository's
  place in the sidebar rather than from inside its session. Only a session the
  user started, and typed to, may set one, so no sub-agent puts a page there.
- Codex's approval requests are held acts the same way: running a command,
  applying a file change (the card shows the change itself, from the item Codex
  announced), extra permissions, and an MCP server's request to the user. "Allow
  once" answers `accept` (or grants the requested permissions for the turn
  only), "Deny" answers `decline`. helm never answers `acceptForSession`, never
  applies the exec-policy or network amendments Codex proposes, and never grants
  for the session. A request Codex withdraws (an interrupted turn) is withdrawn
  in helm and not answered again. Codex's other requests to the client, which
  are not about an act, are refused.
- Antigravity's are too: "Allow once" and "Deny" choose the agent's own
  `allow_once` and `reject_once` options, never an "always" one. Where it offers
  more than one way to allow, it is asking a question, not permission; helm has
  no card for that, answers `cancelled`, and the agent asks in words instead.
- What one agent may do to another. A session directs only its own children over
  the bus, and waits on or stops no other. It can find, read and message any
  other session, but to one that is neither its parent nor its child the message
  is a request, and where that session may do more unasked than the sender, helm
  holds it until the user says on that session's page that it may pass. A child
  runs on the everyday profile of its provider that `chooseProfile` picks, never
  a reserve one, takes its parent's permission mode and sandbox setting, and
  works in its parent's repository, or elsewhere only once the user starts it as
  proposed; no bus tool answers a held act, changes a mode or trusts a
  directory, so a child's permission requests are held for a human like any
  other. A bus message is logged under its own event kinds with a `bus` origin,
  never as a `helm.prompt`, which only the human and helm itself produce. The
  user's words reach another session as the user's only when helm copies them
  from its log: at an agent's reference (a `relay` origin), or in
  `read_session`, between lines stamped with a mark made for that one read.
  Either way they answer no held act and carry no permission with them, and only
  what the user typed themselves is stamped, never the words of a button or a
  panel's script that they sent. Depth, live children, live sessions and send
  rate are capped. The one thing a parent may do to a child beyond directing and
  stopping it is archive it (`archive_child`), and only once the child is done
  (nothing working, waiting or running, nothing held for it, no descendant at
  work) and clean (nothing uncommitted in the linked worktree it works in).
  Archiving is reversible and logged with who did it. A session may ask to be
  archived (`request_archive`); without a parent, or when the parent does not or
  cannot, the user is offered a button. Any session may search the archive
  (`find_archived_sessions`), read what it finds, and bring a session back
  (`revive_session`) for a reason the user is shown, unless that session may do
  more unasked than it may itself. An agent may rename its own session, and no
  other (`rename_session`), when the title is wrong or too ambiguous for what it
  now does: never once the user has named it, at most once an hour, to 60
  characters, with a reason. Every rename, the user's or an agent's, is a
  `helm.renamed` event saying who and drawn as a quiet note; the small model's
  name for a new session gives way to either (`src/host/rename.ts`).
- No API key: `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` are stripped from a
  Claude session's environment, and `OPENAI_API_KEY`, `AZURE_OPENAI_API_KEY` and
  every `CODEX_*` variable (including `CODEX_API_KEY`) from a Codex session's,
  and `GEMINI_API_KEY` and `GOOGLE_API_KEY` from an Antigravity session's, so
  each can only run on the profile's own login.

**Left to the provider**

- Whether an act needs permission at all. In `auto` mode (the default) Claude
  Code's own classifier decides what runs without asking; in `acceptEdits`, file
  edits run unasked. helm sees only the requests the provider chooses to make. A
  session's permission rules in its settings files apply as they do in the CLI,
  including "always allow" rules helm did not write.
- Confinement. The per-session sandbox toggle turns on Claude Code's own
  sandbox; helm adds nothing of its own. It defaults off: with it on, a
  `git commit` whose pre-commit hook uses `mktemp` and an HTTPS `curl` both
  failed on first try, and in `auto` mode Claude reran them outside the sandbox
  without asking (2026-12-15, Claude Code 2.1.348).
- What a sub-agent may do. Its permission requests become held acts like any
  other; its mode is the session's.
- For Codex, whether an act needs approval at all is its sandbox's call. In
  "Auto" (workspace-write) edits inside the workspace and commands that stay in
  the sandbox (no network, no writes outside the workspace) run unasked; in
  "Read only", commands that only read do. Codex asks only to go outside the
  sandbox. Its own exec-policy rules, including ones saved from "always allow"
  in the CLI, and an `approvals_reviewer` of `auto_review` in its config, can
  let an act through without helm hearing of it.
- Confinement, for Codex: its own sandbox (Seatbelt on macOS), chosen by the
  mode. helm's sandbox switch does not apply to Codex and is not shown. A mode
  change reloads the thread in the new mode, so it takes effect from the next
  turn: a turn already running keeps the mode it started in.
- For Antigravity, both: its mode and the permission rules in its settings
  decide what asks, and in "Auto" safe commands and edits do not. Its commands
  run unconfined unless its settings turn its own sandbox on, and the
  new-session form says so. If its settings name an API key, `agy` may run on
  that and helm cannot tell: it does not read the file.
- An MCP server's form request to the user, allowed, is answered with an empty
  form: helm has no form of its own to fill in yet.
- Whether usage credits are spent at all. Neither Claude Code (its settings, its
  Agent SDK options, `claude --help`, as of 2.1.348 and SDK 0.3.347) nor Codex
  (its app-server protocol, 0.163.0) offers a way to forbid them up front, so
  helm cannot pass one. Turning extra usage off for the account, where the plan
  allows it, is the only sure stop; helm's is a backstop.
- What the model does with what another agent tells it. A bus message reaches it
  marked as a peer's, in words and in the SDK's own `origin` field, but whether
  it is persuaded is the model's affair.

**Not done yet**

- **The orchestrator changes the code that enforces all of this.** It runs in
  the default mode like any session, and what it lands goes live on a press of
  **Update**, which does not mean a human has read it. Its instructions say to
  ask before loosening who can reach helm or what an agent may do, but that is
  an instruction, not enforcement. The checks before a deploy prove that new
  code starts, not that it is right, and nothing rolls back a change that starts
  and then misbehaves: use git, then restart.
- An update cuts off every session's background work except the orchestrator's
  sub-agents, and the agent is told only of work the provider reported as a task
  or sub-agent. Work Claude Code or Codex does not report (a process an agent
  detached itself) ends with the restart unannounced.
- **An agent helm runs can reach helm.** This is the weakest part. helm's
  sessions run as the same macOS user as helm, unsandboxed by default, so a
  command an agent is allowed to run can read `data/local-key`, or, once
  `allowedLogins` is set, send a `Tailscale-User-Login` header itself (helm
  cannot tell `tailscale serve` from another local process: both connect from
  loopback). Either way it can open the WebSocket and allow its own held acts,
  start sessions or change modes. The local key stops a process that does not go
  looking, and other macOS users; it does not stop a deliberate one. The same
  forgery makes the name on a decision record only as good as that. The real fix
  is to put the host out of the agents' reach: its own macOS user or a socket
  only a broker can open, or sessions sandboxed so they cannot read the data
  directory or connect to helm's port.
- **A linked Mac is within the same reach.** An agent that gets to helm as above
  can let itself use a linked machine, and then run anything there. Link only
  Macs you would let this one's agents use.
- **Stopping on usage credits comes after the fact.** helm acts on the first
  report that a session is spending them, and the provider reports with a
  response, so the request that started it, and anything the turn ran on credits
  before the report, are already spent: a small amount, but not nothing. Each
  session is stopped on its own report, so other sessions on the same account
  may each spend a little more before theirs arrives. Antigravity reports no
  credits at all (`agy usage` gives only its quota windows), so a session there
  is not covered; nor is the small call that names a new session, which helm
  cannot interrupt (it is skipped on a profile known to be spending credits).
  Codex's coverage is only as good as the inference above.
- **Spending a reset cannot be undone, and "only the user" is as strong as the
  local key.** An agent that reaches helm as above could send `use-reset` as the
  user. The record of spends would show it; nothing would stop it.
- A reserve profile is recognised by its path. Two profiles signed in to the
  same account are two profiles to helm, so a reserve account reached through a
  second, unmarked profile is not reserve.
- A repository trusted once stays trusted. Settings, hooks and MCP servers it
  gains later load without a new question, and its permission rules can still
  let acts through without a held act.

- Only "allow once" and "deny". The provider's "always allow" suggestions are
  not offered, from Claude or from Codex.
- No policy of helm's own: no per-directory rules, no limits on what a remote
  login may approve, no second factor for a dangerous act, no expiry on a held
  act.
- One trust level. An allowlisted login can start a session in any directory the
  Mac's user can read, which is the point, and is also all of the risk.
- The decision record names the login that answered, taken from the proxy
  header. It is as trustworthy as the tailnet, and as the point above.
- Every allowed login sees every session and may answer any held act; sessions
  have no owner.

## License

[MIT](LICENSE). The bundled three.js, under `vendor/`, keeps its own license.
