# Codex and Antigravity sessions on the bus: a design

Status: built in its simplest form (`tool-socket.ts`): one transport, MCP over
stdio for both, to a loopback socket rather than a Unix one, since Deno grants a
Unix socket only by its exact path. Live checks: Codex calls helm's tools
unasked with `default_tools_approval_mode = "approve"`; `agy` loads them at once
as `mcp_helm_<name>`, and its auto-review escalates each call, which the ACP
driver answers itself for helm's own tools. What follows is the design as
written before that.

Original status: a design, for the user to decide on before anything is built.
Nothing here has run live. What was learnt came from `codex` 0.163.0's own
protocol schema (`codex app-server generate-ts`, with and without
`--experimental`), its `features list`, the strings in its binary, `agy`
1.5.31's `acp --help` and the changelog `agy` carries in its binary, and helm's
code on `main` (5c09285) and the unlanded branches `bus-width`,
`bus-detach-final` and `bus-report-once`.

## The goal

A Codex or Antigravity session gets the seven bus tools (`spawn_session`,
`send_message`, `owner_messages`, `list_sessions`, `read_session`,
`wait_for_session`, `stop_session`), so a session of any provider can lead a
family or be a child with tools, under the same checks, ledger and integrity
levels as a Claude session today.

The bus is already nearly provider-neutral. `Bus.toolsFor(sessionId)` returns
plain `SessionTool`s bound to the caller. Every check (width, `plan`, depth,
rates, budget, relay) and the whole ledger run in helm, keyed by the caller's
helm id. Turn ends and final words are read per dialect (`turnSucceeded`,
`spokenText`). What is Claude-only is three things:

1. **The transport.** Only the Claude driver can hand a session tools
   (`createSdkMcpServer`, in process). `sessionTools` is false for Codex and
   ACP, and `AgentHost.#context` gives the bus only to `provider === "claude"`.
2. **The words.** `busInstructions` names Claude's built-in `Agent` tool and
   relies on Claude's `origin` field for the second integrity level.
3. **A few readings of the log** that assume Claude's shapes (below, under
   "Reading the log").

So the work is a transport for each provider and some wording. The handlers, the
checks and the event log stay as they are.

## 1. Transport

### Codex: two ways in, both in the binary

**a. Dynamic tools, in band (recommended, if the live check passes).**
app-server has client-served tools. `thread/start` takes
`dynamicTools: DynamicToolSpec[]` (a function, or a namespace of functions, each
`{name, description, inputSchema}`). When the model calls one, app-server sends
the client a **request** `item/tool/call` with
`{threadId, turnId, callId, namespace, tool, arguments}`, and the client answers
`{contentItems: [{type: "inputText", text}], success}`. The call is logged as a
`dynamicToolCall` item, which `normalize.ts` already names by its tool. This is
the same shape as Claude's in-process server: the call arrives on the pipe helm
already holds to that session's own app-server process, so **there is no socket,
no token and nothing another process can reach.** The session is known by which
process the request came in on.

The catch is that it is experimental. The field is in the schema only with
`--experimental`, and the client has to opt in at `initialize` with
`capabilities: {experimentalApi: true}`. `ThreadResumeParams` has no
`dynamicTools` in 0.163.0, so a resumed thread has the tools only if Codex
stores them with the thread. That, whether a long call times out, and whether a
call is ever held for approval are the live check below. There is also a feature
named `multi_agent_v2_dynamic_tools` (under development), which suggests Codex's
own sub-agent threads may one day be handed the parent's dynamic tools. helm
must answer only calls whose `threadId` is the session's own thread, and refuse
the rest.

**b. An MCP server from config (the fallback).** Codex takes MCP servers only
from config: there is no `mcpServers` parameter on `thread/start`. But
`thread/start` and `thread/resume` both take a free `config` object of
overrides, and `codex app-server` takes `-c key=value`. helm runs one app-server
per session already, so a per-process `-c` is a per-session server. The binary's
`RawMcpServerConfig` has the keys needed: `command`, `args`, `env`, `env_vars`
(names of variables passed through from Codex's own environment),
`startup_timeout_sec`, `tool_timeout_sec`, `default_tools_approval_mode` (the
schema's `AppToolApproval`: `auto`, `prompt`, `writes`, `approve`) and
`enabled_tools`. Codex's default tool timeout is short (60 s in the versions I
know; to confirm), so `tool_timeout_sec` must exceed the longest wait. This
works on old threads too, since it is config and not part of the thread.

**Recommendation.** Dynamic tools for Codex if the live check shows they survive
`thread/resume` in a new process, are not held for approval, and take a call
that lasts minutes. Otherwise the same stdio server as Antigravity's, through
`-c`. A thread started before this lands has no dynamic tools on resume; if the
check finds they do not persist, that settles it for MCP.

### Antigravity: ACP's `mcpServers`, as stdio

ACP's `session/new` and `session/resume` take `mcpServers`. Per the ACP
specification every agent must take stdio servers
(`{name, command, args, env: [{name, value}]}`), and HTTP and SSE are optional,
advertised in `agentCapabilities.mcpCapabilities`. `agy`'s changelog says it
takes stdio, and HTTP in its default single-process mode too. The ACP driver
already sends `mcpServers: []`, and its source says this is where helm's tools
are meant to go. Three things in the changelog matter:

- "Changed client-configured MCP servers in `agy acp` to load tools lazily
  through `call_mcp_tool` by default". A lazy tool is called through one generic
  tool, so the log would show `call_mcp_tool` and not `wait_for_session`. helm's
  server marks each tool `_meta: {"antigravity/alwaysLoad": true}` in its
  `tools/list`, which the changelog names as the per-tool opt-in to eager
  loading.
- "Fixed `agy acp` persisting client-provided MCP server environment variables,
  HTTP headers, and tokens into saved conversations and forks". The token is not
  written into `agy`'s store. It also means helm must send the server again on
  every `session/resume`, with the new process's token.
- `tools/call` requests carry `_meta["antigravity.google/root_conversation_id"]`
  "even when a tool is called from a nested subagent". So `agy`'s own sub-agents
  can call helm's tools. What helm does about that is under 6.

**HTTP or stdio.** `agy` takes HTTP, so helm could serve the tools as an HTTP
MCP endpoint itself, with the token as a bearer header. I recommend against
that. On port 4780 the endpoint sits behind `tailscale serve`, so it would be a
new route from the tailnet, guarded only by the token. On a second loopback
port, any local user can connect to it. A Unix socket in the data directory can
be opened only by the user helm runs as, and holds no HTTP surface. So: stdio.

### The stdio server

One small program, `src/host/bus-stdio.ts`, run as
`<deno> run --no-prompt --allow-env=HELM_BUS_SOCKET,HELM_BUS_KEY --allow-read=<socket> --allow-write=<socket> src/host/bus-stdio.ts`.
`<deno>` is `Deno.execPath()`, so it does not depend on PATH. It is a pipe, not
a server. It connects to helm's socket, sends one line with its key, then copies
bytes both ways between its stdio and the socket until either side closes. MCP
itself (initialize, `tools/list`, `tools/call`) is spoken by helm, in the host
process, over that connection, by the same code for every provider.
`codex
app-server proxy` and `agy --ide-mcp-port` (through `nc`) work the same
way. Because the program has no logic, an update that changes how helm speaks
MCP needs no matching shim, and a shim left running from old code still works.

helm's side: one listener on a Unix socket at `<dataDir>/bus.sock`. The data
directory is the user's alone, and the socket is made mode 0600. The listener
belongs to the host, beside the bus. It is not the web half's server and has no
route to `HostApi`, `authorize()` or anything a page can reach. A connection
whose first line is not a live key is closed without a word.

Should helm itself speak MCP with `@modelcontextprotocol/sdk`, which is already
in the lock through the Agent SDK, or with the few JSON-RPC methods by hand? The
SDK with a socket transport, I think: it is what Claude's in-process server is
built on, and it keeps the two servers' tool descriptions identical. It needs an
import-map entry.

### The key

- **Made** when helm starts a provider process for a session: 32 bytes from
  `crypto.getRandomValues`, as hex. It is held in memory only, in a map from key
  to session id. It is never in the event log, the database, a brief, a backup
  or helm's own log.
- **Passed** in the MCP server's environment, never in argv, which any user can
  read with `ps`. For ACP it goes in the server's `env` entries. For Codex's
  fallback it goes in app-server's own environment and is named in `env_vars`,
  so it is not on the `-c` command line.
- **Scoped** to one session: the connection is served by
  `bus.toolsFor(that
  id)`, the same object a Claude session gets, and every
  check is the caller's. It grants the bus tools and nothing else: no `HostApi`,
  no held act, no mode, no trust.
- **Bound at first use.** A key is good for one connection. Once the session's
  own server has connected, which `agy` does as the session opens, before the
  agent can run a command, a second connection with that key is refused, and
  helm appends a note to the session's log that something else presented its
  key. If the first connection drops, helm does not re-arm the key: the
  session's tools fail until its process is started again, which mints a new
  one. Whether `agy` connects at `session/new` or only at the first lazy call is
  a live check. With eager tools it must list them at the start, so the former
  is likely.
- **Revoked** when the session's process closes (release, stop, archive, move, a
  provider change, helm stopping), and at every start of helm, since the map
  lives in memory. A detach changes no key: the session is still itself.

**Can it be reused to act as another session?** Every agent runs as the user, so
not against a determined one. On macOS a process can read the environment of
another process of the same user (`ps eww`). An agent could read a sibling's key
before that sibling's server connects, or read a connected key and find it
refused. Binding at first use closes the window after the connection, which is
nearly all of a session's life. It does not close the window before. Against
that, `data/local-key` is just as readable to any process of the user, and it
grants the whole web API as the user, permission cards included. **The bus key
adds no power that the README's Permissions debt does not already concede.** Its
job is to stop cross-wiring and other users of the machine, not a hostile agent
with the user's own rights. Codex's dynamic tools have no key at all, which is
the main reason to prefer them.

Possible hardening, not proposed for the first build: check the connecting
peer's process id (`LOCAL_PEERPID` on macOS) and require it to descend from the
provider process helm started for that session. Deno does not expose it without
FFI.

## 2. The system prompt

- **Codex:** `developerInstructions` on `thread/start` and `thread/resume`,
  which the driver already sends as `context.instructions`. The bus text joins
  the instructions there, as for Claude.
- **Antigravity:** `_meta.antigravity.systemPrompt.append` on `session/new` and
  `session/resume`, already sent by `ANTIGRAVITY.sessionMeta`.
- **Claude:** unchanged.

`busInstructions` needs a provider argument for three things:

- How its tools are named to it. Codex's dynamic tools go under a `helm`
  namespace. Antigravity's are as `agy` names a client server's tools; the live
  check will show what.
- Its own sub-agents: Claude's `Agent`, Codex's `spawn_agent` family, and
  Antigravity's `invoke_subagent` and `run_workflow`. The "two kinds of
  sub-agent" paragraph should name the provider's own.
- The paragraph on whose words are whose (next section).

Every session's instructions are still written in code from the configuration,
so the limits they quote are the ones enforced. A test asserts, for each
provider, that the text names that provider's tools and none of another's.

## 3. Integrity levels with the envelope alone

On Claude, what the user typed reaches the model with `origin: {kind: "human"}`,
a bus message as a `peer`'s, and helm's own words through the `helm` channel.
Codex (`turn/start` and `turn/steer` take only `UserInput`) and ACP
(`session/prompt` takes content blocks) have no such field. Everything arrives
as the user's turn.

So, on those two, **the mark carries the levels on its own, and helm marks every
input it writes itself**:

- A bus delivery is `busEnvelope` as today: marked lines, a fresh mark each
  time, the verified block between two marked lines, and agent text through
  `agentWritten`. Nothing changes.
- What helm writes itself and today sends unmarked on these providers (the note
  after a restart, a failed deploy's fenced output, a promoted sub-agent's
  notice, the notice that a child was taken over) opens with a marked line too:
  `[helm note <mark>] …`, under the same rule that the sender never sees the
  mark.
- What the user typed to the session goes in as typed, unmarked.

The instructions for these providers then say: an input that opens with helm's
marked line is helm's or a colleague's, as the line says. An input with no mark
is what the user typed to you here. That gives the three levels Claude has, told
apart by something no agent can produce. `agentWritten` rewrites `[helm` in
anything an agent wrote, and the mark is random per delivery. Two cautions
remain, both as on Claude, under "What remains forgeable": a model may not look
for the mark, and a look-alike in other Unicode is not rewritten.

What must not change: on every provider, a bus message, a relay included, is
never given as the user's. With no origin field, "never as the user's" now rests
on the mark alone, so a test per driver asserts that every bus and helm input
the fake driver receives opens with a marked line.

Two smaller points:

- `read_session` shows a session's `helm.prompt`, bus, `assistant` and error
  events, never the provider's echo of an input. Codex logs each input as a
  `userMessage` item, normalized to `user`, which `#read` does not show, so a
  sender never sees a delivery's mark there. A test should hold this for every
  dialect, since an echo shown would hand out a mark.
- Codex's `assistant` kind includes `reasoning` and `plan` items
  (`CODEX_SPEECH`), so `read_session` of a Codex session may show its reasoning.
  That is not a leak of the user's words, but it is more than Claude shows.
  Decide whether to filter it.

## 4. Mid-turn delivery and turn ends

Both drivers already take input mid-turn (`midTurnInput: true`). Nothing here is
new, but the bus leans on it harder once these sessions lead:

- **Codex:** `turn/steer` with `expectedTurnId`, falling back to `turn/start` if
  the turn ended in between (`CodexDriver.#send`). The turn ends at
  `turn/completed`, normalized to `result`. Since `bus-detach-final`, the bus
  reads only the session's own turn ends and words: a Codex sub-agent thread's
  events carry `parentToolUseId` and are skipped. That branch must land first.
- **Antigravity:** a prompt sent mid-turn steers. `agy` answers the earlier
  `session/prompt` with `end_turn` at once and only the newest prompt's answer
  ends the turn, and the driver drops the stale answer (`live.turn !== turn`).
  So a bus message given to a working Gemini child neither ends its turn early
  nor makes a false report.

What these providers add:

- **A lead blocked in `wait_for_session`.** The tool call is held open for up to
  `MAX_WAIT_SECONDS`. Codex's tool timeout (for dynamic tools, and MCP's
  `tool_timeout_sec`) and `agy`'s MCP call timeout are unknown. The wait already
  returns early with "still working; call again", so the fix is
  provider-neutral: cap a wait at the provider's limit less a margin (a field on
  the driver's capabilities), and quote the cap in the instructions.
- **A turn that ends while a wait is held** (the user stops the lead) must end
  the call. The bus already settles waiters with "the wait ended because your
  own turn ended", and it reads turn ends by kind, so this works for any
  dialect. Test it on the fake driver with a Codex-shaped and an ACP-shaped log.
- **Antigravity wakes up on its own.** Its changelog: after a turn ended, "when
  a background task or subagent finishes and wakes the agent, its replies, tool
  calls, and permission requests now reach the editor right away". That is agent
  activity with no `session/prompt` and so no `end_turn`. The ACP driver has no
  case for it. A Gemini child that wakes this way does work its parent never
  hears of, and its status may read idle while it works. This is a gap today for
  a Gemini child. With Gemini leads it matters more, since a wake-up can call
  bus tools. Proposed: the ACP driver treats updates outside a turn as a turn of
  their own, marks the session working, and logs a synthetic turn end
  (`_meta.helm.wake`) when updates go quiet or `agy` says the session is idle.
  The live check has to show what `agy` sends.

## 5. No wider than the narrowest above, across providers

Because every bus tool runs in helm under the caller's id, every width rule
applies to a Codex or Gemini lead as written: `wider`, `fitMode`, `confined`,
`#modeWithin`, the `plan` rule and the held-message recheck. `bus-width` made
them provider-aware through `modeWidth(provider, mode)`. What this design adds
or changes:

1. **A confined lead of another provider can start nothing of another
   provider.** `bus-width` keeps the rule that a parent with a confined session
   at or above it starts no child of another provider. Codex's `read-only` and
   `auto` are both confined, so a Codex lead could start only Codex children,
   never a Claude critic. I propose the spawn follow the rule `bus-width`
   already applies to a move: a Claude child under a confined session starts
   with helm's sandbox on, and is confined. An Antigravity child is held to a
   mode that only reads (`plan`), since helm cannot see whether `agy` confines
   it. Refusing stays an option. **This is the user's decision.**
2. **The cross-provider spawn takes the sandbox from the whole lineage.**
   `AgentHost`'s cross-provider spawn path sets `sandbox: parent.sandbox`. Under
   a Codex parent that is `false`, since Codex has no switch, even though the
   parent is confined. If (1) is relaxed, it must be
   `hasSwitch && lineage.some(confined)`, as the same-provider path on
   `bus-width` already does. Test: a Codex `auto` parent spawns a Claude child,
   and the child is sandboxed.
3. **Settings an agent can write.** A child loads its directory's settings,
   hooks and MCP servers. Today's rule rests on Claude Code guarding its own
   settings files, so that a lead in Accept edits cannot write
   `.claude/settings.json` unasked before it spawns. I could not establish that
   `agy` has such a guard. If it does not, an Antigravity lead in `accept-edits`
   (edits unasked) could write allow rules or a hook into `.gemini/` and then
   start a child there that runs commands unasked: wider than its parent. Codex
   in `auto` may keep `.codex/` read-only inside its sandbox, but I have not
   verified it. Proposed, for every provider: at a family's start, helm records
   a hash of each provider's project settings files under the allowed
   directories (`.claude/settings*.json`, `.mcp.json`, `.codex/`, `.gemini/`,
   `.agents/`, and the hook files they name) in `helm.bus.family`, beside the
   worktree list. A spawn into a directory whose settings changed since then is
   refused, and the user is told why. These are files in the repository, not in
   a profile, so reading them is within the rules. It also closes the gap the
   doc now leaves to Claude Code's guard. **The user's decision**, since it
   refuses spawns after a legitimate settings edit until a new family starts.
4. **The directory rule is unchanged:** a child of any provider starts only in
   its parent's directory, the repository root, or a recorded worktree, and only
   where its provider has run before. `rootStarted` already runs for a root of
   any provider.
5. **Model cost across providers** is unchanged. A lead of one provider gives a
   child of another its provider's default model and refuses a named one.

## 6. Each provider's own sub-agents

| Provider    | Its own                                         | Off when `nativeSubagents: false`            |
| ----------- | ----------------------------------------------- | -------------------------------------------- |
| Claude      | `Agent`                                         | `disallowedTools: ["Agent"]` (today)         |
| Codex       | `multi_agent` (stable, on): `spawn_agent` etc.  | `codex app-server --disable multi_agent`     |
| Antigravity | `invoke_subagent`, `define_subagent`, workflows | No known switch; helm says so and keeps them |

- The convention stays as it is: built-in sub-agents for short read-only help,
  bus sessions for anything that writes. `busInstructions` names each provider's
  own tool.
- **Calls from a provider's sub-agent to helm's tools.** A Codex sub-agent is a
  thread of its own. An `agy` sub-agent's call carries its root conversation.
  Either way it would act with its session's id, and it is not the session's own
  agent. Proposed: refuse. For Codex, answer only `item/tool/call` whose
  `threadId` is the session's thread. For `agy`, whether helm can tell a nested
  call from the main one is unknown: `root_conversation_id` is the same for both
  by design. If it cannot, a Gemini sub-agent's call runs as its session's, and
  that is listed as a known gap. It is no wider than the session, so it is
  untidy, not unsafe.
- Antigravity cannot honour `nativeSubagents: false`. helm says so where the
  configuration is shown, rather than offering a switch that does nothing.

## 7. Order of building, tests, and live checks

Each step lands on its own branch, off `main` once `bus-width`,
`bus-detach-final` and `bus-report-once` have landed. Steps 1 to 3 change no
behaviour a user can see.

1. **Provider-neutral readings of the log.**
   - `bus-report-once`'s `#waitTaken` finds a wait's call by an `assistant`
     event whose `toolName` ends in `wait_for_session`: Claude's shape. On Codex
     a call is a `tool_use` event, and on `agy` its name may be a summary. Make
     it read helm's own record instead: when a wait returns, helm notes which
     reports it took, and those are "read" once the session logs any provider
     event of its own after that.
   - `busEnvelope` and helm's own notes take a marked opening line on providers
     without an origin.
   - Test (fake driver): with Codex-shaped and ACP-shaped events, a report taken
     by a wait is not given again after a restart once read, and is given again
     if the agent never had it.
2. **Instructions per provider.** `busInstructions(config, providers, self)`.
   Test: each provider's text names its tools and its own sub-agents, and quotes
   the configured limits.
3. **The stdio pipe and the socket.** `bus-stdio.ts`, the listener and the key
   map, with no provider using them yet. Tests: a pipe with a live key reaches
   `toolsFor(id)` for that id only. A wrong key, a revoked key, or a second
   connection with a bound key is refused and logged. A closed session's key is
   dead. The socket file is 0600. Nothing of the key reaches the log or the
   database (grep the test store).
4. **Antigravity leads.** The ACP driver sends `mcpServers` on `session/new` and
   `session/resume`, with the `helm` server and per-tool `alwaysLoad`.
   `sessionTools: true`. `#context` gives the bus to any driver with
   `sessionTools`. Tests: the fake driver gains an ACP mode that records the
   `mcpServers` it was given and can call a tool through the socket. A Gemini
   lead spawns a Claude child in the allowed directories only, under the width
   rule. A Gemini child under a Claude lead has the tools.
5. **Codex leads.** Dynamic tools on `thread/start` with `experimentalApi`, the
   `item/tool/call` request answered from `toolsFor`, and calls from other
   threads refused. If the live check sends us to the fallback:
   `-c
   mcp_servers.helm.*` and `env_vars`. Tests: the fake app-server
   receives the tools, a call from another `threadId` is refused, and a call's
   result is a tool result, never input.
6. **Width across providers**, items 5.1 to 5.3, once the user has decided.
   Tests: a Codex `auto` lead's Claude child is sandboxed (or refused). A
   changed `.gemini/settings.json` refuses a spawn there.
7. **Antigravity's wake-ups** (4, last point), once the live check shows what
   `agy` sends.
8. **Docs:** `docs/agent-bus.md` ("Other providers", Known gaps), and the
   README's v0 line and Permissions debt.

### Live checks, smallest first

All on a scratch helm on port 4791, with a scratch data directory, one-line
prompts, and the user present for any trust or permission card.

1. **Codex dynamic tools (one session, two turns).** Start a Codex session with
   one dynamic tool `echo` that waits 120 s before it answers, and the prompt
   "call echo once with 'x', then say done". Record: whether the call is held
   for approval in `auto`; whether it survives 120 s; whether `item/tool/call`
   came on the session's own pipe. Release the process, resume the thread in a
   new one, and prompt "call echo once more". Record whether the tool is still
   offered. Two turns of quota.
2. **Antigravity client MCP (one session, one turn).** Start a Gemini session
   with a stdio server offering one `alwaysLoad` tool `echo`, and the prompt
   "call echo once with 'x'". Record: whether the server is spawned at
   `session/new` or at the first call (this decides key binding); the tool's
   name and title in `tool_call`; whether `agy` asks permission for it in
   `default` and in `auto` (if it does, every bus call becomes a card, and that
   needs its own decision); the call timeout, with a tool that waits 120 s. One
   turn.
3. **Antigravity wake-up (optional, one turn).** Prompt "start `sleep 20` in the
   background and end your turn", and record what `agy` sends when it wakes.
   Only if step 7 is wanted now.
4. Once built, one bus round trip per new lead: a Codex lead and a Gemini lead
   each spawn a Claude child with "reply ok" and wait for it.

## 8. Risks, and the rules this must not bend

Rules from `CLAUDE.md` and the user's brief, and how the design keeps them:

- **The vendor's own binary, on its official interface.** Codex through
  app-server's own protocol (dynamic tools are its client-tool mechanism, and
  `-c` is its documented override). Antigravity through ACP's own `mcpServers`.
  No API key, no `claude -p`, no direct vendor call.
- **No credential or token files are read, copied or sent.** The bus key is
  helm's own, made in memory, and is not a vendor credential. helm reads no file
  in a profile. The settings hash in 5.3 reads project files in the repository,
  never a profile's.
- **127.0.0.1 only, and `authorize()` for every HTTP request and WebSocket.**
  The design adds no HTTP or WebSocket route at all. The socket is a Unix
  socket, outside the web half. Whether a host-side Unix socket needs a line in
  `CLAUDE.md`'s rules (it is not HTTP, so `authorize()` does not apply) is for
  the user to say.
- **The web half reaches sessions through `HostApi` only.** The listener is host
  code. Nothing under `src/web` or `src/client` changes.
- **The event log is append-only, provider events verbatim.** New events are
  appended: the key notice, and the synthetic wake turn end marked as helm's.
  Nothing is rewritten.
- **`bypassPermissions` stays behind `allowBypassPermissions`.** Untouched. No
  bus tool sets a mode.
- **A bus message and a claim never grant permission.** The tools still answer
  no held act, change no mode and trust no directory, whatever the provider. If
  `agy` or Codex holds a bus tool call for approval, that card is the user's,
  like any other. helm must not pre-approve its own tools through the user's
  settings files, which it never writes. Codex's `default_tools_approval_mode`
  on helm's own server, through `-c`, is helm configuring its own tool and
  writes no file. Even so, the user should say whether it is acceptable.

Risks:

- **Codex's experimental API can change under helm.** Pin the behaviour with a
  test against a recorded exchange, and keep the MCP fallback buildable.
- **Same-user reach.** The key's limits are above. The honest summary is that it
  does not widen what a hostile local agent could already do with
  `data/local-key`.
- **Persuasion across providers.** A lead of one provider reading a child of
  another is the same risk as today, and the envelope is the same defence.
  Models of other families may be less practised at reading the mark. That is
  untested.
- **Antigravity's `plan`** still counts as width 0 unverified (`bus-width` Known
  gaps). A Gemini lead in `plan` spawns nothing, so this design adds nothing to
  that risk. A Gemini child held to `plan` under 5.1 leans on it more, which is
  one more reason for the user's decision there.
- **Wake-ups and lazy tools** in `agy` are the least known parts, which is why
  Antigravity leads come before Codex leads in the build order only if live
  check 2 is clean. Otherwise build Codex first.

## Decisions for the user

1. Codex by dynamic tools (experimental, no key) with MCP as the fallback, or
   MCP for both providers from the start, so there is one transport.
2. Under a confined lead (every Codex mode but full access), spawn a Claude
   child sandboxed and an Antigravity child in `plan`, as a move already does,
   or keep refusing every child of another provider.
3. Hash project settings at a family's start, and refuse spawns into directories
   whose settings changed since.
4. If `agy` asks permission for every client MCP tool call, accept a card per
   bus call for Gemini leads, or leave Gemini leads unbuilt.
5. Whether a host-side Unix socket needs its own line in `CLAUDE.md`'s rules.
6. Whether `read_session` should hide a Codex session's reasoning.
