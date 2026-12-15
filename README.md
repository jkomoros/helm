# helm

## Why

The user runs several Claude Code sessions at once in the Claude desktop app. That
app can only run Claude, can only be used at the Mac it runs on, and cannot be
changed from inside. helm is his own harness for the same work: one web page
that lists every running agent session, reachable from any device on the
tailnet, which can later interleave Claude with Codex and Gemini and grow its
own features.

v0 is the "move-in" milestone: small and solid enough to run real Claude
sessions in. It does not yet do Codex or Gemini, an agent-to-agent bus, a PR and
CI panel, or supervised self-update.

The design is worth revisiting when any of these stops being true:

- **One person, one Mac.** There is one operator, and every allowed login has
  the same full power. A second person, or a second machine hosting sessions,
  needs real per-user authority and a host that is not in the web server's
  process.
- **The vendor's binary does the work.** helm drives the installed, unmodified
  Claude Code through the Claude Agent SDK, on the subscription login already on
  the machine. If a vendor's terms or interface change, the driver changes; helm
  must never read credential files, call the vendor API itself, or use an API
  key.
- **The provider's permission system is the enforcement.** helm records and
  relays permission decisions; it does not decide what is dangerous. See
  [Permissions debt](#permissions-debt).
- **Sessions are few and long.** A dozen live sessions, thousands of events
  each. One SQLite file and one process are sized for that.

## Run it

Needs [Deno](https://deno.com) 2.9 or later and a logged-in Claude Code
(`claude` on this machine).

```sh
deno task dev     # serve on http://127.0.0.1:4780, restart on a source change
deno task start   # the same, without watching
deno task test
deno task check   # fmt, lint, type-check
```

There is no build step: the server bundles the page's TypeScript when it starts.
A page that finds the server on different code than it was loaded from reloads
itself.

Configuration is optional. Copy `helm.config.example.json` to `helm.config.json`
(not committed) to change it; `src/config.ts` documents every field. The one
that matters for use from another device is `allowedLogins`.

### On the tailnet

helm listens on 127.0.0.1 only, always. To use it from another device:

1. Put your Tailscale login in `allowedLogins` in `helm.config.json`.
2. `scripts/tailscale-serve.sh add` puts one tailnet-only HTTPS port (4780) in
   front of it, without touching other `tailscale serve` entries.
   `scripts/tailscale-serve.sh remove` takes it away.

`tailscale serve` adds a `Tailscale-User-Login` header to what it forwards. A
request with that header must name an allowed login. A request without it is
accepted only when it is plainly local: no proxy headers and a loopback `Host`.
WebSocket upgrades get the same check, and must come from the page's own origin.

### Keep it running

`scripts/launchd.sh install` installs a launchd agent that starts helm at login
and restarts it if it exits; `scripts/launchd.sh uninstall` removes it.

## Architecture in brief

Two halves with a narrow boundary between them, in one process for now.

**The agent host** (`src/host/`) owns sessions and never knows about HTTP.

- `store.ts`: one SQLite file. Sessions, events, commands, receipts and held
  acts are separate records. Events are an append-only log per session with a
  per-session sequence number, so a page asks for "everything after N". Each
  event keeps the provider's event verbatim beside a small normalized view
  (kind, role, text, tool).
- `driver.ts`: the provider boundary. It follows the shape of the lib agent
  connector's `AgentDriver`, plus a callback for streamed events and one for
  permission requests, named as that connector's streaming sketch names them.
- `claude-driver.ts`: the Claude Agent SDK driver. One long-lived `query()` in
  streaming-input mode per active session, so a message can be sent mid-turn.
  Sessions resume by id after a restart or an idle release.
- `host.ts`: turns commands into driver calls and receipts, provider events into
  log entries and session status, and permission requests into held acts.

**The web half** (`src/web/`, `src/client/`) talks to the host through `HostApi`
(`src/host/types.ts`) only: describe, list, execute a command, read events,
subscribe. That interface is the seam along which the host can move to its own
process.

- `server.ts`: the shell page, the bundled script, and one WebSocket per page.
  Nothing polls.
- `auth.ts`: the login allowlist and origin checks.
- `client/`: Lit elements without a framework. `model.ts` folds the event log
  into transcript items; `transcript-view.ts` renders a window of the newest
  items and grows it as the reader scrolls back.

### What makes a helm session behave like `claude` in a terminal

Set in `claude-driver.ts`: the `claude_code` system prompt preset;
`settingSources: ["user", "project", "local"]`, so CLAUDE.md, hooks, skills, MCP
servers, sub-agents and permission rules load as they do in the CLI; the
installed binary as `pathToClaudeCodeExecutable`; and the session's profile as
`CLAUDE_CONFIG_DIR`. A profile is a Claude configuration directory (`~/.claude`,
`~/.claude-work`), each its own login with its own rate limits, which the
sidebar shows as the provider reports them.

## Permissions debt

What v0 enforces in its own code, and what it leaves to the provider.

**Enforced by helm**

- Who may connect: loopback, or an allowlisted Tailscale login. Everything a
  connected page can do, any allowed login can do.
- Which modes can be asked for: `bypassPermissions` is refused unless
  `allowBypassPermissions` is set in the config file. Nothing in the UI sets it.
- Which profiles a session may use: only those listed (or discovered) in the
  config.
- Held acts: every permission request the provider makes is stored before it is
  shown, and stays pending until a human answers or the provider withdraws it.
  An answer names the digest of the act the page displayed; a mismatch releases
  nothing. An act is resolved at most once. What runs on "allow" is the stored
  input, not anything the page sent back. Requests and outcomes are in the
  session's event log.
- No API key: `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` are stripped from a
  session's environment, so it can only run on the profile's own login.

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

**Not done yet**

- Only "allow once" and "deny". The provider's "always allow" suggestions are
  not offered.
- No policy of helm's own: no per-directory rules, no limits on what a remote
  login may approve, no second factor for a dangerous act, no expiry on a held
  act.
- One trust level. An allowlisted login can start a session in any directory the
  Mac's user can read, which is the point, and is also all of the risk.
- The decision record names the login that answered, taken from the proxy
  header. It is as trustworthy as the tailnet.
