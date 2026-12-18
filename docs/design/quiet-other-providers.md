# Quiet mode for Codex and Antigravity commands

## Why

During a demo, quiet mode defers an agent's heavy commands (tests, builds,
`open`, `say`) and its changes elsewhere (deploys, `ssh`, installs). For Claude
that is a PreToolUse hook (`commandCheck`) that sees every Bash call before it
runs. Codex and Antigravity have no such hook in helm today: helm sees only the
commands their sandbox or mode sends to it for approval, and screens those
(`#quietDeferral` in `onPermissionRequest`). Whatever their mode lets through
unasked runs. In Codex's `auto` mode that is every command inside the workspace
sandbox, which is exactly the heavy class: `deno task test`, `make`,
`cargo
build`. A demo with a Codex child mid-turn can start a full test run on
stage. `QuietHold` then suspends it a few seconds later, but the fans and the
beach ball have already been seen, and anything not on its `heavyProcess` list
is not suspended at all.

This doc lists what each provider offers (read from helm's drivers, the
installed CLIs' help, `codex app-server generate-json-schema` for codex-cli
0.163.0, and agy 1.6.0's changelog), and proposes a small way to close most of
the gap.

## What each provider offers

### Codex (`codex app-server`, JSON-RPC)

| Hook point                                                                                                                           | Today in helm                                                      | Use for quiet                                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| `item/commandExecution/requestApproval` (and the legacy `execCommandApproval`)                                                       | `#onRequest` → `onPermissionRequest`, screened by `#quietDeferral` | already denies heavy/elsewhere commands that ask                                        |
| `approvalPolicy` on `thread/start`/`thread/resume`                                                                                   | fixed per mode (`CODEX_MODE_SETTINGS`)                             | —                                                                                       |
| `approvalPolicy` and `sandboxPolicy` on **`turn/start`**                                                                             | not sent                                                           | per-turn override: `"untrusted"` asks before any command not on Codex's known-safe list |
| `turn/steer`                                                                                                                         | used to add to a running turn                                      | takes no policy, so cannot tighten a running turn                                       |
| `preToolUse` hooks (`HookEventName`), handler types `command` and **`mcp_tool`**, source `sessionFlags` (i.e. `-c hooks…` at launch) | not used                                                           | a per-command hook, like Claude's, that can call a tool on helm's own MCP server        |
| `turn/interrupt`                                                                                                                     | the stop box in the quiet sheet                                    | blunt: loses the turn                                                                   |

Codex's sandbox matters too: in `auto` (workspace-write) network is off, so most
"elsewhere" commands (`ssh`, `gcloud`, `gh release`) already have to ask and are
already caught. The gap is mostly the heavy class, plus everything in
`full-access` (`approvalPolicy: never`).

### Antigravity (`agy acp`, ACP)

| Hook point                                                                             | Today in helm                                  | Use for quiet                                                                                                 |
| -------------------------------------------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `session/request_permission`                                                           | `#onRequest` → `onPermissionRequest`, screened | already denies what asks                                                                                      |
| `session/set_mode` (`auto`, `accept-edits`, `default`, `plan`)                         | `setMode`, applies to a **live** session       | switch to `default` ("Ask") for the demo: commands the user's settings don't allow then ask                   |
| `PreToolUse` hooks in `hooks.json` (user, workspace, plugin) with `deny` / `force_ask` | not used                                       | would be ideal, but they live in files helm may not write (the profile) or should not write (the user's repo) |
| `autoReview` `_meta` on `tool_call` notifications                                      | not read                                       | tells helm a command was auto-approved, but only as it starts                                                 |
| `session/cancel`                                                                       | the stop box                                   | blunt                                                                                                         |

`--settings` takes a per-session JSON of `settings.json` keys; whether hooks can
be given that way is not documented. If they can, it is the Antigravity
equivalent of Codex's `sessionFlags` hook.

## Design

One rule for both: **while quiet holds for a session, its commands go through
helm before they run**, and helm answers with the same `#quietDeferral` it uses
for Claude. Outside quiet nothing changes.

### Codex: a preToolUse hook on helm's MCP server, plus a stricter turn policy

1. helm already passes its MCP server to Codex with `-c mcp_servers.helm.…`
   (`codexToolArgs`). Add a hook the same way, at launch, for every session:
   `preToolUse`, matcher for the shell tool, handler
   `{type: "mcp_tool", server: "helm", tool: "quiet_check"}`. The tool is hidden
   from the agent's tool list if Codex allows that; otherwise it is harmless (it
   only reads).
2. `quiet_check` takes the hook input (the command), and returns allow at once
   unless `#quietHolds(session)`. If it holds, it returns Codex's deny decision
   with `deferredText(…)`, and logs `helm.quiet` exactly as Claude's path does.
3. Belt and braces, and the fallback if (1) turns out to need hook trust helm
   cannot give: while quiet holds, `#send` passes `approvalPolicy: "untrusted"`
   on `turn/start`, so a new turn asks before non-trivial commands and the
   existing approval screen catches them. The user's "Always allow" rules
   (`allow-rules.ts`) are checked after the quiet screen already, so they do not
   let a heavy command through.

The hook is installed always, not toggled with quiet, because a Codex thread's
config is fixed at load and a running turn cannot be re-loaded. This is what
closes the "turn already running when the demo began" gap.

### Antigravity: Ask mode for the demo

1. When a demo starts, for every live Antigravity session that quiet holds and
   whose mode is wider than `default`, call
   `session/set_mode {modeId:
   "default"}` and remember the mode it was in (a
   column, or a `helm.quiet` event the end reads back). Sessions that start
   during the demo start in `default`.
2. Commands its settings don't allow then reach `session/request_permission`,
   which the existing screen answers: heavy and elsewhere are denied with the
   deferral text, the rest go to the user as a normal card, as they would in
   Ask.
3. When quiet ends, or the user types to the family (`#userTookUp`), put each
   session back in its own mode. The user's typed message exempts the family, as
   for Claude.

Ask mode means non-heavy commands during a demo raise cards too. That is the
price of having no per-command hook; it is acceptable because a family the user
is not driving should be idle during a demo anyway (its bus messages and wakes
are held). If it proves noisy, phase 3 below removes it.

## What cannot be covered

- Commands the user's own Antigravity allow rules or a Codex `prefix_rule` /
  known-safe list let through without asking (e.g. a user-allowed `npm test`).
  The Codex hook covers these; for Antigravity only `QuietHold` does.
- Codex in `full-access` without the hook: `untrusted` would contradict the mode
  the user chose. With the hook it is covered.
- A command already running when the demo starts: as for Claude, only
  `QuietHold`'s SIGSTOP. For Antigravity this assumes `agy acp` runs commands
  under its own process; if it attaches to a shared `agy server`, they are
  outside helm's tree and nothing holds them (to verify; `--no-server` exists
  for `agy` but is not listed for `agy acp`).
- What a script starts, as for Claude.

## Open questions to verify (no live quota needed beyond one tiny turn each)

1. Do `sessionFlags` hooks run without persisted trust, or does Codex mark them
   `untrusted` and skip them? (`hooks/list` reports `HookTrustStatus`; reading
   it costs no turn.) If trust is needed, helm uses only the `untrusted` policy
   path, and the running-turn gap stays for Codex.
2. The exact deny shape a Codex `preToolUse` hook returns through an `mcp_tool`
   handler.
3. Does `session/set_mode` take effect within a running `agy` turn, or at its
   next one?
4. Can `agy --settings` carry hooks?

## PR plan

Each PR runs against `test/fake-driver.ts` and the drivers' unit tests; none
needs a live session.

1. **Codex: strict turns while quiet.** `SessionContext` gains a `quietHolds()`
   callback (as it carries `commandCheck`), wired to `#quietHolds`;
   `CodexDriver.#send` adds `approvalPolicy: "untrusted"` to `turn/start` when
   it returns true and the mode is not full access. Test: a fake app-server
   connection records `turn/start` params with and without quiet.
2. **Antigravity: Ask mode while quiet.** Host calls
   `driver.setMode(id,
   "default")` on demo start for held Antigravity
   sessions, records the prior mode, restores on `#quietEnded` and
   `#userTookUp`. Test with the fake driver: modes set and restored, an exempt
   family untouched, a session started mid- demo starts in `default` and returns
   to its own mode.
3. **Codex: the preToolUse hook** (after question 1 is answered).
   `codexToolArgs` adds the hook; helm's MCP server gains `quiet_check` sharing
   `#commandCheck`. Tests: `codexToolArgs` output; `quiet_check` allows outside
   quiet, denies `deno task test` inside it, logs `helm.quiet`.
4. **docs/quiet.md**: replace the Known gap line with what each provider now
   covers.
