# Antigravity's limit on long helm tool calls

Status: findings and a recommendation. No production code changes here.

## Why

Two of helm's tools are meant to block for a long time: `wait_for_session`
(default 300 s, up to 1500 s) and `show_panel` (until the user answers). The
README listed "`agy`'s time limit on a long tool call" as an untested gap. If
`agy` cuts such a call off, an Antigravity orchestrator loses its wait, gets an
error it may misread, and a panel can be left on screen with no one to take its
answer. Codex had the same shape of problem and helm already lifts it there
(`tool_timeout_sec` set to a day in `codex-driver.ts`); Antigravity has no such
setting today.

## Findings

**There is a limit, and it is 180 seconds.** The evidence settles it; no live
test was needed for the limit itself.

1. **helm's own event log** (a read-only copy of `data/helm.db`, 2026-12-17 to
   18, 28 Antigravity sessions). Seven sessions made 39 `wait_for_session`
   calls. Ten of them, in five sessions, asked for 600 s or 900 s; every one of
   those ended after exactly 180 s with the tool result
   `MCP tool call to server "helm" timed out after 3m0s: context deadline
   exceeded`.
   Every call that asked for 150 s or less returned helm's own answer ("still
   working after 150s. Call wait_for_session again…"). After the first timeouts
   the agents learned to ask for 120 to 150 s themselves.
2. **The `agy` 1.6.0 binary** carries that message as a format string
   (`MCP
   tool call to server %q timed out after %s`), alongside
   `callToolTimeout` and a per-server `timeoutSeconds` that `mcp_config.json`
   may set. Its release notes say per-tool-call attempts are "bounded … with
   timeouts" and that a launch timeout of `-1` disables that one. The CLI's help
   and `agy mcp add` offer no flag for the call timeout.
3. **`show_panel`** has never been called by an Antigravity session (0 calls in
   the log), so there is no direct evidence for it, but nothing in `agy` singles
   out a tool: a panel left open past 180 s will be cut the same way.
4. **helm's default is already over the limit.** `wait_for_session` without
   `timeoutSeconds` waits 300 s, so even a well-behaved agent that takes the
   default gets the timeout error instead of helm's "call again".

**Still unknown (needs a live test):**

- whether `agy` sends MCP `notifications/cancelled` when it gives up. helm's
  socket aborts the call on it (`tool-socket.ts`); without it, helm keeps
  waiting and its eventual answer is dropped, and a `show_panel` stays on the
  user's screen with its answer going nowhere;
- whether a server handed over ACP (`session/new`'s `mcpServers`, which is how
  helm gives its tools) can carry `timeoutSeconds`, e.g. in `_meta`, or whether
  `agy acp --settings '{…}'` can raise it per process.

## Recommendation

Fix it in helm, not by tuning `agy`: one number per provider, honoured by the
tools that block. This is small, works whatever the unknowns turn out to be, and
does not depend on an undocumented `agy` knob.

1. **A per-provider tool-call limit** in the `PROVIDERS` table (`providers.ts`):
   Antigravity 180 s; Claude and Codex none. A blocking tool caps its own wait
   at the limit less a margin (150 s, matching what the agents converged on).
2. **`wait_for_session`**: for such a session, clamp the timeout to 150 s and
   say so in the tool's description ("at most 150 for this session"), so the
   default no longer trips the limit. The answer on timeout is unchanged ("still
   working after 150s. Call wait_for_session again…"), which agents already
   handle well.
3. **`show_panel`**: at 150 s, don't close the panel. Turn it into an open panel
   (as `open_panel` makes) and return "The panel is still open; the user's
   answer will reach you as a message when they send it." That keeps the user's
   work and needs no second call; nothing is lost if `agy` never sends a cancel.
4. **Other tools** are fine: `park_until`, `wait_for_green` and the rest return
   at once. `run_on_machine` (up to 3600 s) should get the same clamp when
   Antigravity sessions are allowed machines.
5. **Optional, after the live test:** if `agy` honours a per-server timeout
   given over ACP, set it high as helm does for Codex, and keep the clamp as the
   floor.

## Test plan (only for the unknowns; needs the user's go)

Spends a few Antigravity requests. Run against a fake tool, never a real wait.

1. Give `test/fake-driver.ts`'s tool server, or a 20-line stdio MCP server, one
   tool `sleep(seconds)` that logs every JSON-RPC line it receives, including
   `notifications/cancelled`, with timestamps.
2. Start `agy acp` with that server in `mcpServers`; prompt: "Call sleep with
   seconds=200, then reply done." Expect the timeout at 180 s; read the log for
   a cancel.
3. Repeat with `_meta: {timeoutSeconds: 600}` on the server entry, then with
   `agy acp --settings '{"mcp":{"timeoutSeconds":600}}'` (key names to be read
   from `agy`'s settings docs first). Any run that returns "slept 200" means the
   knob works.
4. Delete the test conversations with `agy conversations` afterwards.
