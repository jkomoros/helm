# Agent panels

Status: steps 1 to 5 built (see [Step 1, as built](#step-1-as-built),
[Step 2, as built](#step-2-as-built), [Step 3, as built](#step-3-as-built),
[Step 4, as built](#step-4-as-built) and [Step 5, as built](#step-5-as-built));
the rest is design.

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
- **The human confirms each send.** `helm.send(value)` does not send. It puts
  the value under "Ready to send" in helm's own drawing, and the card's Send
  button sends it, with whatever the human typed in helm's box. The box alone is
  enough: Send with no data from the panel tells the agent the user answered in
  words. Close tells it the panel was closed. A later `helm.send()` replaces
  what is ready.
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

- `<helm-rank name items='[...]'>`: put items in order, by dragging or with up
  and down buttons (dragging does not work on a phone; the buttons do).
- `<helm-choices name options='[{label, description, preview}]' multiple>`:
  option cards, one or several, each with an optional preview in the agent's own
  markup.
- `<helm-checklist name items='[...]' checked='[...]'>` (`checked='true'` ticks
  all): tick items.
- `<helm-send label>`: sends one object of every named part's and named input's
  value, by name.

Items are strings or `{id, label, description}`; the value is the ids. Each part
has `value` and fires `change`, and a named part keeps its value across a reload
by itself. The parts and the page's own `helm.save` are kept in one envelope,
`{u, k}`, so neither overwrites the other, and a save made at load, before the
saved state comes back, wins over it.

The question card stays helm's own drawing rather than becoming one of these:
`AskUserQuestion` is the provider's tool, and its card already answers one at a
time.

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
  whose `data.panel` is the panel's id, and not swept as idle while it stands.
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
- `helm.state` / `helm.save(value)`: state kept across a reload of the page, in
  the tab's drafts, like every other unsent input in helm (`drafts.ts`). helm
  reloads its pages when it updates, so a half-done ranking must survive that.
- `helm.theme`: the page's colours and fonts, so a panel looks like part of
  helm. They are also set as CSS variables.

The bridge is `postMessage` between the panel's frame and the page. The page
checks that each message comes from that frame's own `contentWindow`, and drops
anything it does not recognize.

## What the human sees

A panel is shown in the session's transcript where the agent opened it. It is a
card with helm's own frame around the agent's HTML:

- **Header (helm's):** the title, "made by the agent", and buttons to close the
  panel and to show its source.
- **Body:** the agent's page in a sandboxed frame that grows to fit its content.
- **Footer (helm's):**
  - A text box, "Say something about this…". Text typed there goes with the next
    send, or on its own. This is how the human asks what something means or says
    "none of these". It is helm's own box, so its text is the user's verbatim
    words and is relayed as such.
  - Below the box, a list of each send, with the JSON drawn as a key/value tree
    (`tree()` in `held-view.ts`). The human always sees what the panel reported
    on their behalf. This is the main check on a panel's honesty until helm can
    vouch for it.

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
  image, the agent inlines it as a data URL.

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

The tools ride the bus's MCP server, so at first only Claude sessions have them.
Codex and Antigravity sessions get panels when they get the bus.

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
- At most 5 open panels per session, and 256 KB of HTML per panel.
- A sub-agent's panel shows in its own session, with a "Needs you" entry like
  any held act. It does not show in the session above it.
