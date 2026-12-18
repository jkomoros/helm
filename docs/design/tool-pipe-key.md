# Tool-pipe key out of the environment

## Why

A Codex or Antigravity session reaches helm's tools through `tool-pipe.ts`,
which the provider starts as a stdio MCP server. The pipe proves which session
it is with a 32-byte key that helm hands it in `HELM_TOOLS_KEY`
(`src/host/tool-socket.ts`). The key lives in the environment of the pipe and,
for Codex, of `codex app-server` itself, for as long as the session runs.

On macOS any process of the same user can read another's initial environment:

- Checked on this Mac (macOS 27.3, read-only): `ps -E -U $(id -u)` listed four
  live `deno` pipes under `agy`, each with a working `HELM_TOOLS_KEY=` in clear
  text (the values were redacted, not copied anywhere). No Codex session was
  running, but `app-server` carries the same variable in the same way.
- `ps -E` reads the environment block the process was exec'd with
  (`KERN_PROCARGS2`). A process cannot scrub it: `Deno.env.delete` changes its
  own view, not what `ps` shows.

So any agent can, with one `ps` it might run for an unrelated reason or on a
prompt injection's word, impersonate a sibling session on the bus: send as it,
spawn as it, park it, archive its children. The README lists this under
Permissions debt, beside `data/local-key`.

Be honest about the ceiling. Everything runs as one macOS user. An agent that
sets out to attack helm can read `data/local-key` and drive the whole web half,
which is worse than any one session's tools. Nothing here fixes that; helm's
line is the provider's sandbox and the user's approvals. What we can fix cheaply
is the _ambient_ leak: a secret that turns up in the output of an ordinary
command, so that a sibling's key is one `ps` away rather than a deliberate read
of helm's private files.

## Constraints

- helm does not start the pipe; the provider does. Codex takes
  `mcp_servers.helm.{command,args,env_vars}` (`codexToolArgs`), and passes only
  named variables from its own environment. ACP takes `{command, args,
  env}`
  in `session/new` (`acpToolServer`). Neither offers a way to hand the child a
  file descriptor, a file to read, or anything but argv and env.
- argv is worse than env (`ps` shows it without even `-E`).
- The pipe reconnects across a restart of helm (`src/keeper/`): a key must
  survive that, and today the ACP driver keeps it in the keeper's `meta`.
- The socket is TCP on 127.0.0.1, since Deno's leave for a Unix socket wants a
  fixed path in the command line.

## Options

| Option                                 | Stops                                 | Launch path                                      | Cost |
| -------------------------------------- | ------------------------------------- | ------------------------------------------------ | ---- |
| 1. Inherited file descriptor           | `ps`; and reads of files              | Not carried: neither provider passes extra fds   | High |
| 2. Key file, 0600, path in env         | `ps`                                  | Path in env, works for both                      | Low  |
| 3. Peer credentials on a Unix socket   | Use of a stolen key from another tree | Unix socket path in env; FFI for `LOCAL_PEERPID` | High |
| 4. Rotate on first connect (recommend) | `ps` after startup; replay of env key | Unchanged: env, as today                         | Low  |

**1. Inherited file descriptor.** helm would open a socketpair and leave one end
open as fd N in the provider, which leaves it open across its own spawn of the
pipe. The strongest option against a same-user reader: another process cannot
reach an fd without `task_for_pid`, which macOS gates. But it does not fit the
launch paths: `codex` (Rust) and `agy` set close-on-exec or name the child's
stdio explicitly, and Deno's `Command` cannot pass an fd beyond 0–2. It also
does not survive the keeper. Rejected.

**2. Per-session key file.** helm writes the key to `data/tool-keys/<id>` (0600,
in a 0700 directory) and passes the path. The pipe reads it, and may unlink it.
It stops `ps`, and nothing else: the same user reads the file while it exists,
exactly as it reads `data/local-key`. Unlinking makes it a one-time read, which
is option 4 with a file in place of a variable. Adds files to clean up after a
crash; no gain over 4.

**3. Peer credentials.** Move the socket to a Unix socket and, on connect, read
the peer's pid (`getsockopt(LOCAL_PEERPID)`; `getpeereid` gives only the uid,
which is everyone). Walk its parents to the `codex`/`agy` pid helm (or the
keeper) started for that session, and refuse a key presented from another tree.
That stops a stolen key being used at all, which 4 does not during its window.
Costs: Deno exposes neither option, so FFI to libc or a `lsof -U` lookup per
connection; pid reuse and the keeper's double parenting to reason about; a
socket path to pass and clean up. Nothing on macOS stops a same-user process
from injecting into the provider anyway, short of hardened runtime. Worth it
only if 4 proves not enough.

**4. Rotate on first connect.** Keep `HELM_TOOLS_KEY` as the _startup_ key, good
for one successful connect. On that connect helm answers the key line with a
fresh secret on the socket (`{"rotate": "<64 hex>"}`) before any MCP; the pipe
keeps it in memory and presents it on every reconnect. helm drops the startup
key from its table at once. What `ps -E` shows afterwards is a dead key.

- Stops: reading a sibling's environment at any time after its pipe first
  connected (milliseconds after the provider starts its MCP servers), and
  replaying the env key after a restart.
- Does not stop: a reader who wins the race between the provider's spawn of the
  pipe and its connect; a reader of helm's own data directory, where the rotated
  key must sit to survive a restart (below). Both are deliberate attacks, the
  class `data/local-key` already concedes.
- A side effect worth having: a second connection with the startup key (someone
  else using it first) is a loud event. The real pipe then fails to connect and
  its session reports it; helm logs "startup key already used", which is the
  signal that something read it.
- Restart: the keeper's `meta` is fixed at spawn, and changing the keeper costs
  a `KEEPER_VERSION` bump. Instead, helm stores the rotated key with the
  session's other state in its own data directory (0600, as `local-key`), and
  re-leases with it after a restart, for Codex as for ACP.

## Recommendation

Do 4. It closes the leak that matters (a key in ordinary command output) with no
change to either provider's launch path, about 60 lines, and a test with the
fake driver. Leave 3 as the next step if the startup race or a determined
same-user reader ever matters more than `data/local-key` does, and say so in the
README rather than pretend the boundary is stronger.

## PR plan

One PR, `tool-socket.ts`, `tool-pipe.ts`, the two drivers, README:

1. `ToolSocket`: an entry holds `startupKey` and `key`. `#serve` accepts the
   startup key once: it replies `{"rotate": key}` as the first line, deletes the
   startup key, and logs a second use of it. The current key is accepted as
   today (one connection at a time). `ToolLease` exposes `key` (current) and an
   `onRotate` callback for the driver to persist it.
2. `tool-pipe.ts`: after writing the key, if the first line read is
   `{"rotate": …}`, keep it and do not forward it; reconnects present it. A pipe
   meeting an old helm (no rotate line) works as before.
3. ACP and Codex drivers: persist the rotated key where they keep the session's
   resume state (not the keeper's `meta`); pass it as `given` on re-lease. The
   keeper's `meta.toolKey` stays for an old helm's processes.
4. Tests (`test/tool_socket_test.ts`): the startup key works once; a second use
   is refused and logged; the rotated key reconnects; an env key replayed after
   rotation is refused; a lease re-made with the rotated key works.
5. README, Permissions debt: "a key read from a pipe's environment is dead once
   the pipe has connected; the window before it, and helm's data directory, stay
   open to the same user."
